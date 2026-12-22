//! Nó relay P2P nativo: repassa H.264 e Opus pelo str0m sem reencode (fase 3b).

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::format::{Codec, FormatParams};
use str0m::media::{Direction, Frequency, KeyframeRequestKind, MediaKind, MediaTime, Mid, Pt};
use tauri::Emitter;
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, Input, Output, Rtc, RtcConfig};

use crate::ai_router::MAX_RELAY_CHILDREN;
use crate::native_stream::signal::{self, APP_SIGNAL_EVENT};
use crate::native_stream::viewers::IDR_INTERVAL;
use crate::native_stream::webrtc::{offered_audio_mid, offered_video_mid};
use crate::native_stream::STOP;

const SOCKET_WAIT: Duration = Duration::from_millis(2);
const H264_PLID: u32 = 0x42e02a;
const OPUS_PT: u8 = 111;
pub const LOCAL_VIEWER_PEER_ID: &str = "__local_self__";

static ACTIVE_STREAMS: AtomicU8 = AtomicU8::new(0);
static ACTIVE_CHILDREN: AtomicU8 = AtomicU8::new(0);
static HUB: LazyLock<Mutex<RelayHub>> = LazyLock::new(|| Mutex::new(RelayHub {
    sessions: HashMap::new(),
    pending: HashMap::new(),
}));

struct RelayHub {
    sessions: HashMap<String, SessionCtrl>,
    /// Sinais que chegaram antes da sessão existir (corrida com `sync_relay_node`).
    pending: HashMap<String, Vec<QueuedSignal>>,
}

struct QueuedSignal {
    message: String,
    at: Instant,
}

const SIGNAL_QUEUE_TTL: Duration = Duration::from_secs(15);
const EARLY_SIGNAL_MAX: usize = 64;

enum SessionMsg {
    Signal(String),
    /// Lista nova de filhos: a conexão com o pai e o player local continuam.
    Children(Vec<String>),
}

struct SessionCtrl {
    tx: Sender<SessionMsg>,
    handle: JoinHandle<()>,
    parent_id: String,
    child_count: u8,
}

#[derive(Clone)]
struct MediaUnit {
    pt: Pt,
    wallclock: Instant,
    rtp_ticks: u32,
    data: Arc<[u8]>,
    audio: bool,
    /// Faltou quadro antes deste: o que vier até o próximo quadro-chave não decodifica.
    gap: bool,
}

struct Link {
    peer: String,
    rtc: Rtc,
    mid: Option<Mid>,
    pt: Option<Pt>,
    audio_mid: Option<Mid>,
    audio_pt: Option<Pt>,
    pending_offer: Option<SdpPendingOffer>,
    early_ice: Vec<String>,
    timeout: Instant,
    send: bool,
    gone: bool,
    awaiting_key: bool,
    /// Este filho pediu (ou acabou de conectar e precisa de) um quadro-chave.
    wants_key: bool,
}

struct RelaySession {
    sharer_id: String,
    parent_id: String,
    local_peer_id: String,
    parent: Option<Link>,
    early_parent_ice: Vec<String>,
    children: HashMap<String, Link>,
    socket: UdpSocket,
    local: SocketAddr,
    /// Endereços anunciados como candidatos host. O socket escuta em 0.0.0.0,
    /// e o str0m só aceita um pacote cujo destino é um candidato local.
    hosts: Vec<SocketAddr>,
    srflx: Option<SocketAddr>,
    child_ids: Vec<String>,
    /// Filhos que saíram do plano e ainda recebem até o prazo, enquanto abrem o direto.
    leaving: HashMap<String, Instant>,
    /// Falta um quadro-chave do pai; o pedido se repete até ele chegar.
    key_wanted: bool,
    last_key_request: Option<Instant>,
}

pub fn active_relayed_streams() -> u8 {
    ACTIVE_STREAMS.load(Ordering::Relaxed)
}

pub fn active_relay_children() -> u8 {
    ACTIVE_CHILDREN.load(Ordering::Relaxed)
}

