//! O mínimo do PipeWire que a transmissão usa, aberto por `dlopen`.
//!
//! Sem ligação na compilação: o app abre em máquina sem PipeWire e a live cai no modo do
//! navegador. Os layouts e números vieram de `pipewire/stream.h` e `spa/` (API 0.3, estável
//! desde 2021). O formato dos parâmetros (POD) é montado à mão em `Pod`.
//!
//! Cada `run_stream` é uma conexão própria numa thread própria: todos os callbacks e a
//! destruição acontecem nela. De fora, só `Quit::quit`.

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::os::fd::{IntoRawFd, OwnedFd};
use std::ptr;
use std::sync::{Arc, Mutex, OnceLock};

use libloading::Library;

pub const TYPE_ID: u32 = 3;
pub const TYPE_INT: u32 = 4;
pub const TYPE_LONG: u32 = 5;
pub const TYPE_RECTANGLE: u32 = 10;
pub const TYPE_FRACTION: u32 = 11;
const TYPE_ARRAY: u32 = 13;
const TYPE_OBJECT: u32 = 15;
const TYPE_CHOICE: u32 = 19;

pub const OBJECT_FORMAT: u32 = 0x40003;
pub const OBJECT_BUFFERS: u32 = 0x40004;
pub const OBJECT_META: u32 = 0x40005;

pub const PARAM_ENUM_FORMAT: u32 = 3;
pub const PARAM_FORMAT: u32 = 4;
pub const PARAM_BUFFERS: u32 = 5;
pub const PARAM_META: u32 = 6;

const CHOICE_ENUM: u32 = 3;
const CHOICE_FLAGS: u32 = 4;
pub const PROP_MANDATORY: u32 = 1 << 3;

pub const DATA_MEM_PTR: u32 = 1;
pub const DATA_MEM_FD: u32 = 2;
pub const DATA_DMABUF: u32 = 3;
pub const META_HEADER: u32 = 1;
pub const META_VIDEO_CROP: u32 = 2;
pub const CHUNK_CORRUPTED: i32 = 1;
pub const HEADER_CORRUPTED: u32 = 1 << 1;

pub const STREAM_AUTOCONNECT: u32 = 1;
pub const STREAM_MAP_BUFFERS: u32 = 1 << 2;
pub const STREAM_DONT_RECONNECT: u32 = 1 << 7;

const STATE_ERROR: c_int = -1;
const STATE_UNCONNECTED: c_int = 0;
const STATE_STREAMING: c_int = 3;
const DIRECTION_INPUT: c_int = 0;
pub const ID_ANY: u32 = u32::MAX;

#[repr(C)]
pub struct Chunk {
    pub offset: u32,
    pub size: u32,
    pub stride: i32,
    pub flags: i32,
}

#[repr(C)]
pub struct Data {
    pub kind: u32,
    pub flags: u32,
    pub fd: i64,
    pub mapoffset: u32,
    pub maxsize: u32,
    pub data: *mut c_void,
    pub chunk: *mut Chunk,
}

#[repr(C)]
pub struct Meta {
    pub kind: u32,
    pub size: u32,
    pub data: *mut c_void,
}

