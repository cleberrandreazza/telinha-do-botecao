//! Lista monitores e janelas para o seletor de captura do app.
//!
//! As miniaturas são JPEG. Se o GDI não consegue ler a janela, entra um JPEG
//! escuro no lugar e a fonte continua na lista. A captura ao vivo fica no
//! módulo `native_stream` (Windows Graphics Capture + encoder H.264 de hardware).

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, RgbaImage};
use serde::Serialize;
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, TRUE};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindowLongPtrW, GetWindowPlacement, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WINDOWPLACEMENT, WS_EX_APPWINDOW,
    WS_EX_TOOLWINDOW,
};

const THUMB_WIDTH: u32 = 320;
const THUMB_QUALITY: u8 = 70;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSourceDto {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub app_name: String,
    pub width: u32,
    pub height: u32,
    pub thumbnail: String,
    /// Janela minimizada: entra na lista, e a imagem chega quando ela é restaurada.
    pub minimized: bool,
}

/// O mesmo número que o `native_stream` usa para achar a janela pelo `HWND`.
fn handle_id(handle: *mut std::ffi::c_void) -> u32 {
    handle as usize as u32
}

/// `show_all` desliga os filtros de overlay, janela de ferramenta e sistema (opção do seletor).
pub fn list_sources(show_all: bool) -> Result<Vec<CaptureSourceDto>, String> {
    let mut sources = Vec::new();
    let own_pid = std::process::id();

    let mut monitors = xcap::Monitor::all().map_err(|err| err.to_string())?;
    monitors.sort_by_key(|monitor| !monitor.is_primary().unwrap_or(false));
    for monitor in monitors {
        let id = monitor.id().map_err(|err| err.to_string())?;
        let name = monitor.name().unwrap_or_else(|_| "Tela".into());
        let width = monitor.width().unwrap_or(0);
        let height = monitor.height().unwrap_or(0);
        if width < 16 || height < 16 {
            continue;
        }
        let Ok(image) = monitor.capture_image() else { continue };
        let thumbnail = match thumbnail_data_url(&image) {
            Ok(url) => url,
            Err(_) => continue,
        };
        sources.push(CaptureSourceDto {
            id: id.to_string(),
            kind: "monitor".into(),
            title: name.clone(),
            app_name: "Tela".into(),
            width,
            height,
            thumbnail,
            minimized: false,
        });
    }

    sources.extend(list_window_sources(own_pid, show_all)?);
    Ok(sources)
}

/// Janelas pelo Win32, sem depender de `OpenProcess`.
///
/// O `id` é o `HWND` truncado do mesmo jeito que o `native_stream` compara na
/// captura ao vivo. Nome de executável negado pelo anti-cheat vira string
/// vazia. Miniatura GDI que falha vira um JPEG escuro, e a janela fica.
fn list_window_sources(own_pid: u32, show_all: bool) -> Result<Vec<CaptureSourceDto>, String> {
    let hwnds = enum_hwnds()?;
    let captured = xcap::Window::all().unwrap_or_default();
    let mut sources = Vec::new();
    for hwnd in hwnds {
        if let Some(source) = window_source(hwnd, own_pid, &captured, show_all) {
            sources.push(source);
        }
    }
    Ok(sources)
}

/// Executáveis com janela aberta, sem repetir. Não tira miniaturas, então responde na hora.
#[tauri::command]
pub async fn list_open_apps() -> Result<Vec<String>, String> {
    let own_pid = std::process::id();
    let mut apps: Vec<String> = Vec::new();
    for hwnd in enum_hwnds()? {
        if unsafe { !IsWindowVisible(hwnd).as_bool() } || is_cloaked(hwnd) || is_tool_window(hwnd) {
            continue;
        }
        let class = window_class(hwnd);
        let pid = window_pid(hwnd);
        if pid == own_pid || is_shell_class(&class) {
            continue;
        }
        let app = executable_name(pid);
        if app.is_empty() || always_hidden(&class, &app) || skip_window(&window_title(hwnd), &app) {
            continue;
        }
        if !apps.contains(&app) {
            apps.push(app);
        }
    }
    Ok(apps)
}