pub fn sync_relay_node(
    sharer_id: String,
    parent_id: String,
    child_peer_ids: Vec<String>,
    local_peer_id: String,
) -> Result<(), String> {
    let sharer_id = sharer_id.trim().to_string();
    let parent_id = parent_id.trim().to_string();
    if sharer_id.is_empty() || parent_id.is_empty() {
        return Err("sharer_id e parent_id são obrigatórios.".into());
    }
    let mut children: Vec<String> = child_peer_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect();
    children.truncate(MAX_RELAY_CHILDREN as usize);
    let child_count = children.len().min(MAX_RELAY_CHILDREN as usize) as u8;
    {
        // Mesmo pai: só muda a lista de filhos. Recriar a sessão deixava o host preso à
        // conexão antiga, e quem já assistia ficava sem quadros até ela expirar.
        let mut hub = HUB.lock().expect("relay hub");
        if let Some(ctrl) = hub.sessions.get_mut(&sharer_id) {
            if ctrl.parent_id == parent_id
                && !ctrl.handle.is_finished()
                && ctrl.tx.send(SessionMsg::Children(children.clone())).is_ok()
            {
                ctrl.child_count = child_count;
                recount_children(&hub);
                eprintln!("[native-relay] filhos atualizados sharer={sharer_id} filhos={child_count}");
                return Ok(());
            }
        }
    }
    stop_relay_node(sharer_id.clone())?;
    let (tx, rx) = std::sync::mpsc::channel();
    let sharer = sharer_id.clone();
    let parent = parent_id.clone();
  let kids = children.clone();
    let local_peer = local_peer_id.trim().to_string();
    let handle = thread::Builder::new()
        .name("native-relay".into())
        .spawn(move || run_session(sharer, parent, kids, local_peer, rx))
        .map_err(|err| format!("thread do relay nativo: {err}"))?;
    let mut hub = HUB.lock().expect("relay hub");
    let log_sharer = sharer_id.clone();
    hub.sessions.insert(
        sharer_id.clone(),
        SessionCtrl {
            tx,
            handle,
            parent_id: parent_id.clone(),
            child_count,
        },
    );
    flush_pending_signals(&mut hub, &sharer_id);
    ACTIVE_STREAMS.fetch_add(1, Ordering::Relaxed);
    recount_children(&hub);
    eprintln!(
        "[native-relay] sessão iniciada sharer={log_sharer} parent={parent_id} filhos={}",
        children.len()
    );
    Ok(())
}

pub fn stop_relay_node(sharer_id: String) -> Result<(), String> {
    let sharer_id = sharer_id.trim().to_string();
    let mut hub = HUB.lock().expect("relay hub");
    if let Some(ctrl) = hub.sessions.remove(&sharer_id) {
        drop(ctrl);
        ACTIVE_STREAMS.fetch_sub(1, Ordering::Relaxed);
        recount_children(&hub);
        eprintln!("[native-relay] sessão parada sharer={sharer_id}");
    }
    Ok(())
}

fn recount_children(hub: &RelayHub) {
    let active = hub.sessions.values().fold(0u8, |sum, ctrl| sum.saturating_add(ctrl.child_count));
    ACTIVE_CHILDREN.store(active, Ordering::Relaxed);
}

fn signal_sharer_id(value: &Value) -> String {
    value
        .get("sharerId")
        .and_then(Value::as_str)
        .or_else(|| value.get("sharer_id").and_then(Value::as_str))
        .unwrap_or("")
        .trim()
        .to_string()
}

fn prune_pending(hub: &mut RelayHub) {
    let now = Instant::now();
    hub.pending.retain(|_, queue| {
        queue.retain(|item| now.saturating_duration_since(item.at) <= SIGNAL_QUEUE_TTL);
        !queue.is_empty()
    });
}

fn flush_pending_signals(hub: &mut RelayHub, sharer: &str) {
    let Some(queue) = hub.pending.remove(sharer) else {
        return;
    };
    let Some(ctrl) = hub.sessions.get(sharer) else {
        hub.pending.insert(sharer.to_string(), queue);
        return;
    };
    let count = queue.len();
    for item in queue {
        let _ = ctrl.tx.send(SessionMsg::Signal(item.message));
    }
    if count > 0 {
        eprintln!("[native-relay] {count} sinal(is) drenados da fila sharer={sharer}");
    }
}

pub fn push_signal(message: String) {
    let Ok(value) = serde_json::from_str::<Value>(&message) else {
        return;
    };
    let sharer = signal_sharer_id(&value);
    let mut hub = HUB.lock().expect("relay hub");
    prune_pending(&mut hub);
    if let Some(ctrl) = hub.sessions.get(&sharer) {
        let _ = ctrl.tx.send(SessionMsg::Signal(message));
        return;
    }
    if sharer.is_empty() && hub.sessions.len() == 1 {
        if let Some(ctrl) = hub.sessions.values().next() {
            let _ = ctrl.tx.send(SessionMsg::Signal(message));
        }
        return;
    }
    if !sharer.is_empty() {
        let queue = hub.pending.entry(sharer.clone()).or_default();
        if queue.len() >= EARLY_SIGNAL_MAX {
            queue.remove(0);
        }
        queue.push(QueuedSignal {
            message,
            at: Instant::now(),
        });
        eprintln!("[native-relay] sinal enfileirado sharer={sharer}");
    }
}