#[repr(C)]
pub struct SpaBuffer {
    n_metas: u32,
    n_datas: u32,
    metas: *mut Meta,
    datas: *mut Data,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct MetaHeader {
    pub flags: u32,
    pub offset: u32,
    pub pts: i64,
    pub dts_offset: i64,
    pub seq: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Region {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Só o começo de `pw_buffer`; o resto não é lido.
#[repr(C)]
pub struct PwBuffer {
    buffer: *mut SpaBuffer,
}

impl PwBuffer {
    pub fn datas(&self) -> &[Data] {
        // SAFETY: o buffer veio de `pw_stream_dequeue_buffer` e vale até voltar para a fila;
        // o empréstimo de `self` não sobrevive a isso (ver `Stream::with_latest`).
        unsafe {
            let buffer = &*self.buffer;
            if buffer.datas.is_null() {
                return &[];
            }
            std::slice::from_raw_parts(buffer.datas, buffer.n_datas as usize)
        }
    }

    fn meta<T: Copy>(&self, kind: u32) -> Option<T> {
        // SAFETY: mesma vida do buffer; o tamanho é conferido antes da leitura.
        unsafe {
            let buffer = &*self.buffer;
            if buffer.metas.is_null() {
                return None;
            }
            std::slice::from_raw_parts(buffer.metas, buffer.n_metas as usize)
                .iter()
                .find(|meta| meta.kind == kind && !meta.data.is_null() && meta.size as usize >= size_of::<T>())
                .map(|meta| ptr::read_unaligned(meta.data as *const T))
        }
    }

    pub fn header(&self) -> Option<MetaHeader> {
        self.meta(META_HEADER)
    }

    /// Recorte válido do quadro. Janela capturada vem num buffer do tamanho da tela.
    pub fn crop(&self) -> Option<Region> {
        self.meta::<Region>(META_VIDEO_CROP)
            .filter(|region| region.width > 0 && region.height > 0)
    }
}

#[repr(C)]
struct StreamEvents {
    version: u32,
    destroy: Option<unsafe extern "C" fn(*mut c_void)>,
    state_changed: Option<unsafe extern "C" fn(*mut c_void, c_int, c_int, *const c_char)>,
    control_info: Option<unsafe extern "C" fn(*mut c_void, u32, *const c_void)>,
    io_changed: Option<unsafe extern "C" fn(*mut c_void, u32, *mut c_void, u32)>,
    param_changed: Option<unsafe extern "C" fn(*mut c_void, u32, *const u8)>,
    add_buffer: Option<unsafe extern "C" fn(*mut c_void, *mut PwBuffer)>,
    remove_buffer: Option<unsafe extern "C" fn(*mut c_void, *mut PwBuffer)>,
    process: Option<unsafe extern "C" fn(*mut c_void)>,
    drained: Option<unsafe extern "C" fn(*mut c_void)>,
    command: Option<unsafe extern "C" fn(*mut c_void, *const c_void)>,
    trigger_done: Option<unsafe extern "C" fn(*mut c_void)>,
}

type Ptr = *mut c_void;

struct Api {
    main_loop_new: unsafe extern "C" fn(Ptr) -> Ptr,
    main_loop_destroy: unsafe extern "C" fn(Ptr),
    main_loop_run: unsafe extern "C" fn(Ptr) -> c_int,
    main_loop_quit: unsafe extern "C" fn(Ptr) -> c_int,
    main_loop_get_loop: unsafe extern "C" fn(Ptr) -> Ptr,
    context_new: unsafe extern "C" fn(Ptr, Ptr, usize) -> Ptr,
    context_destroy: unsafe extern "C" fn(Ptr),
    context_connect: unsafe extern "C" fn(Ptr, Ptr, usize) -> Ptr,
    context_connect_fd: unsafe extern "C" fn(Ptr, c_int, Ptr, usize) -> Ptr,
    core_disconnect: unsafe extern "C" fn(Ptr) -> c_int,
    properties_new_string: unsafe extern "C" fn(*const c_char) -> Ptr,
    stream_new: unsafe extern "C" fn(Ptr, *const c_char, Ptr) -> Ptr,
    stream_destroy: unsafe extern "C" fn(Ptr),
    stream_add_listener: unsafe extern "C" fn(Ptr, *mut SpaHook, *const StreamEvents, Ptr),
    stream_connect: unsafe extern "C" fn(Ptr, c_int, u32, u32, *const *const u8, u32) -> c_int,
    stream_update_params: unsafe extern "C" fn(Ptr, *const *const u8, u32) -> c_int,
    stream_dequeue: unsafe extern "C" fn(Ptr) -> *mut PwBuffer,
    stream_queue: unsafe extern "C" fn(Ptr, *mut PwBuffer) -> c_int,
}

/// `struct spa_hook`: 48 bytes que o PipeWire preenche.
#[repr(C, align(8))]
struct SpaHook([u8; 64]);

/// Abre a biblioteca uma vez por processo; ela fica aberta até o fim.
fn api() -> Result<&'static Api, String> {
    static API: OnceLock<Result<Api, String>> = OnceLock::new();
    API.get_or_init(|| {
        // SAFETY: biblioteca do sistema, com o soname da API 0.3; cada símbolo tem a
        // assinatura de `pipewire/*.h`.
        unsafe {
            let library = Library::new("libpipewire-0.3.so.0")
                .map_err(|err| format!("PipeWire não encontrado: {err}"))?;
            macro_rules! f {
                ($name:literal) => {
                    *library
                        .get(concat!($name, "\0").as_bytes())
                        .map_err(|err| format!("PipeWire sem {}: {err}", $name))?
                };
            }
            let init: unsafe extern "C" fn(*mut c_int, Ptr) = f!("pw_init");
            let api = Api {
                main_loop_new: f!("pw_main_loop_new"),
                main_loop_destroy: f!("pw_main_loop_destroy"),
                main_loop_run: f!("pw_main_loop_run"),
                main_loop_quit: f!("pw_main_loop_quit"),
                main_loop_get_loop: f!("pw_main_loop_get_loop"),
                context_new: f!("pw_context_new"),
                context_destroy: f!("pw_context_destroy"),
                context_connect: f!("pw_context_connect"),
                context_connect_fd: f!("pw_context_connect_fd"),
                core_disconnect: f!("pw_core_disconnect"),
                properties_new_string: f!("pw_properties_new_string"),
                stream_new: f!("pw_stream_new"),
                stream_destroy: f!("pw_stream_destroy"),
                stream_add_listener: f!("pw_stream_add_listener"),
                stream_connect: f!("pw_stream_connect"),
                stream_update_params: f!("pw_stream_update_params"),
                stream_dequeue: f!("pw_stream_dequeue_buffer"),
                stream_queue: f!("pw_stream_queue_buffer"),
            };
            init(ptr::null_mut(), ptr::null_mut());
            std::mem::forget(library);
            Ok(api)
        }
    })
    .as_ref()
    .map_err(Clone::clone)
}

/// O stream dentro de um callback. Só existe na thread dele.
pub struct Stream {
    api: &'static Api,
    raw: Ptr,
}

impl Stream {
    /// Entrega o buffer mais novo e devolve todos à fila. Os atrasados são descartados.
    pub fn with_latest(&self, mut use_buffer: impl FnMut(&PwBuffer)) {
        let mut latest: *mut PwBuffer = ptr::null_mut();
        // SAFETY: `raw` vive durante o callback; cada buffer volta à fila uma única vez.
        unsafe {
            loop {
                let next = (self.api.stream_dequeue)(self.raw);
                if next.is_null() {
                    break;
                }
                if !latest.is_null() {
                    (self.api.stream_queue)(self.raw, latest);
                }
                latest = next;
            }
            if !latest.is_null() {
                if !(*latest).buffer.is_null() {
                    use_buffer(&*latest);
                }
                (self.api.stream_queue)(self.raw, latest);
            }
        }
    }

    /// Entrega todos os buffers em ordem (áudio não pode pular).
    pub fn with_each(&self, mut use_buffer: impl FnMut(&PwBuffer)) {
        // SAFETY: igual a `with_latest`.
        unsafe {
            loop {
                let next = (self.api.stream_dequeue)(self.raw);
                if next.is_null() {
                    break;
                }
                if !(*next).buffer.is_null() {
                    use_buffer(&*next);
                }
                (self.api.stream_queue)(self.raw, next);
            }
        }
    }

    pub fn update_params(&self, params: &[Pod]) {
        let raw: Vec<*const u8> = params.iter().map(Pod::as_ptr).collect();
        // SAFETY: os PODs vivem até o fim da chamada, que os copia.
        unsafe { (self.api.stream_update_params)(self.raw, raw.as_ptr(), raw.len() as u32) };
    }
}

/// Quem trata os eventos de um stream. Todos chegam na thread de `run_stream`.
pub trait Handler {
    /// Formato fechado com a fonte.
    fn format(&mut self, stream: &Stream, format: PodView<'_>);
    fn process(&mut self, stream: &Stream);
    fn streaming(&mut self) {}
}

/// Encerra um `run_stream` de qualquer thread. Depois que ele saiu, não faz nada.
#[derive(Clone, Default)]
pub struct Quit(Arc<Mutex<QuitState>>);

#[derive(Default)]
struct QuitState {
    main_loop: usize,
    asked: bool,
}

impl Quit {
    pub fn quit(&self) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        state.asked = true;
        if state.main_loop != 0 {
            if let Ok(api) = api() {
                // SAFETY: o ponteiro só fica aqui enquanto o laço existe (a trava segura a
                // destruição), e `pw_main_loop_quit` pode ser chamado de outra thread.
                unsafe { (api.main_loop_quit)(state.main_loop as Ptr) };
            }
        }
    }
}

pub struct Connect<'a> {
    /// Conexão do portal. Sem ela, usa o PipeWire da sessão.
    pub remote: Option<OwnedFd>,
    pub name: &'a str,
    /// Propriedades no formato `{ chave = "valor" ... }`.
    pub properties: &'a str,
    pub target: u32,
    pub flags: u32,
    pub params: Vec<Pod>,
}

struct Shared<'a> {
    stream: Stream,
    handler: &'a mut dyn Handler,
    main_loop: Ptr,
    error: Option<String>,
    was_connected: bool,
}