pub(crate) fn enum_hwnds() -> Result<Vec<HWND>, String> {
    let mut hwnds = Vec::new();
    unsafe {
        EnumWindows(Some(push_hwnd), LPARAM(&mut hwnds as *mut Vec<HWND> as isize))
            .map_err(|err| err.to_string())?;
    }
    Ok(hwnds)
}

unsafe extern "system" fn push_hwnd(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
    if let Some(list) = (lparam.0 as *mut Vec<HWND>).as_mut() {
        list.push(hwnd);
    }
    TRUE
}

fn window_source(
    hwnd: HWND,
    own_pid: u32,
    captured: &[xcap::Window],
    show_all: bool,
) -> Option<CaptureSourceDto> {
    if unsafe { !IsWindowVisible(hwnd).as_bool() } {
        return None;
    }
    // Jogo em tela cheia costuma se minimizar no Alt+Tab. Ele continua na lista;
    // o Windows Graphics Capture recebe quadros quando a janela volta.
    let minimized = unsafe { IsIconic(hwnd).as_bool() };
    let pid = window_pid(hwnd);
    if pid == own_pid {
        return None;
    }
    let mut title = window_title(hwnd);
    let app_name = executable_name(pid);
    // Peças do Windows que nunca são fonte, nem com "Mostrar todas as janelas".
    if always_hidden(&window_class(hwnd), &app_name) {
        return None;
    }
    if show_all {
        if title.trim().is_empty() {
            title = if app_name.is_empty() { window_class(hwnd) } else { app_name.clone() };
        }
        if title.trim().is_empty() || is_own_app(&app_name) {
            return None;
        }
    } else {
        if is_cloaked(hwnd) || is_shell_class(&window_class(hwnd)) || is_tool_window(hwnd) {
            return None;
        }
        if skip_window(&title, &app_name) {
            return None;
        }
    }
    let (width, height) = if minimized { restored_size(hwnd)? } else { window_size(hwnd)? };
    let id = handle_id(hwnd.0);
    if id == 0 {
        return None;
    }
    Some(CaptureSourceDto {
        id: id.to_string(),
        kind: "window".into(),
        title,
        app_name,
        width,
        height,
        thumbnail: if minimized { dark_thumbnail() } else { window_thumbnail(id, captured) },
        minimized,
    })
}

/// Barras flutuantes e overlays (NVIDIA, Steam, Discord) usam WS_EX_TOOLWINDOW.
/// É a mesma regra do Alt+Tab: janela de ferramenta só entra se também for APPWINDOW.
pub(crate) fn is_tool_window(hwnd: HWND) -> bool {
    let ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
    tool_window_style(ex)
}

fn tool_window_style(ex_style: u32) -> bool {
    ex_style & WS_EX_TOOLWINDOW.0 != 0 && ex_style & WS_EX_APPWINDOW.0 == 0
}

/// Tamanho da janela restaurada; minimizada, o retângulo atual é o ícone fora da tela.
fn restored_size(hwnd: HWND) -> Option<(u32, u32)> {
    let mut placement = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    unsafe { GetWindowPlacement(hwnd, &mut placement) }.ok()?;
    let rect = placement.rcNormalPosition;
    let width = rect.right.saturating_sub(rect.left);
    let height = rect.bottom.saturating_sub(rect.top);
    if width < 16 || height < 16 {
        return None;
    }
    Some((width as u32, height as u32))
}

fn is_own_app(app_name: &str) -> bool {
    let app_l = app_name.trim().to_lowercase();
    app_l.contains("telinha-do-botecao") || app_l.contains("telinha do botecao")
}