fn run_session(
    sharer_id: String,
    parent_id: String,
    child_ids: Vec<String>,
    local_peer_id: String,
    rx: Receiver<SessionMsg>,
) {
    let socket = match UdpSocket::bind(SocketAddr::from(([0, 0, 0, 0], 0))) {
        Ok(socket) => socket,
        Err(err) => {
            eprintln!("[native-relay] UDP: {err}");
            return;
        }
    };
    let Ok(local) = socket.local_addr() else {
        return;
    };
    let srflx = match crate::native_stream::stun::discover_robust(&socket) {
        Ok(addr) => {
            // Sem o endereço no log: IP de ninguém aparece em registro.
            eprintln!("[native-relay] STUN srflx descoberto");
            Some(addr)
        }
        Err(err) => {
            eprintln!("[native-relay] srflx ausente: {err}");
            None
        }
    };
    let _ = socket.set_nonblocking(true);
    let mut session = RelaySession {
        sharer_id,
        parent_id,
        local_peer_id,
        parent: None,
        early_parent_ice: Vec::new(),
        children: HashMap::new(),
        socket,
        local,
        hosts: crate::native_stream::webrtc::announced_udp_hosts(local),
        srflx,
        child_ids,
        leaving: HashMap::new(),
        key_wanted: false,
        last_key_request: None,
    };
    if let Err(err) = originate_child(&mut session, LOCAL_VIEWER_PEER_ID) {
        eprintln!("[native-relay] offer local: {err}");
    }
    for child in &session.child_ids.clone() {
        if let Err(err) = originate_child(&mut session, child) {
            eprintln!("[native-relay] offer para {child}: {err}");
        }
    }
    while !STOP.load(Ordering::Relaxed) {
        while let Ok(message) = rx.try_recv() {
            on_session_msg(&mut session, message);
        }
        match rx.recv_timeout(SOCKET_WAIT) {
            Ok(message) => on_session_msg(&mut session, message),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        let now = Instant::now();
        pump(&mut session, now);
    }
    ACTIVE_STREAMS.fetch_sub(1, Ordering::Relaxed);
}

fn on_session_msg(session: &mut RelaySession, message: SessionMsg) {
    match message {
        SessionMsg::Signal(text) => {
            if let Err(err) = ingest_signal(session, &text) {
                eprintln!("[native-relay] sinal: {err}");
            }
        }
        SessionMsg::Children(wanted) => {
            let (removed, added) = children_diff(&session.child_ids, &wanted);
            let deadline = Instant::now() + CHILD_LEAVE_GRACE;
            for child in removed {
                session.leaving.insert(child, deadline);
            }
            session.child_ids = wanted;
            for child in added {
                session.leaving.remove(&child);
                if let Err(err) = originate_child(session, &child) {
                    eprintln!("[native-relay] offer para {child}: {err}");
                }
            }
        }
    }
}

/// Quanto o nó segue alimentando um filho que saiu do plano. Cobre abrir o direto
/// (offer, ICE e primeiro quadro-chave) com folga; quem já trocou fecha antes.
const CHILD_LEAVE_GRACE: Duration = Duration::from_secs(15);

/// Filhos de saída que já podem ser largados: prazo vencido ou elo fechado.
fn leaving_done(leaving: &HashMap<String, Instant>, now: Instant, gone: impl Fn(&str) -> bool) -> Vec<String> {
    leaving
        .iter()
        .filter(|(child, deadline)| now >= **deadline || gone(child))
        .map(|(child, _)| child.clone())
        .collect()
}

/// `(saem, entram)` entre a lista atual de filhos e a nova.
fn children_diff(current: &[String], wanted: &[String]) -> (Vec<String>, Vec<String>) {
    let missing = |from: &[String], other: &[String]| {
        from.iter().filter(|id| !other.contains(id)).cloned().collect::<Vec<_>>()
    };
    (missing(current, wanted), missing(wanted, current))
}

fn ingest_signal(session: &mut RelaySession, text: &str) -> Result<(), String> {
    let value: Value = serde_json::from_str(text).map_err(|err| format!("json: {err}"))?;
    let sinal = crate::native_stream::sinal_trace::peek(&value);
    let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
    let from = value
        .get("from")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string);
    crate::native_stream::sinal_trace::log(
        "relay_node",
        sinal,
        &format!("ingest kind={kind} from={}", from.as_deref().unwrap_or("-")),
    );
    match kind {
        "offer" => {
            let Some(from) = from else {
                return Ok(());
            };
            let Some(sdp) = value.get("sdp").and_then(session_sdp) else {
                return Ok(());
            };
            if from == session.parent_id {
                if let Err(err) = accept_parent(session, &from, &sdp, sinal) {
                    crate::native_stream::sinal_trace::log(
                        "relay_node",
                        sinal,
                        &format!("accept_parent erro={err}"),
                    );
                    return Err(err);
                }
            }
        }
        "answer" => {
            let Some(from) = from else {
                return Ok(());
            };
            let Some(sdp) = value.get("sdp").and_then(session_sdp) else {
                return Ok(());
            };
            accept_child_answer(session, &from, &sdp)?;
        }
        "ice-candidate" => {
            let Some(from) = from else {
                return Ok(());
            };
            let Some(candidate) = value.get("candidate").and_then(candidate_line) else {
                return Ok(());
            };
            add_remote_ice(session, &from, &candidate)?;
        }
        _ => {}
    }
    Ok(())
}

