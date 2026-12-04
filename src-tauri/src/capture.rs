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
    EnumWindows, GetClassNameW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
    IsWindowVisible,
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
}

/// O mesmo número que o `native_stream` usa para achar a janela pelo `HWND`.
fn handle_id(handle: *mut std::ffi::c_void) -> u32 {
    handle as usize as u32
}

pub fn list_sources() -> Result<Vec<CaptureSourceDto>, String> {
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
        });
    }

    sources.extend(list_window_sources(own_pid)?);
    Ok(sources)
}

/// Janelas pelo Win32, sem depender de `OpenProcess`.
///
/// O `id` é o `HWND` truncado do mesmo jeito que o `native_stream` compara na
/// captura ao vivo. Nome de executável negado pelo anti-cheat vira string
/// vazia. Miniatura GDI que falha vira um JPEG escuro, e a janela fica.
fn list_window_sources(own_pid: u32) -> Result<Vec<CaptureSourceDto>, String> {
    let hwnds = enum_hwnds()?;
    let captured = xcap::Window::all().unwrap_or_default();
    let mut sources = Vec::new();
    for hwnd in hwnds {
        if let Some(source) = window_source(hwnd, own_pid, &captured) {
            sources.push(source);
        }
    }
    Ok(sources)
}

fn enum_hwnds() -> Result<Vec<HWND>, String> {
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

fn window_source(hwnd: HWND, own_pid: u32, captured: &[xcap::Window]) -> Option<CaptureSourceDto> {
    if unsafe { !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() } {
        return None;
    }
    if is_cloaked(hwnd) || is_shell_class(&window_class(hwnd)) {
        return None;
    }
    let pid = window_pid(hwnd);
    if pid == own_pid {
        return None;
    }
    let title = window_title(hwnd);
    let app_name = executable_name(pid);
    if skip_window(&title, &app_name) {
        return None;
    }
    let (width, height) = window_size(hwnd)?;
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
        thumbnail: window_thumbnail(id, captured),
    })
}

fn is_cloaked(hwnd: HWND) -> bool {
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

fn is_shell_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Progman" | "Button" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    )
}

fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid
}

fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 512];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

/// Caminho do executável. `ACCESS_DENIED` devolve vazio e a janela continua.
fn executable_name(pid: u32) -> String {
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
    if app_l.contains("telinha-do-botecao") || app_l.contains("telinha do botecao") {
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

fn even_dim(value: u32) -> u32 {
    value - (value % 2)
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
pub async fn list_capture_sources() -> Result<Vec<CaptureSourceDto>, String> {
    tauri::async_runtime::spawn_blocking(list_sources)
        .await
        .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn browser_showing_the_site_stays_listed() {
        assert!(!skip_window("Telinha do Botecao - Brave", "brave.exe"));
        assert!(!skip_window("Telinha do Botecão - Google Chrome", "chrome.exe"));
        assert!(skip_window("Telinha do Botecao", "telinha-do-botecao.exe"));
        assert!(skip_window("", "brave.exe"));
    }
}
