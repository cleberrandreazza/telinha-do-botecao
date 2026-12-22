//! Sinalização da etapa `sala`: o mesmo WebSocket da Telinha, com o programa no papel
//! de quem transmite. O espectador continua sendo o site, que pede o stream e espera a offer.

use std::collections::HashSet;
use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

use crate::native_stream::schedule::DEFAULT_SIGNAL;
use crate::native_stream::usage::MachineLoad;
use crate::native_stream::STOP;

pub const SITE_ORIGIN: &str = "https://telinha-do-botecao.vercel.app";
pub const APP_SIGNAL_EVENT: &str = "native-signal";
pub const SHARE_ENDED_EVENT: &str = "native-share-ended";
pub const STREAM_ERROR_EVENT: &str = "native-stream-error";
pub const STREAM_PREVIEW_EVENT: &str = "native-stream-preview";
pub const STREAM_RUNNING_EVENT: &str = "native-stream-running";

struct AppBridge {
    generation: u64,
    tx: Sender<String>,
}

static APP: Mutex<Option<AppHandle>> = Mutex::new(None);
static BRIDGE: Mutex<Option<AppBridge>> = Mutex::new(None);
static HOST_TO_RTC: Mutex<Option<Sender<ToRtc>>> = Mutex::new(None);

pub fn arm_host_to_rtc(tx: &Sender<ToRtc>) {
    *HOST_TO_RTC.lock().expect("host_rtc") = Some(tx.clone());
}

pub fn disarm_host_to_rtc() {
    *HOST_TO_RTC.lock().expect("host_rtc") = None;
}

pub fn bind_app(app: AppHandle) {
    *APP.lock().expect("app") = Some(app);
}

/// A janela compartilhada sumiu. O app tira o status de transmitindo.
pub fn emit_share_ended() {
    let app = APP.lock().expect("app").clone();
    if let Some(app) = app {
        let _ = app.emit(SHARE_ENDED_EVENT, true);
    }
}

/// A transmissão caiu por erro (encoder, GPU) sem a pessoa parar. Sem este aviso o app
/// continuava "ao vivo" e quem entrava ficava esperando uma imagem que nunca chegava.
/// O payload é o motivo, para o app não dizer que a janela fechou.
pub fn emit_share_failed(reason: &str) {
    let app = APP.lock().expect("app").clone();
    if let Some(app) = app {
        let _ = app.emit(SHARE_ENDED_EVENT, reason);
    }
}

pub fn emit_stream_error(message: &str) {
    let app = APP.lock().expect("app").clone();
    if let Some(app) = app {
        let _ = app.emit(STREAM_ERROR_EVENT, message);
    }
}

/// O app marca o host nativo como AO VIVO (`running: true` no payload).
pub fn emit_stream_running(running: bool) {
    let app = APP.lock().expect("app").clone();
    if let Some(app) = app {
        let _ = app.emit(STREAM_RUNNING_EVENT, json!({ "running": running }));
    }
}

/// O transmissor nativo também mostra hover/preview no próprio app via WebView.
pub fn emit_stream_preview(json: &str) {
    let Ok(value) = serde_json::from_str::<Value>(json) else {
        return;
    };
    let app = APP.lock().expect("app").clone();
    if let Some(app) = app {
        let _ = app.emit(
            STREAM_PREVIEW_EVENT,
            json!({
                "type": "stream-preview",
                "dataUrl": value.get("dataUrl").cloned().unwrap_or(Value::Null),
                "width": value.get("width").cloned().unwrap_or(Value::Null),
                "height": value.get("height").cloned().unwrap_or(Value::Null),
                "fps": value.get("fps").cloned().unwrap_or(Value::Null),
            }),
        );
    }
}

/// Quadro da prévia ao vivo do próprio transmissor (modal "Sua tela ao vivo").
pub fn emit_broadcaster_preview(data_url: &str, width: u32, height: u32) {
    let app = APP.lock().expect("app").clone();
    if let Some(app) = app {
        let _ = app.emit(
            "broadcaster-preview",
            json!({ "dataUrl": data_url, "width": width, "height": height }),
        );
    }
}

/// Entrega um pedido da prévia local à thread do str0m. Falso sem transmissão ativa.
pub fn send_to_host(message: ToRtc) -> bool {
    HOST_TO_RTC
        .lock()
        .expect("host_rtc")
        .as_ref()
        .is_some_and(|tx| tx.send(message).is_ok())
}

pub fn push_app_signal(message: String) {
    if let Ok(value) = serde_json::from_str::<Value>(&message) {
        if value.get("purpose").and_then(Value::as_str) == Some("native-relay") {
            super::relay_node::push_signal(message.clone());
        }
        if super::host::has_active_host() {
            if let Some(to_rtc) = host_rtc_from_relay_app_signal(&value) {
                if let Some(tx) = HOST_TO_RTC.lock().expect("host_rtc").as_ref() {
                    let _ = tx.send(to_rtc);
                }
            }
        }
    }
    if route_relay_app_signal(&message) {
        return;
    }
    let tx = BRIDGE.lock().expect("bridge").as_ref().map(|bridge| bridge.tx.clone());
    if let Some(tx) = tx {
        let _ = tx.send(message);
    }
}

/// Answer/ICE `native-relay` que o bridge recusa no `dispatch`, mas o str0m do host precisa.
fn host_rtc_from_relay_app_signal(value: &Value) -> Option<ToRtc> {
    if value.get("purpose").and_then(Value::as_str) != Some("native-relay") {
        return None;
    }
    let kind = value.get("type").and_then(Value::as_str)?;
    match kind {
        "answer" => {
            let peer = value
                .get("from")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)?;
            let sdp = value.get("sdp").and_then(session_sdp)?;
            Some(ToRtc::Answer {
                peer,
                sdp,
                sinal: value.get("sinal").and_then(Value::as_u64).unwrap_or(0),
            })
        }
        "ice-candidate" => {
            let peer = value
                .get("from")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)?;
            let candidate = value.get("candidate").and_then(candidate_line)?;
            Some(ToRtc::Ice { peer, candidate })
        }
        _ => None,
    }
}