/// Liga o stream e fica nele até `quit` ou até a fonte acabar. `Ok`: pediram para sair.
/// `Err`: a fonte acabou ou recusou.
pub fn run_stream(connect: Connect<'_>, handler: &mut dyn Handler, quit: &Quit) -> Result<(), String> {
    let api = api()?;
    let name = CString::new(connect.name).map_err(|err| err.to_string())?;
    let properties = CString::new(connect.properties).map_err(|err| err.to_string())?;

    /// Desmonta na ordem inversa, também nos erros do meio.
    struct Teardown {
        api: &'static Api,
        quit: Quit,
        main_loop: Ptr,
        context: Ptr,
        core: Ptr,
        stream: Ptr,
    }
    impl Drop for Teardown {
        fn drop(&mut self) {
            self.quit.0.lock().unwrap_or_else(|e| e.into_inner()).main_loop = 0;
            // SAFETY: cada objeto foi criado por esta thread e é destruído uma vez.
            unsafe {
                if !self.stream.is_null() {
                    (self.api.stream_destroy)(self.stream);
                }
                if !self.core.is_null() {
                    (self.api.core_disconnect)(self.core);
                }
                if !self.context.is_null() {
                    (self.api.context_destroy)(self.context);
                }
                if !self.main_loop.is_null() {
                    (self.api.main_loop_destroy)(self.main_loop);
                }
            }
        }
    }

    // SAFETY: sequência de `pw_stream` documentada; ponteiros conferidos a cada passo.
    unsafe {
        let main_loop = (api.main_loop_new)(ptr::null_mut());
        if main_loop.is_null() {
            return Err("pw_main_loop_new falhou".into());
        }
        let mut down = Teardown {
            api,
            quit: quit.clone(),
            main_loop,
            context: ptr::null_mut(),
            core: ptr::null_mut(),
            stream: ptr::null_mut(),
        };
        down.context = (api.context_new)((api.main_loop_get_loop)(main_loop), ptr::null_mut(), 0);
        if down.context.is_null() {
            return Err("pw_context_new falhou".into());
        }
        down.core = match connect.remote {
            // O PipeWire fica dono do descritor, inclusive se falhar.
            Some(fd) => (api.context_connect_fd)(down.context, fd.into_raw_fd(), ptr::null_mut(), 0),
            None => (api.context_connect)(down.context, ptr::null_mut(), 0),
        };
        if down.core.is_null() {
            return Err(format!("não liguei no PipeWire: {}", std::io::Error::last_os_error()));
        }
        let props = (api.properties_new_string)(properties.as_ptr());
        down.stream = (api.stream_new)(down.core, name.as_ptr(), props);
        if down.stream.is_null() {
            return Err("pw_stream_new falhou".into());
        }

        static EVENTS: StreamEvents = StreamEvents {
            version: 2,
            destroy: None,
            state_changed: Some(on_state),
            control_info: None,
            io_changed: None,
            param_changed: Some(on_param),
            add_buffer: None,
            remove_buffer: None,
            process: Some(on_process),
            drained: None,
            command: None,
            trigger_done: None,
        };
        let mut shared = Shared {
            stream: Stream { api, raw: down.stream },
            handler,
            main_loop,
            error: None,
            was_connected: false,
        };
        let data = ptr::addr_of_mut!(shared);
        let mut hook = Box::new(SpaHook([0; 64]));
        (api.stream_add_listener)(down.stream, &mut *hook, &EVENTS, data as Ptr);

        let params: Vec<*const u8> = connect.params.iter().map(Pod::as_ptr).collect();
        let status = (api.stream_connect)(
            down.stream,
            DIRECTION_INPUT,
            connect.target,
            connect.flags,
            params.as_ptr(),
            params.len() as u32,
        );
        if status < 0 {
            let err = std::io::Error::from_raw_os_error(-status);
            drop(down);
            return Err(format!("pw_stream_connect: {err}"));
        }
        let asked = {
            let mut state = quit.0.lock().unwrap_or_else(|e| e.into_inner());
            state.main_loop = main_loop as usize;
            state.asked
        };
        if !asked {
            (api.main_loop_run)(main_loop);
        }
        // Lê pelo ponteiro: foi por ele que os callbacks escreveram.
        let error = (*data).error.take();
        // O stream morre antes de `shared` e `hook`, que ele ainda referencia.
        drop(down);
        drop(hook);
        match error {
            Some(err) => Err(err),
            None => Ok(()),
        }
    }
}