fn accept_parent(session: &mut RelaySession, peer: &str, sdp: &str, sinal: u64) -> Result<(), String> {
    let now = Instant::now();
    let offer = SdpOffer::from_sdp_string(sdp).map_err(|err| format!("offer inválida: {err}"))?;
    let mut link = build_link(peer, false, now)?;
    if let Some(mid) = offered_video_mid(sdp) {
        link.mid = Some(Mid::from(mid.as_str()));
    }
    if let Some(mid) = offered_audio_mid(sdp) {
        link.audio_mid = Some(Mid::from(mid.as_str()));
    }
    let ice_lines = gather_local_candidate_lines(session, &mut link)?;
    let answer = link
        .rtc
        .sdp_api()
        .accept_offer(offer)
        .map_err(|err| format!("accept_offer: {err}"))?;
    drain(&mut link, &session.socket)?;
    negotiate_recv(&mut link);
    session.parent = Some(link);
    let early_parent_ice: Vec<String> = session.early_parent_ice.drain(..).collect();
    for ice in early_parent_ice {
        if let Some(parent) = session.parent.as_mut() {
            push_remote_ice(&session.socket, parent, &ice);
        }
    }
    let mut answer_msg = json!({
        "type": "answer",
        "to": peer,
        "purpose": "native-relay",
        "sharerId": session.sharer_id,
        "sdp": { "type": "answer", "sdp": answer.to_sdp_string() }
    });
    if !session.local_peer_id.is_empty() {
        if let Some(obj) = answer_msg.as_object_mut() {
            obj.insert("from".into(), json!(session.local_peer_id));
        }
    }
    if sinal > 0 {
        if let Some(obj) = answer_msg.as_object_mut() {
            obj.insert("sinal".into(), json!(sinal));
        }
    }
    eprintln!("[native-relay] answer para o pai {peer}");
    emit_signal(answer_msg);
    crate::native_stream::sinal_trace::log("relay_node", sinal, "answer emitida ao host");
    for line in ice_lines {
        emit_ice_candidate(session, peer, &line, "0", 0, false);
    }
    Ok(())
}

fn originate_child(session: &mut RelaySession, peer: &str) -> Result<(), String> {
    let now = Instant::now();
    let mut link = build_link(peer, true, now)?;
    let ice_lines = gather_local_candidate_lines(session, &mut link)?;
    let mut changes = link.rtc.sdp_api();
    let video = changes.add_media(
        MediaKind::Video,
        Direction::SendRecv,
        Some("telinha".into()),
        Some("video".into()),
        None,
    );
    let audio = changes.add_media(
        MediaKind::Audio,
        Direction::SendRecv,
        Some("telinha".into()),
        Some("audio".into()),
        None,
    );
    let (offer, pending) = changes
        .apply()
        .ok_or_else(|| "str0m não gerou offer".to_string())?;
    link.mid = Some(video);
    link.audio_mid = Some(audio);
    link.pending_offer = Some(pending);
    drain(&mut link, &session.socket)?;
    negotiate_send(&mut link);
    let video_mid = link
        .mid
        .as_ref()
        .map(|mid| mid.to_string())
        .unwrap_or_else(|| "0".to_string());
    session.children.insert(peer.to_string(), link);
    let from_id = if peer == LOCAL_VIEWER_PEER_ID {
        LOCAL_VIEWER_PEER_ID
    } else if session.local_peer_id.is_empty() {
        peer
    } else {
        session.local_peer_id.as_str()
    };
    emit_signal(json!({
        "type": "offer",
        "from": from_id,
        "to": peer,
        "purpose": "native-relay",
        "sharerId": session.sharer_id,
        "sdp": { "type": "offer", "sdp": offer.to_sdp_string() }
    }));
    for line in ice_lines {
        emit_ice_candidate(session, peer, &line, &video_mid, 0, true);
    }
    Ok(())
}

fn accept_child_answer(session: &mut RelaySession, peer: &str, sdp: &str) -> Result<(), String> {
    let pending_ice: Vec<String> = {
        let Some(link) = session.children.get_mut(peer) else {
            return Ok(());
        };
        let Some(pending) = link.pending_offer.take() else {
            return Ok(());
        };
        let answer =
            SdpAnswer::from_sdp_string(sdp).map_err(|err| format!("answer inválida: {err}"))?;
        link.rtc
            .sdp_api()
            .accept_answer(pending, answer)
            .map_err(|err| format!("accept_answer: {err}"))?;
        drain(link, &session.socket)?;
        negotiate_send(link);
        link.early_ice.drain(..).collect()
    };
    let socket = &session.socket;
    for ice in pending_ice {
        if let Some(link) = session.children.get_mut(peer) {
            push_remote_ice(socket, link, &ice);
        }
    }
    Ok(())
}

fn add_remote_ice(session: &mut RelaySession, peer: &str, candidate: &str) -> Result<(), String> {
    let socket = &session.socket;
    if peer == session.parent_id {
        if let Some(parent) = session.parent.as_mut() {
            push_remote_ice(socket, parent, candidate);
        } else {
            session.early_parent_ice.push(candidate.to_string());
        }
        return Ok(());
    }
    if let Some(child) = session.children.get_mut(peer) {
        if child.pending_offer.is_some() {
            child.early_ice.push(candidate.to_string());
        } else {
            push_remote_ice(socket, child, candidate);
        }
    }
    Ok(())
}

