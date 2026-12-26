//! Encaixe libmpv da live: callbacks do stream_cb, opções de baixa latência e ciclo de vida.

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::Path;
use std::sync::atomic::AtomicU32;
use std::sync::{Arc, Mutex};

use libloading::Library;

use crate::native_mpv::{load_api, load_symbol, mpv_error, MpvApi};
use crate::native_stream::live_tap::LiveQueue;

const MPV_ERROR_LOADING_FAILED: c_int = -13;
const LIVE_URI: &str = "telinha-live://tela";

#[repr(C)]
pub(super) struct MpvStreamCbInfo {
    cookie: *mut c_void,
    read_fn: Option<extern "C" fn(*mut c_void, *mut c_char, u64) -> i64>,
    seek_fn: Option<extern "C" fn(*mut c_void, i64) -> i64>,
    size_fn: Option<extern "C" fn(*mut c_void) -> i64>,
    close_fn: Option<extern "C" fn(*mut c_void)>,
    cancel_fn: Option<extern "C" fn(*mut c_void)>,
}

type OpenRoFn = extern "C" fn(*mut c_void, *mut c_char, *mut MpvStreamCbInfo) -> c_int;
type MpvStreamCbAddRo =
    unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_void, Option<OpenRoFn>) -> c_int;

extern "C" fn live_open(user_data: *mut c_void, uri: *mut c_char, info: *mut MpvStreamCbInfo) -> c_int {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if user_data.is_null() || uri.is_null() || info.is_null() {
            return MPV_ERROR_LOADING_FAILED;
        }
        // SAFETY: uri é a string C entregue pelo mpv durante open.
        let uri = unsafe { CStr::from_ptr(uri) };
        if uri.to_bytes() != LIVE_URI.as_bytes() {
            return MPV_ERROR_LOADING_FAILED;
        }
        // SAFETY: user_data aponta para o Arc guardado em LiveMpv enquanto o mpv vive.
        let queue = unsafe { &*(user_data as *const Arc<LiveQueue>) }.clone();
        let cookie = Arc::into_raw(queue) as *mut c_void;
        // SAFETY: info é o struct que o mpv espera que preenchamos.
        unsafe {
            (*info).cookie = cookie;
            (*info).read_fn = Some(live_read);
            (*info).seek_fn = None;
            (*info).size_fn = None;
            (*info).close_fn = Some(live_close);
            (*info).cancel_fn = Some(live_cancel);
        }
        0
    }))
    .unwrap_or(MPV_ERROR_LOADING_FAILED)
}

extern "C" fn live_read(cookie: *mut c_void, buf: *mut c_char, nbytes: u64) -> i64 {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if cookie.is_null() {
            return -1;
        }
        if nbytes == 0 {
            return 0;
        }
        if buf.is_null() {
            return -1;
        }
        // SAFETY: cookie vem de Arc::into_raw em live_open e vale até live_close.
        let queue = unsafe { &*(cookie as *const LiveQueue) };
        let len = usize::try_from(nbytes.min(isize::MAX as u64)).unwrap_or(0);
        // SAFETY: o mpv cedeu um buffer de nbytes bytes.
        let slice = unsafe { std::slice::from_raw_parts_mut(buf as *mut u8, len) };
        queue.read(slice).min(i64::MAX as usize) as i64
    }))
    .unwrap_or(-1)
}

extern "C" fn live_cancel(cookie: *mut c_void) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if cookie.is_null() {
            return;
        }
        // SAFETY: cookie é válido enquanto o mpv não chamou live_close.
        unsafe { &*(cookie as *const LiveQueue) }.close();
    }));
}

extern "C" fn live_close(cookie: *mut c_void) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if cookie.is_null() {
            return;
        }
        // SAFETY: cada cookie vem de Arc::into_raw e close é chamado uma única vez.
        let queue = unsafe { Arc::from_raw(cookie as *const LiveQueue) };
        queue.close();
    }));
}

