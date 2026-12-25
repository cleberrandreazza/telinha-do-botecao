//! Nó relay P2P nativo: repassa H.264 e Opus pelo str0m sem reencode (fase 3b).

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicU32, AtomicU8, Ordering};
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
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc, RtcConfig};

use crate::ai_router::MAX_RELAY_CHILDREN;
use crate::native_stream::live_heartbeat::{heartbeat_frame, heartbeat_step, HeartbeatAction, HeartbeatState};
use crate::native_stream::signal::{self, APP_SIGNAL_EVENT};
use crate::native_stream::viewers::IDR_INTERVAL;
use crate::native_stream::stun;
use crate::native_stream::usage::LoopPulse;
use crate::native_stream::webrtc::{offered_audio_mid, offered_video_mid, TimerPeriod};

const SOCKET_WAIT: Duration = Duration::from_millis(2);
const H264_PLID: u32 = 0x42e02a;
const OPUS_PT: u8 = 111;
pub const LOCAL_VIEWER_PEER_ID: &str = "__local_self__";
/// Elo sem ICE por este tempo é largado. Uma oscilação curta volta antes.
const LINK_DROP_GRACE: Duration = Duration::from_secs(8);
/// Prazo para o pai novo entregar: entre casas o ICE demora.
const PARENT_START_AFTER: Duration = Duration::from_secs(3);
/// Vídeo do pai que parou por este tempo: o app é avisado (e de novo a cada `PARENT_SILENT_EVERY`).
const PARENT_SILENT_AFTER: Duration = Duration::from_secs(2);
/// O pai responde mas não tem vídeo: quem parou foi alguém acima dele. Espera o ramo se
/// refazer, senão cada nível acusaria o de cima e a árvore inteira trocaria de lugar.
const PARENT_STARVED_AFTER: Duration = Duration::from_millis(3_500);
const PARENT_ALIVE_WINDOW: Duration = Duration::from_millis(1_500);
const PARENT_SILENT_EVERY: Duration = Duration::from_millis(500);
/// Datagramas lidos por passo: um erro ou uma enxurrada não prende o laço.
/// Quadros válidos que o pai novo entrega antes de substituir um que ainda funciona.
const SWAP_FRAMES: u32 = 15;
/// Pai em uso sem vídeo por este tempo: o novo assume no primeiro quadro-chave.
const PARENT_STALE: Duration = Duration::from_millis(500);
const UDP_RECV_BURST: usize = 4_096;
const STUN_RETRY: Duration = Duration::from_millis(500);
const STUN_TRIES: u32 = 10;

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

pub(super) enum SessionMsg {
    Signal(String),
    /// Lista nova de filhos: a conexão com o pai e o player local continuam.
    Children(Vec<String>),
    /// Pai novo: o atual segue alimentando os filhos até o novo entregar (`SWAP_FRAMES`).
    Parent(String),
}

/// Saída de sinalização do nó. No app é o evento Tauri; nos testes, a rede simulada.
pub(super) type Emit = Arc<dyn Fn(Value) + Send + Sync>;

pub(super) struct SessionCtrl {
    pub(super) tx: Sender<SessionMsg>,
    handle: JoinHandle<()>,
    parent_id: String,
    child_count: u8,
    /// Perda de saída vista por todos os filhos remotos, em milésimos (`NO_LOSS` sem medida).
    loss: Arc<AtomicU32>,
}

const NO_LOSS: u32 = u32::MAX;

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

pub(super) struct Link {
    peer: String,
    pub(super) rtc: Rtc,
    pub(super) mid: Option<Mid>,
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
    connected: bool,
    disconnected_since: Option<Instant>,
    /// Último datagrama aceito deste elo (mídia, RTCP ou ICE).
    last_packet: Instant,
    /// Perda de saída no último segundo, quando o outro lado a informou.
    loss: Option<f32>,
}

impl Link {
    fn dead(&self, now: Instant) -> bool {
        self.gone
            || self.disconnected_since.is_some_and(|since| now.saturating_duration_since(since) >= LINK_DROP_GRACE)
    }
}

/// Descobre o endereço público sem parar o laço: o DNS roda noutra thread e a resposta
/// chega pelo mesmo socket da mídia, lida junto com os outros datagramas.
struct StunProbe {
    transaction: [u8; 12],
    resolved: Receiver<SocketAddr>,
    servers: Vec<SocketAddr>,
    tries: u32,
    next_at: Instant,
}

