//! Liga o seletor do app à transmissão da sala.
//!
//! A thread da sessão fica aqui. `start` só volta quando o encoder abriu, ou com o
//! erro. `stop` pede o fim e espera a thread sair.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use super::session::{self, RoomShare, STOP};
use super::signal::ToRtc;
use super::webrtc;

static HOST: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

const LOCAL_PREVIEW_WAIT: Duration = Duration::from_secs(5);
const BOOT_WAIT: Duration = Duration::from_secs(25);
/// Quanto `stop` espera a thread da sessão sair. Passado disso o app segue e a thread
/// termina sozinha; travar aqui congelaria o botão de parar.
const STOP_WAIT: Duration = Duration::from_secs(8);

fn synthetic_qa_share(share: RoomShare) -> RoomShare {
    let mut share = share;
    share.capture_audio = false;
    share
}

/// A live chegou a entrar na sala. Erro depois disso derruba a live e precisa avisar o app.
static BOOTED: AtomicBool = AtomicBool::new(false);
/// A pessoa (ou o app) pediu para parar: o fim não é falha.
static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);
/// Em que etapa o boot está. Vai na mensagem de timeout para não perder a causa real.
static BOOT_STAGE: Mutex<&'static str> = Mutex::new("iniciando");

pub(crate) fn set_boot_stage(stage: &'static str) {
    *BOOT_STAGE.lock().unwrap_or_else(|e| e.into_inner()) = stage;
}

fn boot_stage() -> &'static str {
    *BOOT_STAGE.lock().unwrap_or_else(|e| e.into_inner())
}

fn panic_text(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(text) = payload.downcast_ref::<&str>() {
        (*text).to_string()
    } else if let Some(text) = payload.downcast_ref::<String>() {
        text.clone()
    } else {
        "pânico desconhecido".into()
    }
}

pub fn start(share: RoomShare) -> Result<(), String> {
    stop();
    BOOTED.store(false, Ordering::SeqCst);
    STOP_REQUESTED.store(false, Ordering::SeqCst);
    set_boot_stage("iniciando");
    super::preview::reset_audience();
    super::preview::mark_stream_started();
    super::stats::clear_pipeline_error();
    super::stats::clear();
    STOP.store(false, std::sync::atomic::Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    webrtc::arm_boot(tx);
    let synthetic_qa = super::synthetic_host::enabled();
    if synthetic_qa {
        eprintln!("[encode-poc] host: fonte sintética H.264+Opus (sem WGC/D3D11/WASAPI)");
    }
    let share = if synthetic_qa { synthetic_qa_share(share) } else { share };
    let handle = thread::Builder::new()
        .name("native-stream".into())
        .spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                if synthetic_qa {
                    session::run_synthetic_in_room(share)
                } else {
                    session::run_in_room(share)
                }
            }))
            .unwrap_or_else(|payload| {
                Err(format!(
                    "A transmissão nativa travou de forma inesperada: {}",
                    panic_text(payload.as_ref())
                ))
            });
            if let Err(err) = result {
                eprintln!("[encode-poc] transmissão nativa: {err}");
                // Qualquer saída antes do encoder abrir precisa acordar o boot com o erro
                // real, senão o host espera os 25 s e mostra só o timeout genérico.
                webrtc::report_boot(Err(err.clone()));
                // Caiu sozinha, no meio da live (o boot já tinha dado certo e ninguém pediu
                // para parar): o app precisa sair do "ao vivo".
                if BOOTED.load(Ordering::SeqCst) && !STOP_REQUESTED.load(Ordering::SeqCst) {
                    super::signal::emit_share_failed(&err);
                }
            }
        })
        .map_err(|err| format!("thread da transmissão nativa: {err}"))?;
    *HOST.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);
    match rx.recv_timeout(BOOT_WAIT) {
        Ok(Ok(())) => {
            BOOTED.store(true, Ordering::SeqCst);
            super::signal::emit_stream_running(true);
            Ok(())
        }
        Ok(Err(err)) => {
            super::stats::set_pipeline_error(&err);
            super::signal::emit_stream_error(&err);
            stop();
            Err(err)
        }
        Err(_) => {
            let err = format!(
                "A transmissão nativa não entrou na sala a tempo (etapa: {}).",
                boot_stage()
            );
            super::stats::set_pipeline_error(&err);
            super::signal::emit_stream_error(&err);
            stop();
            Err(err)
        }
    }
}

pub fn stop() {
    STOP_REQUESTED.store(true, Ordering::SeqCst);
    STOP.store(true, std::sync::atomic::Ordering::SeqCst);
    let handle = HOST.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(handle) = handle {
        join_with_timeout(handle, STOP_WAIT);
    }
    super::signal::disarm_host_to_rtc();
    super::signal::emit_stream_running(false);
    super::stats::clear();
}

/// Espera a thread por `wait`. Se estourar, desiste e deixa a thread terminar sozinha.
fn join_with_timeout(handle: JoinHandle<()>, wait: Duration) {
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let waiter = thread::Builder::new().name("native-stream-stop".into()).spawn(move || {
        let _ = handle.join();
        let _ = done_tx.send(());
    });
    match waiter {
        Ok(_) => {
            if done_rx.recv_timeout(wait).is_err() {
                eprintln!("[encode-poc] stop: a thread da sessão não saiu em {wait:?}; seguindo sem esperar");
            }
        }
        Err(err) => eprintln!("[encode-poc] stop: thread de espera: {err}"),
    }
}

/// Transmissão nativa do host (thread str0m) ainda ativa neste processo.
pub fn has_active_host() -> bool {
    HOST.lock().unwrap_or_else(|e| e.into_inner()).is_some() && !STOP.load(std::sync::atomic::Ordering::Relaxed)
}