fn pump(session: &mut RelaySession, now: Instant) {
    let local = session.local;
    let pending_media = {
        let socket = &session.socket;
        let mut pending = Vec::new();
        if let Some(parent) = session.parent.as_mut() {
            poll_link(parent, local, socket, now, &mut pending, true);
        }
        let keys: Vec<String> = session.children.keys().cloned().collect();
        for key in keys {
            if let Some(child) = session.children.get_mut(&key) {
                poll_link(child, local, socket, now, &mut pending, false);
            }
        }
        pending
    };
    let video: Vec<(bool, bool)> = pending_media
        .iter()
        .filter(|unit| !unit.audio)
        .map(|unit| (is_keyframe(&unit.data), unit.gap))
        .collect();
    let mut child_asked = false;
    for child in session.children.values_mut() {
        child_asked |= std::mem::take(&mut child.wants_key);
    }
    session.key_wanted = key_wanted_after(session.key_wanted, &video, child_asked);
    if session.key_wanted {
        request_parent_keyframe(session, now);
    }
    if !pending_media.is_empty() {
        for child in session.children.values_mut() {
            for unit in &pending_media {
                // Os filhos recebem numeração nova e não percebem o buraco: sem esta
                // espera decodificavam quadros sem referência e a imagem parava.
                if unit.gap {
                    child.awaiting_key = true;
                }
                forward_unit(child, unit, now, &session.socket);
            }
        }
    }
    receive_udp(session, now);
    let done = leaving_done(&session.leaving, now, |child| {
        session.children.get(child).map_or(true, |link| link.gone)
    });
    for child in done {
        session.leaving.remove(&child);
        session.children.remove(&child);
    }
}

fn forward_unit(child: &mut Link, unit: &MediaUnit, now: Instant, socket: &UdpSocket) {
    if child.gone || !child.send {
        return;
    }
    let mid = if unit.audio { child.audio_mid } else { child.mid };
    let pt = if unit.audio { child.audio_pt } else { child.pt };
    let (Some(mid), Some(pt)) = (mid, pt) else {
        return;
    };
    if child.awaiting_key && !unit.audio && !is_keyframe(&unit.data) {
        return;
    }
    let Some(writer) = child.rtc.writer(mid) else {
        return;
    };
    let freq = if unit.audio {
        Frequency::FORTY_EIGHT_KHZ
    } else {
        Frequency::NINETY_KHZ
    };
    if writer
        .write(
            pt,
            now,
            MediaTime::new(u64::from(unit.rtp_ticks), freq),
            unit.data.as_ref(),
        )
        .is_ok()
    {
        // O áudio também passa por aqui e não resolve a espera do vídeo.
        if !unit.audio {
            child.awaiting_key = false;
        }
        let _ = drain(child, socket);
    }
}

fn poll_link(
    link: &mut Link,
    local: SocketAddr,
    socket: &UdpSocket,
    now: Instant,
    out: &mut Vec<MediaUnit>,
    recv: bool,
) {
    let _ = local;
    loop {
        match link.rtc.poll_output() {
            Ok(Output::Timeout(at)) => {
                link.timeout = at;
                break;
            }
            Ok(Output::Transmit(transmit)) => {
                let _ = socket.send_to(&transmit.contents, transmit.destination);
            }
            Ok(Output::Event(event)) => on_link_event(link, event, now, out, recv),
            Err(err) => {
                eprintln!("[native-relay] poll {}: {err}", link.peer);
                link.gone = true;
                break;
            }
        }
    }
    if now >= link.timeout {
        let _ = link.rtc.handle_input(Input::Timeout(now));
    }
}

fn on_link_event(
    link: &mut Link,
    event: Event,
    now: Instant,
    out: &mut Vec<MediaUnit>,
    recv: bool,
) {
    match event {
        Event::Connected => {
            // Quem entra no meio da live não decodifica nada antes de um quadro-chave.
            link.awaiting_key = true;
            link.wants_key = !recv;
        }
        Event::MediaAdded(added) if recv && added.kind == MediaKind::Video => {
            link.mid = Some(added.mid);
            negotiate_recv_video(link);
        }
        Event::MediaAdded(added) if recv && added.kind == MediaKind::Audio => {
            link.audio_mid = Some(added.mid);
            negotiate_recv_audio(link);
        }
        Event::MediaData(data) if recv => {
            let pt: Pt = data.pt.into();
            let audio = link.audio_mid == Some(data.mid);
            out.push(MediaUnit {
                pt,
                wallclock: now,
                rtp_ticks: data.time.numer() as u32,
                data: Arc::from(data.data.as_ref()),
                audio,
                gap: !audio && !data.contiguous,
            });
            if !audio && is_keyframe(data.data.as_ref()) {
                link.awaiting_key = false;
            }
        }
        Event::KeyframeRequest(_) if !recv => {
            link.wants_key = true;
        }
        Event::IceConnectionStateChange(_) | Event::PeerStats(_) | Event::EgressBitrateEstimate(_) => {}
        Event::Closed => link.gone = true,
        _ => {}
    }
}

/// Falta quadro-chave depois deste passo? Um quadro-chave do pai atende quem esperava;
/// quadro perdido depois dele, ou pedido novo de um filho, volta a precisar.
fn key_wanted_after(wanted: bool, units: &[(bool, bool)], child_asked: bool) -> bool {
    let after_units = units.iter().fold(wanted, |wanted, &(key, gap)| !key && (wanted || gap));
    after_units || child_asked
}

