//! Primeiro adaptador libmpv: reprodução local em uma janela filha Win32.
//! Mantido separado do PartyPlayer e do gateway party_local.

use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::State;

mod film;
pub mod stable_volume;

#[cfg(windows)]
use windows::{
    core::w,
    Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetClientRect, SetWindowPos, ShowWindow,
            HWND_BOTTOM, SW_HIDE, SWP_NOACTIVATE, SWP_SHOWWINDOW, WS_CHILD, WS_VISIBLE,
        },
    },
};

pub(crate) type MpvCreate = unsafe extern "C" fn() -> *mut c_void;
pub(crate) type MpvSetOptionString = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
pub(crate) type MpvInitialize = unsafe extern "C" fn(*mut c_void) -> c_int;
pub(crate) type MpvCommand = unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int;
pub(crate) type MpvGetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_char;
pub(crate) type MpvSetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
pub(crate) type MpvFree = unsafe extern "C" fn(*mut c_void);
pub(crate) type MpvTerminateDestroy = unsafe extern "C" fn(*mut c_void);

#[cfg(windows)]
#[derive(Clone, Copy)]
pub(crate) struct MpvApi {
    pub(crate) create: MpvCreate,
    pub(crate) set_option_string: MpvSetOptionString,
    pub(crate) initialize: MpvInitialize,
    pub(crate) command: MpvCommand,
    pub(crate) get_property_string: MpvGetPropertyString,
    pub(crate) set_property_string: MpvSetPropertyString,
    pub(crate) free: MpvFree,
    pub(crate) terminate_destroy: MpvTerminateDestroy,
}

#[cfg(windows)]
struct MpvInstance {
    _library: libloading::Library,
    api: MpvApi,
    handle: *mut c_void,
    child_hwnd: isize,
    quality: Mutex<film::QualityGuard>,
}

#[cfg(windows)]
unsafe impl Send for MpvInstance {}

#[derive(Default)]
pub struct NativeMpvState {
    #[cfg(windows)]
    instance: std::sync::Arc<Mutex<Option<MpvInstance>>>,
}

/// Roda a chamada ao mpv fora da thread principal. Comando Tauri síncrono roda na thread
/// da janela, e `mpv_get_property` espera o core do mpv (demux, cache, seek): o mouse travava.
#[cfg(windows)]
async fn with_instance<T: Send + 'static>(
    state: &NativeMpvState,
    work: impl FnOnce(&MpvInstance) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let slot = std::sync::Arc::clone(&state.instance);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = slot.lock().map_err(|e| e.to_string())?;
        let instance = guard.as_ref().ok_or_else(|| "Nenhuma reprodução libmpv ativa".to_string())?;
        work(instance)
    })
    .await
    .map_err(|e| format!("chamada ao mpv interrompida: {e}"))?
}

pub(crate) fn mpv_error(operation: &str, code: c_int) -> String {
    format!("libmpv: {operation} falhou (código {code})")
}

/// Encerra a instância e destrói a janela filha. Esconde antes de esperar o mpv
/// terminar: se o `terminate_destroy` demorar, o último quadro já saiu da tela.
#[cfg(windows)]
fn teardown(instance: MpvInstance) {
    unsafe {
        let child = HWND(instance.child_hwnd as *mut _);
        let _ = ShowWindow(child, SW_HIDE);
        (instance.api.terminate_destroy)(instance.handle);
        let _ = DestroyWindow(child);
    }
}

/// Tira qualquer instância ativa do player de filmes (inclusive uma janela
/// órfã de um reload/erro) para outra superfície nativa ocupar o lugar.
#[cfg(windows)]
pub(crate) fn stop_instance(state: &NativeMpvState) -> bool {
    let taken = state.instance.lock().unwrap_or_else(|e| e.into_inner()).take();
    match taken {
        Some(instance) => {
            teardown(instance);
            true
        }
        None => false,
    }
}

#[cfg(not(windows))]
pub(crate) fn stop_instance(_state: &NativeMpvState) -> bool {
    false
}

/// Há um filme aberto no player principal? A live só restaura o fundo do WebView se não houver.
pub(crate) fn is_active(state: &NativeMpvState) -> bool {
    #[cfg(windows)]
    {
        // Roda na thread da janela: nunca espera. Trava ocupada significa filme em uso.
        match state.instance.try_lock() {
            Ok(instance) => instance.is_some(),
            Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner().is_some(),
            Err(std::sync::TryLockError::WouldBlock) => true,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        false
    }
}

/// SHA-256 do `libmpv-2.dll` (mpv 0.42.0, x86_64, LGPL). O workflow de release confere o mesmo valor.
#[cfg(windows)]
const LIBMPV_SHA256: &str = include_str!("../libmpv.sha256");
#[cfg(windows)]
const LIBMPV_ASSET: &str = "libmpv-2.dll.gz";
#[cfg(windows)]
const RELEASES: &str = "https://github.com/cleberrandreazza/telinha-do-botecao/releases";
#[cfg(windows)]
const RUNTIME_PROGRESS_EVENT: &str = "native-mpv-runtime-progress";

/// Pasta do app onde fica a DLL baixada (o exe é portátil: a pasta dele pode não ser gravável).
#[cfg(windows)]
fn runtime_dll(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_local_data_dir().ok().map(|dir| dir.join("libmpv").join("libmpv-2.dll"))
}

/// `TELINHA_LIBMPV_PATH`, depois a pasta do exe (dev), depois a DLL baixada pelo app.
#[cfg(windows)]
pub(crate) fn dll_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    match dll_beside_exe() {
        Ok(path) => Ok(path),
        Err(error) if std::env::var_os("TELINHA_LIBMPV_PATH").is_some() => Err(error),
        Err(error) => runtime_dll(app).filter(|path| path.is_file()).ok_or(error),
    }
}

#[cfg(windows)]
fn dll_beside_exe() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("TELINHA_LIBMPV_PATH") {
        let path = PathBuf::from(path);
        return if path.is_file() {
            Ok(path)
        } else {
            Err(format!("TELINHA_LIBMPV_PATH não aponta para um arquivo: {}", path.display()))
        };
    }
    let exe = std::env::current_exe().map_err(|e| format!("Não foi possível localizar o executável: {e}"))?;
    let path = exe.parent().ok_or_else(|| "Não foi possível localizar a pasta do executável".to_string())?.join("libmpv-2.dll");
    if path.is_file() {
        Ok(path)
    } else {
        Err(format!("libmpv-2.dll não encontrada em {}. Copie a DLL para a pasta do executável ou defina TELINHA_LIBMPV_PATH.", path.display()))
    }
}

#[cfg(windows)]
pub(crate) unsafe fn load_symbol<T: Copy>(library: &libloading::Library, name: &[u8]) -> Result<T, String> {
    library.get::<T>(name).map(|symbol| *symbol).map_err(|e| {
        format!("Símbolo {} ausente na libmpv: {e}", String::from_utf8_lossy(&name[..name.len() - 1]))
    })
}

/// Só a rota de mídia do gateway local (127.0.0.1) ou um arquivo que existe.
#[cfg(windows)]
fn validated_media_source(source: &str) -> Result<String, String> {
    if source.trim().is_empty() || source.len() > 4096 || source.contains('\0') {
        return Err("A fonte de reprodução é inválida".into());
    }
    let media_value = if source.starts_with("http://127.0.0.1:") {
        let rest = source.strip_prefix("http://").unwrap_or_default();
        let (authority, route) = rest.split_once('/')
            .ok_or_else(|| "A URL do gateway local não contém rota".to_string())?;
        let (host, port) = authority.rsplit_once(':')
            .ok_or_else(|| "A URL do gateway local não contém porta".to_string())?;
        let token = route.strip_prefix("m/").unwrap_or_default();
        let valid_port = port.parse::<u16>().is_ok_and(|value| value != 0);
        let valid_token = (16..=64).contains(&token.len())
            && token.chars().all(|ch| ch.is_ascii_hexdigit());
        if host != "127.0.0.1" || !valid_port || !valid_token {
            return Err("A fonte HTTP precisa ser a rota de mídia do gateway local do Telinha".into());
        }
        source.to_string()
    } else {
        let media_path = Path::new(source).canonicalize()
            .map_err(|e| format!("Não foi possível acessar a fonte: {e}"))?;
        if !media_path.is_file() {
            return Err("A fonte não é um arquivo nem uma URL do gateway local".into());
        }
        media_path.to_string_lossy().into_owned()
    };
    Ok(media_value)
}

/// URL de mídia do gateway local (`http://127.0.0.1:porta/m/token`).
pub fn is_gateway_media(source: &str) -> bool {
    #[cfg(windows)]
    {
        source.starts_with("http://127.0.0.1:") && validated_media_source(source).is_ok()
    }
    #[cfg(not(windows))]
    {
        let _ = source;
        false
    }
}

#[cfg(windows)]
pub(crate) unsafe fn load_api(library: &libloading::Library) -> Result<MpvApi, String> {
    Ok(MpvApi {
        create: load_symbol(library, b"mpv_create\0")?,
        set_option_string: load_symbol(library, b"mpv_set_option_string\0")?,
        initialize: load_symbol(library, b"mpv_initialize\0")?,
        command: load_symbol(library, b"mpv_command\0")?,
        get_property_string: load_symbol(library, b"mpv_get_property_string\0")?,
        set_property_string: load_symbol(library, b"mpv_set_property_string\0")?,
        free: load_symbol(library, b"mpv_free\0")?,
        terminate_destroy: load_symbol(library, b"mpv_terminate_destroy\0")?,
    })
}