impl StunProbe {
    fn start(now: Instant) -> Self {
        let (tx, resolved) = std::sync::mpsc::channel();
        let _ = thread::Builder::new().name("native-relay-dns".into()).spawn(move || {
            for host in stun::PUBLIC_STUN_SERVERS {
                if let Some(addr) = host.to_socket_addrs().ok().and_then(|mut all| all.find(SocketAddr::is_ipv4)) {
                    let _ = tx.send(addr);
                }
            }
        });
        Self { transaction: stun::transaction_id(), resolved, servers: Vec::new(), tries: 0, next_at: now }
    }

    fn poll(&mut self, socket: &UdpSocket, now: Instant) {
        while let Ok(server) = self.resolved.try_recv() {
            self.servers.push(server);
            let _ = socket.send_to(&stun::binding_request(&self.transaction), server);
        }
        if now < self.next_at || self.tries >= STUN_TRIES || self.servers.is_empty() {
            return;
        }
        self.tries += 1;
        self.next_at = now + STUN_RETRY;
        for server in &self.servers {
            let _ = socket.send_to(&stun::binding_request(&self.transaction), server);
        }
    }
}

struct RelaySession {
    sharer_id: String,
    /// Pai pedido pelo plano. O que alimenta agora é `parent`, que pode ainda ser o anterior.
    parent_id: String,
    local_peer_id: String,
    parent: Option<Link>,
    /// Elo novo com o pai, que só assume depois de `SWAP_FRAMES` quadros válidos.
    next_parent: Option<Link>,
    /// Quadros seguidos do elo novo desde um quadro-chave.
    next_frames: u32,
    next_key_request: Option<Instant>,
    /// Desde quando o pai pedido não entrega nada. `None`: é ele que está em uso.
    awaiting_parent: Option<Instant>,
    /// Offer de quem ainda não é o pai: o plano deste nó pode chegar depois dela.
    early_offer: Option<(String, String, u64)>,
    /// Endereço `(pai, candidato)` que chegou antes da offer.
    early_parent_ice: Vec<(String, String)>,
    children: HashMap<String, Link>,
    socket: UdpSocket,
    local: SocketAddr,
    /// Endereços anunciados como candidatos host. O socket escuta em 0.0.0.0,
    /// e o str0m só aceita um pacote cujo destino é um candidato local.
    hosts: Vec<SocketAddr>,
    srflx: Option<SocketAddr>,
    stun: Option<StunProbe>,
    child_ids: Vec<String>,
    /// Filhos que saíram do plano e ainda recebem até o prazo, enquanto abrem o direto.
    leaving: HashMap<String, Instant>,
    /// Falta um quadro-chave do pai; o pedido se repete até ele chegar.
    key_wanted: bool,
    last_key_request: Option<Instant>,
    /// Modo de vida do espectador local enquanto o mpv mostra a imagem.
    heartbeat: HeartbeatState,
    /// Último vídeo recebido do pai (ou o início da espera por ele).
    last_video: Instant,
    silent_reported: Option<Instant>,
    loss: Arc<AtomicU32>,
    emit: Emit,
}

pub fn active_relayed_streams() -> u8 {
    ACTIVE_STREAMS.load(Ordering::Relaxed)
}

pub fn active_relay_children() -> u8 {
    ACTIVE_CHILDREN.load(Ordering::Relaxed)
}

/// Pior perda de saída entre os nós desta máquina, de 0 a 1. `None` sem filho medido.
pub fn egress_loss() -> Option<f64> {
    let hub = HUB.lock().expect("relay hub");
    hub.sessions
        .values()
        .map(|ctrl| ctrl.loss.load(Ordering::Relaxed))
        .filter(|loss| *loss != NO_LOSS)
        .max()
        .map(|loss| f64::from(loss) / 1000.0)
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
            let same_parent = ctrl.parent_id == parent_id;
            if !ctrl.handle.is_finished()
                && (same_parent || ctrl.tx.send(SessionMsg::Parent(parent_id.clone())).is_ok())
                && ctrl.tx.send(SessionMsg::Children(children.clone())).is_ok()
            {
                ctrl.parent_id = parent_id;
                ctrl.child_count = child_count;
                recount_children(&hub);
                eprintln!("[native-relay] filhos atualizados sharer={sharer_id} filhos={child_count}");
                return Ok(());
            }
        }
    }
    stop_relay_node(sharer_id.clone())?;
    let log_sharer = sharer_id.clone();
    let ctrl = spawn_session(
        sharer_id.clone(),
        parent_id.clone(),
        children.clone(),
        local_peer_id.trim().to_string(),
        Arc::new(emit_to_app),
    )?;
    let mut hub = HUB.lock().expect("relay hub");
    hub.sessions.insert(sharer_id.clone(), ctrl);
    flush_pending_signals(&mut hub, &sharer_id);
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
        recount_children(&hub);
        eprintln!("[native-relay] sessão parada sharer={sharer_id}");
    }
    Ok(())
}