pub fn app_handle() -> Option<AppHandle> {
    APP.lock().expect("app").clone()
}

fn route_relay_app_signal(message: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(message) else {
        return false;
    };
    let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "update-relay-tree" {
        if let Some(tx) = BRIDGE.lock().expect("bridge").as_ref().map(|bridge| bridge.tx.clone()) {
            let _ = tx.send(message.to_string());
        }
        return true;
    }
    if kind == "relay-keyframe-request" || kind == "relay-path-ready" {
        if let Some(tx) = BRIDGE.lock().expect("bridge").as_ref().map(|bridge| bridge.tx.clone()) {
            let _ = tx.send(message.to_string());
        }
        return true;
    }
    false
}
const HEARTBEAT: Duration = Duration::from_secs(20);
const TELEMETRY_EVERY: Duration = Duration::from_secs(2);
const READ_SLICE: Duration = Duration::from_millis(500);
const ROOM_WAIT: Duration = Duration::from_secs(30);
const CHAT_MAX_CHARS: usize = 500;

pub fn room_link(code: &str) -> String {
    format!("{SITE_ORIGIN}/{code}")
}

pub fn validate_signal_url(url: &str) -> Result<(), String> {
    if url.starts_with("wss://") || url.starts_with("ws://") {
        Ok(())
    } else {
        Err("--sinal precisa começar com ws:// ou wss://".into())
    }
}

/// O que a thread do str0m precisa fazer por causa de uma mensagem do servidor.
pub enum ToRtc {
    Watch { peer: String, transmission_id: Option<String>, link_id: Option<String> },
    Answer {
        peer: String,
        sdp: String,
        sinal: u64,
    },
    Ice { peer: String, candidate: String },
    Left { peer: String },
    /// Espectadores que o host pode alimentar diretamente. `None` libera todos.
    UpdateRelayTree {
        allowed_direct_peers: Option<Vec<String>>,
        pending_disconnects: Vec<(String, String)>,
    },
    /// O espectador atrás do relay já recebeu vídeo; o host pode cortar o direto.
    RelayPathReady { peer: String },
    /// PLI de um filho do relay pedindo IDR ao host.
    RelayKeyframeRequest { peer: String },
    /// Offer da prévia de quem transmite: recebe o mesmo H.264 dos espectadores, sem passar
    /// pela sala. Sai com `Left`.
    LocalPreview {
        key: String,
        sdp: String,
        reply: Sender<Result<String, String>>,
    },
}

/// Offer e candidato que a thread do str0m devolve para o WebSocket.
pub enum FromRtc {
    Offer { peer: String, sdp: String, transmission_id: Option<String>, link_id: Option<String> },
    Ice { peer: String, mid: String, candidate: String, link_id: Option<String> },
}

pub fn hello_message() -> String {
    json!({
        "type": "hello",
        "clientType": "web",
        "isDesktop": false
    })
    .to_string()
}

pub fn create_room_message() -> String {
    json!({
        "type": "create-room",
        "nickname": "encode-poc",
        "isDesktop": false
    })
    .to_string()
}

/// Entra na sala que o app já abriu. `isDesktop` fica falso de propósito: o
/// servidor só cobra versão do app quando o cliente se anuncia como desktop.
pub fn join_room_message(
    code: &str,
    nickname: &str,
    password: Option<&str>,
    client_id: Option<&str>,
) -> String {
    let mut message = json!({
        "type": "join-room",
        "code": code,
        "nickname": nickname,
        "isDesktop": false,
        "clientType": "web",
        "encoder": true
    });
    if let Some(password) = password.filter(|password| !password.is_empty()) {
        message["password"] = json!(password);
    }
    if let Some(client_id) = client_id.filter(|client_id| !client_id.is_empty()) {
        message["clientId"] = json!(client_id);
    }
    message.to_string()
}

static DIAGNOSTIC_ID_SEQUENCE: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(1);

fn diagnostic_id(prefix: &str) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sequence = DIAGNOSTIC_ID_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{prefix}-{nanos:x}-{:x}-{sequence:x}", std::process::id())
}

pub fn start_sharing_message(transmission_id: &str) -> String {
    json!({"type": "start-sharing", "transmissionId": transmission_id}).to_string()
}

pub fn heartbeat_message() -> String {
    json!({"type": "heartbeat"}).to_string()
}

pub fn offer_message(peer: &str, sdp: &str, transmission_id: Option<&str>, link_id: Option<&str>) -> String {
    let sinal = super::sinal_trace::next();
    super::sinal_trace::log("host", sinal, &format!("offer enviada peer={peer}"));
    let mut message = json!({
        "type": "offer",
        "to": peer,
        "sinal": sinal,
        "sdp": { "type": "offer", "sdp": sdp }
    });
    if let Some(id) = transmission_id { message["transmissionId"] = json!(id); }
    if let Some(id) = link_id { message["linkId"] = json!(id); }
    message.to_string()
}

/// `linkRole` é o papel de quem recebe. Nós somos o sender, então o site aplica no receiver.
pub fn ice_message(peer: &str, mid: &str, candidate: &str, link_id: Option<&str>) -> String {
    let mut message = json!({
        "type": "ice-candidate",
        "to": peer,
        "candidate": {
            "candidate": candidate,
            "sdpMid": mid,
            "sdpMLineIndex": 0
        },
        "linkRole": "receiver"
    });
    if let Some(id) = link_id { message["linkId"] = json!(id); }
    message.to_string()
}

