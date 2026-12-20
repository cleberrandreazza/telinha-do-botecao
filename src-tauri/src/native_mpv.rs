//! Primeiro adaptador libmpv: reprodução local em uma janela filha Win32.
//! Mantido separado do PartyPlayer e do gateway party_local.

use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::State;

#[cfg(windows)]
use windows::{
    core::w,
    Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetClientRect, SetWindowPos, HWND_BOTTOM,
            SWP_NOACTIVATE, SWP_SHOWWINDOW, WS_CHILD, WS_VISIBLE,
        },
    },
};

type MpvCreate = unsafe extern "C" fn() -> *mut c_void;
type MpvSetOptionString = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type MpvInitialize = unsafe extern "C" fn(*mut c_void) -> c_int;
type MpvCommand = unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int;
type MpvGetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_char;
type MpvSetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type MpvFree = unsafe extern "C" fn(*mut c_void);
type MpvTerminateDestroy = unsafe extern "C" fn(*mut c_void);

#[cfg(windows)]
struct MpvApi {
    create: MpvCreate,
    set_option_string: MpvSetOptionString,
    initialize: MpvInitialize,
    command: MpvCommand,
    get_property_string: MpvGetPropertyString,
    set_property_string: MpvSetPropertyString,
    free: MpvFree,
    terminate_destroy: MpvTerminateDestroy,
}

#[cfg(windows)]
struct MpvInstance {
    _library: libloading::Library,
    api: MpvApi,
    handle: *mut c_void,
    child_hwnd: isize,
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

fn mpv_error(operation: &str, code: c_int) -> String {
    format!("libmpv: {operation} falhou (código {code})")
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
fn dll_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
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
unsafe fn load_symbol<T: Copy>(library: &libloading::Library, name: &[u8]) -> Result<T, String> {
    library.get::<T>(name).map(|symbol| *symbol).map_err(|e| {
        format!("Símbolo {} ausente na libmpv: {e}", String::from_utf8_lossy(&name[..name.len() - 1]))
    })
}

#[cfg(windows)]
fn create_child(window: &tauri::WebviewWindow) -> Result<isize, String> {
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
fn restore_webview_background(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_COLOR, ICoreWebView2Controller2};
        use windows_core::Interface;
        if let Ok(controller2) = webview.controller().cast::<ICoreWebView2Controller2>() {
            let _ = controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: 15, G: 15, B: 18 });
        }
    });
}

#[tauri::command]
pub fn native_mpv_start(window: tauri::WebviewWindow, state: State<'_, NativeMpvState>, source: String) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state, source);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        let mut slot = state.instance.lock().map_err(|e| e.to_string())?;
        if slot.is_some() {
            return Err("Já existe uma instância libmpv ativa; encerre-a antes de abrir outro arquivo".into());
        }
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
            source.clone()
        } else {
            let media_path = Path::new(&source).canonicalize()
                .map_err(|e| format!("Não foi possível acessar a fonte: {e}"))?;
            if !media_path.is_file() {
                return Err("A fonte não é um arquivo nem uma URL do gateway local".into());
            }
            media_path.to_string_lossy().into_owned()
        };
        let media = CString::new(media_value.as_bytes())
            .map_err(|_| "A fonte contém caractere NUL".to_string())?;
        let child_hwnd = create_child(&window)?;
        let setup = (|| -> Result<MpvInstance, String> {
            let library_path = { use tauri::Manager; dll_path(window.app_handle())? };
            let library = unsafe { libloading::Library::new(&library_path).map_err(|e| format!("Não foi possível carregar {}: {e}", library_path.display()))? };
            let api = unsafe {
                MpvApi {
                    create: load_symbol(&library, b"mpv_create\0")?,
                    set_option_string: load_symbol(&library, b"mpv_set_option_string\0")?,
                    initialize: load_symbol(&library, b"mpv_initialize\0")?,
                    command: load_symbol(&library, b"mpv_command\0")?,
                    get_property_string: load_symbol(&library, b"mpv_get_property_string\0")?,
                    set_property_string: load_symbol(&library, b"mpv_set_property_string\0")?,
                    free: load_symbol(&library, b"mpv_free\0")?,
                    terminate_destroy: load_symbol(&library, b"mpv_terminate_destroy\0")?,
                }
            };
            let handle = unsafe { (api.create)() };
            if handle.is_null() {
                return Err("mpv_create retornou um handle nulo".into());
            }
            let hwnd_text = CString::new(child_hwnd.to_string()).expect("HWND decimal não contém NUL");
            let options: [(&str, &std::ffi::CStr); 13] = [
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
                // O gateway é 127.0.0.1 (conta como rede): o padrão guardava até 200 MiB.
                ("demuxer-max-bytes", c"64MiB"),
                ("demuxer-max-back-bytes", c"16MiB"),
                ("cache-secs", c"60"),
            ];
            for (name, value) in options {
                let name = CString::new(name).expect("nome de opção estático");
                let code = unsafe { (api.set_option_string)(handle, name.as_ptr(), value.as_ptr()) };
                if code < 0 {
                    unsafe { (api.terminate_destroy)(handle) };
                    return Err(mpv_error("mpv_set_option_string", code));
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
            Ok(MpvInstance { _library: library, api, handle, child_hwnd })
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
        let buffering = read_property(instance, "paused-for-cache")?.as_deref() == Some("yes");
        Ok(NativeMpvStatus { paused, time_pos, duration, eof_reached, buffering })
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
            tracks.push(NativeMpvTrack {
                id,
                kind,
                lang: text(field("lang")?),
                title: text(field("title")?),
                codec: text(field("codec")?),
                channels: field("demux-channel-count")?.and_then(|v| v.parse().ok()),
                selected: field("selected")?.as_deref() == Some("yes"),
                external: field("external")?.as_deref() == Some("yes"),
                external_filename: text(field("external-filename")?),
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

/// Enquadramento igual ao do player do navegador: Ajustar (`contain`),
/// Preencher (`cover`) e Esticar (`fill`), em propriedades do mpv.
fn fit_properties(fit: &str) -> Option<[(&'static str, &'static str); 2]> {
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
pub fn native_mpv_stop(window: tauri::WebviewWindow, state: State<'_, NativeMpvState>) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state);
        return Ok(());
    }
    #[cfg(windows)]
    {
        let instance = state.instance.lock().map_err(|e| e.to_string())?.take();
        if let Some(instance) = instance {
            unsafe {
                (instance.api.terminate_destroy)(instance.handle);
                let _ = DestroyWindow(HWND(instance.child_hwnd as *mut _));
            }
        }
        restore_webview_background(&window);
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
    fn enquadramento_vira_propriedades_do_mpv() {
        assert_eq!(fit_properties("contain"), Some([("keepaspect", "yes"), ("panscan", "0")]));
        assert_eq!(fit_properties("cover"), Some([("keepaspect", "yes"), ("panscan", "1")]));
        assert_eq!(fit_properties("fill"), Some([("keepaspect", "no"), ("panscan", "0")]));
        assert_eq!(fit_properties("zoom"), None);
    }
}
