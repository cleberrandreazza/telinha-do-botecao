//! Modo de memória baixa do WebView2 enquanto a janela principal está minimizada ou escondida.
//! Não suspende o WebView: a chamada de voz e a live continuam.

use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Level {
    Normal,
    Low,
}

/// Nível desejado: baixo quando a janela some da tela (minimizada ou na bandeja).
pub(crate) fn desired_level(minimized: bool, visible: bool) -> Level {
    if minimized || !visible {
        Level::Low
    } else {
        Level::Normal
    }
}

/// Guarda o último nível pedido: só troca quando o estado muda.
#[derive(Default)]
pub(crate) struct LevelTracker(Option<Level>);

impl LevelTracker {
    /// `true` quando `wanted` difere do último nível aplicado.
    pub(crate) fn changed(&mut self, wanted: Level) -> bool {
        if self.0 == Some(wanted) {
            return false;
        }
        self.0 = Some(wanted);
        true
    }
}

static TRACKER: Mutex<LevelTracker> = Mutex::new(LevelTracker(None));

/// Chamado pelo `on_window_event` de lib.rs. Só a janela principal importa.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    use tauri::WindowEvent::{CloseRequested, Focused, Resized};
    let main = window.label() == "main" || window.label().starts_with("main-"); // "main-": perfil de teste
    if !main || !matches!(event, Resized(_) | Focused(_) | CloseRequested { .. }) {
        return;
    }
    // Em CloseRequested, o `pet_overlay` roda antes e já escondeu a janela.
    let minimized = window.is_minimized().unwrap_or(false);
    let visible = window.is_visible().unwrap_or(true);
    let wanted = desired_level(minimized, visible);
    let changed = TRACKER.lock().map(|mut tracker| tracker.changed(wanted)).unwrap_or(false);
    if changed {
        apply(window, wanted);
    }
}

#[cfg(windows)]
fn apply(window: &tauri::Window, level: Level) {
    use tauri::Manager;
    let Some(webview) = window.app_handle().get_webview_window(window.label()) else {
        return;
    };
    let _ = webview.with_webview(move |platform| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        // Runtime sem a interface 19: ignora em silêncio.
        let Ok(core19) = core.cast::<ICoreWebView2_19>() else {
            return;
        };
        let target = match level {
            Level::Low => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            Level::Normal => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        let _ = core19.SetMemoryUsageTargetLevel(target);
    });
}

#[cfg(not(windows))]
fn apply(_window: &tauri::Window, _level: Level) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimizada_ou_escondida_pede_baixo() {
        assert_eq!(desired_level(true, true), Level::Low);
        assert_eq!(desired_level(false, false), Level::Low);
        assert_eq!(desired_level(false, true), Level::Normal);
    }

    #[test]
    fn so_troca_quando_o_estado_muda() {
        let mut tracker = LevelTracker::default();
        assert!(tracker.changed(Level::Low));
        assert!(!tracker.changed(Level::Low));
        assert!(tracker.changed(Level::Normal));
        assert!(!tracker.changed(Level::Normal));
    }
}