#[derive(Debug)]
pub enum Incoming {
    RoomCreated { code: String, peer_id: String },
    RoomJoined { code: String, peer_id: String, peers: Vec<String> },
    /// Entrada na sala: preview imediato, sem offer (o espectador pede com `stream-requested`).
    PeerJoined { peer: String },
    Watch { peer: String, transmission_id: Option<String>, link_id: Option<String> },
    Answer { peer: String, sdp: String },
    Ice { peer: String, candidate: String },
    Left { peer: String },
    Error { message: String },
    /// Mensagem de chat aceita. Quem exibe é o app; este peer não reenvia.
    Chat { from: String, nickname: String, text: String, ts: u64 },
    ChatHistory { count: usize },
    /// Anúncio de carga de outro peer. Não vira plano de relay.
    Telemetry,
    /// Relay fica para a fase 3b. O host não entra na árvore nem atrás de um relay.
    RelayRefused { kind: String },
    /// Mensagem que o site conhece e esta etapa não responde.
    Unanswered { kind: String },
    Ignore,
}

pub fn parse_incoming(text: &str) -> Incoming {
    let value: Value = match serde_json::from_str(text) {
        Ok(value) => value,
        Err(_) => return Incoming::Ignore,
    };
    let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "room-created" => {
            let Some(code) = value.get("code").and_then(Value::as_str) else {
                return Incoming::Error {
                    message: "room-created sem código".into(),
                };
            };
            let Some(peer_id) = value.get("peerId").and_then(Value::as_str) else {
                return Incoming::Error {
                    message: "room-created sem peerId".into(),
                };
            };
            Incoming::RoomCreated {
                code: code.to_string(),
                peer_id: peer_id.to_string(),
            }
        }
        "room-joined" => {
            let Some(code) = value.get("code").and_then(Value::as_str) else {
                return Incoming::Error {
                    message: "room-joined sem código".into(),
                };
            };
            let Some(peer_id) = value.get("peerId").and_then(Value::as_str) else {
                return Incoming::Error {
                    message: "room-joined sem peerId".into(),
                };
            };
            Incoming::RoomJoined {
                code: code.to_string(),
                peer_id: peer_id.to_string(),
                peers: peer_ids(&value),
            }
        }
        "peer-joined" => match joined_peer_id(&value) {
            Some(peer) => Incoming::PeerJoined {
                peer: peer.to_string(),
            },
            None => Incoming::Ignore,
        },
        "stream-requested" => {
            let from = value.get("from").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty());
            match from {
                Some(peer) => Incoming::Watch {
                    peer: peer.to_string(),
                    transmission_id: value.get("transmissionId").and_then(Value::as_str).filter(|id| id.len() <= 128).map(str::to_string),
                    link_id: value.get("linkId").and_then(Value::as_str).filter(|id| id.len() <= 128).map(str::to_string),
                },
                None => Incoming::Ignore,
            }
        }
        "stop-watching" => {
            let from = value.get("from").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty());
            match from {
                Some(peer) => Incoming::Left {
                    peer: peer.to_string(),
                },
                None => Incoming::Ignore,
            }
        }
        "answer" => {
            if matches!(
                value.get("purpose").and_then(Value::as_str),
                Some("relay-fanout") | Some("native-relay")
            ) {
                return Incoming::RelayRefused {
                    kind: format!("answer purpose={}", value.get("purpose").and_then(Value::as_str).unwrap_or("?")),
                };
            }
            let Some(peer) = value.get("from").and_then(Value::as_str) else {
                return Incoming::Ignore;
            };
            let Some(sdp) = value.get("sdp").and_then(session_sdp) else {
                return Incoming::Ignore;
            };
            Incoming::Answer {
                peer: peer.to_string(),
                sdp,
            }
        }
        "offer" => {
            if matches!(
                value.get("purpose").and_then(Value::as_str),
                Some("relay-fanout") | Some("native-relay")
            ) {
                Incoming::RelayRefused {
                    kind: format!("offer purpose={}", value.get("purpose").and_then(Value::as_str).unwrap_or("?")),
                }
            } else {
                Incoming::Unanswered {
                    kind: "offer".into(),
                }
            }
        }
        "ice-candidate" => {
            if value.get("linkRole").and_then(Value::as_str) == Some("relay") {
                return Incoming::RelayRefused {
                    kind: "ice-candidate linkRole=relay".into(),
                };
            }
            let Some(peer) = value.get("from").and_then(Value::as_str) else {
                return Incoming::Ignore;
            };
            let Some(candidate) = value.get("candidate").and_then(candidate_line) else {
                return Incoming::Ignore;
            };
            Incoming::Ice {
                peer: peer.to_string(),
                candidate,
            }
        }
        "peer-left" => match value.get("peerId").and_then(Value::as_str) {
            Some(peer) => Incoming::Left {
                peer: peer.to_string(),
            },
            None => Incoming::Ignore,
        },
        "error" => Incoming::Error {
            message: value
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("erro sem mensagem")
                .to_string(),
        },
        "heartbeat-ack" | "room-notice" | "presence-stats" | "sharing-started" | "sharing-stopped" => {
            Incoming::Ignore
        }
        "chat-message" => match room_chat(&value) {
            Some(chat) => Incoming::Chat {
                from: chat.0,
                nickname: chat.1,
                text: chat.2,
                ts: chat.3,
            },
            None => Incoming::Ignore,
        },
        "chat-history" => {
            let count = value
                .get("messages")
                .and_then(Value::as_array)
                .map(|items| items.iter().filter(|item| room_chat(item).is_some()).count())
                .unwrap_or(0);
            Incoming::ChatHistory { count }
        }
        "peer-telemetry" => {
            if telemetry_complete(&value) {
                Incoming::Telemetry
            } else {
                Incoming::Ignore
            }
        }
        "relay-plan" => Incoming::RelayRefused {
            kind: "relay-plan".into(),
        },
        other => Incoming::Unanswered {
            kind: other.to_string(),
        },
    }
}