#[cfg(windows)]
pub(crate) fn create_child(window: &tauri::WebviewWindow) -> Result<isize, String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_COLOR, ICoreWebView2Controller2};
    use windows_core::Interface;

    let result = std::sync::Arc::new(Mutex::new(Err("A criação da superfície do mpv não foi executada".to_string())));
    let callback_result = std::sync::Arc::clone(&result);
    window.with_webview(move |webview| unsafe {
        let created = (|| -> Result<isize, String> {
            let controller = webview.controller();
            let mut parent = HWND::default();
            controller.ParentWindow(&mut parent).map_err(|e| format!("Falha ao obter a janela pai do WebView2: {e}"))?;
            if parent.0.is_null() {
                return Err("O WebView2 retornou uma janela pai nula".into());
            }
            let mut rect = RECT::default();
            GetClientRect(parent, &mut rect).map_err(|e| format!("GetClientRect falhou: {e}"))?;
            let width = (rect.right - rect.left).max(1);
            let height = (rect.bottom - rect.top).max(1);
            let child = CreateWindowExW(
                Default::default(), w!("STATIC"), w!(""),
                WS_CHILD | WS_VISIBLE, 0, 0, width, height,
                Some(parent), None, None, None,
            ).map_err(|e| format!("CreateWindowExW falhou: {e}"))?;
            SetWindowPos(child, Some(HWND_BOTTOM), 0, 0, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW)
                .map_err(|e| format!("SetWindowPos falhou: {e}"))?;
            if let Ok(controller2) = controller.cast::<ICoreWebView2Controller2>() {
                let _ = controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 0, R: 0, G: 0, B: 0 });
            }
            Ok(child.0 as isize)
        })();
        if let Ok(mut slot) = callback_result.lock() {
            *slot = created;
        }
    }).map_err(|e| e.to_string())?;
    let outcome = result.lock().map_err(|e| e.to_string())?.clone();
    outcome
}

#[cfg(windows)]
pub(crate) fn restore_webview_background(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_COLOR, ICoreWebView2Controller2};
        use windows_core::Interface;
        if let Ok(controller2) = webview.controller().cast::<ICoreWebView2Controller2>() {
            let _ = controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: 15, G: 15, B: 18 });
        }
    });
}

/// Posição inicial no formato do mpv. `None` = do começo.
fn start_option(start: Option<f64>) -> Option<CString> {
    let seconds = start.filter(|value| value.is_finite() && *value > 0.0)?;
    CString::new(format!("{seconds:.3}")).ok()
}

#[tauri::command]
pub fn native_mpv_start(
    window: tauri::WebviewWindow,
    state: State<'_, NativeMpvState>,
    live: State<'_, crate::live_mpv::LiveMpvState>,
    source: String,
    start: Option<f64>,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state, live, source, start);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        let start = start_option(start);
        if source.trim().is_empty() || source.len() > 4096 || source.contains('\0') {
            return Err("A fonte de reprodução é inválida".into());
        }
        // YouTube: o endereço já foi validado em youtube_mpv::link; não passa por
        // validated_media_source. O áudio (separado) entra na opção audio-files.
        let (media_value, audio_url) = match source.strip_prefix("youtube:") {
            Some(id) => {
                let resolved = crate::youtube_mpv::take(id).ok_or("endereco expirou".to_string())?;
                (resolved.video, resolved.audio)
            }
            None => (validated_media_source(&source)?, None),
        };
        let media = CString::new(media_value.as_bytes())
            .map_err(|_| "A fonte contém caractere NUL".to_string())?;
        // Uma superfície nativa por vez: a live e o filme são janelas filhas do
        // mesmo WebView. Se as duas ficarem vivas, a de baixo (ou a órfã de um
        // reload) aparece no lugar da outra.
        crate::live_mpv::stop_active(&window, &live, &state);
        stop_instance(&state);
        let mut slot = state.instance.lock().map_err(|e| e.to_string())?;
        let child_hwnd = create_child(&window)?;
        let setup = (|| -> Result<MpvInstance, String> {
            let library_path = { use tauri::Manager; dll_path(window.app_handle())? };
            let library = unsafe { libloading::Library::new(&library_path).map_err(|e| format!("Não foi possível carregar {}: {e}", library_path.display()))? };
            let api = unsafe { load_api(&library)? };
            let handle = unsafe { (api.create)() };
            if handle.is_null() {
                return Err("mpv_create retornou um handle nulo".into());
            }
            let hwnd_text = CString::new(child_hwnd.to_string()).expect("HWND decimal não contém NUL");
            let forward = CString::new(format!("{}MiB", forward_buffer_mib(available_memory_mib()))).expect("número não contém NUL");
            let options: [(&str, &std::ffi::CStr); 14] = [
                ("wid", hwnd_text.as_c_str()),
                ("config", c"no"),
                ("terminal", c"no"),
                ("osc", c"no"),
                ("input-default-bindings", c"no"),
                ("keep-open", c"yes"),
                ("force-window", c"yes"),
                ("pause", c"yes"),
                ("volume-max", c"200"),
                // GPU decodifica: menos CPU e menos quadros na RAM.
                ("hwdec", c"auto-safe"),
                // O gateway é 127.0.0.1 (conta como rede). Medido com um 2160p HEVC parado:
                // 256 MiB são ~96 s num 4K comum e só 12 s num remaster de 176 Mbps. Usa de 128 MiB
                // a 512 MiB conforme a RAM livre (~3 min no teto). É o trecho "carregado" da barra.
                ("demuxer-max-bytes", forward.as_c_str()),
                ("demuxer-max-back-bytes", c"64MiB"),
                ("cache-secs", c"600"),
                // Sem escolha automática de legenda (o mpv ligava a "forçada"/"padrão" do
                // arquivo, em inglês). O app escolhe: pt-BR, ou nenhuma.
                ("sid", c"no"),
            ];
            for (name, value) in options {
                let name = CString::new(name).expect("nome de opção estático");
                let code = unsafe { (api.set_option_string)(handle, name.as_ptr(), value.as_ptr()) };
                if code < 0 {
                    unsafe { (api.terminate_destroy)(handle) };
                    return Err(mpv_error("mpv_set_option_string", code));
                }
            }
            if source.starts_with("youtube:") {
                // O YouTube recusa (403) quem pede o arquivo inteiro de uma vez. E sem o script do
                // mpv, que chamaria outro yt-dlp por conta própria quando um endereço falha.
                for (name, value) in [(c"curl-max-request-size", c"10MiB"), (c"ytdl", c"no")] {
                    let code = unsafe { (api.set_option_string)(handle, name.as_ptr(), value.as_ptr()) };
                    if code < 0 {
                        eprintln!("[telinha] opção do YouTube recusada pelo mpv: código {code}");
                    }
                }
            }
            // Áudio separado do YouTube: opção audio-files (lista separada por ';').
            if let Some(audio) = &audio_url {
                // link.rs já recusou NUL; vazio só abriria o vídeo sem som.
                let value = CString::new(crate::youtube_mpv::link::option_list_item(audio)).unwrap_or_default();
                let code = unsafe { (api.set_option_string)(handle, c"audio-files".as_ptr(), value.as_ptr()) };
                if code < 0 {
                    unsafe { (api.terminate_destroy)(handle) };
                    return Err(mpv_error("mpv_set_option_string", code));
                }
            }
            // Quem entra no meio abre direto no ponto da sala. Abrindo do começo, o mpv só atende o
            // seek depois de terminar a leitura do início, que num torrent pode demorar muito.
            if let Some(start) = &start {
                let code = unsafe { (api.set_option_string)(handle, c"start".as_ptr(), start.as_ptr()) };
                if code < 0 {
                    unsafe { (api.terminate_destroy)(handle) };
                    return Err(mpv_error("opção start", code));
                }
            }
            // Imagem do filme (quadros originais, sem interpolação). Recusa só avisa.
            film::apply_options(|name, value| {
                let (Ok(name), Ok(value)) = (CString::new(name), CString::new(value)) else { return -1 };
                unsafe { (api.set_option_string)(handle, name.as_ptr(), value.as_ptr()) }
            });
            // Diagnóstico só no build de dev: log do mpv (demux, rede, decoder) em
            // `%TEMP%\telinha-mpv-debug.log`. O app usa `terminal=no`, então sem isto
            // não há como ver em que passo a abertura parou. No YouTube o log é
            // desligado: registraria os endereços (têm o IP da pessoa).
            if cfg!(debug_assertions) && !source.starts_with("youtube:") {
                let log_path = std::env::temp_dir().join("telinha-mpv-debug.log");
                if let Ok(log_path) = CString::new(log_path.to_string_lossy().as_bytes()) {
                    for (name, value) in [(c"log-file", log_path.as_c_str()), (c"msg-level", c"all=v")] {
                        unsafe { (api.set_option_string)(handle, name.as_ptr(), value.as_ptr()) };
                    }
                }
            }
            let initialized = unsafe { (api.initialize)(handle) };
            if initialized < 0 {
                unsafe { (api.terminate_destroy)(handle) };
                return Err(mpv_error("mpv_initialize", initialized));
            }
            let command = [CString::new("loadfile").unwrap(), media, CString::new("replace").unwrap()];
            let argv = [command[0].as_ptr(), command[1].as_ptr(), command[2].as_ptr(), std::ptr::null()];
            let loaded = unsafe { (api.command)(handle, argv.as_ptr()) };
            if loaded < 0 {
                unsafe { (api.terminate_destroy)(handle) };
                return Err(mpv_error("loadfile", loaded));
            }
            Ok(MpvInstance { _library: library, api, handle, child_hwnd, quality: Mutex::new(film::QualityGuard::new()) })
        })();
        match setup {
            Ok(instance) => { *slot = Some(instance); Ok(()) }
            Err(error) => {
                unsafe { let _ = DestroyWindow(HWND(child_hwnd as *mut _)); }
                restore_webview_background(&window);
                Err(error)
            }
        }
    }
}