pub(crate) fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    let read = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    // Falha aqui não esconde a janela: alguns processos bloqueiam a consulta.
    read.is_ok() && cloaked != 0
}

fn window_class(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

/// Fora da lista em qualquer modo: área de trabalho (explorer "Program Manager"), barras de
/// tarefas, teclado/IME e processos do shell. Pelo executável, para valer em qualquer idioma.
fn always_hidden(class_name: &str, app_name: &str) -> bool {
    const CLASSES: &[&str] = &["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"];
    const APPS: &[&str] = &[
        "textinputhost.exe",
        "taskmgr.exe",
        "shellexperiencehost.exe",
        "startmenuexperiencehost.exe",
        "searchhost.exe",
        "searchapp.exe",
        "lockapp.exe",
        "ctfmon.exe",
        "widgets.exe",
        "systemsettingsbroker.exe",
    ];
    let app_l = app_name.trim().to_lowercase();
    CLASSES.contains(&class_name) || APPS.contains(&app_l.as_str())
}

fn is_shell_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Progman" | "Button" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    )
}

pub(crate) fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid
}

pub(crate) fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 512];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

/// Caminho do executável. `ACCESS_DENIED` devolve vazio e a janela continua.
pub(crate) fn executable_name(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    let Ok(handle) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else {
        return String::new();
    };
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    let read = unsafe {
        QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
    };
    unsafe {
        CloseHandle(handle).ok();
    }
    if read.is_err() || len == 0 {
        return String::new();
    }
    let path = String::from_utf16_lossy(&buf[..len as usize]);
    path.rsplit(['\\', '/']).next().unwrap_or("").to_string()
}

fn window_size(hwnd: HWND) -> Option<(u32, u32)> {
    let mut rect = RECT::default();
    let bounds = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut core::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        )
    };
    if bounds.is_err() {
        rect = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut rect) }.ok()?;
    }
    let width = rect.right.saturating_sub(rect.left);
    let height = rect.bottom.saturating_sub(rect.top);
    if width < 16 || height < 16 {
        return None;
    }
    Some((width as u32, height as u32))
}

fn window_thumbnail(id: u32, captured: &[xcap::Window]) -> String {
    let image = captured
        .iter()
        .find(|window| window.id().unwrap_or(0) == id)
        .and_then(|window| window.capture_image().ok());
    thumbnail_from_image(image.as_ref())
}

fn skip_window(title: &str, app_name: &str) -> bool {
    let title = title.trim();
    if title.is_empty() {
        return true;
    }
    let title_l = title.to_lowercase();
    let app_l = app_name.trim().to_lowercase();
    // Só o processo do app sai da lista. O título da página fica: o Brave com a
    // aba do Telinha aberta se chama "Telinha do Botecao - Brave".
    if is_own_app(app_name) {
        return true;
    }
    // Overlays da NVIDIA (GeForce Experience e NVIDIA App) ficam sobre o jogo e não são fonte.
    const OVERLAY_APPS: &[&str] = &["nvidia overlay.exe", "nvidia share.exe"];
    if OVERLAY_APPS.contains(&app_l.as_str())
        || title_l.starts_with("nvidia geforce overlay")
        || title_l == "nvidia overlay"
    {
        return true;
    }
    const EXACT: &[&str] = &[
        "program manager",
        "windows input experience",
        "windows shell experience host",
        "microsoft text input application",
        "msctfime ui",
        "default ime",
    ];
    EXACT.iter().any(|name| title_l == *name || app_l == *name)
        || (title_l.starts_with("ole") && title_l.contains("wnd"))
}

/// JPEG da captura, ou um retângulo escuro quando o GDI não lê a janela.
fn thumbnail_from_image(image: Option<&RgbaImage>) -> String {
    if let Some(image) = image {
        if let Ok(url) = thumbnail_data_url(image) {
            return url;
        }
    }
    dark_thumbnail()
}