#[tauri::command]
pub fn native_stream_stats() -> Option<super::stats::NativeStreamReport> {
    super::stats::current()
}

/// RTT e perda por espectador, com o id da sala. Só para a eleição do relay.
#[tauri::command]
pub fn native_viewer_paths() -> Vec<super::stats::PeerPath> {
    super::stats::peer_paths()
}

/// Liga/desliga a prévia ao vivo do próprio transmissor (evento `broadcaster-preview`).
#[tauri::command]
pub fn set_native_broadcast_preview(active: bool, expanded: Option<bool>) {
    super::preview::set_live_preview(active, expanded.unwrap_or(false));
}

/// Prévia com a qualidade real: a janela manda uma offer só de vídeo e recebe os mesmos
/// quadros H.264 que os espectadores.
#[tauri::command]
pub async fn open_local_preview(id: String, sdp: String) -> Result<String, String> {
    let key = local_preview_key(&id)?;
    if !has_active_host() {
        return Err("Nenhuma transmissão nativa ativa.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (reply, answer) = mpsc::channel();
        if !super::signal::send_to_host(ToRtc::LocalPreview { key, sdp, reply }) {
            return Err("Nenhuma transmissão nativa ativa.".to_string());
        }
        answer
            .recv_timeout(LOCAL_PREVIEW_WAIT)
            .map_err(|_| "A transmissão não respondeu à prévia.".to_string())?
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn close_local_preview(id: String) -> Result<(), String> {
    let peer = local_preview_key(&id)?;
    super::signal::send_to_host(ToRtc::Left { peer });
    Ok(())
}

fn local_preview_key(id: &str) -> Result<String, String> {
    let key = format!("{}{id}", webrtc::LOCAL_PREVIEW_PREFIX);
    if id.is_empty() || !webrtc::valid_viewer_id(&key) {
        return Err("Identificador de prévia inválido.".into());
    }
    Ok(key)
}

#[tauri::command]
pub fn native_pipeline_error() -> Option<String> {
    super::stats::pipeline_error()
}

#[tauri::command]
pub async fn start_native_transmission(
    app: tauri::AppHandle,
    source_id: String,
    kind: String,
    capture_audio: bool,
    room_code: String,
    nickname: String,
    signal_url: String,
    password: Option<String>,
    client_id: Option<String>,
    fps_mode: Option<String>,
    target_height: Option<u32>,
) -> Result<(), String> {
    let synthetic_qa = super::synthetic_host::enabled();
    let capture_audio = if synthetic_qa {
        eprintln!("[encode-poc] start_native_transmission: TELINHA_SYNTHETIC_HOST=1 — sem captura WGC/WASAPI");
        false
    } else {
        capture_audio
    };
    let source_id = source_id
        .trim()
        .parse::<u32>()
        .map_err(|_| "Fonte de captura inválida.".to_string())?;
    let share = RoomShare {
        kind,
        source_id,
        capture_audio,
        room_code,
        nickname,
        password,
        signal: signal_url,
        client_id: client_id.unwrap_or_default(),
        fps_mode: fps_mode
            .filter(|mode| !mode.trim().is_empty())
            .unwrap_or_else(|| "auto".to_string()),
        target_height: super::schedule::target_height_from_choice(target_height),
    };
    super::signal::bind_app(app);
    tauri::async_runtime::spawn_blocking(move || start(share))
        .await
        .map_err(|err| err.to_string())?
}

/// Offer, answer e ICE que o socket do app recebeu para o encode.
#[tauri::command]
pub fn push_native_signal(message: String) {
    super::signal::push_app_signal(message);
}

#[tauri::command]
pub fn sync_native_relay_node(
    app: tauri::AppHandle,
    sharer_id: String,
    parent_id: String,
    child_peer_ids: Vec<String>,
    local_peer_id: Option<String>,
) -> Result<(), String> {
    // O nó relay emite answer/offer/ICE pelo evento `native-signal`. Num app que
    // nunca transmitiu o handle não existia e tudo isso sumia sem log.
    super::signal::bind_app(app);
    super::relay_node::sync_relay_node(
        sharer_id,
        parent_id,
        child_peer_ids,
        local_peer_id.unwrap_or_default(),
    )
}

#[tauri::command]
pub fn stop_native_relay_node(sharer_id: String) -> Result<(), String> {
    super::relay_node::stop_relay_node(sharer_id)
}

#[tauri::command]
pub fn push_native_relay_signal(message: String) -> Result<(), String> {
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(&message) {
        let sinal = super::sinal_trace::peek(&value);
        let kind = value.get("type").and_then(|v| v.as_str()).unwrap_or("-");
        super::sinal_trace::log("app-bridge", sinal, &format!("push_native_relay_signal type={kind}"));
    }
    super::relay_node::push_signal(message);
    Ok(())
}

#[tauri::command]
pub async fn stop_native_transmission() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(stop)
        .await
        .map_err(|err| err.to_string())
}

/// Resolução (720 ou 1080) da transmissão que já está no ar.
#[tauri::command]
pub fn set_native_resolution(target_height: u32) -> Result<(), String> {
    session::request_target_height(super::schedule::target_height_from_choice(Some(target_height)))
}

#[tauri::command]
pub async fn switch_native_capture(
    source_id: String,
    kind: String,
    capture_audio: Option<bool>,
) -> Result<(), String> {
    let source_id = source_id
        .trim()
        .parse::<u32>()
        .map_err(|_| "Fonte de captura inválida.".to_string())?;
    let capture_audio = capture_audio.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        session::request_source_switch(kind, source_id, capture_audio)
    })
        .await
        .map_err(|err| err.to_string())?
}