#[derive(serde::Serialize)]
pub struct NativeMpvStatus {
    pub paused: bool,
    pub time_pos: Option<f64>,
    pub duration: Option<f64>,
    pub eof_reached: bool,
    pub buffering: bool,
    /// Até onde (s do filme) o mpv já tem dados prontos à frente. `None` quando o mpv não diz.
    pub cache_end: Option<f64>,
    /// Nenhum arquivo aberto: a abertura falhou.
    pub idle: bool,
}

#[cfg(windows)]
fn read_property(instance: &MpvInstance, name: &str) -> Result<Option<String>, String> {
    let name = CString::new(name).map_err(|e| e.to_string())?;
    let raw = unsafe { (instance.api.get_property_string)(instance.handle, name.as_ptr()) };
    if raw.is_null() {
        return Ok(None);
    }
    let value = unsafe { CStr::from_ptr(raw) }.to_string_lossy().into_owned();
    unsafe { (instance.api.free)(raw.cast()) };
    Ok(Some(value))
}

#[tauri::command]
pub async fn native_mpv_get_status(state: State<'_, NativeMpvState>) -> Result<NativeMpvStatus, String> {
    #[cfg(not(windows))]
    {
        let _ = state;
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        let paused = read_property(instance, "pause")?.as_deref() == Some("yes");
        let time_pos = read_property(instance, "time-pos")?.and_then(|v| v.parse().ok());
        let duration = read_property(instance, "duration")?.and_then(|v| v.parse().ok());
        let eof_reached = read_property(instance, "eof-reached")?.as_deref() == Some("yes");
        // No meio de um seek o mpv já informa o tempo do alvo e `paused-for-cache=no`: sem ler
        // `seeking`, o app achava que tinha chegado e saltava de novo, sem fim.
        let buffering = read_property(instance, "paused-for-cache")?.as_deref() == Some("yes")
            || read_property(instance, "seeking")?.as_deref() == Some("yes");
        let idle = read_property(instance, "idle-active")?.as_deref() == Some("yes");
        let cache_end = read_property(instance, "demuxer-cache-time")?.and_then(|v| v.parse().ok());
        // Qualidade é melhor esforço: nunca faz o status falhar.
        let playing = !paused && !buffering && !eof_reached && !idle;
        film::tick_quality(instance, playing, time_pos);
        Ok(NativeMpvStatus { paused, time_pos, duration, eof_reached, buffering, cache_end, idle })
        })
        .await
    }
}

#[tauri::command]
pub async fn native_mpv_set_pause(state: State<'_, NativeMpvState>, paused: bool) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, paused);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        let name = CString::new("pause").unwrap();
        let value = CString::new(if paused { "yes" } else { "no" }).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("set pause", code)); }
        Ok(())
        })
        .await
    }
}

#[tauri::command]
pub async fn native_mpv_seek(state: State<'_, NativeMpvState>, seconds: f64) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, seconds);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        if !seconds.is_finite() || seconds < 0.0 {
            return Err("A posição de seek precisa ser um número finito não negativo".into());
        }
        with_instance(&state, move |instance| {
        let command = CString::new("seek").unwrap();
        let position = CString::new(seconds.to_string()).map_err(|e| e.to_string())?;
        let mode = CString::new("absolute+exact").unwrap();
        let argv = [command.as_ptr(), position.as_ptr(), mode.as_ptr(), std::ptr::null()];
        let code = unsafe { (instance.api.command)(instance.handle, argv.as_ptr()) };
        if code < 0 { return Err(mpv_error("seek", code)); }
        Ok(())
        })
        .await
    }
}


#[tauri::command]
pub async fn native_mpv_cycle_track(state: State<'_, NativeMpvState>, track: String) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, track);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        if track != "aid" && track != "sid" {
            return Err("Tipo de faixa inválido".into());
        }
        with_instance(&state, move |instance| {
        let command = CString::new("cycle").unwrap();
        let property = CString::new(track).map_err(|e| e.to_string())?;
        let argv = [command.as_ptr(), property.as_ptr(), std::ptr::null()];
        let code = unsafe { (instance.api.command)(instance.handle, argv.as_ptr()) };
        if code < 0 { return Err(mpv_error("cycle track", code)); }
        Ok(())
        })
        .await
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeMpvTrack {
    pub id: i64,
    pub kind: String,
    pub lang: Option<String>,
    pub title: Option<String>,
    pub codec: Option<String>,
    pub channels: Option<i64>,
    pub selected: bool,
    /// O arquivo marca a faixa como do idioma original.
    pub original: bool,
    /// Só placas e trechos em outra língua, não o filme todo.
    pub forced: bool,
    pub external: bool,
    pub external_filename: Option<String>,
}

/// Faixas de áudio e legenda que o mpv achou no arquivo (e as legendas externas adicionadas).
#[tauri::command]
pub async fn native_mpv_tracks(state: State<'_, NativeMpvState>) -> Result<Vec<NativeMpvTrack>, String> {
    #[cfg(not(windows))]
    {
        let _ = state;
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        let count = read_property(instance, "track-list/count")?
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(0)
            .min(256);
        let mut tracks = Vec::new();
        for index in 0..count {
            let field = |name: &str| read_property(instance, &format!("track-list/{index}/{name}"));
            let kind = field("type")?.unwrap_or_default();
            if kind != "audio" && kind != "sub" {
                continue;
            }
            let Some(id) = field("id")?.and_then(|v| v.parse::<i64>().ok()) else { continue };
            let text = |value: Option<String>| value.filter(|v| !v.trim().is_empty());
            let external = field("external")?.as_deref() == Some("yes");
            // Som separado do YouTube: o nome é o endereço, que tem o IP da pessoa.
            let hidden = external && kind == "audio";
            tracks.push(NativeMpvTrack {
                id,
                kind,
                lang: text(field("lang")?),
                title: if hidden { None } else { text(field("title")?) },
                codec: text(field("codec")?),
                channels: field("demux-channel-count")?.and_then(|v| v.parse().ok()),
                selected: field("selected")?.as_deref() == Some("yes"),
                original: field("original")?.as_deref() == Some("yes"),
                forced: field("forced")?.as_deref() == Some("yes"),
                external,
                external_filename: if hidden { None } else { text(field("external-filename")?) },
            });
        }
        Ok(tracks)
        })
        .await
    }
}

/// Escolhe a faixa de áudio (`aid`) ou legenda (`sid`); `id` vazio desliga a legenda.
#[tauri::command]
pub async fn native_mpv_select_track(state: State<'_, NativeMpvState>, track: String, id: Option<i64>) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, track, id);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        if track != "aid" && track != "sid" {
            return Err("Tipo de faixa inválido".into());
        }
        with_instance(&state, move |instance| {
        let name = CString::new(track).map_err(|e| e.to_string())?;
        let value = CString::new(id.map(|v| v.to_string()).unwrap_or_else(|| "no".into())).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("select track", code)); }
        Ok(())
        })
        .await
    }
}

/// Adiciona uma legenda externa (dos addons) e já a seleciona.
#[tauri::command]
pub async fn native_mpv_add_subtitle(state: State<'_, NativeMpvState>, url: String, title: String, lang: String) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, url, title, lang);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        let scheme_ok = url.starts_with("https://") || url.starts_with("http://");
        if !scheme_ok || url.len() > 4096 || url.contains('\0') || title.len() > 256 || lang.len() > 32 {
            return Err("Legenda externa inválida".into());
        }
        with_instance(&state, move |instance| {
        let parts = [
            CString::new("sub-add").unwrap(),
            CString::new(url).map_err(|e| e.to_string())?,
            CString::new("select").unwrap(),
            CString::new(title.replace('\0', "")).unwrap(),
            CString::new(lang.replace('\0', "")).unwrap(),
        ];
        let argv = [parts[0].as_ptr(), parts[1].as_ptr(), parts[2].as_ptr(), parts[3].as_ptr(), parts[4].as_ptr(), std::ptr::null()];
        let code = unsafe { (instance.api.command)(instance.handle, argv.as_ptr()) };
        if code < 0 { return Err(mpv_error("sub-add", code)); }
        Ok(())
        })
        .await
    }
}

