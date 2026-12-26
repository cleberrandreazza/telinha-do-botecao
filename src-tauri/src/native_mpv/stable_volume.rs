//! Volume estável: compressor de áudio para vídeo do YouTube no mpv.
#![cfg_attr(not(windows), allow(dead_code))]

use tauri::State;

use super::NativeMpvState;

/// Etiqueta do filtro no `af` do mpv.
pub(super) const LABEL: &str = "telinha-stable";

/// Compressor já medido: não mudar os números.
pub(super) const FILTER: &str = "@telinha-stable:lavfi=[acompressor=threshold=-34dB:ratio=3:attack=15:release=500:knee=6:detection=rms:makeup=11dB,alimiter=limit=0.9:level=0]";

/// Texto do `af add` (filtro inteiro) ou do `af remove` (só a etiqueta).
pub(super) fn filter_for(enabled: bool) -> String {
    if enabled { FILTER.to_string() } else { format!("@{LABEL}") }
}

/// Liga ou desliga o compressor de áudio no mpv atual.
#[tauri::command]
pub async fn native_mpv_set_stable_volume(state: State<'_, NativeMpvState>, enabled: bool) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (state, enabled);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        use std::ffi::CString;

        use super::{mpv_error, with_instance};

        let filter_text = filter_for(enabled);
        with_instance(&state, move |instance| {
            let command = CString::new("af").unwrap();
            let action = CString::new(if enabled { "add" } else { "remove" }).unwrap();
            let filter = CString::new(filter_text).map_err(|e| e.to_string())?;
            let argv = [command.as_ptr(), action.as_ptr(), filter.as_ptr(), std::ptr::null()];
            let code = unsafe { (instance.api.command)(instance.handle, argv.as_ptr()) };
            // Remover um filtro que não existe não é erro para quem chama.
            if code < 0 && enabled { return Err(mpv_error("af add", code)); }
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
#[path = "stable_volume_tests.rs"]
mod tests;