fn recount_children(hub: &RelayHub) {
    let active = hub.sessions.values().fold(0u8, |sum, ctrl| sum.saturating_add(ctrl.child_count));
    ACTIVE_CHILDREN.store(active, Ordering::Relaxed);
    // Contado a partir das sessões: somar e subtrair em dois lugares levava 0 a 255.
    ACTIVE_STREAMS.store(hub.sessions.len().min(usize::from(u8::MAX)) as u8, Ordering::Relaxed);
}

pub(super) fn spawn_session(
    sharer_id: String,
    parent_id: String,
    children: Vec<String>,
    local_peer_id: String,
    emit: Emit,
) -> Result<SessionCtrl, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let loss = Arc::new(AtomicU32::new(NO_LOSS));
    let child_count = children.len() as u8;
    let (parent, shared) = (parent_id.clone(), loss.clone());
    let handle = thread::Builder::new()
        .name("native-relay".into())
        .spawn(move || match RelaySession::open(sharer_id, parent, children, local_peer_id, shared, emit) {
            Ok(session) => run_session(session, rx),
            Err(err) => eprintln!("[native-relay] UDP: {err}"),
        })
        .map_err(|err| format!("thread do relay nativo: {err}"))?;
    Ok(SessionCtrl { tx, handle, parent_id, child_count, loss })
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

impl RelaySession {
    fn open(
        sharer_id: String,
        parent_id: String,
        child_ids: Vec<String>,
        local_peer_id: String,
        loss: Arc<AtomicU32>,
        emit: Emit,
    ) -> Result<Self, String> {
        let socket = UdpSocket::bind(SocketAddr::from(([0, 0, 0, 0], 0))).map_err(|err| err.to_string())?;
        let local = socket.local_addr().map_err(|err| err.to_string())?;
        socket.set_nonblocking(true).map_err(|err| err.to_string())?;
        let now = Instant::now();
        Ok(Self {
            sharer_id,
            parent_id,
            local_peer_id,
            parent: None,
            next_parent: None,
            next_frames: 0,
            next_key_request: None,
            awaiting_parent: Some(now),
            early_offer: None,
            early_parent_ice: Vec::new(),
            children: HashMap::new(),
            socket,
            local,
            hosts: crate::native_stream::webrtc::announced_udp_hosts(local),
            srflx: None,
            stun: Some(StunProbe::start(now)),
            child_ids,
            leaving: HashMap::new(),
            key_wanted: false,
            last_key_request: None,
            heartbeat: HeartbeatState::default(),
            last_video: now,
            silent_reported: None,
            loss,
            emit,
        })
    }
}