/// Handle do mpv com a biblioteca e o `user_data` do stream_cb. Vive dentro de
/// `Arc<Mutex<Option<Player>>>` para o status e a parada não travarem a janela.
pub(super) struct Player {
    _library: Library,
    pub(super) api: MpvApi,
    pub(super) handle: *mut c_void,
    _user_data: Box<Arc<LiveQueue>>,
}

// SAFETY: o handle do mpv é exclusivo do Player; os callbacks usam só a fila trancada.
unsafe impl Send for Player {}

impl Player {
    /// Encerra a thread do mpv; o `user_data` só é liberado depois de `terminate_destroy`.
    pub(super) fn terminate(self) {
        // SAFETY: handle exclusivo; terminate_destroy para a thread do mpv antes de soltar campos.
        unsafe { (self.api.terminate_destroy)(self.handle); }
    }
}

pub(super) struct LiveMpv {
    pub(super) player: Arc<Mutex<Option<Player>>>,
    pub(super) child_hwnd: Option<isize>,
    pub(super) queue: Arc<LiveQueue>,
    pub(super) sharer_id: String,
    pub(super) shown_hits: Arc<AtomicU32>,
}

pub(super) fn make(
    library_path: &Path,
    child_hwnd: Option<isize>,
    vo: &str,
    queue: Arc<LiveQueue>,
    sharer_id: String,
) -> Result<LiveMpv, String> {
    // SAFETY: carregar a DLL segue o mesmo contrato de native_mpv.
    let library = unsafe { Library::new(library_path) }
        .map_err(|e| format!("Não foi possível carregar {}: {e}", library_path.display()))?;
    // SAFETY: a biblioteca fica viva em Player durante todas as chamadas.
    let api = unsafe { load_api(&library)? };
    // SAFETY: símbolo da mesma DLL, com a assinatura de stream_cb.h.
    let add_ro = unsafe { load_symbol::<MpvStreamCbAddRo>(&library, b"mpv_stream_cb_add_ro\0")? };
    // SAFETY: mpv_create sem argumentos; handle nulo é erro.
    let handle = unsafe { (api.create)() };
    if handle.is_null() {
        return Err("mpv_create retornou um handle nulo".into());
    }
    let user_data = Box::new(Arc::clone(&queue));
    if let Err(error) = configure_and_load(&api, handle, add_ro, child_hwnd, vo, user_data.as_ref()) {
        // SAFETY: handle criado acima; liberar antes de devolver o erro.
        unsafe { (api.terminate_destroy)(handle) };
        return Err(error);
    }
    Ok(LiveMpv {
        player: Arc::new(Mutex::new(Some(Player {
            _library: library,
            api,
            handle,
            _user_data: user_data,
        }))),
        child_hwnd,
        queue,
        sharer_id,
        shown_hits: Arc::new(AtomicU32::new(0)),
    })
}