/// Pede o quadro-chave ao pai por RTCP, no próprio elo. O pedido antigo ia pela
/// sinalização, que descarta esse tipo de mensagem: nunca chegava a quem transmite.
fn request_parent_keyframe(session: &mut RelaySession, now: Instant) {
    if session.last_key_request.is_some_and(|at| now.saturating_duration_since(at) < IDR_INTERVAL) {
        return;
    }
    let Some(parent) = session.parent.as_mut() else {
        return;
    };
    let Some(mut writer) = parent.mid.and_then(|mid| parent.rtc.writer(mid)) else {
        return;
    };
    // Falha enquanto o primeiro pacote do pai não chega: tenta de novo no próximo passo.
    if writer.request_keyframe(None, KeyframeRequestKind::Pli).is_ok() {
        session.last_key_request = Some(now);
        eprintln!("[native-relay] quadro-chave pedido ao pai {}", session.parent_id);
    }
}

/// QA do plano B: com `TELINHA_QA_RELAY_BLACKHOLE=1` o nó descarta tudo que
/// chega dos filhos remotos e só atende o pai e o loopback local. Imita o NAT entre espectadores em redes
/// diferentes (o elo relay → filho nunca fecha o ICE), o que numa máquina só
/// não acontece. Fora do QA a variável não existe e nada muda.
fn qa_blackhole_flag(value: Option<&str>) -> bool {
    value.is_some_and(|raw| raw.trim() == "1")
}

static QA_BLACKHOLE_CHILDREN: LazyLock<bool> = LazyLock::new(|| {
    let on = qa_blackhole_flag(std::env::var("TELINHA_QA_RELAY_BLACKHOLE").ok().as_deref());
    if on {
        eprintln!("[native-relay] QA: TELINHA_QA_RELAY_BLACKHOLE=1 — elo com os filhos descartado");
    }
    on
});

fn receive_udp(session: &mut RelaySession, now: Instant) {
    let mut buf = [0u8; 2048];
    loop {
        match session.socket.recv_from(&mut buf) {
            Ok((n, source)) => {
                let payload: &[u8] = &buf[..n];
                let hosts = &session.hosts;
                let from_parent = session
                    .parent
                    .as_mut()
                    .is_some_and(|link| ingest(link, hosts, now, source, payload));
                if !from_parent {
                    // O loopback do player local (`__local_self__`) não passa por NAT:
                    // o blackhole do QA só corta os filhos remotos.
                    let blackhole = *QA_BLACKHOLE_CHILDREN;
                    session
                        .children
                        .iter_mut()
                        .filter(|(peer, _)| !blackhole || peer.as_str() == LOCAL_VIEWER_PEER_ID)
                        .any(|(_, link)| ingest(link, hosts, now, source, payload));
                }
            }
            Err(err)
                if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
            {
                break;
            }
            Err(_) => break,
        }
    }
}

/// Entrega o datagrama ao link cujo str0m o aceita, tentando cada endereço host
/// como destino (o socket está em 0.0.0.0). Devolve se algum link aceitou.
fn ingest(
    link: &mut Link,
    hosts: &[SocketAddr],
    now: Instant,
    source: SocketAddr,
    bytes: &[u8],
) -> bool {
    for destination in hosts {
        let Ok(contents) = bytes.try_into() else {
            return false;
        };
        let input = Input::Receive(
            now,
            Receive {
                proto: Protocol::Udp,
                source,
                destination: *destination,
                contents,
            },
        );
        if link.rtc.accepts(&input) {
            let _ = link.rtc.handle_input(input);
            return true;
        }
    }
    false
}

fn build_link(peer: &str, send: bool, now: Instant) -> Result<Link, String> {
    let mut config = RtcConfig::new().clear_codecs();
    config.codec_config().add_h264(
        118_u8.into(),
        Some(119_u8.into()),
        true,
        H264_PLID,
    );
    config.codec_config().add_config(
        OPUS_PT.into(),
        None,
        Codec::Opus,
        Frequency::FORTY_EIGHT_KHZ,
        Some(2),
        FormatParams {
            min_p_time: Some(10),
            use_inband_fec: Some(true),
            stereo: Some(true),
            ..Default::default()
        },
    );
    let rtc = config.build(now);
    Ok(Link {
        peer: peer.to_string(),
        rtc,
        mid: None,
        pt: None,
        audio_mid: None,
        audio_pt: None,
        pending_offer: None,
        early_ice: Vec::new(),
        timeout: now,
        send,
        gone: false,
        awaiting_key: true,
        wants_key: false,
    })
}

fn negotiate_recv(link: &mut Link) {
    negotiate_recv_video(link);
    negotiate_recv_audio(link);
}

fn negotiate_recv_video(link: &mut Link) {
    let Some(mid) = link.mid else { return };
    let Some(writer) = link.rtc.writer(mid) else { return };
    link.pt = writer
        .payload_params()
        .find(|p| p.spec().codec == Codec::H264)
        .map(|p| p.pt());
}

fn negotiate_recv_audio(link: &mut Link) {
    let Some(mid) = link.audio_mid else { return };
    let Some(writer) = link.rtc.writer(mid) else { return };
    link.audio_pt = writer
        .payload_params()
        .find(|p| p.spec().codec == Codec::Opus)
        .map(|p| p.pt());
}

fn negotiate_send(link: &mut Link) {
    if let Some(mid) = link.mid {
        let Some(writer) = link.rtc.writer(mid) else { return };
        link.pt = writer
            .payload_params()
            .find(|p| p.spec().codec == Codec::H264)
            .map(|p| p.pt());
    }
    if let Some(mid) = link.audio_mid {
        let Some(writer) = link.rtc.writer(mid) else { return };
        link.audio_pt = writer
            .payload_params()
            .find(|p| p.spec().codec == Codec::Opus)
            .map(|p| p.pt());
    }
}