/// Tira controle, apara e corta em 500 caracteres. Vazio não vira mensagem.
pub fn sanitize_chat(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .filter(|ch| {
            let code = *ch as u32;
            !((code <= 0x09) || (0x0B..=0x1F).contains(&code) || code == 0x7F)
        })
        .collect();
    cleaned.trim().chars().take(CHAT_MAX_CHARS).collect()
}

/// Mensagem de chat no formato do servidor. `None` quando o texto some na limpeza.
pub fn chat_message(text: &str, client_id: Option<&str>) -> Option<String> {
    let text = sanitize_chat(text);
    if text.is_empty() {
        return None;
    }
    let mut message = json!({
        "type": "chat-message",
        "text": text
    });
    if let Some(client_id) = client_id.map(str::trim).filter(|id| !id.is_empty()) {
        message["clientId"] = json!(client_id.chars().take(64).collect::<String>());
    }
    Some(message.to_string())
}

/// Anúncio de carga deste host/transmissor ou relay ativo.
pub fn telemetry_message(cpu_percent: f64, upload_kbps: f64) -> String {
    telemetry_payload(
        cpu_percent,
        upload_kbps,
        super::relay_node::active_relay_children(),
        super::relay_node::active_relayed_streams(),
    )
}

/// Os contadores do relay são globais; por parâmetro, o teste não disputa com os de `relay_node`.
fn telemetry_payload(
    cpu_percent: f64,
    upload_kbps: f64,
    active_children: u8,
    active_relayed_streams: u8,
) -> String {
    json!({
        "type": "peer-telemetry",
        "rttMs": 0,
        "jitterMs": 0,
        "loss": 0,
        "uploadKbps": upload_kbps,
        "cpuPercent": cpu_percent,
        "activeChildren": active_children,
        "isDesktop": true,
        "isCurrentlyBroadcasting": active_relayed_streams == 0,
        "activeRelayedStreams": active_relayed_streams
    })
    .to_string()
}

fn room_chat(value: &Value) -> Option<(String, String, String, u64)> {
    let text = sanitize_chat(value.get("text").and_then(Value::as_str).unwrap_or(""));
    if text.is_empty() {
        return None;
    }
    Some((
        value.get("from").and_then(Value::as_str).unwrap_or("").to_string(),
        value.get("nickname").and_then(Value::as_str).unwrap_or("").to_string(),
        text,
        value.get("ts").and_then(Value::as_u64).unwrap_or(0),
    ))
}

/// Quem já está na sala, ou quem acabou de entrar, precisa de offer enquanto a captura nativa está no ar.
fn peer_ids(value: &Value) -> Vec<String> {
    let Some(items) = value.get("peers").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut peers = Vec::new();
    for item in items {
        let Some(id) = item.get("id").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()) else {
            continue;
        };
        if peers.iter().any(|peer: &String| peer == id) {
            continue;
        }
        peers.push(id.to_string());
    }
    peers
}