fn configure_and_load(
    api: &MpvApi,
    handle: *mut c_void,
    add_ro: MpvStreamCbAddRo,
    child_hwnd: Option<isize>,
    vo: &str,
    user_data: &Arc<LiveQueue>,
) -> Result<(), String> {
    if let Some(hwnd) = child_hwnd {
        set_option(api, handle, "wid", &hwnd.to_string())?;
    }
    let options: [(&str, &str); 37] = [
        ("config", "no"),
        ("terminal", "no"),
        ("osc", "no"),
        ("osd-level", "0"),
        ("input-default-bindings", "no"),
        ("input-vo-keyboard", "no"),
        ("input-cursor", "no"),
        ("load-scripts", "no"),
        ("ytdl", "no"),
        ("idle", "yes"),
        ("force-window", "yes"),
        ("vo", vo),
        ("gpu-context", "d3d11"),
        ("hwdec", "auto-safe"),
        ("audio", "no"),
        ("untimed", "yes"),
        ("cache", "no"),
        ("keep-open", "no"),
        ("demuxer", "lavf"),
        ("demuxer-lavf-format", "h264"),
        ("demuxer-lavf-probe-info", "no"),
        ("demuxer-lavf-analyzeduration", "0"),
        ("demuxer-lavf-probesize", "32"),
        ("demuxer-lavf-o", "fflags=+nobuffer"),
        ("stream-buffer-size", "4k"),
        ("demuxer-readahead-secs", "0"),
        ("video-latency-hacks", "yes"),
        ("container-fps-override", "60"),
        ("vd-lavc-threads", "1"),
        ("hwdec-threads", "1"),
        ("vd-lavc-o", "flags=+low_delay"),
        ("background-color", "#000000"),
        ("scale", "spline36"),
        ("cscale", "spline36"),
        ("dscale", "spline36"),
        ("correct-downscaling", "yes"),
        ("deband", "no"),
    ];
    for (name, value) in options {
        set_option(api, handle, name, value)?;
    }
    if cfg!(debug_assertions) || std::env::var("TELINHA_LIVE_MPV_LOG").ok().as_deref() == Some("1") {
        let log_path = std::env::temp_dir().join("telinha-live-mpv.log");
        if let Some(text) = log_path.to_str() {
            let _ = set_option(api, handle, "log-file", text);
            let _ = set_option(api, handle, "msg-level", "all=v");
        }
    }
    let ptr = user_data as *const Arc<LiveQueue> as *mut c_void;
    // SAFETY: protocolo e user_data ficam registrados até mpv_terminate_destroy.
    let added = unsafe { add_ro(handle, c"telinha-live".as_ptr(), ptr, Some(live_open)) };
    if added < 0 {
        return Err(mpv_error("mpv_stream_cb_add_ro", added));
    }
    // SAFETY: handle criado e callbacks de stream registrados antes de inicializar.
    let initialized = unsafe { (api.initialize)(handle) };
    if initialized < 0 {
        return Err(mpv_error("mpv_initialize", initialized));
    }
    let command = CString::new("loadfile").expect("comando sem NUL");
    let url = CString::new(LIVE_URI).expect("URI sem NUL");
    let replace = CString::new("replace").expect("modo sem NUL");
    let argv = [command.as_ptr(), url.as_ptr(), replace.as_ptr(), std::ptr::null()];
    // SAFETY: argv é lista nula-terminada de strings C válidas durante a chamada.
    let loaded = unsafe { (api.command)(handle, argv.as_ptr()) };
    if loaded < 0 {
        return Err(mpv_error("loadfile", loaded));
    }
    Ok(())
}

fn set_option(api: &MpvApi, handle: *mut c_void, name: &str, value: &str) -> Result<(), String> {
    let name_c = CString::new(name).expect("nome de opção sem NUL");
    let value_c = CString::new(value).expect("valor de opção sem NUL");
    // SAFETY: handle e ponteiros válidos durante a chamada.
    let code = unsafe { (api.set_option_string)(handle, name_c.as_ptr(), value_c.as_ptr()) };
    if code < 0 {
        if name == "wid" {
            return Err(mpv_error("opção wid", code));
        }
        eprintln!("[live-mpv] opção {name} recusada (código {code})");
    }
    Ok(())
}

pub(super) fn property(api: &MpvApi, handle: *mut c_void, name: &str) -> Option<String> {
    let name = CString::new(name).ok()?;
    // SAFETY: handle válido enquanto a instância existe.
    let raw = unsafe { (api.get_property_string)(handle, name.as_ptr()) };
    if raw.is_null() {
        return None;
    }
    // SAFETY: mpv devolve string C terminada em NUL; liberar com mpv_free.
    let value = unsafe {
        let value = CStr::from_ptr(raw).to_string_lossy().into_owned();
        (api.free)(raw.cast());
        value
    };
    Some(value)
}