/// Um pânico não pode atravessar o C: vira erro do stream.
unsafe fn guarded(data: *mut c_void, call: impl FnOnce(&mut Shared<'_>)) {
    let shared = &mut *(data as *mut Shared<'_>);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| call(&mut *shared)));
    if result.is_err() {
        shared.error.get_or_insert_with(|| "a captura travou de forma inesperada".into());
        (shared.stream.api.main_loop_quit)(shared.main_loop);
    }
}

unsafe extern "C" fn on_process(data: *mut c_void) {
    guarded(data, |shared| shared.handler.process(&shared.stream));
}

unsafe extern "C" fn on_param(data: *mut c_void, id: u32, param: *const u8) {
    if id != PARAM_FORMAT || param.is_null() {
        return;
    }
    guarded(data, |shared| {
        // SAFETY: POD válido entregue pelo PipeWire, vivo durante o callback.
        if let Some(view) = unsafe { PodView::from_ptr(param) } {
            shared.handler.format(&shared.stream, view);
        }
    });
}

unsafe extern "C" fn on_state(data: *mut c_void, _old: c_int, state: c_int, error: *const c_char) {
    guarded(data, |shared| match state {
        STATE_ERROR => {
            let text = if error.is_null() {
                "sem detalhe".into()
            } else {
                // SAFETY: texto C do PipeWire, vivo durante o callback.
                unsafe { CStr::from_ptr(error) }.to_string_lossy().into_owned()
            };
            shared.error.get_or_insert(format!("PipeWire: {text}"));
            // SAFETY: estamos na thread do laço, que ainda existe.
            unsafe { (shared.stream.api.main_loop_quit)(shared.main_loop) };
        }
        STATE_UNCONNECTED if shared.was_connected => {
            shared.error.get_or_insert_with(|| "a fonte compartilhada fechou".into());
            // SAFETY: igual ao caso acima.
            unsafe { (shared.stream.api.main_loop_quit)(shared.main_loop) };
        }
        STATE_STREAMING => {
            shared.was_connected = true;
            shared.handler.streaming();
        }
        _ => {}
    });
}

/// Um objeto POD pronto. Palavras de 8 bytes, para o alinhamento que o SPA exige.
pub struct Pod(Vec<u64>);

impl Pod {
    fn as_ptr(&self) -> *const u8 {
        self.0.as_ptr() as *const u8
    }

    #[cfg(test)]
    fn view(&self) -> PodView<'_> {
        unsafe { PodView::from_ptr(self.as_ptr()) }.expect("pod")
    }
}

/// Monta um objeto: `{tamanho, tipo}{tipo do objeto, id}` e as propriedades
/// `{chave, flags}{tamanho, tipo}{valor}{preenchimento até 8}`.
pub struct ObjectBuilder {
    bytes: Vec<u8>,
}

impl ObjectBuilder {
    pub fn new(object: u32, id: u32) -> Self {
        let mut builder = Self { bytes: Vec::with_capacity(256) };
        builder.words(&[0, TYPE_OBJECT, object, id]);
        builder
    }

    fn words(&mut self, values: &[u32]) {
        for value in values {
            self.bytes.extend_from_slice(&value.to_ne_bytes());
        }
    }

    fn pad(&mut self) {
        while self.bytes.len() % 8 != 0 {
            self.bytes.push(0);
        }
    }

    fn prop(mut self, key: u32, flags: u32, kind: u32, body: &[u8]) -> Self {
        self.words(&[key, flags, body.len() as u32, kind]);
        self.bytes.extend_from_slice(body);
        self.pad();
        self
    }

    pub fn id(self, key: u32, value: u32) -> Self {
        self.prop(key, 0, TYPE_ID, &value.to_ne_bytes())
    }

    pub fn int(self, key: u32, value: i32) -> Self {
        self.prop(key, 0, TYPE_INT, &value.to_ne_bytes())
    }

    pub fn fraction(self, key: u32, num: u32, den: u32) -> Self {
        let body = [num.to_ne_bytes(), den.to_ne_bytes()].concat();
        self.prop(key, 0, TYPE_FRACTION, &body)
    }

    fn choice(self, key: u32, flags: u32, choice: u32, kind: u32, size: u32, values: Vec<u8>) -> Self {
        let mut body = Vec::with_capacity(16 + values.len());
        for word in [choice, 0, size, kind] {
            body.extend_from_slice(&word.to_ne_bytes());
        }
        body.extend_from_slice(&values);
        self.prop(key, flags, TYPE_CHOICE, &body)
    }

    /// Escolha entre ids. O primeiro é o preferido (o SPA pede que ele venha repetido).
    pub fn id_enum(self, key: u32, values: &[u32]) -> Self {
        let bytes = values.first().into_iter().chain(values).flat_map(|v| v.to_ne_bytes()).collect();
        self.choice(key, 0, CHOICE_ENUM, TYPE_ID, 4, bytes)
    }

    pub fn long_enum(self, key: u32, flags: u32, values: &[u64]) -> Self {
        let bytes = values.first().into_iter().chain(values).flat_map(|v| v.to_ne_bytes()).collect();
        self.choice(key, flags, CHOICE_ENUM, TYPE_LONG, 8, bytes)
    }

    pub fn int_flags(self, key: u32, value: i32) -> Self {
        self.choice(key, 0, CHOICE_FLAGS, TYPE_INT, 4, value.to_ne_bytes().to_vec())
    }

    pub fn id_array(self, key: u32, values: &[u32]) -> Self {
        let mut body = [4u32.to_ne_bytes(), TYPE_ID.to_ne_bytes()].concat();
        body.extend(values.iter().flat_map(|v| v.to_ne_bytes()));
        self.prop(key, 0, TYPE_ARRAY, &body)
    }

    pub fn build(mut self) -> Pod {
        self.pad();
        let size = (self.bytes.len() - 8) as u32;
        self.bytes[..4].copy_from_slice(&size.to_ne_bytes());
        Pod(self
            .bytes
            .chunks_exact(8)
            .map(|chunk| u64::from_ne_bytes(chunk.try_into().expect("8 bytes")))
            .collect())
    }
}

/// Leitura de um objeto POD recebido. Nunca lê além do tamanho declarado.
#[derive(Clone, Copy)]
pub struct PodView<'a>(&'a [u8]);

