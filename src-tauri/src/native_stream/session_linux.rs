//! Sessão da transmissão no Linux. Mesmos nomes de `session.rs` do Windows, para
//! `host.rs`, `webrtc.rs` e os testes de simulação compilarem.
//!
//! Hoje `run_in_room` abre a fonte pelo ponto único de `video_linux.rs`. Como a fonte
//! ainda não existe, o erro volta ao boot do `host` e o app segue no modo do navegador.
//! O laço de encode e o WebRTC do Windows não são ligados aqui até a captura do Linux
//! existir: o resto do motor compila e é testado por `cargo test`.

use std::sync::atomic::{AtomicBool, AtomicU32};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use super::audio_switch;
use super::convert::Gpu;
use super::convert::{self as video_linux, SourceRequest, VIDEO_UNAVAILABLE};

pub(crate) const FIRST_FRAME_WAIT: Duration = Duration::from_secs(15);

pub(crate) static STOP: AtomicBool = AtomicBool::new(false);

pub(crate) static ROOM_SESSION: Mutex<Option<Arc<Session>>> = Mutex::new(None);

/// Quadro publicado para o laço de encode. Mesmos campos do Windows.
#[derive(Clone)]
pub(crate) struct Published {
    pub(crate) seq: u64,
    pub(crate) slot: usize,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) capture_ms: f64,
    pub(crate) convert_ms: f64,
    pub(crate) wait_ms: f64,
    pub(crate) color_limited: bool,
    /// Relógio de captura, em unidades de 100 ns.
    pub(crate) capture_100ns: i64,
    pub(crate) arrived: Instant,
}

/// Estado da sessão que o laço de encode e o WebRTC leem. Os campos são os que o
/// `webrtc.rs` usa; a captura do Linux vai preencher `latest` quando existir.
pub(crate) struct Session {
    pub(crate) fatal: Mutex<Option<String>>,
    /// Ritmo alvo da captura; o controlador de FPS atualiza ao vivo.
    pub(crate) target_fps: Arc<AtomicU32>,
    /// Canal para trocar a fonte de áudio.
    pub(crate) audio_switch: Mutex<Option<mpsc::Sender<audio_switch::Command>>>,
    latest: Mutex<Option<Published>>,
}

/// Janela ou monitor da sala e as opções do boot, vindas do app.
pub(crate) struct RoomShare {
    pub kind: String,
    pub source_id: u32,
    pub capture_audio: bool,
    pub room_code: String,
    pub nickname: String,
    pub password: Option<String>,
    pub signal: String,
    pub client_id: String,
    /// `auto`, `30` ou `60`.
    pub fps_mode: String,
    /// Teto de altura do vídeo (720 ou 1080).
    pub target_height: u32,
}

/// Troca a resolução da transmissão ativa. Sem sessão no Linux, responde que não há transmissão.
pub(crate) fn request_target_height(height: u32) -> Result<(), String> {
    let _ = height;
    ROOM_SESSION
        .lock()
        .expect("room")
        .clone()
        .map(|_| ())
        .ok_or_else(|| "Nenhuma transmissão nativa ativa.".to_string())
}

/// Troca de fonte pelo app. Sem captura do Linux, devolve indisponível.
pub(crate) fn request_source_switch(kind: String, source_id: u32, capture_audio: bool) -> Result<(), String> {
    let _ = (kind, source_id, capture_audio);
    ROOM_SESSION
        .lock()
        .expect("room")
        .clone()
        .ok_or_else(|| "Nenhuma transmissão nativa ativa.".to_string())?;
    Err(VIDEO_UNAVAILABLE.into())
}

/// Sem transmissão sintética de QA no Linux.
pub(crate) fn run_synthetic_in_room(share: RoomShare) -> Result<(), String> {
    let _ = share;
    Err(VIDEO_UNAVAILABLE.into())
}

/// Boot da transmissão no Linux: abre a fonte. Hoje a abertura sempre falha com
/// `VIDEO_UNAVAILABLE`; se um dia abrir, o laço de encode ainda não está ligado e a
/// mensagem diz isso, sem deixar a live subir pela metade.
pub(crate) fn run_in_room(share: RoomShare) -> Result<(), String> {
    let fps = if share.fps_mode.trim() == "60" { 60 } else { 30 };
    let request = SourceRequest {
        kind: share.kind.clone(),
        source_id: share.source_id,
        target_height: share.target_height,
        fps,
    };
    let source = video_linux::open_source(&request)?;
    drop(source);
    Err("A transmissão nativa do Linux abriu a fonte, mas o encode ainda não está ligado.".into())
}

pub(crate) fn latest(session: &Session) -> Option<Published> {
    session.latest.lock().expect("latest").clone()
}

/// Sem medição de espera pela GPU no Linux: nada é impresso em vez de zero inventado.
pub(crate) fn print_wait_summary(_gpu: &Gpu) {}

pub(crate) fn mbps(bps: f64) -> String {
    format!("{:.1}", bps / 1_000_000.0)
}

pub(crate) fn mbps_i(bps: i64) -> String {
    mbps(bps as f64)
}

pub(crate) fn sim(value: bool) -> &'static str {
    if value {
        "sim"
    } else {
        "não"
    }
}

#[cfg(test)]
pub(crate) fn test_session_arc() -> Arc<Session> {
    Arc::new(Session {
        fatal: Mutex::new(None),
        target_fps: Arc::new(AtomicU32::new(30)),
        audio_switch: Mutex::new(None),
        latest: Mutex::new(None),
    })
}
