//! Barra de título nativa do Windows na cor do tema do app, sem o ícone e o nome.

/// Converte RGB para COLORREF (0x00BBGGRR).
pub fn colorref([r, g, b]: [u8; 3]) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

/// Esconde o ícone e o nome só na barra: a barra de tarefas e o Alt+Tab seguem com os dois.
#[cfg(windows)]
fn hide_caption(hwnd: windows::Win32::Foundation::HWND) {
    #[repr(C)]
    struct Options {
        flags: u32,
        mask: u32,
    }
    #[link(name = "uxtheme")]
    unsafe extern "system" {
        fn SetWindowThemeAttribute(hwnd: *mut core::ffi::c_void, kind: i32, value: *const Options, size: u32) -> i32;
    }
    const WTA_NONCLIENT: i32 = 1;
    const NO_CAPTION_NO_ICON: u32 = 0x1 | 0x2; // WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON
    let options = Options { flags: NO_CAPTION_NO_ICON, mask: NO_CAPTION_NO_ICON };
    // Falhou: a barra só continua com o ícone e o nome.
    let _ = unsafe { SetWindowThemeAttribute(hwnd.0, WTA_NONCLIENT, &options, std::mem::size_of::<Options>() as u32) };
}

#[tauri::command]
pub fn set_title_bar_theme(
    window: tauri::WebviewWindow,
    background: [u8; 3],
    text: [u8; 3],
    dark: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
        };
        let raw = window.hwnd().map_err(|e| e.to_string())?;
        let hwnd = HWND(raw.0 as *mut _);
        hide_caption(hwnd);
        // BOOL do Win32 é i32: 1 escuro, 0 claro.
        let immersive: i32 = if dark { 1 } else { 0 };
        let caption = colorref(background);
        let label_color = colorref(text);
        let border = colorref(background);
        // Atributo não suportado (ex.: Windows 10) devolve erro: ignorado.
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &immersive as *const i32 as *const core::ffi::c_void,
                std::mem::size_of::<i32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_CAPTION_COLOR,
                &caption as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_TEXT_COLOR,
                &label_color as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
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
        let _ = (background, text, dark);
        Ok(())
    }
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