fn word(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_ne_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

impl<'a> PodView<'a> {
    /// SAFETY: `pod` aponta para um POD válido que vive por `'a`.
    unsafe fn from_ptr(pod: *const u8) -> Option<Self> {
        let size = ptr::read_unaligned(pod as *const u32) as usize;
        let view = Self(std::slice::from_raw_parts(pod, size.checked_add(8)?));
        (word(view.0, 4)? == TYPE_OBJECT).then_some(view)
    }

    /// Valor da propriedade: tipo e bytes. Escolha devolve o primeiro valor, o preferido.
    fn value(&self, key: u32) -> Option<(u32, &'a [u8])> {
        let mut at = 16;
        loop {
            let found = word(self.0, at)?;
            let size = word(self.0, at + 8)? as usize;
            let kind = word(self.0, at + 12)?;
            let body = self.0.get(at + 16..(at + 16).checked_add(size)?)?;
            if found == key {
                if kind != TYPE_CHOICE {
                    return Some((kind, body));
                }
                let child = word(body, 8)? as usize;
                return Some((word(body, 12)?, body.get(16..16 + child)?));
            }
            at += 16 + size.div_ceil(8) * 8;
        }
    }

    pub fn id(&self, key: u32) -> Option<u32> {
        let (kind, body) = self.value(key)?;
        (kind == TYPE_ID).then(|| word(body, 0))?
    }

    pub fn long(&self, key: u32) -> Option<u64> {
        let (kind, body) = self.value(key)?;
        (kind == TYPE_LONG).then(|| Some(u64::from_ne_bytes(body.get(..8)?.try_into().ok()?)))?
    }

    pub fn rectangle(&self, key: u32) -> Option<(u32, u32)> {
        let (kind, body) = self.value(key)?;
        (kind == TYPE_RECTANGLE).then(|| Some((word(body, 0)?, word(body, 4)?)))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn os_layouts_batem_com_os_cabecalhos() {
        assert_eq!(size_of::<Data>(), 40);
        assert_eq!(size_of::<SpaBuffer>(), 24);
        assert_eq!(size_of::<Meta>(), 16);
        assert_eq!(size_of::<MetaHeader>(), 32);
        assert_eq!(size_of::<StreamEvents>(), 96);
        assert!(size_of::<SpaHook>() >= 48);
    }

    #[test]
    fn pod_montado_e_lido_de_volta() {
        let pod = ObjectBuilder::new(OBJECT_FORMAT, PARAM_ENUM_FORMAT)
            .id(1, 2)
            .id_enum(0x20001, &[8, 7])
            .long_enum(0x20002, PROP_MANDATORY, &[0x0300_0000_0060_6010, 5])
            .fraction(0x20005, 0, 0)
            .int(9, 4)
            .build();
        let view = pod.view();
        assert_eq!(view.id(1), Some(2));
        assert_eq!(view.id(0x20001), Some(8));
        assert_eq!(view.long(0x20002), Some(0x0300_0000_0060_6010));
        assert_eq!(view.id(77), None);
        assert_eq!(view.rectangle(1), None, "tipo errado não vira número");
        assert_eq!(pod.0.len() * 8, view.0.len());
    }

    #[test]
    fn pod_cortado_nao_passa_do_fim() {
        let pod = ObjectBuilder::new(OBJECT_FORMAT, PARAM_FORMAT).id(1, 2).id(3, 4).build();
        let bytes: Vec<u8> = pod.0.iter().flat_map(|w| w.to_ne_bytes()).collect();
        for cut in 0..bytes.len() {
            let _ = PodView(&bytes[..cut]).id(3);
        }
    }
}