/// Põe (ou atualiza) a legenda traduzida pelo app, em SRT, e a seleciona. Devolve o caminho
/// do arquivo, que é como a faixa aparece na lista do mpv.
#[tauri::command]
pub async fn native_mpv_set_generated_subtitle(app: tauri::AppHandle, state: State<'_, NativeMpvState>, text: String, title: String, lang: String, from_site: Option<bool>) -> Result<String, String> {
    #[cfg(not(windows))]
    {
        let _ = (app, state, text, title, lang, from_site);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        if title.len() > 256 || lang.len() > 32 {
            return Err("Legenda inválida".into());
        }
        with_instance(&state, move |instance| {
            let path = crate::subtitle_translator::write_generated(&app, &text, from_site == Some(true))?.to_string_lossy().into_owned();
            let count = read_property(instance, "track-list/count")?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
            let mut loaded = None;
            for index in 0..count {
                if read_property(instance, &format!("track-list/{index}/external-filename"))?.as_deref() == Some(path.as_str()) {
                    loaded = read_property(instance, &format!("track-list/{index}/id"))?;
                }
            }
            // `sub-reload` relê o arquivo inteiro e deixa a faixa selecionada.
            let command: Vec<String> = match loaded {
                Some(id) => vec!["sub-reload".into(), id],
                None => vec!["sub-add".into(), path.clone(), "select".into(), title.replace('\0', ""), lang.replace('\0', "")],
            };
            let parts = command.into_iter().map(|part| CString::new(part).map_err(|e| e.to_string())).collect::<Result<Vec<_>, _>>()?;
            let argv: Vec<_> = parts.iter().map(|part| part.as_ptr()).chain([std::ptr::null()]).collect();
            let code = unsafe { (instance.api.command)(instance.handle, argv.as_ptr()) };
            if code < 0 { return Err(mpv_error("legenda traduzida", code)); }
            Ok(path)
        })
        .await
    }
}

/// Buffer do filme à frente: um oitavo da RAM livre, entre 128 MiB e 512 MiB.
/// 256 MiB são ~96 s de um 4K comum; 512 MiB, ~3 min. `cache-secs` segue como teto de tempo.
fn forward_buffer_mib(available_mib: u64) -> u64 {
    (available_mib / 8).clamp(128, 512)
}

#[cfg(windows)]
fn available_memory_mib() -> u64 {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut memory = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    match unsafe { GlobalMemoryStatusEx(&mut memory) } {
        Ok(()) => memory.ullAvailPhys / (1024 * 1024),
        Err(_) => 0,
    }
}

/// Enquadramento igual ao do player do navegador: Ajustar (`contain`),
/// Preencher (`cover`) e Esticar (`fill`), em propriedades do mpv.
pub(crate) fn fit_properties(fit: &str) -> Option<[(&'static str, &'static str); 2]> {
    match fit {
        "contain" => Some([("keepaspect", "yes"), ("panscan", "0")]),
        "cover" => Some([("keepaspect", "yes"), ("panscan", "1")]),
        "fill" => Some([("keepaspect", "no"), ("panscan", "0")]),
        _ => None,
    }
}

#[tauri::command]
pub async fn native_mpv_set_fit(state: State<'_, NativeMpvState>, fit: String) -> Result<(), String> {
    let properties = fit_properties(&fit).ok_or_else(|| "Enquadramento inválido".to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (state, properties);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        for (name, value) in properties {
            let name = CString::new(name).unwrap();
            let value = CString::new(value).unwrap();
            let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
            if code < 0 { return Err(mpv_error("set fit", code)); }
        }
        Ok(())
        })
        .await
    }
}

/// Atraso da legenda em segundos (positivo = aparece depois), limitado a ±60 s.
fn sub_delay_value(seconds: f64) -> Result<String, String> {
    if !seconds.is_finite() || !(-60.0..=60.0).contains(&seconds) {
        return Err("O ajuste da legenda precisa estar entre -60 s e 60 s".into());
    }
    Ok(seconds.to_string())
}

#[tauri::command]
pub async fn native_mpv_set_sub_delay(state: State<'_, NativeMpvState>, seconds: f64) -> Result<(), String> {
    let value = sub_delay_value(seconds)?;
    #[cfg(not(windows))]
    {
        let _ = (state, value);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        let name = CString::new("sub-delay").unwrap();
        let value = CString::new(value).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("set sub-delay", code)); }
        Ok(())
        })
        .await
    }
}

/// Margem lateral da legenda (`sub-margin-x`), nas unidades do mpv: pixels de uma tela de 720
/// linhas, de 0 a 300. Com um painel aberto ao lado, o texto quebra antes de entrar embaixo dele.
fn sub_margin_value(margin: f64) -> Result<String, String> {
    if !margin.is_finite() {
        return Err("Margem da legenda inválida".into());
    }
    Ok((margin.round().clamp(0.0, 300.0) as i64).to_string())
}

/// Esconde a legenda sem trocar de faixa: enquanto os tempos dela não estão certos.
#[tauri::command]
pub async fn native_mpv_set_sub_visible(state: State<'_, NativeMpvState>, visible: bool) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, visible);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        let name = CString::new("sub-visibility").unwrap();
        let value = CString::new(if visible { "yes" } else { "no" }).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("set sub-visibility", code)); }
        Ok(())
        }).await
    }
}

#[tauri::command]
pub async fn native_mpv_set_sub_margin(state: State<'_, NativeMpvState>, margin: f64) -> Result<(), String> {
    let value = sub_margin_value(margin)?;
    #[cfg(not(windows))]
    {
        let _ = (state, value);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        let name = CString::new("sub-margin-x").unwrap();
        let value = CString::new(value).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("set sub-margin-x", code)); }
        Ok(())
        })
        .await
    }
}

/// `sub-pos` para subir a legenda `percent` da altura do vídeo (0 a 40); 100 é o lugar normal.
fn sub_raise_value(percent: f64) -> Result<String, String> {
    if !percent.is_finite() {
        return Err("Altura da legenda inválida".into());
    }
    Ok((100.0 - percent.clamp(0.0, 40.0)).to_string())
}

/// Sobe a legenda enquanto os controles estão na tela.
#[tauri::command]
pub async fn native_mpv_set_sub_raise(state: State<'_, NativeMpvState>, percent: f64) -> Result<(), String> {
    let value = sub_raise_value(percent)?;
    #[cfg(not(windows))]
    {
        let _ = (state, value);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        let name = CString::new("sub-pos").unwrap();
        let value = CString::new(value).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("set sub-pos", code)); }
        Ok(())
        })
        .await
    }
}

/// Propriedades do mpv para cor, fundo e tamanho da legenda. Cores em `#AARRGGBB`; sem fundo,
/// fica o contorno de sempre.
fn sub_style_properties(color: &str, background: Option<&str>, scale: f64) -> Result<Vec<(&'static str, String)>, String> {
    let valid = |value: &str| value.len() == 9 && value.starts_with('#') && value[1..].bytes().all(|b| b.is_ascii_hexdigit());
    if !valid(color) || background.is_some_and(|value| !valid(value)) {
        return Err("Cor da legenda inválida".into());
    }
    if !scale.is_finite() || !(0.5..=2.0).contains(&scale) {
        return Err("O tamanho da legenda precisa estar entre 0,5 e 2".into());
    }
    let plain = background.is_none() && color.eq_ignore_ascii_case("#ffffffff");
    Ok(vec![
        ("sub-color", color.to_string()),
        ("sub-border-style", if background.is_some() { "background-box" } else { "outline-and-shadow" }.into()),
        ("sub-back-color", background.unwrap_or("#00000000").to_string()),
        // Com `background-box`, é a folga entre o texto e a borda do fundo.
        ("sub-shadow-offset", if background.is_some() { "4" } else { "0" }.into()),
        ("sub-scale", scale.to_string()),
        // Legenda ASS traz as próprias cores: só troca se a pessoa escolheu outras.
        ("sub-ass-override", if plain { "scale" } else { "force" }.into()),
    ])
}

#[tauri::command]
pub async fn native_mpv_set_sub_style(state: State<'_, NativeMpvState>, color: String, background: Option<String>, scale: f64) -> Result<(), String> {
    let properties = sub_style_properties(&color, background.as_deref(), scale)?;
    #[cfg(not(windows))]
    {
        let _ = (state, properties);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        for (name, value) in properties {
            let property = CString::new(name).unwrap();
            let value = CString::new(value).map_err(|e| e.to_string())?;
            let code = unsafe { (instance.api.set_property_string)(instance.handle, property.as_ptr(), value.as_ptr()) };
            if code < 0 { return Err(mpv_error(name, code)); }
        }
        Ok(())
        })
        .await
    }
}

/// Escala dos horários da legenda (`sub-speed`: vídeo = speed · legenda + delay), 0,5–2.
fn sub_speed_value(speed: f64) -> Result<String, String> {
    if !speed.is_finite() || !(0.5..=2.0).contains(&speed) {
        return Err("A velocidade da legenda precisa estar entre 0,5 e 2".into());
    }
    Ok(speed.to_string())
}

