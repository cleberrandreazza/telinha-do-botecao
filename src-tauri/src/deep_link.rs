//! `telinha://sala/<CODIGO>` abre a janela que já existe e pede a entrada.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

const SCHEME: &str = "telinha://";
const ALPHABET: &str = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRoom {
    pub code: String,
}

pub struct PendingJoin(pub Mutex<Option<PendingRoom>>);

impl Default for PendingJoin {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct JoinPayload {
    code: String,
}

/// Código de sala de 6 caracteres, no mesmo alfabeto do servidor.
pub fn normalize_room_code(raw: &str) -> Option<String> {
    let code: String = raw
        .chars()
        .filter(|c| *c != '-' && !c.is_whitespace())
        .flat_map(|c| c.to_uppercase())
        .collect();
    if code.len() != 6 {
        return None;
    }
    if code.chars().all(|c| ALPHABET.contains(c)) {
        Some(code)
    } else {
        None
    }
}

/// `telinha://sala/ABC234`, com barra final ou traço no código.
pub fn room_code_from_url(raw: &str) -> Option<String> {
    let text = raw.trim().trim_matches('"');
    let lower = text.to_ascii_lowercase();
    let rest = lower
        .strip_prefix(SCHEME)
        .or_else(|| lower.strip_prefix("telinha:"))?;
    let rest = rest.trim_start_matches('/');
    let rest = rest
        .strip_prefix("sala/")
        .or_else(|| rest.strip_prefix("sala"))?;
    let rest = rest.trim_start_matches('/');
    let code = rest.split(['/', '?', '#', '&', ' ']).next().unwrap_or("");
    normalize_room_code(code)
}

pub fn publish(app: &AppHandle, code: &str) {
    let Some(code) = normalize_room_code(code) else {
        return;
    };
    let pending = PendingRoom { code: code.clone() };
    if let Some(state) = app.try_state::<PendingJoin>() {
        if let Ok(mut slot) = state.0.lock() {
            *slot = Some(pending);
        }
    }
    let _ = app.emit("telinha-join", JoinPayload { code });
}

pub fn accept_args(app: &AppHandle, argv: &[String]) {
    for arg in argv {
        if let Some(code) = room_code_from_url(arg) {
            publish(app, &code);
        }
    }
}

pub fn focus_main(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command]
pub fn take_pending_join(state: tauri::State<'_, PendingJoin>) -> Option<PendingRoom> {
    state.0.lock().ok().and_then(|mut slot| slot.take())
}

/// Entrega o código da abertura. O `setup` já registrou `telinha://`.
#[cfg(windows)]
pub fn install(app: &tauri::App) {
    use tauri_plugin_deep_link::DeepLinkExt;

    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            if let Some(code) = room_code_from_url(url.as_str()) {
                publish(&handle, &code);
            }
        }
    });

    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            if let Some(code) = room_code_from_url(url.as_str()) {
                publish(app.handle(), &code);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sala_code() {
        assert_eq!(room_code_from_url("telinha://sala/AB234C"), Some("AB234C".into()));
        assert_eq!(room_code_from_url("telinha://sala/ab2-34c/"), Some("AB234C".into()));
        // Link antigo com parâmetros (convite do Discord, removido): o código ainda vale.
        assert_eq!(room_code_from_url("telinha://sala/AB234C?ticket=abcdefghij123456"), Some("AB234C".into()));
    }

    #[test]
    fn rejects_ambiguous_letters_and_other_schemes() {
        assert_eq!(room_code_from_url("telinha://sala/IO0000"), None);
        assert_eq!(room_code_from_url("https://exemplo/AB234C"), None);
        assert_eq!(room_code_from_url("telinha://outra/AB234C"), None);
    }
}
