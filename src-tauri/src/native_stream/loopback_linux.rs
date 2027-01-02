//! Loopback do dispositivo de saída no Linux: ainda não ligado.
//!
//! Mesmos nomes de `loopback.rs` do Windows (`PcmChunk`, `PCM_QUEUE`, `LoopbackStream`,
//! `start`) para `audio.rs` e `audio_switch.rs` compilarem. `start` devolve erro, então o
//! áudio não sobe; o Opus continua compilando e pode ser usado com outra fonte depois.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;

use crate::native_stream::audio::AudioCounters;

/// Fila de blocos entre a captura e o encode, igual ao Windows.
pub const PCM_QUEUE: usize = 5;

/// Bloco de PCM f32 estéreo 48 kHz com o carimbo do relógio de captura.
pub struct PcmChunk {
    pub capture_100ns: i64,
    pub samples: Vec<f32>,
}

/// Stream de loopback. No Linux nunca é criado.
pub struct LoopbackStream {
    pub description: String,
}

impl LoopbackStream {
    pub fn stop(self, session_stop: &AtomicBool) {
        session_stop.store(true, Ordering::SeqCst);
    }
}

/// Sem loopback do dispositivo de saída no Linux.
pub fn start(
    _tx: SyncSender<PcmChunk>,
    _stop: Arc<AtomicBool>,
    _counters: Arc<AudioCounters>,
) -> Result<LoopbackStream, String> {
    Err(crate::loopback::AUDIO_UNAVAILABLE.into())
}