#[tauri::command]
pub async fn native_mpv_set_sub_speed(state: State<'_, NativeMpvState>, speed: f64) -> Result<(), String> {
    let value = sub_speed_value(speed)?;
    #[cfg(not(windows))]
    {
        let _ = (state, value);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        with_instance(&state, move |instance| {
        let name = CString::new("sub-speed").unwrap();
        let value = CString::new(value).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("set sub-speed", code)); }
        Ok(())
        })
        .await
    }
}

const LEVEL_TAP_LABEL: &str = "telinha-level";
const RMS_KEY: &str = "lavfi.astats.Overall.RMS_level";
/// Canal central (diálogo) em 5.0/5.1/6.1/7.1: o 3º canal. Música e efeitos ficam nos outros.
const CENTER_RMS_KEY: &str = "lavfi.astats.3.RMS_level";

/// Medidor da sincronia de legenda. O áudio passa intacto (`[o]`); uma cópia vai para a faixa
/// de voz, mede o nível por canal a cada 100 ms e grava cada bloco com o tempo do filme
/// (`pts_time`) no arquivo. Ler `af-metadata` em intervalos dava só o último bloco processado,
/// adiantado e em rajadas, e borrava o tempo de cada nível. `direct=1`: sem ele o FFmpeg segura
/// a escrita num buffer que leva minutos para encher, e o app concluía que o vídeo não tinha áudio.
fn level_tap_filter(path: &Path) -> String {
    // Escape do filtergraph: `\` vira `/`, `:` vira `\:`, e o valor vai entre aspas simples.
    let file = path.to_string_lossy().replace('\\', "/").replace(':', "\\:").replace('\'', "");
    format!(
        "@{LEVEL_TAP_LABEL}:lavfi=[asplit=2[o][m];[m]highpass=f=200,lowpass=f=3500,asetnsamples=n=4800:p=0,astats=metadata=1:reset=1:measure_perchannel=RMS_level:measure_overall=RMS_level,ametadata=mode=print:file='{file}':direct=1,anullsink]"
    )
}

/// Qual nível a sincronia usa: o canal central com 5 canais ou mais; senão o total.
fn level_key(channel_count: Option<u32>) -> &'static str {
    if channel_count.is_some_and(|count| count >= 5) { CENTER_RMS_KEY } else { RMS_KEY }
}

/// Arquivo do medidor e até onde já foi lido.
#[derive(Default)]
struct LevelTapFile {
    path: Option<PathBuf>,
    offset: u64,
    /// Linhas do fim do arquivo que ainda não fecharam um bloco.
    pending: String,
}

static LEVEL_TAP: std::sync::Mutex<LevelTapFile> = std::sync::Mutex::new(LevelTapFile { path: None, offset: 0, pending: String::new() });

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct NativeMpvLevelSample {
    /// Tempo do filme do bloco (s).
    pub t: f64,
    /// Nível (dB); `None` = silêncio digital / não medido.
    pub db: Option<f64>,
}

/// Blocos novos do arquivo do medidor desde a última leitura.
fn read_level_tail(tap: &mut LevelTapFile, key: &str) -> Result<Vec<NativeMpvLevelSample>, String> {
    use std::io::{Read, Seek, SeekFrom};
    let Some(path) = tap.path.clone() else { return Ok(Vec::new()) };
    let Ok(mut file) = std::fs::File::open(&path) else { return Ok(Vec::new()) };
    let len = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    // Seek/troca de faixa recriam o filtro e o arquivo: recomeça do início.
    if len < tap.offset {
        tap.offset = 0;
        tap.pending.clear();
    }
    file.seek(SeekFrom::Start(tap.offset)).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(4 * 1024 * 1024).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    tap.offset += bytes.len() as u64;
    let text = format!("{}{}", tap.pending, String::from_utf8_lossy(&bytes));
    let (samples, rest) = parse_level_blocks(&text, key);
    tap.pending = rest;
    Ok(samples)
}

/// Lê blocos `frame:N pts:P pts_time:T` + `chave=valor`. Devolve os blocos completos e o resto
/// (o último bloco só fecha quando o próximo começa).
fn parse_level_blocks(text: &str, key: &str) -> (Vec<NativeMpvLevelSample>, String) {
    let complete_end = text.rfind("frame:").unwrap_or(0);
    let (done, rest) = text.split_at(complete_end);
    let mut samples = Vec::new();
    let mut current: Option<NativeMpvLevelSample> = None;
    for line in done.lines() {
        let line = line.trim();
        if line.starts_with("frame:") {
            if let Some(sample) = current.take() { samples.push(sample); }
            current = line.split_whitespace()
                .find_map(|part| part.strip_prefix("pts_time:"))
                .and_then(|value| value.parse::<f64>().ok())
                .filter(|t| t.is_finite())
                .map(|t| NativeMpvLevelSample { t, db: None });
        } else if let (Some(sample), Some(value)) = (current.as_mut(), line.strip_prefix(key).and_then(|rest| rest.strip_prefix('='))) {
            sample.db = value.trim().parse::<f64>().ok().filter(|v| v.is_finite());
        }
    }
    if let Some(sample) = current.take() { samples.push(sample); }
    (samples, rest.to_string())
}

/// Liga ou desliga o medidor de nível usado pela sincronia automática da legenda.
#[tauri::command]
pub async fn native_mpv_level_tap(state: State<'_, NativeMpvState>, enabled: bool) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, enabled);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        let path = std::env::temp_dir().join(format!("telinha-level-{}.txt", std::process::id()));
        {
            let mut tap = LEVEL_TAP.lock().map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&path);
            *tap = LevelTapFile { path: enabled.then(|| path.clone()), offset: 0, pending: String::new() };
        }
        let filter_text = if enabled { level_tap_filter(&path) } else { format!("@{LEVEL_TAP_LABEL}") };
        with_instance(&state, move |instance| {
        let command = CString::new("af").unwrap();
        let action = CString::new(if enabled { "pre" } else { "remove" }).unwrap();
        let filter = CString::new(filter_text).map_err(|e| e.to_string())?;
        let argv = [command.as_ptr(), action.as_ptr(), filter.as_ptr(), std::ptr::null()];
        let code = unsafe { (instance.api.command)(instance.handle, argv.as_ptr()) };
        // Remover um filtro que já saiu não é erro para quem chama.
        if code < 0 && enabled { return Err(mpv_error("af pre", code)); }
        Ok(())
        })
        .await
    }
}

/// Blocos medidos desde a última leitura, cada um com o seu tempo do filme.
#[tauri::command]
pub async fn native_mpv_audio_levels(state: State<'_, NativeMpvState>) -> Result<Vec<NativeMpvLevelSample>, String> {
    #[cfg(not(windows))]
    {
        let _ = state;
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        let channels = with_instance(&state, |instance| {
            Ok(read_property(instance, "audio-params/channel-count").ok().flatten().and_then(|v| v.parse::<u32>().ok()))
        })
        .await?;
        let key = level_key(channels);
        tauri::async_runtime::spawn_blocking(move || {
            let mut tap = LEVEL_TAP.lock().map_err(|e| e.to_string())?;
            read_level_tail(&mut tap, key)
        })
        .await
        .map_err(|e| format!("leitura do medidor interrompida: {e}"))?
    }
}

/// Leitura adiantada do áudio para a sincronia de legenda: um 2º mpv invisível, só áudio, sem
/// saída de som e sem esperar o relógio (decodifica o mais rápido possível), lê o mesmo vídeo
/// a partir de `from` e grava os níveis com o mesmo medidor. Ouvir em tempo real levava
/// minutos (filmes que abrem sem falas); assim o 1º ajuste sai em segundos.
struct ScanJob {
    file: LevelTapFile,
    cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    done: std::sync::Arc<std::sync::atomic::AtomicBool>,
    channels: std::sync::Arc<std::sync::atomic::AtomicU32>,
}

/// Uma leitura por trecho, todas ao mesmo tempo.
static SCAN: std::sync::Mutex<Vec<ScanJob>> = std::sync::Mutex::new(Vec::new());
const MAX_SCAN_WINDOWS: usize = 6;
static SCAN_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Até onde a leitura vai: `max_seconds` de filme, sem passar de `max_bytes` do arquivo
/// (num torrent, ler adiante puxa pedaços; num remux 4K, 10 min seriam vários GB).
fn scan_limit_seconds(from: f64, max_seconds: f64, max_bytes: f64, file_size: Option<f64>, duration: Option<f64>) -> f64 {
    let by_bytes = match (file_size, duration) {
        (Some(size), Some(duration)) if size > 0.0 && duration > 0.0 => max_bytes / (size / duration),
        _ => max_seconds,
    };
    from + max_seconds.min(by_bytes).max(30.0)
}