fn joined_peer_id(value: &Value) -> Option<&str> {
    value
        .get("peer")
        .and_then(|peer| peer.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
}

/// Peers que devem receber offer. A própria entrada (`peer_id` do room-joined) fica de fora.
pub(crate) fn offer_peers(message: &Incoming) -> Vec<String> {
    match message {
        Incoming::Watch { peer, .. } => vec![peer.clone()],
        Incoming::RoomJoined { peer_id, peers, .. } => peers
            .iter()
            .filter(|peer| peer.as_str() != peer_id.as_str())
            .cloned()
            .collect(),
        _ => Vec::new(),
    }
}

fn telemetry_complete(value: &Value) -> bool {
    ["rttMs", "jitterMs", "loss", "uploadKbps", "cpuPercent"]
        .iter()
        .all(|key| value.get(*key).and_then(Value::as_f64).is_some_and(|n| n.is_finite()))
}

fn session_sdp(value: &Value) -> Option<String> {
    value
        .as_str()
        .or_else(|| value.get("sdp").and_then(Value::as_str))
        .filter(|sdp| !sdp.is_empty())
        .map(str::to_string)
}

fn candidate_line(value: &Value) -> Option<String> {
    let text = value
        .as_str()
        .or_else(|| value.get("candidate").and_then(Value::as_str))?;
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let line = text.strip_prefix("a=").unwrap_or(text);
    if line.starts_with("candidate:") {
        Some(line.to_string())
    } else {
        Some(format!("candidate:{line}"))
    }
}

/// A sala já está aberta no WebView. Offer e ICE saem por evento; o app devolve answer e pedido.
pub fn serve_app(to_rtc: Sender<ToRtc>, from_rtc: Receiver<FromRtc>) -> Result<(), String> {
    let app = APP
        .lock()
        .expect("app")
        .clone()
        .ok_or("O app não está ligado à transmissão nativa.")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let generation = {
        let mut slot = BRIDGE.lock().expect("bridge");
        let next = slot.as_ref().map(|bridge| bridge.generation.saturating_add(1)).unwrap_or(1);
        *slot = Some(AppBridge { generation: next, tx });
        next
    };
    arm_host_to_rtc(&to_rtc);
    eprintln!("[encode-poc] sinalização pelo socket do app");
    thread::spawn(move || run_app_bridge(app, generation, rx, to_rtc, from_rtc));
    Ok(())
}

fn bridge_current(generation: u64) -> bool {
    BRIDGE.lock().expect("bridge").as_ref().map(|bridge| bridge.generation) == Some(generation)
}

fn run_app_bridge(
    app: AppHandle,
    generation: u64,
    inbound: Receiver<String>,
    to_rtc: Sender<ToRtc>,
    from_rtc: Receiver<FromRtc>,
) {
    let mut unanswered = HashSet::new();
    loop {
        if STOP.load(std::sync::atomic::Ordering::SeqCst) || !bridge_current(generation) {
            break;
        }
        match inbound.recv_timeout(READ_SLICE) {
            Ok(text) => dispatch(&text, &to_rtc, &mut unanswered),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        pump_app_preview();
        if pump_app(&app, &from_rtc).is_err() {
            break;
        }
    }
    let mut slot = BRIDGE.lock().expect("bridge");
    if slot.as_ref().map(|bridge| bridge.generation) == Some(generation) {
        *slot = None;
        disarm_host_to_rtc();
    }
}

fn pump_app_preview() {
    super::preview::flush_burst_from_last_frame();
    while let Some(text) = super::preview::drain_pending_json() {
        emit_stream_preview(&text);
    }
}

fn pump_app(app: &AppHandle, from_rtc: &Receiver<FromRtc>) -> Result<(), ()> {
    loop {
        match from_rtc.try_recv() {
            Ok(FromRtc::Offer { peer, sdp, transmission_id, link_id }) => {
                app.emit(APP_SIGNAL_EVENT, offer_message(&peer, &sdp, transmission_id.as_deref(), link_id.as_deref())).map_err(|_| ())?;
            }
            Ok(FromRtc::Ice { peer, mid, candidate, link_id }) => {
                app.emit(APP_SIGNAL_EVENT, ice_message(&peer, &mid, &candidate, link_id.as_deref()))
                    .map_err(|_| ())?;
            }
            Err(TryRecvError::Empty) => return Ok(()),
            Err(TryRecvError::Disconnected) => return Err(()),
        }
    }
}

/// Entra numa sala já aberta pelo app e passa a retransmitir offer, answer e ICE.
pub fn serve_room(
    url: &str,
    code: &str,
    nickname: &str,
    password: Option<&str>,
    client_id: Option<&str>,
    to_rtc: Sender<ToRtc>,
    from_rtc: Receiver<FromRtc>,
) -> Result<(), String> {
    let url = if url.is_empty() { DEFAULT_SIGNAL } else { url };
    validate_signal_url(url)?;
    let mut socket = dial(url)?;
    send_text(&mut socket, hello_message())?;
    send_text(&mut socket, join_room_message(code, nickname, password, client_id))?;
    let (joined, peer_id, already) = wait_joined(&mut socket, code)?;
    eprintln!("[encode-poc] sala {joined} peer={peer_id}");
    let transmission_id = diagnostic_id("tx");
    send_text(&mut socket, start_sharing_message(&transmission_id))?;
    let waiting = Incoming::RoomJoined {
        code: joined.clone(),
        peer_id: peer_id.clone(),
        peers: already,
    };
    for peer in offer_peers(&waiting) {
        let link_id = diagnostic_id("link");
        let _ = to_rtc.send(ToRtc::Watch {
            peer,
            transmission_id: Some(transmission_id.clone()),
            link_id: Some(link_id),
        });
    }
    arm_host_to_rtc(&to_rtc);
    arm_timeout(&socket, Some(READ_SLICE));
    thread::spawn(move || run_socket(socket, to_rtc, from_rtc));
    Ok(())
}

/// Conecta, cria a sala, imprime o link e passa a retransmitir offer, answer e ICE.
pub fn serve(
    url: &str,
    to_rtc: Sender<ToRtc>,
    from_rtc: Receiver<FromRtc>,
) -> Result<(), String> {
    let url = if url.is_empty() { DEFAULT_SIGNAL } else { url };
    validate_signal_url(url)?;
    let mut socket = dial(url)?;
    send_text(&mut socket, hello_message())?;
    send_text(&mut socket, create_room_message())?;
    let (code, peer_id) = wait_room(&mut socket)?;
    eprintln!("[encode-poc] sala {code} peer={peer_id}");
    eprintln!("[encode-poc] link {}", room_link(&code));
    eprintln!(
        "[encode-poc] chat e peer-telemetry entram na sala. relay-plan, canal telinha-relay e relay-fanout ficam de fora: o host não é relay nem fica atrás de um."
    );
    let transmission_id = diagnostic_id("tx");
    send_text(&mut socket, start_sharing_message(&transmission_id))?;
    arm_host_to_rtc(&to_rtc);
    arm_timeout(&socket, Some(READ_SLICE));
    thread::spawn(move || run_socket(socket, to_rtc, from_rtc));
    Ok(())
}

fn dial(url: &str) -> Result<WebSocket<MaybeTlsStream<TcpStream>>, String> {
    let (socket, _) = tungstenite::connect(url).map_err(|err| format!("sinalização {url}: {err}"))?;
    Ok(socket)
}

fn wait_joined(
    socket: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    expected: &str,
) -> Result<(String, String, Vec<String>), String> {
    let (code, peer_id, peers) = wait_room_event(socket, true)?;
    if !code.eq_ignore_ascii_case(expected) {
        return Err(format!("sinalização entrou em {code}, não em {expected}"));
    }
    Ok((code, peer_id, peers))
}

fn wait_room(socket: &mut WebSocket<MaybeTlsStream<TcpStream>>) -> Result<(String, String), String> {
    let (code, peer_id, _) = wait_room_event(socket, false)?;
    Ok((code, peer_id))
}

fn wait_room_event(
    socket: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    joining: bool,
) -> Result<(String, String, Vec<String>), String> {
    let started = Instant::now();
    while started.elapsed() < ROOM_WAIT {
        match socket.read() {
            Ok(Message::Text(text)) => match parse_incoming(text.as_ref()) {
                Incoming::RoomCreated { code, peer_id } if !joining => return Ok((code, peer_id, Vec::new())),
                Incoming::RoomJoined { code, peer_id, peers } if joining => return Ok((code, peer_id, peers)),
                Incoming::Error { message } => return Err(format!("sinalização: {message}")),
                Incoming::Unanswered { kind } => note_unanswered(&mut HashSet::new(), &kind),
                Incoming::RoomCreated { .. }
                | Incoming::RoomJoined { .. }
                | Incoming::Ignore
                | Incoming::PeerJoined { .. }
                | Incoming::Watch { .. }
                | Incoming::Answer { .. }
                | Incoming::Ice { .. }
                | Incoming::Left { .. }
                | Incoming::Chat { .. }
                | Incoming::ChatHistory { .. }
                | Incoming::Telemetry
                | Incoming::RelayRefused { .. } => {}
            },
            Ok(Message::Ping(payload)) => {
                socket
                    .send(Message::Pong(payload))
                    .map_err(|err| format!("sinalização: {err}"))?;
            }
            Ok(Message::Close(_)) => return Err("sinalização fechou antes da sala".into()),
            Ok(_) => {}
            Err(err) => return Err(format!("sinalização: {err}")),
        }
    }
    Err("sinalização não confirmou a sala".into())
}

fn run_socket(
    mut socket: WebSocket<MaybeTlsStream<TcpStream>>,
    to_rtc: Sender<ToRtc>,
    from_rtc: Receiver<FromRtc>,
) {
    let mut unanswered = HashSet::new();
    let mut load = MachineLoad::start();
    let mut next_heartbeat = Instant::now() + HEARTBEAT;
    let mut next_telemetry = Instant::now();
    loop {
        if STOP.load(std::sync::atomic::Ordering::SeqCst) {
            break;
        }
        match socket.read() {
            Ok(Message::Text(text)) => dispatch(&text, &to_rtc, &mut unanswered),
            Ok(Message::Ping(payload)) => {
                if socket.send(Message::Pong(payload)).is_err() {
                    break;
                }
            }
            Ok(Message::Close(_)) => {
                eprintln!("[encode-poc] sinalização fechou");
                break;
            }
            Ok(_) => {}
            Err(tungstenite::Error::Io(err)) if timed_out(&err) => {}
            Err(err) => {
                eprintln!("[encode-poc] sinalização: {err}");
                break;
            }
        }
        if pump_out(&mut socket, &from_rtc).is_err() {
            break;
        }
        if Instant::now() >= next_heartbeat {
            if send_text(&mut socket, heartbeat_message()).is_err() {
                break;
            }
            next_heartbeat = Instant::now() + HEARTBEAT;
        }
        if Instant::now() >= next_telemetry {
            let (cpu, upload) = load.sample();
            if cpu.is_finite() && upload.is_finite() && send_text(&mut socket, telemetry_message(cpu, upload)).is_err() {
                break;
            }
            next_telemetry = Instant::now() + TELEMETRY_EVERY;
        }
    }
    STOP.store(true, std::sync::atomic::Ordering::SeqCst);
}

fn dispatch(text: &str, to_rtc: &Sender<ToRtc>, unanswered: &mut HashSet<String>) {
    super::preview::apply_signal_message(text);
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "update-relay-tree" {
            let allowed = value.get("allowedDirectPeers").and_then(Value::as_array).map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::trim).filter(|id| !id.is_empty()).map(str::to_string))
                    .collect::<Vec<_>>()
            });
            let pending_disconnects = value
                .get("pendingDisconnects")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            let peer = item.get("peerId").and_then(Value::as_str)?;
                            let parent = item.get("relayParentId").and_then(Value::as_str)?;
                            Some((peer.trim().to_string(), parent.trim().to_string()))
                        })
                        .filter(|(peer, parent)| !peer.is_empty() && !parent.is_empty())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let _ = to_rtc.send(ToRtc::UpdateRelayTree {
                allowed_direct_peers: allowed,
                pending_disconnects,
            });
            return;
        }
        if kind == "relay-keyframe-request" {
            if let Some(peer) = value.get("from").and_then(Value::as_str).map(str::to_string) {
                let _ = to_rtc.send(ToRtc::RelayKeyframeRequest { peer });
            }
            return;
        }
        if kind == "relay-path-ready" {
            if let Some(peer) = value
                .get("peerId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
            {
                let _ = to_rtc.send(ToRtc::RelayPathReady { peer });
            }
            return;
        }
    }
    let incoming = parse_incoming(text);
    if let Incoming::Watch { peer, transmission_id, link_id } = &incoming {
        let _ = to_rtc.send(ToRtc::Watch {
            peer: peer.clone(),
            transmission_id: transmission_id.clone(),
            link_id: link_id.clone(),
        });
        return;
    }
    let offers = offer_peers(&incoming);
    if !offers.is_empty() {
        for peer in offers {
            let _ = to_rtc.send(ToRtc::Watch { peer, transmission_id: None, link_id: None });
        }
        return;
    }
    let message = match incoming {
        Incoming::Answer { peer, sdp } => ToRtc::Answer {
            peer,
            sdp,
            sinal: 0,
        },
        Incoming::Ice { peer, candidate } => ToRtc::Ice { peer, candidate },
        Incoming::Left { peer } => ToRtc::Left { peer },
        Incoming::Error { message } => {
            eprintln!("[encode-poc] sinalização: {message}");
            return;
        }
        Incoming::Unanswered { kind } => {
            note_unanswered(unanswered, &kind);
            return;
        }
        Incoming::RelayRefused { kind } => {
            note_refused(unanswered, &kind);
            return;
        }
        Incoming::PeerJoined { .. }
        | Incoming::Watch { .. }
        | Incoming::Chat { .. }
        | Incoming::ChatHistory { .. }
        | Incoming::Telemetry
        | Incoming::RoomCreated { .. }
        | Incoming::RoomJoined { .. }
        | Incoming::Ignore => return,
    };
    let _ = to_rtc.send(message);
}

