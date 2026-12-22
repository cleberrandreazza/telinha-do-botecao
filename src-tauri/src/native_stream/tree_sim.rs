//! Prova da árvore de relay com UDP de verdade: o laço real do host (`rtc_loop`), nós reais
//! (`relay_node::spawn_session`) e o roteador real. Só o app (o que o `webrtc.ts` faz com o
//! plano) e a sala são simulados, com atraso de sinalização.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::*;
use crate::ai_router::{AiTopologyEngine, ExcludedRelayLink, PeerTelemetry, RoutingPlan};
use crate::native_stream::relay_node::{
    self, build_link, negotiate_recv, spawn_session, Emit, Link, SessionCtrl, SessionMsg, LOCAL_VIEWER_PEER_ID,
};

const HOST: &str = "host";
const FPS: u64 = 30;
const SIGNAL_DELAY: Duration = Duration::from_millis(40);
const COOLDOWN: Duration = Duration::from_secs(60);
/// Depois de perder o pai, quanto a árvore tem para resolver antes do socorro direto.
const RESCUE_AFTER: Duration = Duration::from_millis(700);
/// O mesmo número da regra de troca no app.
const VALID_FRAMES: u64 = 15;

/// Quadro com o número dele no corpo, para o player saber se dá para decodificar.
fn numbered_frame(index: u32, key: bool, len: usize) -> Vec<u8> {
    let mut data = Vec::with_capacity(len + 40);
    if key {
        data.extend([0, 0, 0, 1, 0x67, 0x64, 0x0c, 0x1f, 0xac, 0xd9, 0x40]);
        data.extend([0, 0, 0, 1, 0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);
    }
    data.extend([0, 0, 0, 1, if key { 0x65 } else { 0x41 }]);
    // Base 128 com o bit alto ligado: nunca imita um start code.
    data.extend((0..4).map(|shift| ((index >> (7 * shift)) & 0x7f) as u8 | 0x80));
    data.extend((0..len).map(|at| (at % 251) as u8 | 1));
    data
}

fn read_frame(data: &[u8]) -> Option<(u32, bool)> {
    data.windows(8).find_map(|window| {
        let nal = window[3] & 0x1f;
        if window[..3] != [0, 0, 1] || (nal != 1 && nal != 5) {
            return None;
        }
        let index = (0..4).map(|at| u32::from(window[4 + at] & 0x7f) << (7 * at)).sum();
        Some((index, nal == 5))
    })
}

/// Uma ponta str0m com socket próprio: o player do WebView ou um pai de mentira.
struct Endpoint {
    link: Link,
    socket: UdpSocket,
    local: SocketAddr,
    timeout: Instant,
    last_packet: Instant,
    connected: bool,
    chain: Option<u32>,
    valid: u64,
    asked: Option<Instant>,
}

impl Endpoint {
    fn new(send: bool) -> Self {
        let socket = UdpSocket::bind("127.0.0.1:0").expect("UDP do player");
        socket.set_nonblocking(true).expect("sem espera");
        let now = Instant::now();
        let mut link = build_link("player", send, now).expect("player");
        let local = socket.local_addr().expect("endereço");
        link.rtc.add_local_candidate(Candidate::host(local, "udp").expect("candidato"));
        Self { link, socket, local, timeout: now, last_packet: now, connected: false, chain: None, valid: 0, asked: None }
    }

    fn answer(sdp: &str) -> (Self, String) {
        let mut end = Self::new(false);
        let offer = str0m::change::SdpOffer::from_sdp_string(sdp).expect("offer");
        let answer = end.link.rtc.sdp_api().accept_offer(offer).expect("answer").to_sdp_string();
        end.link.mid = offered_video_mid(sdp).map(|mid| Mid::from(mid.as_str()));
        negotiate_recv(&mut end.link);
        (end, answer)
    }

    fn ice(&mut self, line: &str) {
        if let Ok(candidate) = Candidate::from_sdp_string(line) {
            self.link.rtc.add_remote_candidate(candidate);
        }
    }

    /// Devolve quantos quadros decodificáveis chegaram.
    fn pump(&mut self, now: Instant) -> u64 {
        let before = self.valid;
        let mut buf = [0u8; 2048];
        loop {
            match self.socket.recv_from(&mut buf) {
                Ok((n, source)) => {
                    let Ok(contents) = buf[..n].try_into() else { continue };
                    self.last_packet = now;
                    let packet = Receive { proto: Protocol::Udp, source, destination: self.local, contents };
                    let _ = self.link.rtc.handle_input(Input::Receive(now, packet));
                    self.drain(now);
                }
                Err(err) if err.kind() == ErrorKind::ConnectionReset => {}
                Err(_) => break,
            }
        }
        if self.timeout <= now {
            let _ = self.link.rtc.handle_input(Input::Timeout(now));
        }
        self.drain(now);
        let waiting = self.connected && self.chain.is_none();
        if waiting && self.asked.map_or(true, |at| now - at > Duration::from_millis(500)) {
            if let Some(mut writer) = self.link.mid.and_then(|mid| self.link.rtc.writer(mid)) {
                if writer.request_keyframe(None, str0m::media::KeyframeRequestKind::Pli).is_ok() {
                    self.asked = Some(now);
                }
            }
        }
        self.valid - before
    }

    fn drain(&mut self, now: Instant) {
        while let Ok(output) = self.link.rtc.poll_output() {
            match output {
                Output::Timeout(at) => {
                    self.timeout = at;
                    return;
                }
                Output::Transmit(packet) => {
                    let _ = self.socket.send_to(&packet.contents, packet.destination);
                }
                Output::Event(Event::Connected) => self.connected = true,
                Output::Event(Event::MediaData(data)) => self.decode(&data.data),
                Output::Event(_) => {}
            }
        }
        self.timeout = now + Duration::from_secs(1);
    }

    fn decode(&mut self, data: &[u8]) {
        let Some((index, key)) = read_frame(data) else { return };
        let follows = self.chain.is_some_and(|last| last + 1 == index);
        if key || follows {
            self.chain = Some(index);
            self.valid += 1;
        } else {
            self.chain = None;
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Screen {
    Nothing,
    Direct,
    Tree,
}

/// O app de um espectador. Desktop assiste pelo direto e depois pelo nó dele; navegador
/// assiste pelo direto e depois por um elo com o pai.
struct Peer {
    web: bool,
    /// Morreu: o processo sumiu, com ou sem aviso à sala.
    dead: bool,
    direct: Option<Endpoint>,
    node: Option<SessionCtrl>,
    /// Desktop: loopback do nó. Navegador: elo com o pai.
    tree: Option<Endpoint>,
    parent: Option<String>,
    parent_since: Instant,
    node_parent_active: bool,
    children: Vec<String>,
    cooldown: HashMap<String, Instant>,
    screen: Screen,
    ready_for: Option<String>,
    /// Quadros da árvore quando a tela voltou ao direto: a volta exige `VALID_FRAMES` novos.
    tree_base: u64,
    /// Sem imagem até aqui, pede o direto ao host.
    rescue_at: Option<Instant>,
    frames: u64,
    joined: Instant,
    last_frame: Option<Instant>,
    worst_gap: Duration,
    early_ice: Vec<(String, String)>,
}

enum Wire {
    /// Mensagem `native-relay` entre espectadores, ou do nó para o próprio app.
    Peer(String, Value),
    Host(ToRtc),
    FromHost(FromRtc),
}

struct World {
    engine: AiTopologyEngine,
    to_host: Sender<ToRtc>,
    from_host: Receiver<FromRtc>,
    nodes_tx: Sender<(String, Value)>,
    nodes_rx: Receiver<(String, Value)>,
    wire: VecDeque<(Instant, Wire)>,
    peers: BTreeMap<String, Peer>,
    plan: Option<RoutingPlan>,
    replan: bool,
    next_plan: Instant,
    counters: Arc<Counters>,
    done: Arc<AtomicBool>,
    threads: Vec<thread::JoinHandle<()>>,
    max_uploads: u64,
}

impl World {
    fn start() -> Self {
        let (wake_tx, wake_rx) = mpsc::channel();
        let (to_host, signal_rx) = mpsc::channel();
        let (trickle_tx, from_host) = mpsc::channel();
        let (offer_tx, offer_rx) = mpsc::channel();
        drop(offer_tx);
        let counters = Arc::new(Counters::default());
        counters.target_bps.store(rate::START_BPS, Ordering::SeqCst);
        let socket = UdpSocket::bind("127.0.0.1:0").expect("UDP do host");
        let state = RtcLoop::new(
            wake_tx,
            Arc::clone(&counters),
            AudioLink::default(),
            socket,
            None,
            Some(trickle_tx),
            None,
            rate::RISE_INTERVAL,
            FpsMode::Auto,
            crate::native_stream::session::test_session_arc(),
        )
        .expect("host");
        let done = Arc::new(AtomicBool::new(false));
        let units = Arc::new(VideoUnitQueue::default());
        let (rtc_units, rtc_done) = (Arc::clone(&units), Arc::clone(&done));
        let rtc = thread::spawn(move || {
            rtc_loop(state, offer_rx, signal_rx, rtc_units, None, rtc_done);
        });
        let encoder_done = Arc::clone(&done);
        let encoder = thread::spawn(move || fake_encoder(&wake_rx, &units, &encoder_done));
        let (nodes_tx, nodes_rx) = mpsc::channel();
        Self {
            engine: AiTopologyEngine::new(),
            to_host,
            from_host,
            nodes_tx,
            nodes_rx,
            wire: VecDeque::new(),
            peers: BTreeMap::new(),
            plan: None,
            replan: false,
            next_plan: Instant::now(),
            counters,
            done,
            threads: vec![rtc, encoder],
            max_uploads: 0,
        }
    }

    fn uploads(&self) -> u64 {
        self.counters.uploads.load(Ordering::Relaxed)
    }

    fn send(&mut self, message: Wire) {
        self.wire.push_back((Instant::now() + SIGNAL_DELAY, message));
    }

    fn watch(&mut self, peer: &str) {
        self.send(Wire::Host(ToRtc::Watch { peer: peer.into(), transmission_id: None, link_id: None }));
    }

    fn join(&mut self, id: &str, web: bool) {
        let now = Instant::now();
        self.peers.insert(
            id.to_string(),
            Peer {
                web,
                dead: false,
                direct: None,
                node: None,
                tree: None,
                parent: None,
                parent_since: now,
                node_parent_active: false,
                children: Vec::new(),
                cooldown: HashMap::new(),
                screen: Screen::Nothing,
                ready_for: None,
                tree_base: 0,
                rescue_at: None,
                frames: 0,
                joined: now,
                last_frame: None,
                worst_gap: Duration::ZERO,
                early_ice: Vec::new(),
            },
        );
        self.watch(id);
        self.replan = true;
    }

    /// O processo some. Sem `announced` a sala não percebe e só o watchdog dos filhos reage.
    fn kill(&mut self, id: &str, announced: bool) {
        let peer = self.peers.get_mut(id).expect("peer");
        peer.dead = true;
        peer.node = None;
        peer.direct = None;
        peer.tree = None;
        if announced {
            self.peers.remove(id);
            self.engine.remove_peer(id);
            self.replan = true;
            self.send(Wire::Host(ToRtc::Left { peer: id.into() }));
        }
    }

    fn run(&mut self, limit: Duration, mut done: impl FnMut(&Self) -> bool) -> bool {
        let until = Instant::now() + limit;
        while Instant::now() < until {
            self.step();
            if done(self) {
                return true;
            }
            thread::sleep(Duration::from_millis(1));
        }
        false
    }

    fn step(&mut self) {
        let now = Instant::now();
        self.max_uploads = self.max_uploads.max(self.uploads());
        while let Ok(message) = self.from_host.try_recv() {
            self.send(Wire::FromHost(message));
        }
        while let Ok((from, message)) = self.nodes_rx.try_recv() {
            self.route_node(from, message);
        }
        while self.wire.front().is_some_and(|(at, _)| *at <= now) {
            let (_, message) = self.wire.pop_front().unwrap();
            self.deliver(message);
        }
        if self.replan || now >= self.next_plan {
            self.publish_plan(now);
        }
        for id in self.peers.keys().cloned().collect::<Vec<_>>() {
            self.app_step(&id, now);
        }
    }

    fn route_node(&mut self, from: String, mut message: Value) {
        let to = message["to"].as_str().unwrap_or("").to_string();
        if self.peers.get(&from).map_or(true, |peer| peer.dead) {
            return;
        }
        if to == LOCAL_VIEWER_PEER_ID {
            // Evento Tauri dentro da mesma máquina: sem atraso de rede.
            return self.app_message(&from, message);
        }
        message["from"] = Value::from(from.clone());
        if to != HOST {
            return self.send(Wire::Peer(to, message));
        }
        match message["type"].as_str() {
            Some("answer") => {
                let sdp = message["sdp"]["sdp"].as_str().unwrap().to_string();
                self.send(Wire::Host(ToRtc::Answer { peer: from, sdp, sinal: 0 }));
            }
            Some("ice-candidate") => {
                let candidate = message["candidate"]["candidate"].as_str().unwrap_or("").to_string();
                self.send(Wire::Host(ToRtc::Ice { peer: from, candidate }));
            }
            other => panic!("tipo inesperado para o host: {other:?}"),
        }
    }

    fn deliver(&mut self, message: Wire) {
        match message {
            Wire::Host(message) => {
                let _ = self.to_host.send(message);
            }
            Wire::Peer(to, message) => {
                let Some(peer) = self.peers.get_mut(&to).filter(|peer| !peer.dead) else { return };
                if peer.web {
                    return self.web_message(&to, message);
                }
                if let Some(node) = &peer.node {
                    let _ = node.tx.send(SessionMsg::Signal(message.to_string()));
                }
            }
            Wire::FromHost(FromRtc::Offer { peer: id, sdp, .. }) => {
                let Some(peer) = self.peers.get_mut(&id).filter(|peer| !peer.dead) else { return };
                // Só é do nó a offer que ele espera; a outra é o socorro direto da tela.
                if let Some(node) = peer.node.as_ref().filter(|_| peer.parent.as_deref() == Some(HOST)) {
                    let message = json!({"type": "offer", "from": HOST, "sharerId": HOST, "sdp": {"type": "offer", "sdp": sdp}});
                    let _ = node.tx.send(SessionMsg::Signal(message.to_string()));
                    return;
                }
                let (end, answer) = Endpoint::answer(&sdp);
                let local = Candidate::host(end.local, "udp").unwrap().to_sdp_string();
                peer.direct = Some(end);
                self.send(Wire::Host(ToRtc::Answer { peer: id.clone(), sdp: answer, sinal: 0 }));
                self.send(Wire::Host(ToRtc::Ice { peer: id, candidate: local }));
            }
            Wire::FromHost(FromRtc::Ice { peer: id, candidate, .. }) => {
                let Some(peer) = self.peers.get_mut(&id).filter(|peer| !peer.dead) else { return };
                if let Some(node) = peer.node.as_ref().filter(|_| peer.parent.as_deref() == Some(HOST)) {
                    let message = json!({"type": "ice-candidate", "from": HOST, "sharerId": HOST, "candidate": {"candidate": candidate}});
                    let _ = node.tx.send(SessionMsg::Signal(message.to_string()));
                } else if let Some(direct) = peer.direct.as_mut() {
                    direct.ice(&candidate);
                }
            }
        }
    }

    /// Do nó desta máquina para o app dela.
    fn app_message(&mut self, id: &str, message: Value) {
        let peer = self.peers.get_mut(id).expect("peer");
        match message["type"].as_str().unwrap_or("") {
            "offer" => {
                let (end, answer) = Endpoint::answer(message["sdp"]["sdp"].as_str().unwrap());
                let local = Candidate::host(end.local, "udp").unwrap().to_sdp_string();
                peer.tree = Some(end);
                let node = peer.node.as_ref().expect("nó");
                for reply in [
                    json!({"type": "answer", "from": LOCAL_VIEWER_PEER_ID, "sdp": {"type": "answer", "sdp": answer}}),
                    json!({"type": "ice-candidate", "from": LOCAL_VIEWER_PEER_ID, "candidate": {"candidate": local}}),
                ] {
                    let _ = node.tx.send(SessionMsg::Signal(reply.to_string()));
                }
            }
            "ice-candidate" => {
                if let (Some(tree), Some(line)) = (peer.tree.as_mut(), message["candidate"]["candidate"].as_str()) {
                    tree.ice(line);
                }
            }
            "relay-parent-active" => {
                peer.node_parent_active = peer.parent.as_deref() == message["parentId"].as_str();
            }
            "relay-parent-silent" => {
                if peer.parent.as_deref() != message["parentId"].as_str() {
                    return;
                }
                let parent = peer.parent.clone().unwrap();
                self.parent_failed(id, &parent);
            }
            other => panic!("tipo inesperado do nó: {other}"),
        }
    }

    fn parent_failed(&mut self, id: &str, parent: &str) {
        let now = Instant::now();
        let peer = self.peers.get_mut(id).expect("peer");
        if parent == HOST {
            // O host pode estar com a fila cheia: insiste sem trocar nada.
            if now - peer.parent_since > Duration::from_secs(2) {
                peer.parent_since = now;
                self.watch(id);
            }
            return;
        }
        if peer.cooldown.insert(parent.to_string(), now).is_none() {
            eprintln!("[sim] {id}: pai {parent} em cooldown");
            peer.ready_for = None;
            peer.rescue_at = Some(now + RESCUE_AFTER);
        }
        self.replan = true;
    }

    fn web_message(&mut self, id: &str, message: Value) {
        let from = message["from"].as_str().unwrap_or("").to_string();
        let peer = self.peers.get_mut(id).expect("peer");
        if peer.parent.as_deref() != Some(from.as_str()) {
            return;
        }
        match message["type"].as_str().unwrap_or("") {
            "offer" => {
                let (end, answer) = Endpoint::answer(message["sdp"]["sdp"].as_str().unwrap());
                let local = Candidate::host(end.local, "udp").unwrap().to_sdp_string();
                peer.tree = Some(end);
                self.send(Wire::Peer(from.clone(), json!({"type": "answer", "from": id, "sdp": {"type": "answer", "sdp": answer}})));
                self.send(Wire::Peer(from, json!({"type": "ice-candidate", "from": id, "candidate": {"candidate": local}})));
            }
            "ice-candidate" => {
                if let (Some(tree), Some(line)) = (peer.tree.as_mut(), message["candidate"]["candidate"].as_str()) {
                    tree.ice(line);
                }
            }
            _ => {}
        }
    }

    fn publish_plan(&mut self, now: Instant) {
        self.replan = false;
        self.next_plan = now + Duration::from_secs(2);
        let mut excluded = Vec::new();
        for (id, peer) in &mut self.peers {
            peer.cooldown.retain(|_, at| now - *at < COOLDOWN);
            excluded.extend(peer.cooldown.keys().map(|parent| ExcludedRelayLink {
                peer_id: id.clone(),
                parent_id: parent.clone(),
            }));
            self.engine.update_peer(PeerTelemetry {
                peer_id: id.clone(),
                rtt_ms: 20.0,
                jitter_ms: 2.0,
                loss: 0.0,
                upload_kbps: if peer.web { 0.0 } else { 25_000.0 },
                cpu_percent: if peer.web { 100.0 } else { 20.0 },
                is_desktop: !peer.web,
                has_video: peer.last_frame.is_some_and(|at| now - at < Duration::from_secs(1)),
                ..serde_json::from_value(json!({
                    "peerId": id, "rttMs": 0.0, "jitterMs": 0.0, "loss": 0.0, "uploadKbps": 0.0, "cpuPercent": 0.0,
                    "isDesktop": false, "activeChildren": 0, "isDesktopRelayCapable": false
                }))
                .expect("telemetria")
            });
        }
        self.engine.set_excluded_links(excluded);
        let plan = self.engine.compute_plan(1, true, HOST, true, 0);
        let tree = plan.primary_relay_id.is_some();
        let direct = |hop: &&crate::ai_router::RelayHop| hop.parent_id == HOST;
        self.send(Wire::Host(ToRtc::UpdateRelayTree {
            allowed_direct_peers: tree.then(|| plan.hops.iter().filter(direct).map(|hop| hop.peer_id.clone()).collect()),
            pending_disconnects: plan
                .hops
                .iter()
                .filter(|hop| tree && hop.parent_id != HOST)
                .map(|hop| (hop.peer_id.clone(), hop.parent_id.clone()))
                .collect(),
        }));
        for hop in &plan.hops {
            let children: Vec<String> =
                plan.hops.iter().filter(|other| other.parent_id == hop.peer_id).map(|other| other.peer_id.clone()).collect();
            self.apply_hop(&hop.peer_id, &hop.parent_id, children, now);
        }
        self.plan = Some(plan);
    }

    fn apply_hop(&mut self, id: &str, parent: &str, children: Vec<String>, now: Instant) {
        let emit_to = self.nodes_tx.clone();
        let Some(peer) = self.peers.get_mut(id).filter(|peer| !peer.dead) else { return };
        let new_parent = peer.parent.as_deref() != Some(parent);
        if peer.web {
            if new_parent {
                peer.parent = Some(parent.to_string());
                peer.parent_since = now;
                peer.ready_for = None;
                if parent == HOST && peer.direct.is_none() {
                    self.watch(id);
                }
            }
            return;
        }
        if peer.node.is_none() {
            if parent == HOST && children.is_empty() {
                peer.parent = Some(parent.to_string());
                return;
            }
            let me = id.to_string();
            let emit: Emit = Arc::new(move |message| {
                let _ = emit_to.send((me.clone(), message));
            });
            peer.node = Some(
                spawn_session(HOST.into(), parent.into(), children.clone(), id.into(), emit).expect("nó"),
            );
        } else {
            let node = peer.node.as_ref().unwrap();
            if new_parent {
                let _ = node.tx.send(SessionMsg::Parent(parent.to_string()));
            }
            if children != peer.children {
                let _ = node.tx.send(SessionMsg::Children(children.clone()));
            }
            peer.children = children;
            if !new_parent {
                return;
            }
        }
        peer.parent = Some(parent.to_string());
        peer.parent_since = now;
        peer.node_parent_active = false;
        peer.ready_for = None;
        if parent == HOST {
            self.watch(id);
        }
    }

    fn app_step(&mut self, id: &str, now: Instant) {
        let peer = self.peers.get_mut(id).expect("peer");
        if peer.dead {
            return;
        }
        let direct_new = peer.direct.as_mut().map_or(0, |end| end.pump(now));
        let tree_new = peer.tree.as_mut().map_or(0, |end| end.pump(now));
        if peer.screen == Screen::Nothing && direct_new > 0 {
            peer.screen = Screen::Direct;
        }
        let tree_total = peer.tree.as_ref().map_or(0, |end| end.valid);
        let stalled = peer.last_frame.map_or(true, |at| now - at > Duration::from_millis(500));
        if peer.screen == Screen::Tree && stalled && direct_new > 0 && tree_new == 0 {
            peer.screen = Screen::Direct;
            peer.tree_base = tree_total;
        }
        if tree_total < peer.tree_base {
            peer.tree_base = 0;
        }
        let tree_valid = tree_total - peer.tree_base;
        if peer.screen != Screen::Tree && (tree_valid >= VALID_FRAMES || (peer.screen == Screen::Nothing && tree_valid > 0)) {
            peer.screen = Screen::Tree;
        }
        let shown = match peer.screen {
            Screen::Tree => tree_new,
            _ => direct_new,
        };
        if shown > 0 {
            if peer.last_frame.is_none() {
                self.replan = true;
            }
            peer.rescue_at = None;
            if let Some(last) = peer.last_frame {
                peer.worst_gap = peer.worst_gap.max(now - last);
            }
            peer.last_frame = Some(now);
            peer.frames += shown;
        }
        let parent = peer.parent.clone();
        let delivering = tree_valid >= VALID_FRAMES && (peer.web || peer.node_parent_active);
        if peer.screen == Screen::Tree && delivering && peer.ready_for != parent {
            peer.ready_for = parent.clone();
            peer.direct = None;
            self.send(Wire::Host(ToRtc::RelayPathReady { peer: id.to_string() }));
            return;
        }
        if peer.rescue_at.is_some_and(|at| now >= at) {
            peer.rescue_at = None;
            eprintln!("[sim] {id}: socorro direto");
            return self.watch(id);
        }
        // Navegador não tem nó: o watchdog dele é o próprio app.
        let silent = peer.last_frame.unwrap_or(peer.joined).max(peer.parent_since);
        let fed_from_above = peer.tree.as_ref().is_some_and(|end| end.valid > 0 && now - end.last_packet < Duration::from_millis(1_500));
        let limit = Duration::from_millis(if fed_from_above { 4_500 } else { 3_000 });
        // Com o direto na tela, o que se vigia é a espera pelo pai.
        let silent = if peer.screen == Screen::Tree { silent } else { peer.parent_since };
        let waiting = peer.ready_for != parent && parent.as_deref() != Some(HOST);
        if peer.web && (waiting || peer.screen == Screen::Tree) && now - silent >= limit {
            if let Some(parent) = parent {
                peer.tree = None;
                if peer.screen == Screen::Tree {
                    peer.screen = Screen::Nothing;
                }
                self.parent_failed(id, &parent);
            }
        }
    }

    fn hop(&self, id: &str) -> Option<&crate::ai_router::RelayHop> {
        self.plan.as_ref()?.hops.iter().find(|hop| hop.peer_id == id)
    }

    /// Todos vivos assistem pelo caminho do plano, e o host voltou ao limite normal.
    fn stable(&self) -> bool {
        self.uploads() <= 3
            && self.peers.iter().filter(|(_, peer)| !peer.dead).all(|(id, peer)| {
                let fresh = peer.last_frame.is_some_and(|at| at.elapsed() < Duration::from_millis(500));
                fresh && self.hop(id).is_some_and(|hop| hop.parent_id == HOST || peer.ready_for.as_ref() == Some(&hop.parent_id))
            })
    }

    fn report(&self) -> String {
        // Laço lento é a máquina atrasada; laço em dia com vídeo faltando é erro da árvore.
        let gap = crate::native_stream::usage::take_loop_gap_ms();
        let mut out = format!("uploads={} max={} volta_mais_lenta_ms={gap:?}\n", self.uploads(), self.max_uploads);
        for (id, peer) in &self.peers {
            let hop = self.hop(id).map(|hop| format!("{}@{}", hop.parent_id, hop.hop));
            out += &format!(
                "  {id} {} pai={hop:?} tela={:?} pronto={:?} quadros={} sem_quadro={:?} maior_corte={:?} morto={}\n",
                if peer.web { "web" } else { "desktop" },
                peer.screen,
                peer.ready_for,
                peer.frames,
                peer.last_frame.map(|at| at.elapsed()),
                peer.worst_gap,
                peer.dead
            );
        }
        out
    }

    fn reset_gaps(&mut self) {
        for peer in self.peers.values_mut() {
            peer.worst_gap = Duration::ZERO;
        }
    }

    /// Corte até agora, contando o que ainda não acabou.
    fn gap(&self, id: &str) -> Duration {
        let peer = &self.peers[id];
        peer.worst_gap.max(peer.last_frame.map_or(Duration::MAX, |at| at.elapsed()))
    }
}

impl Drop for World {
    fn drop(&mut self) {
        self.peers.clear();
        self.done.store(true, Ordering::SeqCst);
        for handle in self.threads.drain(..) {
            let _ = handle.join();
        }
    }
}

fn fake_encoder(wake: &Receiver<Wake>, units: &VideoUnitQueue, done: &AtomicBool) {
    let period = Duration::from_nanos(1_000_000_000 / FPS);
    let (mut index, mut key) = (0u32, true);
    let mut next = Instant::now();
    while !done.load(Ordering::SeqCst) {
        for item in wake.try_iter() {
            key |= matches!(item, Wake::ForceIdr | Wake::Keyframe(_));
        }
        if Instant::now() < next {
            thread::sleep(Duration::from_millis(1));
            continue;
        }
        next += period;
        units.push(Unit {
            data: numbered_frame(index, key, 3_000),
            rtp_ticks: u64::from(index) * 90_000 / FPS,
            wallclock: Instant::now(),
            key,
            bitrate_changed: false,
        });
        index += 1;
        key = false;
    }
}

fn exclusive() -> std::sync::MutexGuard<'static, ()> {
    relay_node::tests::HUB_TESTS.lock().unwrap_or_else(|err| err.into_inner())
}

/// Entram com 100 ms entre um e outro, como numa sala que abre a live.
fn cascade(desktops: usize, webs: usize) -> World {
    let mut world = World::start();
    for index in 0..desktops.max(webs) {
        for (web, count) in [(false, desktops), (true, webs)] {
            if index < count {
                world.join(&format!("{}{index:02}", if web { 'w' } else { 'd' }), web);
                world.run(Duration::from_millis(100), |_| false);
            }
        }
    }
    let settled = world.run(Duration::from_secs(25), World::stable);
    assert!(settled, "a árvore não estabilizou\n{}", world.report());
    world
}

fn assert_continuous(world: &mut World, seconds: u64) {
    world.reset_gaps();
    let before: BTreeMap<String, u64> = world.peers.iter().map(|(id, peer)| (id.clone(), peer.frames)).collect();
    let mut most = 0;
    world.run(Duration::from_secs(seconds), |world| {
        most = most.max(world.uploads());
        false
    });
    assert!(most <= 3, "host com {most} envios depois de estabilizar\n{}", world.report());
    for (id, peer) in world.peers.iter().filter(|(_, peer)| !peer.dead) {
        let got = peer.frames - before[id];
        assert!(got >= seconds * FPS * 8 / 10, "{id} recebeu {got} quadros em {seconds} s\n{}", world.report());
    }
}

fn assert_web_is_shallow_leaf(world: &World) {
    let hops = &world.plan.as_ref().unwrap().hops;
    for hop in hops.iter().filter(|hop| world.peers[&hop.peer_id].web) {
        assert!((2..=3).contains(&hop.hop), "{hop:?}");
        assert!(!hops.iter().any(|other| other.parent_id == hop.peer_id), "navegador com filhos");
    }
}

#[test]
fn cascata_com_quinze_espectadores_usa_tres_envios_do_host() {
    let _guard = exclusive();
    let mut world = cascade(12, 3);
    eprintln!("[prova] cascata {}", world.report());
    assert_continuous(&mut world, 3);
    assert_web_is_shallow_leaf(&world);
    for depth in [2, 3] {
        assert!(world.plan.as_ref().unwrap().hops.iter().any(|hop| hop.hop == depth), "ninguém no salto {depth}");
    }
}

/// Mata um tronco com três filhos. Cada filho volta a ter vídeo em menos de 4 s e quem não
/// depende dele não percebe nada.
fn chaos(announced: bool) {
    let _guard = exclusive();
    let mut world = cascade(12, 3);
    assert_continuous(&mut world, 1);
    let hops = world.plan.as_ref().unwrap().hops.clone();
    let fed = |id: &str| hops.iter().filter(|hop| hop.parent_id == id).map(|hop| hop.peer_id.clone()).collect::<Vec<_>>();
    let victim = hops.iter().find(|hop| hop.hop == 1 && fed(&hop.peer_id).len() == 3).expect("tronco com 3 filhos").peer_id.clone();
    let mut below = fed(&victim);
    let children = below.clone();
    let mut at = 0;
    while at < below.len() {
        below.extend(fed(&below[at].clone()));
        at += 1;
    }
    world.reset_gaps();
    world.kill(&victim, announced);
    world.run(Duration::from_secs(6), |_| false);
    eprintln!("[prova] caos aviso={announced} morto={victim} filhos={children:?} {}", world.report());
    for id in &below {
        assert!(world.gap(id) < Duration::from_secs(4), "{id} ficou {:?} sem vídeo\n{}", world.gap(id), world.report());
    }
    for id in world.peers.keys().filter(|id| **id != victim && !below.contains(id)) {
        assert!(world.gap(id) < Duration::from_millis(700), "{id} travou {:?}\n{}", world.gap(id), world.report());
    }
}

#[test]
fn no_que_morre_calado_tem_os_filhos_de_volta_em_menos_de_quatro_segundos() {
    chaos(false);
}

#[test]
fn no_que_sai_da_sala_tem_os_filhos_de_volta_em_menos_de_quatro_segundos() {
    chaos(true);
}

/// Pesado para rodar junto com a suíte: `cargo test --lib cinquenta_espectadores_reais -- --ignored`.
#[test]
#[ignore]
fn cinquenta_espectadores_reais() {
    let _guard = exclusive();
    let mut world = cascade(38, 12);
    eprintln!("[prova] cinquenta {}", world.report());
    assert_continuous(&mut world, 5);
    assert_web_is_shallow_leaf(&world);
}

/// Um pai de mentira para o nó: negocia e manda quadros quando o teste quer.
struct Feeder {
    end: Endpoint,
    pending: Option<str0m::change::SdpPendingOffer>,
    index: u32,
}

impl Feeder {
    fn offer() -> (Self, String) {
        let mut end = Endpoint::new(true);
        let mut changes = end.link.rtc.sdp_api();
        let mid = changes.add_media(MediaKind::Video, str0m::media::Direction::SendRecv, None, None, None);
        let (offer, pending) = changes.apply().expect("offer");
        end.link.mid = Some(mid);
        (Self { end, pending: Some(pending), index: 0 }, offer.to_sdp_string())
    }

    fn frame(&mut self, key: bool) {
        let now = Instant::now();
        let mid = self.end.link.mid.unwrap();
        let writer = self.end.link.rtc.writer(mid).expect("writer");
        let pt = writer.payload_params().next().expect("H.264").pt();
        let time = MediaTime::new(u64::from(self.index) * 3_000, str0m::media::Frequency::NINETY_KHZ);
        writer.write(pt, now, time, numbered_frame(self.index, key, 500)).expect("quadro");
        self.index += 1;
    }
}

struct Lab {
    node: SessionCtrl,
    rx: Receiver<(Instant, Value)>,
    feeders: BTreeMap<String, Feeder>,
    seen: Vec<(Instant, Value)>,
}

impl Lab {
    fn new(parent: &str) -> Self {
        let (tx, rx) = mpsc::channel();
        let emit: Emit = Arc::new(move |message| {
            let _ = tx.send((Instant::now(), message));
        });
        let node = spawn_session(HOST.into(), parent.into(), vec![], "eu".into(), emit).expect("nó");
        Self { node, rx, feeders: BTreeMap::new(), seen: Vec::new() }
    }

    fn feed(&mut self, name: &str) {
        let (feeder, sdp) = Feeder::offer();
        let ice = Candidate::host(feeder.end.local, "udp").unwrap().to_sdp_string();
        self.feeders.insert(name.into(), feeder);
        for message in [
            json!({"type": "offer", "from": name, "sdp": {"type": "offer", "sdp": sdp}}),
            json!({"type": "ice-candidate", "from": name, "candidate": {"candidate": ice}}),
        ] {
            self.node.tx.send(SessionMsg::Signal(message.to_string())).unwrap();
        }
    }

    fn run(&mut self, limit: Duration, mut tick: impl FnMut(&mut BTreeMap<String, Feeder>), done: impl Fn(&Self) -> bool) -> bool {
        let until = Instant::now() + limit;
        let mut next = Instant::now();
        while Instant::now() < until {
            while let Ok((at, message)) = self.rx.try_recv() {
                if let Some(feeder) = message["to"].as_str().and_then(|to| self.feeders.get_mut(to)) {
                    if let Some(sdp) = message["sdp"]["sdp"].as_str() {
                        let answer = str0m::change::SdpAnswer::from_sdp_string(sdp).unwrap();
                        feeder.end.link.rtc.sdp_api().accept_answer(feeder.pending.take().unwrap(), answer).unwrap();
                    } else if let Some(line) = message["candidate"]["candidate"].as_str() {
                        feeder.end.ice(line);
                    }
                }
                self.seen.push((at, message));
            }
            if Instant::now() >= next {
                next += Duration::from_millis(33);
                tick(&mut self.feeders);
            }
            for feeder in self.feeders.values_mut() {
                feeder.end.pump(Instant::now());
            }
            if done(self) {
                return true;
            }
            thread::sleep(Duration::from_millis(1));
        }
        false
    }

    fn event(&self, kind: &str, parent: &str) -> Option<Instant> {
        self.seen
            .iter()
            .find(|(_, message)| message["type"] == kind && message["parentId"] == parent)
            .map(|(at, _)| *at)
    }
}

/// Quadro-chave a cada 5: o feeder não escuta pedidos.
fn feed_all(feeders: &mut BTreeMap<String, Feeder>) {
    for feeder in feeders.values_mut().filter(|feeder| feeder.end.connected) {
        feeder.frame(feeder.index % 5 == 0);
    }
}

#[test]
fn pai_novo_so_assume_depois_de_quinze_quadros_e_o_antigo_continua_ate_la() {
    let mut lab = Lab::new("a");
    lab.feed("a");
    assert!(lab.run(Duration::from_secs(5), feed_all, |lab| lab.event("relay-parent-active", "a").is_some()));
    // A offer do pai novo chega antes do plano deste nó.
    lab.feed("b");
    lab.run(Duration::from_millis(200), feed_all, |_| false);
    lab.node.tx.send(SessionMsg::Parent("b".into())).unwrap();
    assert!(lab.run(Duration::from_secs(5), feed_all, |lab| lab.event("relay-parent-active", "b").is_some()));
    let sent = lab.feeders["b"].index;
    assert!((SWAP..SWAP + 12).contains(&sent), "trocou depois de {sent} quadros");
    assert!(lab.event("relay-parent-silent", "a").is_none());
}

const SWAP: u32 = VALID_FRAMES as u32;

#[test]
fn pai_novo_que_nao_negocia_e_avisado_com_o_antigo_ainda_entregando() {
    let mut lab = Lab::new("a");
    lab.feed("a");
    assert!(lab.run(Duration::from_secs(5), feed_all, |lab| lab.event("relay-parent-active", "a").is_some()));
    let asked = Instant::now();
    lab.node.tx.send(SessionMsg::Parent("sumido".into())).unwrap();
    assert!(lab.run(Duration::from_secs(5), feed_all, |lab| lab.event("relay-parent-silent", "sumido").is_some()));
    let waited = lab.event("relay-parent-silent", "sumido").unwrap() - asked;
    assert!((2_900..3_600).contains(&waited.as_millis()), "avisou em {waited:?}");
}
