//! Sinalização da etapa `sala`: o mesmo WebSocket da Telinha, com o programa no papel
//! de quem transmite. O espectador continua sendo o site, que pede o stream e espera a offer.

use std::collections::HashSet;
use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::mpsc::{Receiver, Sender, TryRecvError};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

use crate::schedule::DEFAULT_SIGNAL;
use crate::STOP;

pub const SITE_ORIGIN: &str = "https://telinha-do-botecao.vercel.app";
const HEARTBEAT: Duration = Duration::from_secs(20);
const READ_SLICE: Duration = Duration::from_millis(500);
const ROOM_WAIT: Duration = Duration::from_secs(30);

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
    Watch { peer: String },
    Answer { peer: String, sdp: String },
    Ice { peer: String, candidate: String },
    Left { peer: String },
}

/// Offer e candidato que a thread do str0m devolve para o WebSocket.
pub enum FromRtc {
    Offer { peer: String, sdp: String },
    Ice { peer: String, mid: String, candidate: String },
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

pub fn start_sharing_message() -> String {
    json!({"type": "start-sharing"}).to_string()
}

pub fn heartbeat_message() -> String {
    json!({"type": "heartbeat"}).to_string()
}

pub fn offer_message(peer: &str, sdp: &str) -> String {
    json!({
        "type": "offer",
        "to": peer,
        "sdp": { "type": "offer", "sdp": sdp }
    })
    .to_string()
}

/// `linkRole` é o papel de quem recebe. Nós somos o sender, então o site aplica no receiver.
pub fn ice_message(peer: &str, mid: &str, candidate: &str) -> String {
    json!({
        "type": "ice-candidate",
        "to": peer,
        "candidate": {
            "candidate": candidate,
            "sdpMid": mid,
            "sdpMLineIndex": 0
        },
        "linkRole": "receiver"
    })
    .to_string()
}

#[derive(Debug)]
pub enum Incoming {
    RoomCreated { code: String, peer_id: String },
    Watch { peer: String },
    Answer { peer: String, sdp: String },
    Ice { peer: String, candidate: String },
    Left { peer: String },
    Error { message: String },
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
        "stream-requested" => match value.get("from").and_then(Value::as_str) {
            Some(peer) => Incoming::Watch {
                peer: peer.to_string(),
            },
            None => Incoming::Ignore,
        },
        "answer" => {
            if value.get("purpose").and_then(Value::as_str) == Some("relay-fanout") {
                return Incoming::Unanswered {
                    kind: "answer purpose=relay-fanout".into(),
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
        "offer" => Incoming::Unanswered {
            kind: offer_unanswered(&value),
        },
        "ice-candidate" => {
            if value.get("linkRole").and_then(Value::as_str) == Some("relay") {
                return Incoming::Unanswered {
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
        "heartbeat-ack" | "peer-joined" | "chat-history" | "room-notice" | "presence-stats"
        | "sharing-started" | "sharing-stopped" => Incoming::Ignore,
        "chat-message" => Incoming::Unanswered {
            kind: "chat-message".into(),
        },
        "peer-telemetry" => Incoming::Unanswered {
            kind: "peer-telemetry".into(),
        },
        "relay-plan" => Incoming::Unanswered {
            kind: "relay-plan".into(),
        },
        other => Incoming::Unanswered {
            kind: other.to_string(),
        },
    }
}

fn offer_unanswered(value: &Value) -> String {
    if value.get("purpose").and_then(Value::as_str) == Some("relay-fanout") {
        "offer purpose=relay-fanout".into()
    } else {
        "offer".into()
    }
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
        "[encode-poc] sem resposta para o site: peer-telemetry, relay-plan, canal de dados telinha-relay, chat e purpose=relay-fanout. A tela abre com offer, answer e ice-candidate."
    );
    send_text(&mut socket, start_sharing_message())?;
    arm_timeout(&socket, Some(READ_SLICE));
    thread::spawn(move || run_socket(socket, to_rtc, from_rtc));
    Ok(())
}

fn dial(url: &str) -> Result<WebSocket<MaybeTlsStream<TcpStream>>, String> {
    let (socket, _) = tungstenite::connect(url).map_err(|err| format!("sinalização {url}: {err}"))?;
    Ok(socket)
}

fn wait_room(socket: &mut WebSocket<MaybeTlsStream<TcpStream>>) -> Result<(String, String), String> {
    let started = Instant::now();
    while started.elapsed() < ROOM_WAIT {
        match socket.read() {
            Ok(Message::Text(text)) => match parse_incoming(text.as_ref()) {
                Incoming::RoomCreated { code, peer_id } => return Ok((code, peer_id)),
                Incoming::Error { message } => return Err(format!("sinalização: {message}")),
                Incoming::Unanswered { kind } => note_unanswered(&mut HashSet::new(), &kind),
                Incoming::Ignore
                | Incoming::Watch { .. }
                | Incoming::Answer { .. }
                | Incoming::Ice { .. }
                | Incoming::Left { .. } => {}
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
    let mut next_heartbeat = Instant::now() + HEARTBEAT;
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
    }
    STOP.store(true, std::sync::atomic::Ordering::SeqCst);
}

fn dispatch(text: &str, to_rtc: &Sender<ToRtc>, unanswered: &mut HashSet<String>) {
    let message = match parse_incoming(text) {
        Incoming::Watch { peer } => ToRtc::Watch { peer },
        Incoming::Answer { peer, sdp } => ToRtc::Answer { peer, sdp },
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
        Incoming::RoomCreated { .. } | Incoming::Ignore => return,
    };
    let _ = to_rtc.send(message);
}

fn note_unanswered(seen: &mut HashSet<String>, kind: &str) {
    if seen.insert(kind.to_string()) {
        eprintln!("[encode-poc] sem resposta: {kind}");
    }
}

fn pump_out(
    socket: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    from_rtc: &Receiver<FromRtc>,
) -> Result<(), ()> {
    loop {
        match from_rtc.try_recv() {
            Ok(FromRtc::Offer { peer, sdp }) => {
                send_text(socket, offer_message(&peer, &sdp)).map_err(|_| ())?;
            }
            Ok(FromRtc::Ice { peer, mid, candidate }) => {
                send_text(socket, ice_message(&peer, &mid, &candidate)).map_err(|_| ())?;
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

        assert_eq!(
            serde_json::from_str::<Value>(&start_sharing_message()).unwrap()["type"],
            "start-sharing"
        );
        assert_eq!(
            serde_json::from_str::<Value>(&heartbeat_message()).unwrap()["type"],
            "heartbeat"
        );

        let offer: Value = serde_json::from_str(&offer_message("p2", "v=0\r\n")).unwrap();
        assert_eq!(offer["type"], "offer");
        assert_eq!(offer["to"], "p2");
        assert_eq!(offer["sdp"]["type"], "offer");
        assert_eq!(offer["sdp"]["sdp"], "v=0\r\n");
        assert!(offer.get("purpose").is_none());

        let ice: Value =
            serde_json::from_str(&ice_message("p2", "0", "candidate:1 1 udp 1 1.2.3.4 9 typ host"))
                .unwrap();
        assert_eq!(ice["type"], "ice-candidate");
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
        match parse_incoming(r#"{"type":"stream-requested","from":"p2","nickname":"Ana"}"#) {
            Incoming::Watch { peer } => assert_eq!(peer, "p2"),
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
            Incoming::Unanswered { .. }
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"ice-candidate","from":"p2","linkRole":"relay","candidate":{"candidate":"candidate:1 1 udp 1 1.1.1.1 9 typ relay"}}"#),
            Incoming::Unanswered { .. }
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"peer-left","peerId":"p2"}"#),
            Incoming::Left { .. }
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"relay-plan","from":"p2","primaryRelayId":"p3"}"#),
            Incoming::Unanswered { .. }
        ));
        assert!(matches!(
            parse_incoming(r#"{"type":"peer-telemetry","from":"p2","uploadKbps":1}"#),
            Incoming::Unanswered { .. }
        ));
        assert!(validate_signal_url(DEFAULT_SIGNAL).is_ok());
        assert!(validate_signal_url("https://exemplo").is_err());
    }
}
