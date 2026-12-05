//! Há quanto tempo ninguém mexe no mouse ou no teclado, em qualquer programa do Windows.
//! Serve para o Ausente: quem está no PC usando outro programa não é marcado como ausente.

#[tauri::command]
pub fn system_idle_ms() -> Option<u64> {
    imp()
}

#[cfg(windows)]
fn imp() -> Option<u64> {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: `info` é um LASTINPUTINFO válido com cbSize preenchido.
    if !unsafe { GetLastInputInfo(&mut info) }.as_bool() {
        return None;
    }
    // SAFETY: sem argumentos; só lê o relógio do sistema.
    let now = unsafe { GetTickCount() };
    // Os dois contadores dão a volta a cada ~49 dias: a subtração com volta acerta a diferença.
    Some(u64::from(now.wrapping_sub(info.dwTime)))
}

#[cfg(not(windows))]
fn imp() -> Option<u64> {
    None
}