fn push_remote_ice(socket: &UdpSocket, link: &mut Link, line: &str) {
    let literal = line.strip_prefix("a=").unwrap_or(line);
    let candidate = match Candidate::from_sdp_string(literal) {
        Ok(candidate) => candidate,
        Err(_) => return,
    };
    link.rtc.add_remote_candidate(candidate);
    let _ = drain(link, socket);
}

fn gather_local_candidate_lines(session: &RelaySession, link: &mut Link) -> Result<Vec<String>, String> {
    let mut lines = Vec::new();
    let hosts = session.hosts.clone();
    for addr in &hosts {
        let host = Candidate::host(*addr, "udp").map_err(|err| err.to_string())?;
        if let Some(line) = link
            .rtc
            .add_local_candidate(host)
            .map(Candidate::to_sdp_string)
        {
            lines.push(line);
        }
    }
    let srflx = session
        .srflx
        .or_else(|| crate::native_stream::stun::discover_robust(&session.socket).ok());
    if let Some(srflx) = srflx.filter(|addr| !hosts.contains(addr)) {
        // A base do srflx precisa ser um candidato host real, não 0.0.0.0.
        let base = hosts.last().copied().unwrap_or(session.local);
        let candidate = Candidate::server_reflexive(srflx, base, "udp")
            .map_err(|err| err.to_string())?;
        if let Some(line) = link
            .rtc
            .add_local_candidate(candidate)
            .map(Candidate::to_sdp_string)
        {
            lines.push(line);
        }
    }
    drain(link, &session.socket)?;
    Ok(lines)
}

fn drain(link: &mut Link, socket: &UdpSocket) -> Result<(), String> {
    loop {
        match link.rtc.poll_output() {
            Ok(Output::Timeout(at)) => {
                link.timeout = at;
                return Ok(());
            }
            Ok(Output::Transmit(transmit)) => {
                let _ = socket.send_to(&transmit.contents, transmit.destination);
            }
            Ok(Output::Event(_)) => {}
            Err(err) => return Err(err.to_string()),
        }
    }
}

fn emit_ice_candidate(
    session: &RelaySession,
    peer: &str,
    line: &str,
    sdp_mid: &str,
    sdp_m_line_index: u32,
    receiver_role: bool,
) {
    let from_id = if peer == LOCAL_VIEWER_PEER_ID {
        LOCAL_VIEWER_PEER_ID
    } else if session.local_peer_id.is_empty() {
        peer
    } else {
        session.local_peer_id.as_str()
    };
    let mut value = json!({
        "type": "ice-candidate",
        "from": from_id,
        "to": peer,
        "purpose": "native-relay",
        "sharerId": session.sharer_id,
        "candidate": {
            "candidate": line.to_string(),
            "sdpMid": sdp_mid,
            "sdpMLineIndex": sdp_m_line_index
        }
    });
    if receiver_role {
        if let Some(obj) = value.as_object_mut() {
            obj.insert("linkRole".into(), json!("receiver"));
        }
    }
    emit_signal(value);
}

fn emit_signal(mut value: Value) {
    let sinal = crate::native_stream::sinal_trace::stamp(&mut value);
    let payload = value.to_string();
    let app = signal::app_handle();
    if let Some(app) = app {
        let _ = app.emit(APP_SIGNAL_EVENT, payload);
        crate::native_stream::sinal_trace::log("relay_node", sinal, "APP_SIGNAL_EVENT emitido");
    } else {
        crate::native_stream::sinal_trace::log(
            "relay_node",
            sinal,
            "APP_SIGNAL_EVENT perdido (sem AppHandle)",
        );
    }
}

