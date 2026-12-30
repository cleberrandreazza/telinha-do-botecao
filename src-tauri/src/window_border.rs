//! Contorno da janela principal do Windows na cor do tema (DWMWA_BORDER_COLOR).

/// Converte RGB para COLORREF (0x00BBGGRR).
pub fn colorref([r, g, b]: [u8; 3]) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

#[tauri::command]
pub fn set_window_border_color(window: tauri::WebviewWindow, background: [u8; 3]) -> Result<(), String> {
    if window.label() != "main" {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR};
        let raw = window.hwnd().map_err(|e| e.to_string())?;
        let hwnd = HWND(raw.0 as *mut _);
        let border = colorref(background);
        // Atributo não suportado (ex.: Windows 10) devolve erro: ignorado.
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                &border as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = background;
        Ok(())
    }
}

#[tauri::command]
pub fn set_native_titlebar(app: tauri::AppHandle, window: tauri::WebviewWindow, native: bool) -> Result<(), String> {
    if !window.label().starts_with("main") {
        return Ok(());
    }
    window.set_decorations(native).map_err(|e| e.to_string())?;
    crate::desktop_prefs::set_native_titlebar(&app, native)
}

#[cfg(test)]
mod tests {
    use super::colorref;

    #[test]
    fn colorref_inverte_para_bbggrr() {
        assert_eq!(colorref([0x7c, 0x02, 0x45]), 0x0045027c);
        assert_eq!(colorref([0, 0, 0]), 0);
        assert_eq!(colorref([255, 255, 255]), 0x00ff_ffff);
    }
}
