/// Só http(s). O app não abre `file:`, `javascript:` nem `telinha:`.
pub fn openable_http_url(raw: &str) -> Option<String> {
    let url = raw.trim();
    if url.is_empty() || url.len() > 2048 {
        return None;
    }
    if url.bytes().any(|byte| byte.is_ascii_control()) {
        return None;
    }
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        Some(url.to_string())
    } else {
        None
    }
}

fn launch(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let file: Vec<u16> = std::ffi::OsStr::new(url).encode_wide().chain(Some(0)).collect();
        let operation: Vec<u16> = std::ffi::OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let code = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(operation.as_ptr()),
                PCWSTR(file.as_ptr()),
                None,
                None,
                SW_SHOWNORMAL,
            )
        };
        if (code.0 as usize) > 32 {
            Ok(())
        } else {
            Err("não abriu o navegador".to_string())
        }
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let url = openable_http_url(&url).ok_or_else(|| "link recusado".to_string())?;
    launch(&url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discord_invite_and_github_are_openable() {
        let invite = "https://discord.com/oauth2/authorize?client_id=1576204543526703144&permissions=0&scope=bot%20applications.commands";
        assert_eq!(openable_http_url(invite).as_deref(), Some(invite));
        assert_eq!(
            openable_http_url("  https://github.com/cleberrandreazza/telinha-do-botecao  ").as_deref(),
            Some("https://github.com/cleberrandreazza/telinha-do-botecao"),
        );
    }

    #[test]
    fn rejects_other_schemes_and_control_chars() {
        assert!(openable_http_url("javascript:alert(1)").is_none());
        assert!(openable_http_url("file:///C:/Windows/notepad.exe").is_none());
        assert!(openable_http_url("telinha://sala/AB234C").is_none());
        assert!(openable_http_url("https://exemplo.com/\ncmd").is_none());
        assert!(openable_http_url("").is_none());
    }
}
