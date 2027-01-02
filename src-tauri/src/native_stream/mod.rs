//! Transmissão nativa, item 1 do plano de entrega (fase 3.4).
//!
//! Captura WGC, conversão NV12, NVENC direto ou Media Foundation, vários
//! espectadores no str0m, política de bitrate, proteção de fila, áudio Opus
//! e a sinalização da sala. O seletor do app, com a opção beta ligada, chama
//! `host`. Sem FFmpeg e sem a página HTTP de teste.

#![allow(dead_code)]

mod audio;
mod audio_switch;
#[cfg(target_os = "linux")]
pub(crate) mod capture_linux;
mod clock;
// No Windows, `convert.rs` é o conversor D3D11. No Linux, `video_linux.rs` ocupa o mesmo
// nome (Gpu, Converted, WaitStats), com EGL e CUDA.
#[cfg(windows)]
mod convert;
#[cfg(not(windows))]
#[path = "video_linux.rs"]
mod convert;
#[cfg(windows)]
mod d3d11_device;
mod encode;
#[cfg(windows)]
mod encode_mf;
mod encode_nvenc;
mod encoder_recovery;
mod fps_controller;
pub(crate) mod host;
mod host_slots;
mod live_heartbeat;
mod live_pacer;
pub(crate) mod live_tap;
#[cfg(windows)]
mod loopback;
#[cfg(not(windows))]
#[path = "loopback_linux.rs"]
mod loopback;
mod opus;
mod pacer;
#[cfg(target_os = "linux")]
mod pipewire_linux;
mod preview;
pub(crate) mod relay_node;
mod rate;
mod schedule;
#[cfg(windows)]
mod session;
#[cfg(not(windows))]
#[path = "session_linux.rs"]
mod session;
mod sinal_trace;
mod srflx_keeper;
pub(crate) mod synthetic_host;
pub(crate) mod signal;
mod still_sharpen;
pub(crate) mod stats;
mod stun;
mod turn;
pub(crate) mod usage;
mod viewers;
mod webrtc;

pub(crate) use session::{
    latest, mbps, mbps_i, print_wait_summary, sim, Session, FIRST_FRAME_WAIT, STOP,
};

pub fn bind_signal_app(app: tauri::AppHandle) {
    signal::bind_app(app);
}