fn note_unanswered(seen: &mut HashSet<String>, kind: &str) {
    if seen.insert(kind.to_string()) {
        eprintln!("[encode-poc] sem resposta: {kind}");
    }
}

fn note_refused(seen: &mut HashSet<String>, kind: &str) {
    if seen.insert(format!("relay:{kind}")) {
        eprintln!("[encode-poc] relay recusado: {kind}");
    }
}

fn pump_out(
    socket: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    from_rtc: &Receiver<FromRtc>,
) -> Result<(), ()> {
    if let Some(text) = super::preview::drain_pending_json() {
        emit_stream_preview(&text);
        send_text(socket, text).map_err(|_| ())?;
    }
    loop {
        match from_rtc.try_recv() {
            Ok(FromRtc::Offer { peer, sdp, transmission_id, link_id }) => {
                send_text(socket, offer_message(&peer, &sdp, transmission_id.as_deref(), link_id.as_deref())).map_err(|_| ())?;
            }
            Ok(FromRtc::Ice { peer, mid, candidate, link_id }) => {
                send_text(socket, ice_message(&peer, &mid, &candidate, link_id.as_deref())).map_err(|_| ())?;
            }
            Err(TryRecvError::Empty) => return Ok(()),
            Err(TryRecvError::Disconnected) => return Err(()),
        }
    }
}