fn dark_thumbnail() -> String {
    let image = RgbaImage::from_pixel(16, 9, image::Rgba([15, 20, 25, 255]));
    thumbnail_data_url(&image).unwrap_or_default()
}

fn thumbnail_data_url(image: &RgbaImage) -> Result<String, String> {
    let (width, height) = image.dimensions();
    let thumb = if width > THUMB_WIDTH && width > 0 {
        let next_h = ((u64::from(height) * u64::from(THUMB_WIDTH)) / u64::from(width)).max(1) as u32;
        image::imageops::resize(image, THUMB_WIDTH, next_h, image::imageops::FilterType::Triangle)
    } else {
        image.clone()
    };
    let jpeg = encode_jpeg(thumb, THUMB_QUALITY)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(jpeg);
    Ok(format!("data:image/jpeg;base64,{encoded}"))
}

fn encode_jpeg(image: RgbaImage, quality: u8) -> Result<Vec<u8>, String> {
    let rgb = image::DynamicImage::ImageRgba8(image).into_rgb8();
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, quality)
        .encode(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            ExtendedColorType::Rgb8,
        )
        .map_err(|err| err.to_string())?;
    Ok(bytes)
}

#[tauri::command]
pub async fn list_capture_sources(show_all: Option<bool>) -> Result<Vec<CaptureSourceDto>, String> {
    let show_all = show_all.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || list_sources(show_all))
        .await
        .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pecas_do_windows_ficam_fora_mesmo_com_todas_as_janelas() {
        assert!(always_hidden("Progman", "explorer.exe"));
        assert!(always_hidden("Shell_TrayWnd", "explorer.exe"));
        assert!(always_hidden("Windows.UI.Core.CoreWindow", "TextInputHost.exe"));
        assert!(always_hidden("TaskManagerWindow", "Taskmgr.exe"));
        assert!(!always_hidden("CabinetWClass", "explorer.exe"));
        assert!(!always_hidden("UnrealWindow", "game.exe"));
    }

    #[test]
    fn protected_window_without_exe_name_stays_listed() {
        assert!(!skip_window("Jogo", ""));
        assert!(!skip_window("Jogo", "game.exe"));
    }

    #[test]
    fn failed_thumbnail_is_a_dark_jpeg() {
        use base64::Engine;
        let url = thumbnail_from_image(None);
        let encoded = url
            .strip_prefix("data:image/jpeg;base64,")
            .expect("data url");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .expect("base64");
        assert_eq!(&bytes[..3], &[0xFF, 0xD8, 0xFF]);
        let image = image::load_from_memory(&bytes).expect("jpeg");
        assert_eq!((image.width(), image.height()), (16, 9));
    }

    #[test]
    fn nvidia_overlay_is_not_a_source() {
        assert!(skip_window("NVIDIA GeForce Overlay", "nvcontainer.exe"));
        assert!(skip_window("NVIDIA GeForce Overlay DT", ""));
        assert!(skip_window("NVIDIA Overlay", "NVIDIA Overlay.exe"));
        assert!(skip_window("qualquer", "NVIDIA Share.exe"));
        assert!(!skip_window("Delta Force", "DeltaForceClient-Win64-Shipping.exe"));
        assert!(!skip_window("Delta Force", ""));
    }

    #[test]
    fn tool_windows_leave_the_list_unless_marked_as_app() {
        assert!(tool_window_style(WS_EX_TOOLWINDOW.0));
        assert!(!tool_window_style(WS_EX_TOOLWINDOW.0 | WS_EX_APPWINDOW.0));
        assert!(!tool_window_style(0));
    }

    #[test]
    fn browser_showing_the_site_stays_listed() {
        assert!(!skip_window("Telinha do Botecao - Brave", "brave.exe"));
        assert!(!skip_window("Telinha do Botecão - Google Chrome", "chrome.exe"));
        assert!(skip_window("Telinha do Botecao", "telinha-do-botecao.exe"));
        assert!(skip_window("", "brave.exe"));
    }
}