#[cfg(windows)]
fn run_scan(library_path: PathBuf, media: String, from: f64, max_seconds: f64, max_bytes: f64, path: PathBuf, job_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>, channels: std::sync::Arc<std::sync::atomic::AtomicU32>) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let library = unsafe { libloading::Library::new(&library_path).map_err(|e| format!("carregar libmpv: {e}"))? };
    let api = unsafe { load_api(&library)? };
    let handle = unsafe { (api.create)() };
    if handle.is_null() {
        return Err("mpv_create retornou nulo".into());
    }
    let instance = MpvInstance { _library: library, api, handle, child_hwnd: 0, quality: Mutex::new(film::QualityGuard::new()) };
    let start = format!("{from:.3}");
    let filter = level_tap_filter(&path);
    let options: [(&str, &str); 12] = [
        ("vo", "null"), ("vid", "no"), ("sid", "no"), ("ao", "null"), ("ao-null-untimed", "yes"),
        ("untimed", "yes"), ("audio-display", "no"), ("terminal", "no"), ("input-default-bindings", "no"),
        ("demuxer-max-bytes", "32MiB"), ("start", start.as_str()), ("af", filter.as_str()),
    ];
    let result = (|| -> Result<(), String> {
        for (name, value) in options {
            let name = CString::new(name).unwrap();
            let value = CString::new(value).map_err(|e| e.to_string())?;
            let code = unsafe { (instance.api.set_option_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
            if code < 0 { return Err(mpv_error("scan option", code)); }
        }
        let code = unsafe { (instance.api.initialize)(instance.handle) };
        if code < 0 { return Err(mpv_error("scan initialize", code)); }
        let media = CString::new(media).map_err(|e| e.to_string())?;
        let command = [CString::new("loadfile").unwrap(), media];
        let argv = [command[0].as_ptr(), command[1].as_ptr(), std::ptr::null()];
        let code = unsafe { (instance.api.command)(instance.handle, argv.as_ptr()) };
        if code < 0 { return Err(mpv_error("scan loadfile", code)); }
        let began = std::time::Instant::now();
        let mut limit: Option<f64> = None;
        let mut started = false;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(150));
            if job_cancel.load(Ordering::Relaxed) || began.elapsed() > std::time::Duration::from_secs(300) { break; }
            let number = |name: &str| read_property(&instance, name).ok().flatten().and_then(|v| v.parse::<f64>().ok());
            let position = number("time-pos");
            if position.is_some() { started = true; }
            if let Some(count) = number("audio-params/channel-count") { channels.store(count as u32, Ordering::Relaxed); }
            if limit.is_none() {
                if let (Some(size), Some(duration)) = (number("file-size"), number("duration")) {
                    limit = Some(scan_limit_seconds(from, max_seconds, max_bytes, Some(size), Some(duration)));
                }
            }
            let idle = read_property(&instance, "idle-active").ok().flatten().as_deref() == Some("yes");
            if started && idle { break; }
            if let (Some(position), Some(limit)) = (position, limit) {
                if position >= limit { break; }
            }
        }
        Ok(())
    })();
    unsafe { (instance.api.terminate_destroy)(instance.handle) };
    drop(instance);
    result
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct NativeMpvScanPoll {
    pub samples: Vec<NativeMpvLevelSample>,
    pub done: bool,
}

/// Começa a leitura adiantada (cancela a anterior). `from`: começo de cada trecho, em segundos.
#[tauri::command]
pub async fn native_mpv_scan_start(app: tauri::AppHandle, source: String, from: Vec<f64>, max_seconds: f64, max_megabytes: f64) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (app, source, from, max_seconds, max_megabytes);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
        use std::sync::Arc;
        let media = validated_media_source(&source)?;
        let library_path = dll_path(&app)?;
        if from.is_empty() || from.len() > MAX_SCAN_WINDOWS {
            return Err("quantidade de trechos inválida".into());
        }
        let max_seconds = if max_seconds.is_finite() { max_seconds.clamp(30.0, 1800.0) } else { 600.0 };
        let max_bytes = if max_megabytes.is_finite() { max_megabytes.clamp(16.0, 16384.0) * 1024.0 * 1024.0 } else { 512.0 * 1024.0 * 1024.0 };
        let mut jobs = Vec::new();
        for from in from {
            let from = if from.is_finite() { from.max(0.0) } else { 0.0 };
            let seq = SCAN_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("telinha-scan-{}-{seq}.txt", std::process::id()));
            let job = ScanJob {
                file: LevelTapFile { path: Some(path.clone()), offset: 0, pending: String::new() },
                cancel: Arc::new(AtomicBool::new(false)),
                done: Arc::new(AtomicBool::new(false)),
                channels: Arc::new(AtomicU32::new(0)),
            };
            let (cancel, done, channels) = (Arc::clone(&job.cancel), Arc::clone(&job.done), Arc::clone(&job.channels));
            jobs.push((job, from, path, cancel, done, channels));
        }
        let mut slot = SCAN.lock().map_err(|e| e.to_string())?;
        cancel_scans(&mut slot);
        for (job, from, path, cancel, done, channels) in jobs {
            let (library_path, media) = (library_path.clone(), media.clone());
            std::thread::Builder::new()
                .name("mpv-subtitle-scan".into())
                .spawn(move || {
                    if let Err(err) = run_scan(library_path, media, from, max_seconds, max_bytes, path.clone(), Arc::clone(&cancel), channels) {
                        eprintln!("[telinha] leitura adiantada do áudio: {err}");
                    }
                    // Cancelada, ninguém mais lê o arquivo; terminada, quem apaga é a última leitura.
                    if cancel.load(Ordering::Relaxed) {
                        let _ = std::fs::remove_file(path);
                    }
                    done.store(true, Ordering::Relaxed);
                })
                .map_err(|e| format!("thread da leitura adiantada: {e}"))?;
            slot.push(job);
        }
        Ok(())
    }
}

fn cancel_scans(jobs: &mut Vec<ScanJob>) {
    for job in jobs.drain(..) {
        job.cancel.store(true, std::sync::atomic::Ordering::Relaxed);
        // Já terminada: a thread não está mais lá para apagar.
        if job.done.load(std::sync::atomic::Ordering::Relaxed) {
            if let Some(path) = job.file.path { let _ = std::fs::remove_file(path); }
        }
    }
}

/// Níveis lidos desde a última consulta e se a leitura terminou.
#[tauri::command]
pub async fn native_mpv_scan_poll() -> Result<NativeMpvScanPoll, String> {
    tauri::async_runtime::spawn_blocking(|| {
        use std::sync::atomic::Ordering;
        let mut jobs = SCAN.lock().map_err(|e| e.to_string())?;
        let mut samples = Vec::new();
        let mut open = Vec::new();
        for mut job in jobs.drain(..) {
            // Lido o "terminou" antes do arquivo: o que foi escrito até ali entra nesta leitura.
            let done = job.done.load(Ordering::Relaxed);
            let channels = job.channels.load(Ordering::Relaxed);
            samples.extend(read_level_tail(&mut job.file, level_key((channels > 0).then_some(channels))).unwrap_or_default());
            if !done {
                open.push(job);
            } else if let Some(path) = job.file.path.take() {
                let _ = std::fs::remove_file(path);
            }
        }
        *jobs = open;
        Ok(NativeMpvScanPoll { samples, done: jobs.is_empty() })
    })
    .await
    .map_err(|e| format!("leitura adiantada interrompida: {e}"))?
}

/// Para a leitura adiantada.
#[tauri::command]
pub async fn native_mpv_scan_stop() -> Result<(), String> {
    cancel_scans(&mut *SCAN.lock().map_err(|e| e.to_string())?);
    Ok(())
}

#[tauri::command]
pub async fn native_mpv_set_speed(state: State<'_, NativeMpvState>, speed: f64) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, speed);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        if !speed.is_finite() || !(0.25..=2.0).contains(&speed) {
            return Err("A velocidade precisa estar entre 0,25x e 2x".into());
        }
        with_instance(&state, move |instance| {
        let name = CString::new("speed").unwrap();
        let value = CString::new(speed.to_string()).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("set speed", code)); }
        Ok(())
        })
        .await
    }
}

#[tauri::command]
pub async fn native_mpv_set_volume(state: State<'_, NativeMpvState>, volume: f64) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, volume);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        if !volume.is_finite() || !(0.0..=200.0).contains(&volume) {
            return Err("O volume precisa estar entre 0 e 200".into());
        }
        with_instance(&state, move |instance| {
        let name = CString::new("volume").unwrap();
        let value = CString::new(volume.to_string()).unwrap();
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 { return Err(mpv_error("set volume", code)); }
        Ok(())
        })
        .await
    }
}


#[tauri::command]
pub fn native_mpv_resize(
    window: tauri::WebviewWindow,
    state: State<'_, NativeMpvState>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state, x, y, width, height);
        return Ok(());
    }
    #[cfg(windows)]
    {
        if ![x, y, width, height].iter().all(|value| value.is_finite())
            || width <= 0.0 || height <= 0.0
        {
            return Err("Os limites da superfície libmpv são inválidos".into());
        }
        let raw = state.instance.lock().map_err(|e| e.to_string())?
            .as_ref().map(|instance| instance.child_hwnd);
        let Some(raw) = raw else { return Ok(()); };
        let left = x.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32;
        let top = y.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32;
        let width = width.round().clamp(1.0, i32::MAX as f64) as i32;
        let height = height.round().clamp(1.0, i32::MAX as f64) as i32;
        let result = std::sync::Arc::new(Mutex::new(Ok(())));
        let callback_result = std::sync::Arc::clone(&result);
        window.with_webview(move |webview| unsafe {
            let updated = (|| -> Result<(), String> {
                let mut parent = HWND::default();
                webview.controller().ParentWindow(&mut parent)
                    .map_err(|e| format!("Falha ao obter a janela pai do WebView2: {e}"))?;
                SetWindowPos(
                    HWND(raw as *mut _),
                    Some(HWND_BOTTOM),
                    left,
                    top,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                ).map_err(|e| format!("Não foi possível posicionar a superfície libmpv: {e}"))?;
                Ok(())
            })();
            if let Ok(mut slot) = callback_result.lock() { *slot = updated; }
        }).map_err(|e| e.to_string())?;
        let outcome = result.lock().map_err(|e| e.to_string())?.clone();
        outcome
    }
}