fn send_text(socket: &mut WebSocket<MaybeTlsStream<TcpStream>>, text: String) -> Result<(), String> {
    socket
        .send(Message::Text(text.into()))
        .map_err(|err| format!("sinalização: {err}"))
}

fn arm_timeout(socket: &WebSocket<MaybeTlsStream<TcpStream>>, timeout: Option<Duration>) {
    let tcp: &TcpStream = match socket.get_ref() {
        MaybeTlsStream::Plain(tcp) => tcp,
        MaybeTlsStream::NativeTls(tls) => tls.get_ref(),
        _ => return,
    };
    let _ = tcp.set_read_timeout(timeout);
}

fn timed_out(err: &std::io::Error) -> bool {
    matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sharer_messages_match_what_the_site_sends() {
        let hello: Value = serde_json::from_str(&hello_message()).unwrap();
        assert_eq!(hello["type"], "hello");
        assert_eq!(hello["clientType"], "web");
        assert_eq!(hello["isDesktop"], false);

        let room: Value = serde_json::from_str(&create_room_message()).unwrap();
        assert_eq!(room["type"], "create-room");
        assert_eq!(room["nickname"], "encode-poc");
        assert_eq!(room["isDesktop"], false);

        let join: Value = serde_json::from_str(&join_room_message(
            "ab12cd",
            "Ana",
            Some("segredo"),
            Some("desktop01"),
        ))
        .unwrap();
        assert_eq!(join["type"], "join-room");
        assert_eq!(join["code"], "ab12cd");
        assert_eq!(join["nickname"], "Ana");
        assert_eq!(join["password"], "segredo");
        assert_eq!(join["isDesktop"], false);
        assert_eq!(join["encoder"], true);
        assert_eq!(join["clientId"], "desktop01");
        let open = serde_json::from_str::<Value>(&join_room_message("AB12CD", "Ana", None, None)).unwrap();
        assert!(open.get("password").is_none());
        assert!(open.get("clientId").is_none());

        let start: Value = serde_json::from_str(&start_sharing_message("tx-test")).unwrap();
        assert_eq!(start["type"], "start-sharing");
        assert_eq!(start["transmissionId"], "tx-test");
        assert_eq!(
            serde_json::from_str::<Value>(&heartbeat_message()).unwrap()["type"],
            "heartbeat"
        );

        let offer: Value = serde_json::from_str(&offer_message("p2", "v=0\r\n", Some("tx-1"), Some("ln-1"))).unwrap();
        assert_eq!(offer["type"], "offer");
        assert_eq!(offer["transmissionId"], "tx-1");
        assert_eq!(offer["linkId"], "ln-1");
        assert_eq!(offer["to"], "p2");
        assert_eq!(offer["sdp"]["type"], "offer");
        assert_eq!(offer["sdp"]["sdp"], "v=0\r\n");
        assert!(offer.get("purpose").is_none());

        let ice: Value =
            serde_json::from_str(&ice_message("p2", "0", "candidate:1 1 udp 1 1.2.3.4 9 typ host", Some("ln-1")))
                .unwrap();
        assert_eq!(ice["type"], "ice-candidate");
        assert_eq!(ice["linkId"], "ln-1");
        assert_eq!(ice["to"], "p2");
        assert_eq!(ice["linkRole"], "receiver");
        assert_eq!(ice["candidate"]["sdpMid"], "0");
        assert_eq!(ice["candidate"]["sdpMLineIndex"], 0);
        assert!(ice["candidate"]["candidate"]
            .as_str()
            .unwrap()
            .starts_with("candidate:"));
    }

    #[test]
    fn the_viewer_answer_and_ice_reach_the_rtc_and_relay_does_not() {
        match parse_incoming(
            r#"{"type":"room-created","code":"AB234C","peerId":"p1","hasPassword":false}"#,
        ) {
            Incoming::RoomCreated { code, peer_id } => {
                assert_eq!(code, "AB234C");
                assert_eq!(peer_id, "p1");
                assert_eq!(room_link(&code), "https://telinha-do-botecao.vercel.app/AB234C");
            }
            other => panic!("room-created virou {other:?}"),
        }
        match parse_incoming(r#"{"type":"room-joined","code":"AB234C","peerId":"p9"}"#) {
            Incoming::RoomJoined { code, peer_id, peers } => {
                assert_eq!(code, "AB234C");
                assert_eq!(peer_id, "p9");
                assert!(peers.is_empty());
            }
            other => panic!("room-joined virou {other:?}"),
        }
        match parse_incoming(r#"{"type":"stream-requested","from":"p2","nickname":"Ana","transmissionId":"tx-1","linkId":"ln-1"}"#) {
            Incoming::Watch { peer, transmission_id, link_id } => {
                assert_eq!(peer, "p2");
                assert_eq!(transmission_id.as_deref(), Some("tx-1"));
                assert_eq!(link_id.as_deref(), Some("ln-1"));
            }
            other => panic!("{other:?}"),
        }
        match parse_incoming(
            r#"{"type":"answer","from":"p2","sdp":{"type":"answer","sdp":"v=0\r\n"}}"#,
        ) {
            Incoming::Answer { peer, sdp } => {
                assert_eq!(peer, "p2");
                assert_eq!(sdp, "v=0\r\n");
            }
            other => panic!("{other:?}"),
        }
        match parse_incoming(
            r#"{"type":"ice-candidate","from":"p2","candidate":{"candidate":"candidate:1 1 udp 1 9.9.9.9 3478 typ relay","sdpMid":"0"},"linkRole":"sender"}"#,
        ) {
            Incoming::Ice { peer, candidate } => {
                assert_eq!(peer, "p2");
                assert!(candidate.contains("typ relay"));
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            parse_incoming(r#"{"type":"ice-candidate","from":"p2","candidate":{"candidate":""}}"#),
            Incoming::Ignore
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"answer","from":"p2","purpose":"relay-fanout","sdp":{"type":"answer","sdp":"v=0"}}"#),
            Incoming::RelayRefused { .. }
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"offer","from":"p2","purpose":"relay-fanout","sdp":{"type":"offer","sdp":"v=0"}}"#),
            Incoming::RelayRefused { .. }
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"ice-candidate","from":"p2","linkRole":"relay","candidate":{"candidate":"candidate:1 1 udp 1 1.1.1.1 9 typ relay"}}"#),
            Incoming::RelayRefused { .. }
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"peer-left","peerId":"p2"}"#),
            Incoming::Left { .. }
        ));
        match parse_incoming(r#"{"type":"stop-watching","from":"p3"}"#) {
            Incoming::Left { peer } => assert_eq!(peer, "p3"),
            other => panic!("stop-watching virou {other:?}"),
        }
        assert!(matches!(
            parse_incoming(r#"{"type":"relay-plan","from":"p2","primaryRelayId":"p3"}"#),
            Incoming::RelayRefused { .. }
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"peer-telemetry","from":"p2","uploadKbps":1}"#),
            Incoming::Ignore
        ));
        assert!(matches!(
            parse_incoming(
                r#"{"type":"peer-telemetry","from":"p2","rttMs":1,"jitterMs":1,"loss":0,"uploadKbps":1,"cpuPercent":2,"isDesktop":true}"#
            ),
            Incoming::Telemetry
        ));
        match parse_incoming(
            r#"{"type":"chat-message","from":"p2","nickname":"Ana","text":"oi","ts":10,"clientId":"c1"}"#,
        ) {
            Incoming::Chat { from, nickname, text, ts } => {
                assert_eq!(from, "p2");
                assert_eq!(nickname, "Ana");
                assert_eq!(text, "oi");
                assert_eq!(ts, 10);
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            parse_incoming(r#"{"type":"chat-message","text":"  \n"}"#),
            Incoming::Ignore
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"chat-history","messages":[{"text":"oi","from":"p2"},{"text":"  "}]}"#),
            Incoming::ChatHistory { count: 1 }
        ));
        let sent = serde_json::from_str::<Value>(&chat_message("  olá\u{0001} ", Some(" cliente ")).unwrap()).unwrap();
        assert_eq!(sent["type"], "chat-message");
        assert_eq!(sent["text"], "olá");
        assert_eq!(sent["clientId"], "cliente");
        assert!(chat_message("   ", None).is_none());
        let telemetry = serde_json::from_str::<Value>(&telemetry_payload(12.5, 800.0, 0, 0)).unwrap();
        assert_eq!(telemetry["type"], "peer-telemetry");
        assert_eq!(telemetry["activeChildren"], 0);
        assert_eq!(telemetry["activeRelayedStreams"], 0);
        assert_eq!(telemetry["isDesktop"], true);
        assert_eq!(telemetry["isCurrentlyBroadcasting"], true);
        assert!(telemetry.get("primaryRelayId").is_none());
        assert!(validate_signal_url(DEFAULT_SIGNAL).is_ok());
        assert!(validate_signal_url("https://exemplo").is_err());
    }

    #[test]
    fn a_peer_who_arrives_while_native_capture_is_on_gets_an_offer() {
        match parse_incoming(r#"{"type":"peer-joined","peer":{"id":" p4 ","nickname":"Lia","isDesktop":false}}"#) {
            Incoming::PeerJoined { peer } => assert_eq!(peer, "p4"),
            other => panic!("peer-joined virou {other:?}"),
        }
        assert!(offer_peers(&parse_incoming(
            r#"{"type":"peer-joined","peer":{"id":"p4","nickname":"Lia","isDesktop":false}}"#
        ))
        .is_empty());
        assert!(matches!(
            parse_incoming(r#"{"type":"peer-joined","peer":{"nickname":"sem id"}}"#),
            Incoming::Ignore
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"stream-requested","from":"  "}"#),
            Incoming::Ignore
        ));

        let joined = parse_incoming(
            r#"{"type":"room-joined","code":"AB234C","peerId":"host","peers":[{"id":"p2","isSharing":false},{"id":"host"},{"id":" p2 "},{"id":""},{"nickname":"x"},{"id":"p7"}]}"#,
        );
        assert_eq!(
            offer_peers(&joined),
            vec!["p2".to_string(), "p7".to_string()]
        );
        let requested = parse_incoming(r#"{"type":"stream-requested","from":"p8"}"#);
        assert_eq!(offer_peers(&requested), vec!["p8".to_string()]);
    }
}