fn is_keyframe(data: &[u8]) -> bool {
    data.windows(4).any(|w| w == [0, 0, 0, 1] || w == [0, 0, 1, 0])
        && data.iter().any(|b| (0x1f & (b >> 0)) == 5 || (0x1f & (b >> 0)) == 7)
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
    Some(text.strip_prefix("a=").unwrap_or(text).to_string())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::time::Instant;

    use super::{children_diff, key_wanted_after, leaving_done, qa_blackhole_flag, CHILD_LEAVE_GRACE};

    /// Duas pontas str0m em memória: o pedido do nó tem de sair pelo elo e virar
    /// `KeyframeRequest` em quem transmite.
    #[test]
    fn pedido_de_quadro_chave_chega_a_quem_transmite() {
        use std::time::Duration;
        use str0m::change::SdpAnswer;
        use str0m::media::{Direction, Frequency, KeyframeRequestKind, MediaKind, MediaTime};
        use str0m::net::{Protocol, Receive};
        use str0m::{Candidate, Event, Input, Output, Rtc};

        let mut now = Instant::now();
        let addrs = ["127.0.0.1:5001".parse().unwrap(), "127.0.0.1:5002".parse().unwrap()];
        let mut host = super::build_link("node", true, now).unwrap();
        let mut node = super::build_link("host", false, now).unwrap();
        for (link, addr) in [(&mut host, addrs[0]), (&mut node, addrs[1])] {
            link.rtc.add_local_candidate(Candidate::host(addr, "udp").unwrap());
        }
        let mut changes = host.rtc.sdp_api();
        let mid = changes.add_media(MediaKind::Video, Direction::SendRecv, None, None, None);
        let (offer, pending) = changes.apply().unwrap();
        let answer = node.rtc.sdp_api().accept_offer(offer).unwrap();
        let answer = SdpAnswer::from_sdp_string(&answer.to_sdp_string()).unwrap();
        host.rtc.sdp_api().accept_answer(pending, answer).unwrap();
        host.mid = Some(mid);
        super::negotiate_send(&mut host);

        fn poll(rtc: &mut Rtc, now: Instant, events: &mut Vec<Event>) -> Vec<(std::net::SocketAddr, Vec<u8>)> {
            let mut packets = Vec::new();
            loop {
                match rtc.poll_output().unwrap() {
                    Output::Timeout(at) => {
                        if at > now {
                            return packets;
                        }
                        rtc.handle_input(Input::Timeout(now)).unwrap();
                    }
                    Output::Transmit(packet) => packets.push((packet.destination, packet.contents.to_vec())),
                    Output::Event(event) => events.push(event),
                }
            }
        }

        let (mut asked, mut received) = (false, false);
        for step in 0..600u64 {
            now += Duration::from_millis(10);
            let (mut from_host, mut from_node) = (Vec::new(), Vec::new());
            host.rtc.handle_input(Input::Timeout(now)).unwrap();
            node.rtc.handle_input(Input::Timeout(now)).unwrap();
            let to_node = poll(&mut host.rtc, now, &mut from_host);
            let to_host = poll(&mut node.rtc, now, &mut from_node);
            for (rtc, packets, source) in [(&mut node.rtc, to_node, addrs[0]), (&mut host.rtc, to_host, addrs[1])] {
                for (destination, bytes) in packets {
                    let contents = bytes.as_slice().try_into().unwrap();
                    let _ = rtc.handle_input(Input::Receive(now, Receive { proto: Protocol::Udp, source, destination, contents }));
                }
            }
            received |= from_node.iter().any(|event| matches!(event, Event::MediaData(_)));
            if from_host.iter().any(|event| matches!(event, Event::KeyframeRequest(_))) {
                assert!(asked, "ninguém tinha pedido");
                return;
            }
            if host.rtc.is_connected() && step % 3 == 0 {
                let pt = host.pt.expect("H.264 negociado");
                let time = MediaTime::new(step * 900, Frequency::NINETY_KHZ);
                let frame = [0, 0, 0, 1, 0x65, 1, 2, 3, 4];
                host.rtc.writer(mid).unwrap().write(pt, now, time, &frame[..]).unwrap();
            }
            if received && !asked {
                asked = node.rtc.writer(mid).unwrap().request_keyframe(None, KeyframeRequestKind::Pli).is_ok();
            }
        }
        panic!("o pedido não chegou: recebeu={received} pediu={asked}");
    }

    #[test]
    fn quadro_chave_e_pedido_ate_chegar() {
        let (key, delta, gap) = ((true, false), (false, false), (false, true));
        assert!(!key_wanted_after(false, &[delta], false));
        assert!(key_wanted_after(false, &[delta, gap], false), "quadro perdido");
        assert!(key_wanted_after(true, &[delta], false), "continua pedindo");
        assert!(!key_wanted_after(true, &[gap, key, delta], false), "chegou");
        assert!(key_wanted_after(false, &[key, gap], false), "perdeu de novo");
        assert!(key_wanted_after(false, &[], true), "filho pediu");
    }

    #[test]
    fn filho_que_sai_do_plano_segue_recebendo_ate_o_prazo() {
        let now = Instant::now();
        let leaving = HashMap::from([("b".to_string(), now + CHILD_LEAVE_GRACE)]);
        assert!(leaving_done(&leaving, now, |_| false).is_empty());
        assert_eq!(leaving_done(&leaving, now, |_| true), vec!["b".to_string()]);
        assert_eq!(leaving_done(&leaving, now + CHILD_LEAVE_GRACE, |_| false), vec!["b".to_string()]);
    }

    #[test]
    fn lista_nova_de_filhos_so_mexe_em_quem_mudou() {
        let ids = |list: &[&str]| list.iter().map(|id| id.to_string()).collect::<Vec<_>>();
        assert_eq!(children_diff(&ids(&["a", "b"]), &ids(&["b", "c"])), (ids(&["a"]), ids(&["c"])));
        assert_eq!(children_diff(&ids(&["a"]), &ids(&["a"])), (ids(&[]), ids(&[])));
        assert_eq!(children_diff(&ids(&["a"]), &ids(&[])), (ids(&["a"]), ids(&[])));
    }

    #[test]
    fn blackhole_do_qa_so_liga_com_valor_1() {
        assert!(qa_blackhole_flag(Some("1")));
        assert!(qa_blackhole_flag(Some(" 1 ")));
        assert!(!qa_blackhole_flag(None));
        assert!(!qa_blackhole_flag(Some("")));
        assert!(!qa_blackhole_flag(Some("0")));
        assert!(!qa_blackhole_flag(Some("true")));
    }
}
