//! Transmissão nativa, item 1 do plano de entrega (fase 3.4).
//!
//! Captura WGC, conversão NV12, NVENC direto ou Media Foundation, vários
//! espectadores no str0m, política de bitrate, proteção de fila, áudio Opus
//! e a sinalização da sala. O seletor do app, com a opção beta ligada, chama
//! `host`. Sem FFmpeg e sem a página HTTP de teste.

#![allow(dead_code)]

mod audio;
mod audio_switch;
mod clock;
mod convert;
mod d3d11_device;
mod encode;
mod encode_mf;
mod encode_nvenc;
mod encoder_recovery;
mod fps_controller;
pub(crate) mod host;
mod host_slots;
mod live_heartbeat;
mod live_pacer;
pub(crate) mod live_tap;
mod loopback;
mod opus;
mod pacer;
mod preview;
pub(crate) mod relay_node;
mod rate;
mod schedule;
mod session;
mod sinal_trace;
mod srflx_keeper;
pub(crate) mod synthetic_host;
mod signal;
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