/// O nó só para quando o app o larga (canal fechado). A flag `STOP` é da transmissão própria:
/// ela continua ligada depois que a pessoa para de transmitir e matava o nó na abertura.
fn run_session(mut session: RelaySession, rx: Receiver<SessionMsg>) {
    let _timer = TimerPeriod::begin();
    if let Err(err) = originate_child(&mut session, LOCAL_VIEWER_PEER_ID) {
        eprintln!("[native-relay] offer local: {err}");
    }
    for child in &session.child_ids.clone() {
        if let Err(err) = originate_child(&mut session, child) {
            eprintln!("[native-relay] offer para {child}: {err}");
        }
    }
    let mut pulse = LoopPulse::start();
    loop {
        pulse.beat();
        match rx.recv_timeout(SOCKET_WAIT) {
            Ok(message) => on_session_msg(&mut session, message),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        while let Ok(message) = rx.try_recv() {
            on_session_msg(&mut session, message);
        }
        pump(&mut session, Instant::now());
    }
}

fn on_session_msg(session: &mut RelaySession, message: SessionMsg) {
    match message {
        SessionMsg::Signal(text) => {
            if let Err(err) = ingest_signal(session, &text) {
                eprintln!("[native-relay] sinal: {err}");
            }
        }
        SessionMsg::Parent(parent_id) => {
            let now = Instant::now();
            let in_use = session.parent.as_ref().is_some_and(|link| link.peer == parent_id && !link.dead(now));
            session.parent_id = parent_id;
            session.next_parent = None;
            session.next_frames = 0;
            session.silent_reported = None;
            // De volta a quem já alimenta: não há o que esperar.
            session.awaiting_parent = (!in_use).then_some(now);
            if let Some((peer, sdp, sinal)) = session.early_offer.take_if(|(peer, ..)| *peer == session.parent_id) {
                if let Err(err) = accept_parent(session, &peer, &sdp, sinal) {
                    eprintln!("[native-relay] offer adiantada de {peer}: {err}");
                }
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
            } else {
                session.early_offer = Some((from, sdp, sinal));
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
    for (from, ice) in std::mem::take(&mut session.early_parent_ice) {
        if from == peer {
            push_remote_ice(&session.socket, &mut link, &ice);
        }
    }
    session.next_parent = Some(link);
    session.next_frames = 0;
    session.next_key_request = None;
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
    emit_signal(session, answer_msg);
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
    emit_signal(session, json!({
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
        // O elo mais novo é o que está negociando; sem nenhum deste pai, espera a offer.
        let link = [session.next_parent.as_mut(), session.parent.as_mut()]
            .into_iter()
            .flatten()
            .find(|link| link.peer == peer);
        if let Some(parent) = link {
            push_remote_ice(socket, parent, candidate);
        } else {
            session.early_parent_ice.push((peer.to_string(), candidate.to_string()));
            if session.early_parent_ice.len() > EARLY_SIGNAL_MAX {
                session.early_parent_ice.remove(0);
            }
        }
        return Ok(());
    }
    if !session.children.contains_key(peer) {
        // Endereço de um futuro pai: acompanha a offer adiantada.
        session.early_parent_ice.push((peer.to_string(), candidate.to_string()));
        if session.early_parent_ice.len() > EARLY_SIGNAL_MAX {
            session.early_parent_ice.remove(0);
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
    let pending_media = poll_parents(session, now);
    feed_live_tap(session, &pending_media);
    let mut unused = Vec::new();
    for child in session.children.values_mut().filter(|child| !child.gone) {
        poll_link(child, &session.socket, now, &mut unused);
    }
    distribute(session, &pending_media, now);
    if session.key_wanted {
        request_parent_keyframe(session, now);
    }
    receive_udp(session, now);
    if let Some(stun) = session.stun.as_mut() {
        stun.poll(&session.socket, now);
    }
    report_silent_parent(session, now);
    drop_dead_children(session, now);
    publish_loss(session);
}

/// Mídia do pai em uso. O elo novo prova primeiro que entrega (`SWAP_FRAMES` quadros
/// seguidos) e assume num quadro-chave; até lá o anterior alimenta a tela e os filhos.
/// Se o anterior já parou, o primeiro quadro-chave do novo basta.
fn poll_parents(session: &mut RelaySession, now: Instant) -> Vec<MediaUnit> {
    let mut units = Vec::new();
    if let Some(parent) = session.parent.as_mut().filter(|link| !link.gone) {
        poll_link(parent, &session.socket, now, &mut units);
    }
    if units.iter().any(|unit| !unit.audio) {
        session.last_video = now;
    }
    let current_works = session.parent.as_ref().is_some_and(|link| !link.gone)
        && now.saturating_duration_since(session.last_video) < PARENT_STALE;
    let mut fresh = Vec::new();
    if let Some(next) = session.next_parent.as_mut().filter(|link| !link.gone) {
        poll_link(next, &session.socket, now, &mut fresh);
    }
    let mut swap_at = None;
    for (index, unit) in fresh.iter().enumerate().filter(|(_, unit)| !unit.audio) {
        session.awaiting_parent = Some(now);
        let key = is_keyframe(&unit.data);
        if key && (!current_works || session.next_frames >= SWAP_FRAMES) {
            swap_at = Some(index);
            break;
        }
        session.next_frames = match (key, unit.gap || session.next_frames == 0) {
            (true, _) => session.next_frames.max(1),
            (false, true) => 0,
            (false, false) => session.next_frames + 1,
        };
    }
    if let Some(at) = swap_at {
        units = fresh.split_off(at);
        session.parent = session.next_parent.take();
        // Outra numeração: ninguém decodifica nada antes deste quadro-chave.
        units[0].gap = true;
        session.awaiting_parent = None;
        session.last_video = now;
        session.silent_reported = None;
        eprintln!("[native-relay] pai em uso {} sharer={}", session.parent_id, session.sharer_id);
        emit_signal(session, json!({
            "type": "relay-parent-active",
            "to": LOCAL_VIEWER_PEER_ID,
            "purpose": "native-relay",
            "sharerId": session.sharer_id,
            "parentId": session.parent_id,
        }));
        return units;
    }
    // Falta o quadro-chave de abertura ou o da troca.
    if session.next_frames == 0 || session.next_frames >= SWAP_FRAMES || !current_works {
        if let Some(next) = session.next_parent.as_mut().filter(|link| link.connected && !link.gone) {
            request_keyframe(next, &mut session.next_key_request, now);
        }
    }
    units
}

/// Entrega o vídeo do pai ao mpv da live, quando há tap ativo. Roda antes de `distribute`:
/// o `key_wanted` pedido pelo tap passa por `key_wanted_after`, que o atende ou o mantém.
fn feed_live_tap(session: &mut RelaySession, units: &[MediaUnit]) {
    let Some(queue) = crate::native_stream::live_tap::active(&session.sharer_id) else {
        return;
    };
    for unit in units.iter().filter(|unit| !unit.audio) {
        queue.push(&unit.data, is_keyframe(&unit.data), unit.gap, unit.rtp_ticks);
    }
    if queue.take_wants_key() {
        session.key_wanted = true;
    }
}

/// Um filho que falha é marcado e largado; os outros e a tela local seguem.
fn distribute(session: &mut RelaySession, units: &[MediaUnit], now: Instant) {
    let tap = crate::native_stream::live_tap::active(&session.sharer_id);
    let showing = tap.is_some_and(|queue| queue.is_shown());
    let has_video = units.iter().any(|unit| !unit.audio);
    let (action, heartbeat) = heartbeat_step(session.heartbeat, showing, has_video, now);
    session.heartbeat = heartbeat;
    let video: Vec<(bool, bool)> = units
        .iter()
        .filter(|unit| !unit.audio)
        .map(|unit| (is_keyframe(&unit.data), unit.gap))
        .collect();
    let mut child_asked = false;
    for (peer, child) in session.children.iter_mut() {
        if peer == LOCAL_VIEWER_PEER_ID && showing {
            // Modo de vida: o pedido do vídeo local não vai ao pai; o mpv pede o dele.
            child.wants_key = false;
            continue;
        }
        child_asked |= std::mem::take(&mut child.wants_key);
    }
    if action == HeartbeatAction::Resume {
        session.key_wanted = true;
        if let Some(child) = session.children.get_mut(LOCAL_VIEWER_PEER_ID) {
            child.awaiting_key = true;
        }
    }
    session.key_wanted = key_wanted_after(session.key_wanted, &video, child_asked);
    for (peer, child) in session.children.iter_mut() {
        if peer == LOCAL_VIEWER_PEER_ID && action.is_heartbeat() {
            for unit in units.iter().filter(|unit| unit.audio) {
                forward_unit(child, unit, now, &session.socket);
            }
            if let HeartbeatAction::Send(use_b) = action {
                if let Some(video_unit) = units.iter().find(|unit| !unit.audio) {
                    let beat = MediaUnit {
                        pt: video_unit.pt,
                        wallclock: video_unit.wallclock,
                        rtp_ticks: video_unit.rtp_ticks,
                        data: heartbeat_frame(use_b),
                        audio: false,
                        gap: false,
                    };
                    forward_unit(child, &beat, now, &session.socket);
                }
            }
            continue;
        }
        for unit in units {
            // Os filhos recebem numeração nova e não percebem o buraco: sem esta
            // espera decodificavam quadros sem referência e a imagem parava.
            if unit.gap {
                child.awaiting_key = true;
            }
            forward_unit(child, unit, now, &session.socket);
        }
    }
}

/// Watchdog do pai. Mede o vídeo que chega ao nó, então vale com a janela escondida.
fn report_silent_parent(session: &mut RelaySession, now: Instant) {
    // Com o pai antigo ainda entregando, o que se mede é a espera pelo novo.
    let silent = now.saturating_duration_since(session.awaiting_parent.unwrap_or(session.last_video));
    let starved = session.awaiting_parent.is_none()
        && session.parent.as_ref().is_some_and(|link| {
            !link.gone && now.saturating_duration_since(link.last_packet) < PARENT_ALIVE_WINDOW
        });
    let limit = if session.awaiting_parent.is_some() {
        PARENT_START_AFTER
    } else if starved {
        PARENT_STARVED_AFTER
    } else {
        PARENT_SILENT_AFTER
    };
    if silent < limit
        || session.silent_reported.is_some_and(|at| now.saturating_duration_since(at) < PARENT_SILENT_EVERY)
    {
        return;
    }
    session.silent_reported = Some(now);
    (session.emit)(json!({
        "type": "relay-parent-silent",
        "to": LOCAL_VIEWER_PEER_ID,
        "purpose": "native-relay",
        "sharerId": session.sharer_id,
        "parentId": session.parent_id,
        "silentMs": silent.as_millis() as u64,
    }));
}

fn drop_dead_children(session: &mut RelaySession, now: Instant) {
    let mut done = leaving_done(&session.leaving, now, |child| {
        session.children.get(child).map_or(true, |link| link.dead(now))
    });
    // A tela local não sai: quem a refaz é o app.
    done.extend(
        session
            .children
            .iter()
            .filter(|(peer, link)| peer.as_str() != LOCAL_VIEWER_PEER_ID && link.dead(now))
            .map(|(peer, _)| peer.clone()),
    );
    for child in done {
        session.leaving.remove(&child);
        if session.children.remove(&child).is_some() {
            eprintln!("[native-relay] filho {child} largado sharer={}", session.sharer_id);
        }
    }
}

/// Perda comum a todos os filhos remotos aponta o upload deste nó; a de um só, a rede dele.
fn publish_loss(session: &RelaySession) {
    let shared = session
        .children
        .iter()
        .filter(|(peer, link)| peer.as_str() != LOCAL_VIEWER_PEER_ID && link.connected)
        .filter_map(|(_, link)| link.loss)
        .reduce(f32::min);
    let value = shared.map_or(NO_LOSS, |loss| (loss.clamp(0.0, 1.0) * 1000.0) as u32);
    session.loss.store(value, Ordering::Relaxed);
}

fn forward_unit(child: &mut Link, unit: &MediaUnit, now: Instant, socket: &UdpSocket) {
    if child.gone || !child.send || !child.connected {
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
        // O str0m só empacota no próximo relógio: sem este passo o quadro esperava o laço dar a volta.
        if child.rtc.handle_input(Input::Timeout(now)).is_err() || drain(child, socket).is_err() {
            child.gone = true;
        }
    }
}

fn poll_link(link: &mut Link, socket: &UdpSocket, now: Instant, out: &mut Vec<MediaUnit>) {
    let polled = drain_into(link, socket, now, out).and_then(|()| {
        if now < link.timeout {
            return Ok(());
        }
        link.rtc.handle_input(Input::Timeout(now)).map_err(|err| err.to_string())?;
        drain_into(link, socket, now, out)
    });
    if let Err(err) = polled {
        eprintln!("[native-relay] elo {}: {err}", link.peer);
        link.gone = true;
    }
}

fn on_link_event(
    link: &mut Link,
    event: Event,
    now: Instant,
    out: &mut Vec<MediaUnit>,
) {
    let recv = !link.send;
    match event {
        Event::Connected => {
            link.connected = true;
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
        Event::IceConnectionStateChange(state) => {
            link.disconnected_since = (state == IceConnectionState::Disconnected).then_some(now);
        }
        Event::PeerStats(stats) if !recv => link.loss = stats.egress_loss_fraction,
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
    if let Some(parent) = session.parent.as_mut().filter(|link| !link.gone) {
        request_keyframe(parent, &mut session.last_key_request, now);
    }
}

fn request_keyframe(link: &mut Link, last: &mut Option<Instant>, now: Instant) {
    if last.is_some_and(|at| now.saturating_duration_since(at) < IDR_INTERVAL) {
        return;
    }
    let Some(mut writer) = link.mid.and_then(|mid| link.rtc.writer(mid)) else {
        return;
    };
    // Falha enquanto o primeiro pacote do pai não chega: tenta de novo no próximo passo.
    if writer.request_keyframe(None, KeyframeRequestKind::Pli).is_ok() {
        *last = Some(now);
        eprintln!("[native-relay] quadro-chave pedido ao pai {}", link.peer);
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
    for _ in 0..UDP_RECV_BURST {
        match session.socket.recv_from(&mut buf) {
            Ok((n, source)) => route_datagram(session, now, source, &buf[..n]),
            Err(err) if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => break,
            // O Windows devolve ConnectionReset quando um filho fechou a porta. O erro é daquele
            // envio: os datagramas dos outros continuam na fila.
            Err(err) if err.kind() == ErrorKind::ConnectionReset => {}
            Err(err) => {
                eprintln!("[native-relay] UDP: {err}");
                break;
            }
        }
    }
}

fn route_datagram(session: &mut RelaySession, now: Instant, source: SocketAddr, payload: &[u8]) {
    if let Some(addr) = session.stun.as_ref().and_then(|stun| stun::mapped_address(payload, &stun.transaction)) {
        session.stun = None;
        announce_srflx(session, addr);
        return;
    }
    let hosts = &session.hosts;
    // O loopback do player local (`__local_self__`) não passa por NAT:
    // o blackhole do QA só corta os filhos remotos.
    let blackhole = *QA_BLACKHOLE_CHILDREN;
    let parents = [session.next_parent.as_mut(), session.parent.as_mut()].into_iter().flatten();
    let children = session
        .children
        .iter_mut()
        .filter(|(peer, _)| !blackhole || peer.as_str() == LOCAL_VIEWER_PEER_ID)
        .map(|(_, link)| link);
    let _ = parents
        .chain(children)
        .filter(|link| !link.gone)
        .any(|link| ingest(link, hosts, now, source, payload));
}

/// O endereço público chegou com os elos já abertos: entra em cada um e segue por trickle.
fn announce_srflx(session: &mut RelaySession, addr: SocketAddr) {
    // Sem o endereço no log: IP de ninguém aparece em registro.
    eprintln!("[native-relay] STUN srflx descoberto");
    session.srflx = Some(addr);
    if session.hosts.contains(&addr) {
        return;
    }
    let base = session.hosts.last().copied().unwrap_or(session.local);
    let mut lines = Vec::new();
    let parents = [session.next_parent.as_mut(), session.parent.as_mut()].into_iter().flatten();
    for link in parents.chain(session.children.values_mut()) {
        if link.peer == LOCAL_VIEWER_PEER_ID {
            continue;
        }
        let Ok(candidate) = Candidate::server_reflexive(addr, base, "udp") else { continue };
        if let Some(line) = link.rtc.add_local_candidate(candidate).map(Candidate::to_sdp_string) {
            let mid = link.mid.map(|mid| mid.to_string()).unwrap_or_else(|| "0".to_string());
            lines.push((link.peer.clone(), line, mid, link.send));
        }
    }
    for (peer, line, mid, child) in lines {
        emit_ice_candidate(session, &peer, &line, &mid, 0, child);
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
            link.last_packet = now;
            if let Err(err) = link.rtc.handle_input(input) {
                eprintln!("[native-relay] pacote de {}: {err}", link.peer);
                link.gone = true;
            }
            return true;
        }
    }
    false
}

pub(super) fn build_link(peer: &str, send: bool, now: Instant) -> Result<Link, String> {
    let mut config = RtcConfig::new().clear_codecs().set_stats_interval(Some(Duration::from_secs(1)));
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
        connected: false,
        disconnected_since: None,
        last_packet: now,
        loss: None,
    })
}

pub(super) fn negotiate_recv(link: &mut Link) {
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
    // Sem srflx ainda, a offer sai com os endereços locais e o público vai por trickle.
    if let Some(srflx) = session.srflx.filter(|addr| !hosts.contains(addr)) {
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

/// Esvazia a saída fora do laço (depois de escrever ou negociar). Os eventos valem do mesmo
/// jeito: descartá-los perdia pedidos de quadro-chave. Mídia não aparece aqui.
fn drain(link: &mut Link, socket: &UdpSocket) -> Result<(), String> {
    drain_into(link, socket, Instant::now(), &mut Vec::new())
}

fn drain_into(link: &mut Link, socket: &UdpSocket, now: Instant, out: &mut Vec<MediaUnit>) -> Result<(), String> {
    loop {
        match link.rtc.poll_output() {
            Ok(Output::Timeout(at)) => {
                link.timeout = at;
                return Ok(());
            }
            Ok(Output::Transmit(transmit)) => {
                let _ = socket.send_to(&transmit.contents, transmit.destination);
            }
            Ok(Output::Event(event)) => on_link_event(link, event, now, out),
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
    emit_signal(session, value);
}

fn emit_signal(session: &RelaySession, value: Value) {
    (session.emit)(value);
}

fn emit_to_app(mut value: Value) {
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

/// O quadro (Annex B) traz uma fatia IDR? Lê só o cabeçalho de cada NAL: os bytes do corpo
/// podem ter qualquer valor, e SPS/PPS sozinhos não reiniciam a imagem.
fn is_keyframe(data: &[u8]) -> bool {
    const NAL_IDR: u8 = 5;
    data.windows(4).any(|window| window[..3] == [0, 0, 1] && window[3] & 0x1f == NAL_IDR)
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
pub(super) mod tests {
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

    /// Quadro H.264 Annex B: SPS e PPS opcionais mais uma fatia do tipo pedido.
    fn annex_b(nal: u8, headers: bool, len: usize) -> Vec<u8> {
        let mut out = Vec::new();
        if headers {
            out.extend([0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x2a, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80]);
        }
        out.extend([0, 0, 0, 1, nal]);
        // Corpo com todos os valores de byte, menos sequências que imitam start code.
        out.extend((0..len).map(|index| (index % 251 + 4) as u8));
        out
    }

    #[test]
    fn so_idr_conta_como_quadro_chave() {
        for len in [0, 50, 5_000] {
            assert!(!super::is_keyframe(&annex_b(0x41, false, len)), "delta de {len} bytes");
            assert!(super::is_keyframe(&annex_b(0x65, false, len)), "IDR de {len} bytes");
            assert!(super::is_keyframe(&annex_b(0x65, true, len)), "IDR com SPS/PPS");
        }
        assert!(!super::is_keyframe(&annex_b(0x41, true, 50)), "SPS sem IDR não reinicia a imagem");
        assert!(super::is_keyframe(&[0, 0, 1, 0x25, 1]), "start code de 3 bytes");
        assert!(!super::is_keyframe(&[]));
    }

    /// Os testes abaixo mexem no HUB e nos contadores do processo.
    pub(crate) static HUB_TESTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn wait_until(limit: std::time::Duration, mut done: impl FnMut() -> bool) -> bool {
        let start = Instant::now();
        while start.elapsed() < limit {
            if done() {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        done()
    }

    fn session_alive(sharer: &str) -> bool {
        super::HUB.lock().unwrap().sessions.get(sharer).is_some_and(|ctrl| !ctrl.handle.is_finished())
    }

    #[test]
    fn no_relay_vive_depois_que_a_propria_transmissao_parou() {
        let _guard = HUB_TESTS.lock().unwrap_or_else(|err| err.into_inner());
        let before = crate::native_stream::STOP.swap(true, std::sync::atomic::Ordering::SeqCst);
        super::sync_relay_node("live-stop".into(), "live-stop".into(), vec![], "eu".into()).unwrap();
        let died = wait_until(std::time::Duration::from_secs(1), || !session_alive("live-stop"));
        crate::native_stream::STOP.store(before, std::sync::atomic::Ordering::SeqCst);
        super::stop_relay_node("live-stop".into()).unwrap();
        assert!(!died, "o nó encerrou por causa da transmissão própria");
    }

    #[test]
    fn contador_de_streams_volta_a_zero_e_nao_estoura() {
        let _guard = HUB_TESTS.lock().unwrap_or_else(|err| err.into_inner());
        super::sync_relay_node("live-conta".into(), "live-conta".into(), vec![], "eu".into()).unwrap();
        assert_eq!(super::active_relayed_streams(), 1);
        super::stop_relay_node("live-conta".into()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert_eq!(super::active_relayed_streams(), 0);
    }
}