#[tauri::command]
pub fn native_mpv_stop(
    window: tauri::WebviewWindow,
    state: State<'_, NativeMpvState>,
    live: State<'_, crate::live_mpv::LiveMpvState>,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state, live);
        return Ok(());
    }
    #[cfg(windows)]
    {
        stop_instance(&state);
        // Se a live já está no ar, o fundo opaco do WebView cobriria o vídeo dela.
        if !crate::live_mpv::is_active(&live) {
            restore_webview_background(&window);
        }
        Ok(())
    }
}

#[derive(Clone, serde::Serialize)]
struct RuntimeProgress {
    received: u64,
    total: Option<u64>,
}

/// Garante o `libmpv-2.dll`. Sem ele (app portátil recém-baixado), baixa da release do Telinha,
/// descomprime e confere o SHA-256 antes de usar. Devolve `true` quando precisou baixar.
#[tauri::command]
pub async fn native_mpv_ensure_runtime(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(not(windows))]
    {
        let _ = app;
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        static DOWNLOAD: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
        let _busy = DOWNLOAD.get_or_init(|| tokio::sync::Mutex::new(())).lock().await;
        if dll_path(&app).is_ok() {
            return Ok(false);
        }
        let target = runtime_dll(&app).ok_or_else(|| "pasta de dados do app indisponível".to_string())?;
        let dir = target.parent().ok_or_else(|| "pasta do player inválida".to_string())?.to_path_buf();
        tokio::fs::create_dir_all(&dir).await.map_err(|e| format!("pasta do player: {e}"))?;
        let packed = dir.join(format!("{LIBMPV_ASSET}.part"));
        let urls = [
            format!("{RELEASES}/download/v{}/{LIBMPV_ASSET}", env!("CARGO_PKG_VERSION")),
            format!("{RELEASES}/latest/download/{LIBMPV_ASSET}"),
        ];
        let mut last_error = String::new();
        let mut fetched = false;
        for url in &urls {
            match download_runtime(&app, url, &packed).await {
                Ok(()) => {
                    fetched = true;
                    break;
                }
                Err(error) => last_error = error,
            }
        }
        if !fetched {
            let _ = tokio::fs::remove_file(&packed).await;
            return Err(format!("Não foi possível baixar o player de vídeo: {last_error}"));
        }
        let unpacked = dir.join("libmpv-2.dll.part");
        let (packed_job, unpacked_job) = (packed.clone(), unpacked.clone());
        let result = tauri::async_runtime::spawn_blocking(move || unpack_runtime(&packed_job, &unpacked_job))
            .await
            .map_err(|e| format!("descompressão interrompida: {e}"))?;
        let _ = std::fs::remove_file(&packed);
        if let Err(error) = result {
            let _ = std::fs::remove_file(&unpacked);
            return Err(error);
        }
        std::fs::rename(&unpacked, &target).map_err(|e| format!("instalar o player de vídeo: {e}"))?;
        Ok(true)
    }
}

