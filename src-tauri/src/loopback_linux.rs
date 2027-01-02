//! Loopback por processo e de tela, no Linux: ainda não ligado.
//!
//! Tem os mesmos nomes de `loopback.rs` do Windows (`AudioPump`, `TimedPcm`, `start_timed`)
//! para `native_stream/audio.rs` compilar no Linux sem `cfg` no meio da lógica. Toda
//! chamada responde indisponível, sem panic e sem áudio inventado.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;

/// Mensagem que sobe ao app quando o áudio do Linux é pedido.
pub const AUDIO_UNAVAILABLE: &str = "Áudio nativo do Linux ainda não está ligado.";

/// Sem thread de captura: `stop` só marca a parada, igual ao Windows.
pub struct AudioPump {
    _private: (),
}

impl AudioPump {
    pub fn stop(self, session_stop: &AtomicBool) {
        session_stop.store(true, Ordering::SeqCst);
    }
}

/// Bloco de áudio do loopback por processo, com o carimbo de captura. Nunca é criado no Linux.
pub struct TimedPcm {
    pub samples: Vec<f32>,
    pub qpc_100ns: Option<i64>,
}

/// Sem captura de áudio de processo/tela no Linux.
pub fn start_timed(
    _kind: &str,
    _window_id: u32,
    _tx: SyncSender<TimedPcm>,
    _stop: Arc<AtomicBool>,
) -> Result<AudioPump, String> {
    Err(AUDIO_UNAVAILABLE.into())
}