#[cfg(windows)]
async fn download_runtime(app: &tauri::AppHandle, url: &str, destination: &Path) -> Result<(), String> {
    use futures_util::StreamExt;
    use tauri::Emitter;
    use tokio::io::AsyncWriteExt;
    let client = reqwest::Client::builder()
        .user_agent("telinha-do-botecao")
        .redirect(reqwest::redirect::Policy::custom(|attempt| match attempt.url().host_str() {
            Some(host) if crate::updater::github_host(host) => attempt.follow(),
            _ => attempt.stop(),
        }))
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("o download respondeu {}", response.status()));
    }
    let total = response.content_length();
    let mut stream = response.bytes_stream();
    let mut file = tokio::fs::File::create(destination).await.map_err(|e| e.to_string())?;
    let mut received = 0u64;
    let mut last_mark = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        if received - last_mark >= 512 * 1024 || Some(received) == total {
            last_mark = received;
            let _ = app.emit(RUNTIME_PROGRESS_EVENT, RuntimeProgress { received, total });
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Descomprime o `.gz` e só aceita a DLL com o SHA-256 fixado no código.
#[cfg(windows)]
fn unpack_runtime(packed: &Path, unpacked: &Path) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    let input = std::fs::File::open(packed).map_err(|e| e.to_string())?;
    let mut decoder = flate2::read::GzDecoder::new(std::io::BufReader::new(input));
    let mut output = std::fs::File::create(unpacked).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let read = decoder.read(&mut buffer).map_err(|e| format!("arquivo do player corrompido: {e}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        output.write_all(&buffer[..read]).map_err(|e| e.to_string())?;
    }
    output.flush().map_err(|e| e.to_string())?;
    drop(output);
    let digest: String = hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    if digest != LIBMPV_SHA256.trim() {
        return Err("O player de vídeo baixado não confere com a versão esperada".into());
    }
    Ok(())
}

#[cfg(all(test, windows))]
mod runtime_tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn dll_baixada_com_hash_diferente_e_recusada() {
        let dir = std::env::temp_dir().join(format!("telinha-libmpv-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let packed = dir.join("x.gz");
        let unpacked = dir.join("x.dll");
        let mut encoder = flate2::write::GzEncoder::new(std::fs::File::create(&packed).unwrap(), flate2::Compression::fast());
        encoder.write_all(b"nao e o libmpv").unwrap();
        encoder.finish().unwrap();
        assert!(unpack_runtime(&packed, &unpacked).is_err());
        std::fs::write(&packed, b"nao e gzip").unwrap();
        assert!(unpack_runtime(&packed, &unpacked).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hash_fixado_tem_64_hex() {
        let hash = LIBMPV_SHA256.trim();
        assert_eq!(hash.len(), 64);
        assert!(hash.chars().all(|c| c.is_ascii_hexdigit()));
    }
}

#[cfg(test)]
mod fit_tests {
    use super::fit_properties;

    #[test]
    fn subtitle_raise_stays_within_limits() {
        assert_eq!(super::sub_raise_value(0.0).unwrap(), "100");
        assert_eq!(super::sub_raise_value(7.5).unwrap(), "92.5");
        assert_eq!(super::sub_raise_value(90.0).unwrap(), "60");
        assert!(super::sub_raise_value(f64::NAN).is_err());
    }

    #[test]
    fn enquadramento_vira_propriedades_do_mpv() {
        assert_eq!(fit_properties("contain"), Some([("keepaspect", "yes"), ("panscan", "0")]));
        assert_eq!(fit_properties("cover"), Some([("keepaspect", "yes"), ("panscan", "1")]));
        assert_eq!(fit_properties("fill"), Some([("keepaspect", "no"), ("panscan", "0")]));
        assert_eq!(fit_properties("zoom"), None);
    }
}

#[cfg(test)]
mod sub_delay_tests {
    use super::sub_delay_value;

    #[test]
    fn atraso_da_legenda_aceita_ate_60_segundos() {
        assert_eq!(sub_delay_value(0.0).as_deref(), Ok("0"));
        assert_eq!(sub_delay_value(-1.5).as_deref(), Ok("-1.5"));
        assert_eq!(sub_delay_value(60.0).as_deref(), Ok("60"));
        assert!(sub_delay_value(60.1).is_err());
        assert!(sub_delay_value(-61.0).is_err());
        assert!(sub_delay_value(f64::NAN).is_err());
        assert!(sub_delay_value(f64::INFINITY).is_err());
    }
}

#[cfg(test)]
mod level_tap_tests {
    use super::{level_key, level_tap_filter, parse_level_blocks, NativeMpvLevelSample, CENTER_RMS_KEY, RMS_KEY};
    use std::path::Path;

    const SAMPLE: &str = "frame:0    pts:28797928 pts_time:599.956833\nlavfi.astats.1.RMS_level=-30.5\nlavfi.astats.3.RMS_level=-21.25\nlavfi.astats.Overall.RMS_level=-25\nframe:1    pts:28802728 pts_time:600.056833\nlavfi.astats.3.RMS_level=-inf\nlavfi.astats.Overall.RMS_level=-90\nframe:2    pts:28807528 pts_time:600.156833\nlavfi.astats.3.RMS";

    #[test]
    fn blocos_saem_com_o_tempo_do_filme_e_o_ultimo_espera_fechar() {
        let (samples, rest) = parse_level_blocks(SAMPLE, CENTER_RMS_KEY);
        assert_eq!(samples, vec![
            NativeMpvLevelSample { t: 599.956833, db: Some(-21.25) },
            NativeMpvLevelSample { t: 600.056833, db: None },
        ]);
        assert!(rest.starts_with("frame:2"));
        let (overall, _) = parse_level_blocks(SAMPLE, RMS_KEY);
        assert_eq!(overall[1].db, Some(-90.0));
    }

    #[test]
    fn resto_junta_com_a_proxima_leitura() {
        let (_, rest) = parse_level_blocks(SAMPLE, CENTER_RMS_KEY);
        let next = format!("{rest}_level=-33\nframe:3 pts:1 pts_time:600.256833\n");
        let (samples, _) = parse_level_blocks(&next, CENTER_RMS_KEY);
        assert_eq!(samples, vec![NativeMpvLevelSample { t: 600.156833, db: Some(-33.0) }]);
    }

    #[test]
    fn canal_central_no_51_e_total_no_estereo() {
        assert_eq!(level_key(Some(6)), CENTER_RMS_KEY);
        assert_eq!(level_key(Some(5)), CENTER_RMS_KEY);
        assert_eq!(level_key(Some(2)), RMS_KEY);
        assert_eq!(level_key(None), RMS_KEY);
    }

    #[test]
    fn leitura_adiantada_respeita_o_limite_de_bytes() {
        use super::scan_limit_seconds;
        let mb = 1024.0 * 1024.0;
        // 1080p (~4 Mbit/s): o limite é o tempo.
        assert_eq!(scan_limit_seconds(100.0, 600.0, 512.0 * mb, Some(3600.0 * 0.5 * mb), Some(3600.0)), 700.0);
        // Remux 4K (~9 MB/s): o limite é o tamanho.
        let limit = scan_limit_seconds(0.0, 600.0, 512.0 * mb, Some(9.0 * mb * 7200.0), Some(7200.0));
        assert!((limit - 512.0 / 9.0).abs() < 0.5, "{limit}");
        // Sem tamanho conhecido: o tempo; e nunca menos de 30 s.
        assert_eq!(scan_limit_seconds(0.0, 600.0, 512.0 * mb, None, None), 600.0);
        assert_eq!(scan_limit_seconds(0.0, 600.0, 1.0 * mb, Some(100.0 * mb * 60.0), Some(60.0)), 30.0);
    }

    #[test]
    fn medidor_nao_mexe_no_som_e_escapa_o_caminho() {
        let filter = level_tap_filter(Path::new(r"C:\Users\Fulano\AppData\Local\Temp\telinha-level-1.txt"));
        assert!(filter.starts_with("@telinha-level:lavfi=[asplit=2[o][m];[m]"));
        // O som sai por [o] sem filtro; a faixa de voz só existe no ramo medido, que termina em anullsink.
        assert!(filter.ends_with(",anullsink]"));
        assert!(filter.contains("file='C\\:/Users/Fulano/AppData/Local/Temp/telinha-level-1.txt'"));
        assert!(filter.contains("measure_perchannel=RMS_level"));
    }
}

/// Manual (precisa da libmpv e de um vídeo): `TELINHA_LIBMPV_PATH=... TELINHA_SCAN_FILE=...
/// cargo test --lib scan_real -- --ignored --nocapture`.
#[cfg(all(test, windows))]
mod scan_real_tests {
    use super::*;

    #[test]
    #[ignore]
    fn scan_real_le_minutos_em_segundos() {
        let dll = PathBuf::from(std::env::var("TELINHA_LIBMPV_PATH").expect("TELINHA_LIBMPV_PATH"));
        let media = std::env::var("TELINHA_SCAN_FILE").expect("TELINHA_SCAN_FILE");
        let path = std::env::temp_dir().join("telinha-scan-teste.txt");
        let _ = std::fs::remove_file(&path);
        let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let channels = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
        let began = std::time::Instant::now();
        run_scan(dll, media, 60.0, 600.0, 512.0 * 1024.0 * 1024.0, path.clone(), cancel, std::sync::Arc::clone(&channels)).unwrap();
        let mut tap = LevelTapFile { path: Some(path.clone()), offset: 0, pending: String::new() };
        let count = channels.load(std::sync::atomic::Ordering::Relaxed);
        let samples = read_level_tail(&mut tap, level_key(Some(count))).unwrap();
        let measured = samples.iter().filter(|sample| sample.db.is_some()).count();
        println!("{:.1} s, {} canais, {} blocos ({} medidos), de {:.1} a {:.1}", began.elapsed().as_secs_f64(), count, samples.len(), measured,
            samples.first().map(|s| s.t).unwrap_or(0.0), samples.last().map(|s| s.t).unwrap_or(0.0));
        assert!(samples.len() > 5000);
        assert!((samples[0].t - 60.0).abs() < 2.0);
        let _ = std::fs::remove_file(path);
    }

    /// Antes do play: seis trechos do miolo do filme ao mesmo tempo, com o tempo certo em cada um.
    #[test]
    #[ignore]
    fn scan_real_le_seis_trechos_juntos() {
        let dll = PathBuf::from(std::env::var("TELINHA_LIBMPV_PATH").expect("TELINHA_LIBMPV_PATH"));
        let media = std::env::var("TELINHA_SCAN_FILE").expect("TELINHA_SCAN_FILE");
        let began = std::time::Instant::now();
        let workers: Vec<_> = (0..MAX_SCAN_WINDOWS).map(|index| {
            let (dll, media) = (dll.clone(), media.clone());
            std::thread::spawn(move || {
                let from = 200.0 + 150.0 * index as f64;
                let path = std::env::temp_dir().join(format!("telinha-scan-teste-{index}.txt"));
                let _ = std::fs::remove_file(&path);
                let channels = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
                run_scan(dll, media, from, 90.0, 512.0 * 1024.0 * 1024.0, path.clone(), Default::default(), std::sync::Arc::clone(&channels)).unwrap();
                let mut tap = LevelTapFile { path: Some(path.clone()), offset: 0, pending: String::new() };
                let count = channels.load(std::sync::atomic::Ordering::Relaxed);
                let samples = read_level_tail(&mut tap, level_key(Some(count))).unwrap();
                let _ = std::fs::remove_file(path);
                println!("de {:.1} a {:.1}, {} blocos, {:.1} s", samples[0].t, samples.last().unwrap().t, samples.len(), began.elapsed().as_secs_f64());
                assert!((samples[0].t - from).abs() < 2.0);
                assert!(samples.last().unwrap().t >= from + 85.0);
            })
        }).collect();
        for worker in workers { worker.join().unwrap(); }
    }
}

#[cfg(test)]
mod sub_speed_tests {
    use super::sub_speed_value;

    #[test]
    fn velocidade_da_legenda_aceita_escalas_de_framerate() {
        assert_eq!(sub_speed_value(1.0).as_deref(), Ok("1"));
        assert!(sub_speed_value(25.0 / 23.976).is_ok());
        assert!(sub_speed_value(0.96).is_ok());
        assert!(sub_speed_value(0.4).is_err());
        assert!(sub_speed_value(2.5).is_err());
        assert!(sub_speed_value(f64::NAN).is_err());
    }
}

#[cfg(test)]
mod sub_margin_tests {
    use super::{sub_margin_value, sub_style_properties};

    #[test]
    fn aparencia_da_legenda_valida_e_so_forca_ass_quando_muda_a_cor() {
        let get = |list: &[(&str, String)], name: &str| list.iter().find(|item| item.0 == name).unwrap().1.clone();
        let plain = sub_style_properties("#ffffffff", None, 1.3).unwrap();
        assert_eq!(get(&plain, "sub-border-style"), "outline-and-shadow");
        assert_eq!(get(&plain, "sub-ass-override"), "scale");
        assert_eq!(get(&plain, "sub-scale"), "1.3");
        let boxed = sub_style_properties("#ffffe14d", Some("#a6000000"), 1.0).unwrap();
        assert_eq!(get(&boxed, "sub-border-style"), "background-box");
        assert_eq!(get(&boxed, "sub-ass-override"), "force");
        assert!(sub_style_properties("red", None, 1.0).is_err());
        assert!(sub_style_properties("#ffffffff", Some("#ééé0"), 1.0).is_err());
        assert!(sub_style_properties("#ffffffff", None, 5.0).is_err());
    }


    #[test]
    fn margem_da_legenda_fica_na_faixa_do_mpv() {
        assert_eq!(sub_margin_value(25.0).unwrap(), "25");
        assert_eq!(sub_margin_value(250.6).unwrap(), "251");
        assert_eq!(sub_margin_value(900.0).unwrap(), "300");
        assert_eq!(sub_margin_value(-5.0).unwrap(), "0");
        assert!(sub_margin_value(f64::NAN).is_err());
    }
}

#[cfg(test)]
mod start_option_tests {
    use super::start_option;

    #[test]
    fn abre_no_ponto_da_sala_ou_do_comeco() {
        assert_eq!(start_option(Some(2702.5)).unwrap().to_str().unwrap(), "2702.500");
        for start in [None, Some(0.0), Some(-3.0), Some(f64::NAN), Some(f64::INFINITY)] {
            assert!(start_option(start).is_none());
        }
    }
}

#[cfg(test)]
mod buffer_tests {
    use super::*;

    #[test]
    fn buffer_do_filme_acompanha_a_ram_livre() {
        assert_eq!(forward_buffer_mib(0), 128);
        assert_eq!(forward_buffer_mib(2 * 1024), 256);
        assert_eq!(forward_buffer_mib(8 * 1024), 512);
        assert_eq!(forward_buffer_mib(64 * 1024), 512);
        #[cfg(windows)]
        assert!(available_memory_mib() > 0);
    }
}
