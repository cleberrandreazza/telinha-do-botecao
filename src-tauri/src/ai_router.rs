//! Topologia de relay escolhida no próprio app.
//!
//! O UCB1 trata cada peer desktop como um braço. O filtro de Kalman 1D
//! suaviza RTT e jitter antes da recompensa. Quem não roda o Tauri, está
//! com CPU alta ou sem banda livre não ganha filhos. O host alimenta 2 troncos; o
//! resto da sala fica atrás deles, e quem assiste pelo navegador é sempre folha.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sysinfo::{Networks, System};

/// CPU a partir daqui o nó não aceita mais um filho.
pub const MAX_RELAY_CPU: f64 = 85.0;
/// Degraus de carga: a partir de (CPU em %, volta do laço em ms), quantos filhos o nó mantém.
/// Em ordem crescente; abaixo do primeiro vale `MAX_RELAY_CHILDREN`. Dois quadros a 30 fps são
/// 66 ms: um laço mais lento que isso já descarta vídeo.
const LOAD_STEPS: [(f64, f64, u8); 3] = [(70.0, 70.0, 2), (78.0, 120.0, 1), (MAX_RELAY_CPU, 250.0, 0)];
/// Folga para devolver um filho: sem ela o nó oscilaria em volta do degrau.
const LOAD_RELIEF: f64 = 1.15;
/// Upload mínimo para encaminhar um fluxo sem re-codificar.
pub const MIN_RELAY_UPLOAD_KBPS: f64 = 2_500.0;
/// Teto de filhos por nó. O valor de cada um sai da banda livre dele (`fanout_for`).
pub const MAX_RELAY_CHILDREN: u8 = 3;
/// Nós desktop que o host alimenta de forma permanente.
pub const HOST_TRUNK_SLOTS: usize = 2;
/// Bitrate suposto enquanto o encoder não publicou o dele.
const DEFAULT_STREAM_KBPS: f64 = 4_500.0;
const MIN_STREAM_KBPS: f64 = 1_000.0;
/// Filhos que precisam acusar um pai para ele deixar de receber filhos.
const SUSPECT_ACCUSERS: usize = 2;
/// Navegador fica atrás de um nó de profundidade 1 ou 2 sempre que houver vaga.
const WEB_PARENT_MAX_HOP: u8 = 2;
/// Upload reservado por stream que o nó já envia (a própria live ou um relay).
pub const STREAM_UPLOAD_BUDGET_KBPS: f64 = 5_000.0;
/// Quem já é host de uma live desce na eleição do UCB1.
pub const BROADCAST_LOAD_PENALTY: f64 = 0.45;
/// Cada stream diferente já retransmitida desce mais um pouco.
pub const RELAYED_STREAM_PENALTY: f64 = 0.30;
/// Ponto de partida da capacidade de upload, em kbps. É suposição só até haver tráfego:
/// `LinkCapacity` corrige pelo envio e pela perda medidos.
const INITIAL_LINK_CAPACITY_KBPS: f64 = 25_000.0;
/// Perda comum a todos os filhos a partir da qual o upload é dado como cheio.
const SATURATED_LOSS: f64 = 0.05;
/// Leituras ruins seguidas (uma a cada ~2 s) que tiram o posto do relay em uso.
const RELAY_UNFIT_LIMIT: u8 = 3;
const MIN_PROBE_INTERVAL: Duration = Duration::from_secs(1);
/// RTT de referência da recompensa do modo jogo, em ms.
const RTT_SCALE_MS: f64 = 400.0;
/// Jitter de referência da recompensa do modo cinema, em ms.
const JITTER_SCALE_MS: f64 = 80.0;

#[derive(Debug, Clone)]
pub struct Kalman1D {
    estimate: f64,
    covariance: f64,
    process_noise: f64,
    measurement_noise: f64,
}

impl Kalman1D {
    pub fn new(initial: f64) -> Self {
        Self {
            estimate: finite_or(initial, 0.0),
            covariance: 1.0,
            process_noise: 0.05,
            measurement_noise: 1.0,
        }
    }

    /// Um passo: prevê, corrige e devolve a estimativa suavizada.
    pub fn update(&mut self, measurement: f64) -> f64 {
        let measurement = finite_or(measurement, self.estimate);
        self.covariance += self.process_noise;
        let gain = self.covariance / (self.covariance + self.measurement_noise);
        self.estimate += gain * (measurement - self.estimate);
        self.covariance *= 1.0 - gain;
        self.estimate
    }
}

/// `(total_reward / n_i) + c * sqrt(ln(N) / n_i)`.
/// Braço ainda não puxado vale infinito, para ser visitado antes dos outros.
pub fn ucb1_score(total_reward: f64, pulls: u64, total_pulls: u64, exploration: f64) -> f64 {
    if pulls == 0 || total_pulls == 0 {
        return f64::INFINITY;
    }
    let mean = total_reward / pulls as f64;
    let bonus = exploration * ((total_pulls as f64).ln() / pulls as f64).sqrt();
    mean + bonus
}

/// Tira a carga do escore finito. Um braço ainda não puxado continua infinito.
pub fn apply_load_penalty(score: f64, penalty: f64) -> f64 {
    if !score.is_finite() || !penalty.is_finite() || penalty <= 0.0 {
        return score;
    }
    score - penalty
}

/// Modo jogo olha RTT e perda. Cinema olha jitter e perda.
pub fn mode_reward(gaming_mode: bool, rtt_ms: f64, jitter_ms: f64, loss: f64) -> f64 {
    let loss_score = 1.0 - finite_or(loss, 1.0).clamp(0.0, 1.0);
    if gaming_mode {
        let rtt_score = higher_is_worse(rtt_ms, RTT_SCALE_MS);
        0.7 * rtt_score + 0.3 * loss_score
    } else {
        let jitter_score = higher_is_worse(jitter_ms, JITTER_SCALE_MS);
        0.7 * jitter_score + 0.3 * loss_score
    }
}

fn higher_is_worse(value: f64, scale: f64) -> f64 {
    if scale <= 0.0 {
        return 0.0;
    }
    1.0 - (finite_or(value, scale) / scale).clamp(0.0, 1.0)
}

fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() { value } else { fallback }
}

/// Capacidade de upload desta máquina, corrigida pelo que o link mostrou aguentar.
#[derive(Debug, Clone)]
struct LinkCapacity {
    kbps: f64,
}

impl LinkCapacity {
    /// Devolve o upload livre. Negativo: o nó já envia mais do que o link leva.
    fn observe(&mut self, occupied_kbps: f64, loss: Option<f64>) -> f64 {
        if loss.is_some_and(|loss| loss >= SATURATED_LOSS) {
            // O link perde pacotes nesta taxa: a capacidade está abaixo dela.
            self.kbps = self.kbps.min(occupied_kbps * 0.85);
        } else if occupied_kbps > self.kbps * 0.9 {
            // Passou perto do teto sem perder: cabe mais do que se supunha.
            self.kbps = occupied_kbps * 1.25;
        } else if self.kbps < INITIAL_LINK_CAPACITY_KBPS {
            // Volta aos poucos (1% por leitura): uma perda passageira não aposenta o nó.
            self.kbps = (self.kbps * 1.01).min(INITIAL_LINK_CAPACITY_KBPS);
        }
        self.kbps - occupied_kbps
    }
}

/// Filhos que cabem: a banda livre mais a que os filhos atuais já ocupam, dividida pelo
/// bitrate da live. Contar os atuais evita que o nó cheio pareça sem vaga e perca o posto.
fn fanout_for(free_kbps: f64, own_children: u8, stream_kbps: f64) -> u8 {
    let stream = finite_or(stream_kbps, DEFAULT_STREAM_KBPS).max(MIN_STREAM_KBPS);
    let slots = (finite_or(free_kbps, 0.0) / stream + f64::from(own_children)).floor();
    slots.clamp(0.0, f64::from(MAX_RELAY_CHILDREN)) as u8
}

/// Filhos que a máquina aguenta com esta carga. Sem medida do laço, só a CPU conta.
fn load_cap(cpu_percent: f64, loop_gap_ms: Option<f64>) -> u8 {
    LOAD_STEPS
        .iter()
        .rev()
        .find(|(cpu, gap, _)| cpu_percent >= *cpu || loop_gap_ms.is_some_and(|ms| ms >= *gap))
        .map_or(MAX_RELAY_CHILDREN, |(.., cap)| *cap)
}

/// Teto de filhos pela carga da máquina. Só muda com `RELAY_UNFIT_LIMIT` leituras seguidas na
/// mesma direção: cada mudança troca o pai de alguém.
#[derive(Debug, Clone)]
struct LoadGuard {
    cap: u8,
    lower: u8,
    higher: u8,
}

impl LoadGuard {
    fn new(cap: u8) -> Self {
        Self { cap, lower: 0, higher: 0 }
    }

    fn observe(&mut self, cpu_percent: f64, loop_gap_ms: Option<f64>) {
        let now = load_cap(cpu_percent, loop_gap_ms);
        let relieved = load_cap(cpu_percent * LOAD_RELIEF, loop_gap_ms.map(|ms| ms * LOAD_RELIEF));
        self.lower = if now < self.cap { self.lower + 1 } else { 0 };
        self.higher = if relieved > self.cap { self.higher + 1 } else { 0 };
        if self.lower >= RELAY_UNFIT_LIMIT {
            *self = Self::new(now);
        } else if self.higher >= RELAY_UNFIT_LIMIT {
            *self = Self::new(relieved);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerTelemetry {
    pub peer_id: String,
    pub rtt_ms: f64,
    pub jitter_ms: f64,
    pub loss: f64,
    pub upload_kbps: f64,
    pub cpu_percent: f64,
    /// Volta mais lenta do laço de vídeo desde a leitura anterior. `None`: sem medida.
    #[serde(default)]
    pub loop_gap_ms: Option<f64>,
    pub is_desktop: bool,
    /// Já assiste a esta live. Quem ainda espera vídeo não tem o que repassar.
    #[serde(default = "has_video_by_default")]
    pub has_video: bool,
    pub active_children: u8,
    pub is_desktop_relay_capable: bool,
    /// Já é a raiz de uma das lives da sala.
    #[serde(default)]
    pub is_currently_broadcasting: bool,
    /// Quantas streams diferentes este peer já retransmite.
    #[serde(default)]
    pub active_relayed_streams: u8,
}

fn has_video_by_default() -> bool {
    true
}

impl PeerTelemetry {
    /// A live própria conta como uma stream enviada, mais cada relay.
    pub fn streams_already_sent(&self) -> u8 {
        let own: u8 = if self.is_currently_broadcasting { 1 } else { 0 };
        own.saturating_add(self.active_relayed_streams)
    }

    /// Upload que ainda sobra para adotar um filho.
    pub fn available_upload_kbps(&self) -> f64 {
        self.spare_upload_kbps().max(0.0)
    }

    /// Como `available_upload_kbps`, mas negativo quando o link já não dá conta.
    fn spare_upload_kbps(&self) -> f64 {
        self.upload_kbps - f64::from(self.streams_already_sent()) * STREAM_UPLOAD_BUDGET_KBPS
    }

    /// `(broadcast ? 0.45 : 0) + 0.30 * relays`.
    pub fn load_penalty(&self) -> f64 {
        let broadcasting = if self.is_currently_broadcasting {
            BROADCAST_LOAD_PENALTY
        } else {
            0.0
        };
        broadcasting + f64::from(self.active_relayed_streams) * RELAYED_STREAM_PENALTY
    }

    pub fn refresh_capability(&mut self) {
        self.active_children = self.active_children.min(MAX_RELAY_CHILDREN);
        let cpu = if self.cpu_percent.is_finite() { self.cpu_percent } else { 100.0 };
        let upload = if self.upload_kbps.is_finite() { self.upload_kbps } else { 0.0 };
        self.cpu_percent = cpu;
        self.upload_kbps = upload;
        self.rtt_ms = finite_or(self.rtt_ms, 0.0).max(0.0);
        self.jitter_ms = finite_or(self.jitter_ms, 0.0).max(0.0);
        self.loss = finite_or(self.loss, 1.0).clamp(0.0, 1.0);
        self.is_desktop_relay_capable = self.is_desktop
            && cpu < MAX_RELAY_CPU
            && self.available_upload_kbps() >= MIN_RELAY_UPLOAD_KBPS
            && self.active_children < MAX_RELAY_CHILDREN;
    }
}

/// Par (filho, pai) cujo relay não entregou vídeo: a árvore não repete esse pai para esse filho.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcludedRelayLink {
    pub peer_id: String,
    pub parent_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RelayHop {
    pub peer_id: String,
    pub parent_id: String,
    pub hop: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutingPlan {
    /// Transmissão desta árvore. Cada live da sala tem a sua.
    pub stream_id: u32,
    pub primary_relay_id: Option<String>,
    pub secondary_relay_id: Option<String>,
    pub split_even_odd: bool,
    pub can_local_node_relay: bool,
    pub viewer_count: u32,
    pub total_peers: u32,
    /// 1 = P2P direto. A partir de 2 espectadores, árvore de `ceil(log2(total)) + 1`, entre 2 e 6.
    pub max_hops: u8,
    /// Troncos do host quando há árvore; sem ela, os desktops que ele alimenta direto.
    pub host_max_children: u8,
    /// Fluxos permanentes do host para desktops neste plano.
    pub host_desktop_streams: u8,
    pub hops: Vec<RelayHop>,
}

/// Com um espectador o caminho é direto. Com dois ou mais, a profundidade
/// acompanha `ceil(log2(total_peers)) + 1`, limitada a 6.
pub fn max_hops_for(viewer_count: u32, total_peers: u32) -> u8 {
    if viewer_count <= 1 {
        return 1;
    }
    let log = (total_peers.max(2) as f64).log2().ceil();
    if !log.is_finite() || log < 0.0 {
        return 2;
    }
    let hops = (log as u32).saturating_add(1).min(u32::from(u8::MAX)) as u8;
    hops.clamp(2, 6)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSystemLoad {
    pub cpu_percent: f64,
    pub upload_kbps: f64,
    pub loop_gap_ms: Option<f64>,
    pub is_desktop: bool,
}

struct Arm {
    telemetry: PeerTelemetry,
    rtt_filter: Kalman1D,
    jitter_filter: Kalman1D,
    gaming_reward: f64,
    cinema_reward: f64,
    pulls: u64,
    /// Telemetrias seguidas com a CPU no teto (ou sem ser desktop).
    unfit_streak: u8,
    load: LoadGuard,
}

struct SystemProbe {
    system: System,
    networks: Networks,
    last_transmitted: u64,
    last_at: Instant,
    cpu_percent: f64,
    /// Upload livre estimado.
    upload_kbps: f64,
    /// Upload ocupado na última leitura.
    occupied_kbps: f64,
    loop_gap_ms: Option<f64>,
    primed: bool,
    /// Já há uma medida real guardada.
    sampled: bool,
    capacity: LinkCapacity,
}

fn has_active_interface(networks: &Networks) -> bool {
    networks.iter().any(|(name, data)| {
        !name.is_empty() && (data.total_received() > 0 || data.total_transmitted() > 0)
    })
}

impl SystemProbe {
    fn new() -> Self {
        Self {
            system: System::new(),
            networks: Networks::new_with_refreshed_list(),
            last_transmitted: 0,
            last_at: Instant::now(),
            cpu_percent: 0.0,
            upload_kbps: 0.0,
            occupied_kbps: 0.0,
            loop_gap_ms: None,
            primed: false,
            sampled: false,
            capacity: LinkCapacity { kbps: INITIAL_LINK_CAPACITY_KBPS },
        }
    }

    /// Mede e diz se o valor já é real: a CPU sai da diferença entre duas leituras,
    /// e a primeira devolvia 100% (o relay recém-eleito era trocado por isso).
    fn measure(&mut self) -> Option<(f64, f64)> {
        // Leituras coladas dividem uma rajada por um intervalo mínimo: parecia um link
        // ocupado por inteiro e o upload livre caía a quase zero. Vale a medida anterior.
        if self.primed && self.sampled && self.last_at.elapsed() < MIN_PROBE_INTERVAL {
            return Some((self.cpu_percent, self.upload_kbps));
        }
        let first = !self.primed;
        self.primed = true;
        let sample = self.sample();
        self.sampled = !first;
        if first { None } else { Some(sample) }
    }

    fn sample(&mut self) -> (f64, f64) {
        self.system.refresh_cpu_usage();
        let cpu = self.system.global_cpu_usage();
        if cpu.is_finite() {
            self.cpu_percent = f64::from(cpu);
        }
        self.loop_gap_ms = crate::native_stream::usage::take_loop_gap_ms();
        self.networks.refresh(false);
        let transmitted: u64 = self
            .networks
            .iter()
            .map(|(_, data)| data.total_transmitted())
            .sum();
        let now = Instant::now();
        let elapsed = now.duration_since(self.last_at).as_secs_f64();
                if self.last_transmitted > 0 && elapsed >= 0.05 && transmitted >= self.last_transmitted {
            let bits = (transmitted - self.last_transmitted) as f64 * 8.0;
            self.occupied_kbps = bits / elapsed / 1000.0;
        }
        self.last_transmitted = transmitted;
        self.last_at = now;
        self.upload_kbps = if has_active_interface(&self.networks) {
            self.capacity.observe(self.occupied_kbps, crate::native_stream::relay_node::egress_loss())
        } else {
            0.0
        };
        (self.cpu_percent, self.upload_kbps)
    }
}

pub struct AiTopologyEngine {
    peers: HashMap<String, Arm>,
    /// Uma árvore por transmissão ativa.
    trees: HashMap<u32, RoutingPlan>,
    total_pulls: u64,
    local_peer_id: String,
    local_cpu: f64,
    local_upload_kbps: f64,
    local_children: u8,
    /// Carga desta máquina quando é ela que transmite: decide quantos troncos alimenta.
    local_guard: LoadGuard,
    exploration: f64,
    /// Esteira QA: desktop com telemetria ruim ainda entra na árvore.
    qa_relay: bool,
    /// Bitrate atual da live, o divisor do fan-out.
    stream_kbps: f64,
    /// QA: teto de filhos por nó, para montar árvores fundas com poucas máquinas.
    qa_fanout: Option<u8>,
    /// Pares (filho, pai) em cooldown depois de falhar nesta live.
    excluded_links: HashSet<(String, String)>,
    probe: SystemProbe,
}

impl Default for AiTopologyEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl AiTopologyEngine {
    pub fn new() -> Self {
        Self {
            peers: HashMap::new(),
            trees: HashMap::new(),
            stream_kbps: DEFAULT_STREAM_KBPS,
            qa_fanout: None,
            total_pulls: 0,
            local_peer_id: String::new(),
            local_cpu: 0.0,
            local_upload_kbps: 0.0,
            local_children: 0,
            local_guard: LoadGuard::new(MAX_RELAY_CHILDREN),
            exploration: std::f64::consts::SQRT_2,
            qa_relay: false,
            excluded_links: HashSet::new(),
            probe: SystemProbe::new(),
        }
    }

    pub fn set_excluded_links(&mut self, links: Vec<ExcludedRelayLink>) {
        self.excluded_links = links.into_iter().map(|link| (link.peer_id, link.parent_id)).collect();
    }

    pub fn update_peer(&mut self, mut telemetry: PeerTelemetry) {
        let peer_id = telemetry.peer_id.clone();
        if peer_id.is_empty() || peer_id == self.local_peer_id {
            return;
        }
        telemetry.refresh_capability();
        let reward_rtt = telemetry.rtt_ms;
        let reward_jitter = telemetry.jitter_ms;
        let loss = telemetry.loss;
        let arm = self.peers.entry(peer_id).or_insert_with(|| Arm {
            rtt_filter: Kalman1D::new(reward_rtt),
            jitter_filter: Kalman1D::new(reward_jitter),
            gaming_reward: 0.0,
            cinema_reward: 0.0,
            pulls: 0,
            unfit_streak: 0,
            // O laço engasga enquanto o app abre: esse pico não decide o começo.
            load: LoadGuard::new(load_cap(telemetry.cpu_percent, None)),
            telemetry: telemetry.clone(),
        });
        let smoothed_rtt = arm.rtt_filter.update(reward_rtt);
        let smoothed_jitter = arm.jitter_filter.update(reward_jitter);
        arm.unfit_streak = if telemetry.is_desktop && telemetry.cpu_percent < MAX_RELAY_CPU { 0 } else { arm.unfit_streak.saturating_add(1) };
        // O app refaz o plano várias vezes com o último anúncio: repetido, não é leitura nova.
        let reading = |t: &PeerTelemetry| (t.cpu_percent, t.loop_gap_ms);
        if reading(&arm.telemetry) != reading(&telemetry) {
            arm.load.observe(telemetry.cpu_percent, telemetry.loop_gap_ms);
        }
        arm.telemetry = telemetry;
        arm.telemetry.rtt_ms = smoothed_rtt;
        arm.telemetry.jitter_ms = smoothed_jitter;
        arm.gaming_reward += mode_reward(true, smoothed_rtt, smoothed_jitter, loss);
        arm.cinema_reward += mode_reward(false, smoothed_rtt, smoothed_jitter, loss);
        arm.pulls += 1;
        self.total_pulls += 1;
    }

    pub fn set_local_children(&mut self, children: u8) {
        self.local_children = children.min(MAX_RELAY_CHILDREN);
    }

    /// Tira o participante da árvore. O retorno diz se ele estava no motor.
    pub fn remove_peer(&mut self, peer_id: &str) -> bool {
        let Some(arm) = self.peers.remove(peer_id) else {
            return false;
        };
        self.total_pulls = self.total_pulls.saturating_sub(arm.pulls);
        true
    }

    /// `false` enquanto ainda não existe medida real desta máquina.
    pub fn refresh_local_probe(&mut self) -> bool {
        let before = self.probe.last_at;
        let Some((cpu, upload)) = self.probe.measure() else {
            return false;
        };
        // Uma medida repetida não conta como outra leitura seguida.
        if self.probe.last_at != before {
            self.local_guard.observe(cpu, self.probe.loop_gap_ms);
        }
        self.local_cpu = cpu;
        self.local_upload_kbps = upload;
        true
    }

    pub fn local_load(&self) -> LocalSystemLoad {
        LocalSystemLoad {
            cpu_percent: self.local_cpu,
            upload_kbps: self.local_upload_kbps,
            loop_gap_ms: self.probe.loop_gap_ms,
            is_desktop: true,
        }
    }

    /// Troncos do host. Sobrecarregado, ele alimenta um só e a árvore fica mais funda.
    fn trunk_slots(&self) -> usize {
        if self.qa_relay {
            return HOST_TRUNK_SLOTS;
        }
        usize::from(self.local_guard.cap).clamp(1, HOST_TRUNK_SLOTS)
    }

    pub fn compute_plan(
        &mut self,
        stream_id: u32,
        gaming_mode: bool,
        local_peer_id: &str,
        local_broadcasting: bool,
        local_relayed_streams: u8,
    ) -> RoutingPlan {
        if !local_peer_id.is_empty() {
            self.local_peer_id = local_peer_id.to_string();
            self.peers.remove(local_peer_id);
        }
        let host_id = if self.local_peer_id.is_empty() {
            "host".to_string()
        } else {
            self.local_peer_id.clone()
        };
        let previous: HashMap<String, RelayHop> = self
            .trees
            .get(&stream_id)
            .map(|plan| plan.hops.iter().map(|hop| (hop.peer_id.clone(), hop.clone())).collect())
            .unwrap_or_default();
        let previous_primary = self
            .trees
            .get(&stream_id)
            .and_then(|plan| plan.primary_relay_id.clone());
        let ranked = self.ranked_relays(gaming_mode, &previous, &host_id);
        let viewer_count = self.peers.len() as u32;
        let total_peers = viewer_count.saturating_add(1);
        let max_hops = max_hops_for(viewer_count, total_peers);
        let hops = TreeBuilder {
            host_id: &host_id,
            previous: &previous,
            excluded: &self.excluded_links,
            max_hops,
            trunk_slots: self.trunk_slots(),
            ranked: &ranked,
            webs: self.peers.values().filter(|arm| !arm.telemetry.is_desktop).map(|arm| arm.telemetry.peer_id.as_str()).collect(),
            placed: HashMap::new(),
            children: HashMap::new(),
        }
        .build(self.peers.keys());
        let feeds = |id: &str| hops.iter().any(|hop| hop.parent_id == id);
        let mut relays = hops
            .iter()
            .filter(|hop| hop.parent_id == host_id && feeds(&hop.peer_id))
            .map(|hop| hop.peer_id.clone());
        let primary_relay_id = relays.next();
        let secondary_relay_id = relays.next();
        let use_tree = primary_relay_id.is_some();
        let host_desktop_streams = hops
            .iter()
            .filter(|hop| hop.parent_id == host_id && self.peers.get(&hop.peer_id).is_some_and(|arm| arm.telemetry.is_desktop))
            .count() as u8;
        let host_max_children = if use_tree { self.trunk_slots() as u8 } else { host_desktop_streams };
        let sent = u8::from(local_broadcasting).saturating_add(local_relayed_streams);
        // `local_upload_kbps` vem do probe como capacidade livre estimada no link, não o upload medido.
        let local_available =
            (self.local_upload_kbps - f64::from(sent) * STREAM_UPLOAD_BUDGET_KBPS).max(0.0);
        let plan = RoutingPlan {
            stream_id,
            primary_relay_id,
            secondary_relay_id,
            // Cada tronco recebe a live inteira.
            split_even_odd: false,
            can_local_node_relay: self.local_cpu.is_finite()
                && self.local_cpu < MAX_RELAY_CPU
                && local_available >= MIN_RELAY_UPLOAD_KBPS
                && self.local_children < MAX_RELAY_CHILDREN,
            viewer_count,
            total_peers,
            max_hops,
            host_max_children,
            host_desktop_streams,
            hops,
        };
        if let Some(previous) = previous_primary.as_ref().filter(|id| plan.primary_relay_id.as_ref() != Some(*id)) {
            let measured = |id: &str| {
                self.peers.get(id).map_or("ausente".to_string(), |arm| {
                    let t = &arm.telemetry;
                    format!(
                        "rtt={:.0} cpu={:.0} upload={:.0} laco_ms={:?} teto={}",
                        t.rtt_ms, t.cpu_percent, t.upload_kbps, t.loop_gap_ms, arm.load.cap
                    )
                })
            };
            eprintln!(
                "[ai-router] relay {previous} ({}) trocado por {} ({})",
                measured(previous),
                plan.primary_relay_id.as_deref().unwrap_or("nenhum"),
                plan.primary_relay_id.as_deref().map_or("-".to_string(), measured),
            );
        }
        self.trees.insert(stream_id, plan.clone());
        plan
    }
}

impl AiTopologyEngine {
    /// Desktops que podem ter filhos, do melhor para o pior, com o fan-out de cada um.
    fn ranked_relays(
        &self,
        gaming_mode: bool,
        previous: &HashMap<String, RelayHop>,
        host_id: &str,
    ) -> Vec<(String, u8)> {
        let mut ranked: Vec<(&String, f64, u8)> = self
            .peers
            .iter()
            .filter_map(|(id, arm)| {
                let telemetry = &arm.telemetry;
                // Quem transmite nunca repassa a live de outro: quem assiste às duas receberia ambas
                // da mesma pessoa, pelo mesmo elo, e uma imagem tomaria o lugar da outra.
                if telemetry.is_currently_broadcasting {
                    return None;
                }
                let own = previous.values().filter(|hop| &hop.parent_id == id).count() as u8;
                let in_use = own > 0 || previous.get(id).is_some_and(|hop| hop.parent_id == host_id);
                // Um pico isolado de CPU não troca o relay: custaria uma reconexão a cada filho.
                let cpu_ok = telemetry.cpu_percent < MAX_RELAY_CPU || (in_use && arm.unfit_streak < RELAY_UNFIT_LIMIT);
                let fanout = if self.qa_relay {
                    MAX_RELAY_CHILDREN
                } else {
                    fanout_for(telemetry.spare_upload_kbps(), own, self.stream_kbps).min(arm.load.cap)
                };
                let fanout = self.qa_fanout.map_or(fanout, |cap| fanout.min(cap));
                // Dois filhos acusando o mesmo pai: o problema é dele, não do par.
                let accusers = self.excluded_links.iter().filter(|(_, parent)| parent == id).count();
                if accusers >= SUSPECT_ACCUSERS || !(telemetry.has_video || own > 0) || !telemetry.is_desktop || (!cpu_ok && !self.qa_relay) || fanout == 0 {
                    return None;
                }
                let reward = if gaming_mode { arm.gaming_reward } else { arm.cinema_reward };
                let score = ucb1_score(reward, arm.pulls, self.total_pulls.max(1), self.exploration);
                Some((id, apply_load_penalty(score, telemetry.load_penalty()), fanout))
            })
            .collect();
        ranked.sort_by(|left, right| {
            right.1.partial_cmp(&left.1).unwrap_or(std::cmp::Ordering::Equal).then_with(|| left.0.cmp(right.0))
        });
        ranked.into_iter().map(|(id, _, fanout)| (id.clone(), fanout)).collect()
    }
}

/// Monta a árvore de uma live. Quem já tem um pai que ainda serve fica com ele: a nota do
/// UCB1 muda a cada leitura e só decide vagas novas.
struct TreeBuilder<'a> {
    host_id: &'a str,
    previous: &'a HashMap<String, RelayHop>,
    excluded: &'a HashSet<(String, String)>,
    max_hops: u8,
    trunk_slots: usize,
    ranked: &'a [(String, u8)],
    webs: HashSet<&'a str>,
    placed: HashMap<String, RelayHop>,
    children: HashMap<String, Vec<String>>,
}

impl TreeBuilder<'_> {
    fn build<'p>(mut self, peers: impl Iterator<Item = &'p String>) -> Vec<RelayHop> {
        let trunks = self.pick_trunks();
        for id in trunks {
            self.place(&id, self.host_id.to_string(), 1);
        }
        let mut groups = [Vec::new(), Vec::new(), Vec::new()];
        groups[0] = self.ranked.iter().map(|(id, _)| id.clone()).collect::<Vec<String>>();
        for id in peers.filter(|id| !self.ranked.iter().any(|(relay, _)| &relay == id)) {
            groups[if self.webs.contains(id.as_str()) { 2 } else { 1 }].push(id.clone());
        }
        groups[1].sort();
        groups[2].sort();
        for (group, role) in groups.iter_mut().zip([Role::Relay, Role::Waiting, Role::Web]) {
            // Pais antes dos filhos; o empate segue a ordem recebida (nota) ou o id.
            // No mesmo nível, quem tem mais filhos garante a vaga primeiro.
            group.sort_by_key(|id| {
                let fed = self.previous.values().filter(|hop| &hop.parent_id == id).count();
                (self.previous.get(id).map_or(u8::MAX, |hop| hop.hop), std::cmp::Reverse(fed))
            });
            for id in group.iter() {
                self.keep_parent(id, role);
            }
            for id in group.iter() {
                if !self.placed.contains_key(id) {
                    self.find_parent(id, role);
                }
            }
        }
        let mut hops: Vec<RelayHop> = self.placed.into_values().collect();
        hops.sort_by(|left, right| left.hop.cmp(&right.hop).then_with(|| left.peer_id.cmp(&right.peer_id)));
        hops
    }

    /// Os troncos atuais ficam. Uma vaga vai primeiro para quem perdeu o pai (o que tem mais
    /// filhos, para salvar o ramo inteiro) ou acabou de entrar.
    fn pick_trunks(&self) -> Vec<String> {
        let on_host = |id: &String| self.previous.get(id).is_some_and(|hop| hop.parent_id == self.host_id);
        let had = |id: &String| self.previous.values().filter(|hop| &hop.parent_id == id).count();
        let is_relay = |id: &str| self.ranked.iter().any(|(relay, _)| relay == id);
        let mut order: Vec<&String> = self.ranked.iter().map(|(id, _)| id).collect();
        order.sort_by_key(|id| {
            let fed = self.previous.get(*id).is_some_and(|hop| is_relay(&hop.parent_id));
            (!on_host(id), fed, std::cmp::Reverse(had(id)))
        });
        order.into_iter().take(self.trunk_slots).cloned().collect()
    }

    fn place(&mut self, peer: &str, parent: String, hop: u8) {
        self.children.entry(parent.clone()).or_default().push(peer.to_string());
        self.placed.insert(peer.to_string(), RelayHop { peer_id: peer.to_string(), parent_id: parent, hop });
    }

    fn free_slots(&self, parent: &str) -> usize {
        let fanout = self.ranked.iter().find(|(id, _)| id == parent).map_or(0, |(_, fanout)| usize::from(*fanout));
        fanout.saturating_sub(self.children.get(parent).map_or(0, Vec::len))
    }

    /// `ancestor` alimentava `peer` no plano anterior? Inverter os dois de uma vez faria cada
    /// um esperar o vídeo do outro durante a troca.
    fn was_above(&self, ancestor: &str, peer: &str) -> bool {
        let mut at = peer;
        for _ in 0..=self.previous.len() {
            let Some(hop) = self.previous.get(at) else { return false };
            if hop.parent_id == ancestor {
                return true;
            }
            at = &hop.parent_id;
        }
        false
    }

    fn accepts(&self, parent: &RelayHop, peer: &str) -> bool {
        parent.peer_id != peer
            && parent.hop < self.max_hops
            && self.free_slots(&parent.peer_id) > 0
            && !self.excluded.contains(&(peer.to_string(), parent.peer_id.clone()))
            && !self.was_above(peer, &parent.peer_id)
    }

    /// Vagas livres nos níveis em que navegador pode entrar.
    fn shallow_free(&self) -> usize {
        self.placed
            .values()
            .filter(|parent| parent.hop <= WEB_PARENT_MAX_HOP)
            .map(|parent| self.free_slots(&parent.peer_id))
            .sum()
    }

    fn keep_parent(&mut self, peer: &str, role: Role) {
        if self.placed.contains_key(peer) {
            return;
        }
        let parent = self
            .previous
            .get(peer)
            .and_then(|hop| self.placed.get(&hop.parent_id))
            .filter(|parent| self.accepts(parent, peer))
            .filter(|parent| match role {
                Role::Web => parent.hop <= WEB_PARENT_MAX_HOP,
                // Cede a vaga rasa que falta para um navegador.
                _ => parent.hop != WEB_PARENT_MAX_HOP || self.shallow_free() > self.webs.len(),
            })
            .map(|parent| (parent.peer_id.clone(), parent.hop + 1));
        if let Some((parent, hop)) = parent {
            self.place(peer, parent, hop);
        }
    }

    /// A vaga mais rasa. Sem nenhuma, o host segura a pessoa no trampolim.
    fn find_parent(&mut self, peer: &str, role: Role) {
        // Vagas que os navegadores já ocupam e ainda vão pedir de volta.
        let kept_webs = |parent: &str| {
            self.previous
                .values()
                .filter(|hop| hop.parent_id == parent && !self.placed.contains_key(&hop.peer_id))
                .count()
        };
        let shallow_free = self.shallow_free();
        let before = self.previous.get(peer).map(|hop| hop.parent_id.as_str());
        let parent = self
            .placed
            .values()
            .filter(|parent| self.accepts(parent, peer))
            .map(|parent| {
                let last_resort = match role {
                    // Um nó toma a vaga de um navegador, que cabe atrás dele. Só deixa livres
                    // as vagas do último nível em que navegador pode entrar.
                    Role::Relay => parent.hop == WEB_PARENT_MAX_HOP && shallow_free <= self.webs.len(),
                    Role::Waiting => self.free_slots(&parent.peer_id) <= kept_webs(&parent.peer_id),
                    Role::Web => parent.hop > WEB_PARENT_MAX_HOP,
                };
                let rank = self.ranked.iter().position(|(id, _)| id == &parent.peer_id);
                (last_resort, before != Some(parent.peer_id.as_str()), parent.hop, rank, parent)
            })
            // Quem ainda não tem vídeo não desaloja ninguém: espera no trampolim.
            .filter(|(last_resort, ..)| !(*last_resort && role == Role::Waiting))
            .min_by_key(|(last_resort, moves, hop, rank, _)| (*last_resort, *moves, *hop, *rank))
            .map(|(.., parent)| (parent.peer_id.clone(), parent.hop + 1));
        match parent {
            Some((parent, hop)) => self.place(peer, parent, hop),
            None => self.place(peer, self.host_id.to_string(), 1),
        }
    }
}

/// O que a pessoa pode ser na árvore agora.
#[derive(Clone, Copy, PartialEq)]
enum Role {
    /// Desktop com vídeo e banda: pode ter filhos.
    Relay,
    /// Desktop que ainda não pode (sem vídeo, sem banda ou com CPU alta).
    Waiting,
    /// Navegador: sempre folha.
    Web,
}

/// `TELINHA_QA_RELAY_FANOUT=n` limita os filhos por nó. Fora do QA a variável não existe.
fn qa_fanout() -> Option<u8> {
    std::env::var("TELINHA_QA_RELAY_FANOUT").ok()?.trim().parse().ok().filter(|cap| *cap > 0)
}

pub struct RouterState(Mutex<AiTopologyEngine>);

impl Default for RouterState {
    fn default() -> Self {
        Self(Mutex::new(AiTopologyEngine::new()))
    }
}

#[tauri::command]
pub fn update_peer_telemetry(
    state: tauri::State<'_, RouterState>,
    telemetry: PeerTelemetry,
) -> Result<(), String> {
    let mut engine = state.0.lock().map_err(|err| err.to_string())?;
    engine.update_peer(telemetry);
    Ok(())
}

#[tauri::command]
pub fn forget_routing_peer(state: tauri::State<'_, RouterState>, peer_id: String) -> Result<bool, String> {
    let mut engine = state.0.lock().map_err(|err| err.to_string())?;
    Ok(engine.remove_peer(&peer_id))
}

#[tauri::command]
pub fn compute_routing_plan(
    state: tauri::State<'_, RouterState>,
    gaming_mode: bool,
    local_peer_id: String,
    local_children: u8,
    stream_id: u32,
    is_currently_broadcasting: bool,
    active_relayed_streams: u8,
    qa_relay: Option<bool>,
    excluded_links: Option<Vec<ExcludedRelayLink>>,
) -> Result<RoutingPlan, String> {
    let mut engine = state.0.lock().map_err(|err| err.to_string())?;
    engine.set_local_children(local_children);
    engine.qa_relay = qa_relay.unwrap_or(false);
    engine.set_excluded_links(excluded_links.unwrap_or_default());
    engine.qa_fanout = qa_fanout();
    engine.stream_kbps = crate::native_stream::stats::current()
        .and_then(|report| report.target_bps)
        .map_or(DEFAULT_STREAM_KBPS, |bps| bps as f64 / 1000.0);
    Ok(engine.compute_plan(
        stream_id,
        gaming_mode,
        &local_peer_id,
        is_currently_broadcasting,
        active_relayed_streams,
    ))
}

#[tauri::command]
pub fn get_local_system_load(state: tauri::State<'_, RouterState>) -> Result<LocalSystemLoad, String> {
    let mut engine = state.0.lock().map_err(|err| err.to_string())?;
    if !engine.refresh_local_probe() {
        return Err("carga local ainda sem medida".to_string());
    }
    engine.set_local_children(crate::native_stream::relay_node::active_relay_children());
    Ok(engine.local_load())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn peer(id: &str, rtt: f64, jitter: f64, cpu: f64, upload: f64, children: u8, desktop: bool) -> PeerTelemetry {
        let mut telemetry = PeerTelemetry {
            peer_id: id.into(),
            rtt_ms: rtt,
            jitter_ms: jitter,
            loss: 0.0,
            upload_kbps: upload,
            cpu_percent: cpu,
            loop_gap_ms: None,
            is_desktop: desktop,
            has_video: true,
            active_children: children,
            is_desktop_relay_capable: false,
            is_currently_broadcasting: false,
            active_relayed_streams: 0,
        };
        telemetry.refresh_capability();
        telemetry
    }

    #[test]
    fn kalman_moves_toward_the_measurement_without_jumping() {
        let mut filter = Kalman1D::new(0.0);
        let first = filter.update(10.0);
        let second = filter.update(10.0);
        assert!(first > 0.0 && first < 10.0);
        assert!(second > first && second < 10.0);
    }

    #[test]
    fn ucb1_matches_the_formula_and_explores_an_unpulled_arm() {
        let exploration = 2.0;
        let score = ucb1_score(3.0, 2, 8, exploration);
        let expected = 3.0 / 2.0 + exploration * (8.0_f64.ln() / 2.0).sqrt();
        assert!((score - expected).abs() < 1e-9);
        assert!(ucb1_score(0.0, 0, 8, exploration).is_infinite());
    }

    #[test]
    fn capability_requires_desktop_cpu_upload_and_a_free_child_slot() {
        assert!(peer("a", 20.0, 5.0, 84.0, 2_500.0, 0, true).is_desktop_relay_capable);
        assert!(!peer("a", 20.0, 5.0, 85.0, 4_000.0, 0, true).is_desktop_relay_capable);
        assert!(!peer("a", 20.0, 5.0, 10.0, 2_499.0, 0, true).is_desktop_relay_capable);
        assert!(!peer("a", 20.0, 5.0, 10.0, 4_000.0, 0, false).is_desktop_relay_capable);
        assert!(!peer("a", 20.0, 5.0, 10.0, 4_000.0, 3, true).is_desktop_relay_capable);
    }

    #[test]
    fn gaming_picks_lower_rtt_and_cinema_picks_lower_jitter() {
        let mut engine = AiTopologyEngine::new();
        for _ in 0..40 {
            engine.update_peer(peer("baixa-latencia", 20.0, 70.0, 20.0, 9_500.0, 0, true));
            engine.update_peer(peer("estavel", 300.0, 5.0, 20.0, 9_500.0, 0, true));
        }
        let best = |engine: &AiTopologyEngine, gaming| engine.ranked_relays(gaming, &HashMap::new(), "eu")[0].0.clone();
        assert_eq!(best(&engine, true), "baixa-latencia");
        assert_eq!(best(&engine, false), "estavel");
    }

    #[test]
    fn local_node_above_the_cpu_ceiling_does_not_relay() {
        let mut engine = AiTopologyEngine::new();
        engine.local_cpu = 90.0;
        engine.local_upload_kbps = 8_000.0;
        let plan = engine.compute_plan(1, false, "eu", false, 0);
        assert!(!plan.can_local_node_relay);
        assert!(plan.primary_relay_id.is_none());
        assert!(!plan.split_even_odd);
        assert_eq!(plan.viewer_count, 0);
        assert_eq!(plan.max_hops, 1);
        assert_eq!(plan.host_desktop_streams, 0);
    }

    fn parent_of<'a>(plan: &'a RoutingPlan, peer_id: &str) -> Option<&'a str> {
        plan.hops.iter().find(|hop| hop.peer_id == peer_id).map(|hop| hop.parent_id.as_str())
    }

    fn capable_desktop(id: &str, rtt: f64) -> PeerTelemetry {
        peer(id, rtt, 8.0, 20.0, 20_000.0, 0, true)
    }

    fn web_viewer(id: &str) -> PeerTelemetry {
        peer(id, 20.0, 8.0, 100.0, 0.0, 0, false)
    }

    fn engine_with(desktops: u32, webs: u32) -> AiTopologyEngine {
        let mut engine = AiTopologyEngine::new();
        for index in 0..desktops {
            engine.update_peer(capable_desktop(&format!("d{index:02}"), 20.0 + f64::from(index)));
        }
        for index in 0..webs {
            engine.update_peer(web_viewer(&format!("w{index:02}")));
        }
        engine
    }

    fn plan_of(engine: &mut AiTopologyEngine) -> RoutingPlan {
        engine.compute_plan(1, true, "host", true, 0)
    }

    fn children_of<'a>(plan: &'a RoutingPlan, parent: &str) -> Vec<&'a str> {
        plan.hops.iter().filter(|hop| hop.parent_id == parent).map(|hop| hop.peer_id.as_str()).collect()
    }

    /// Todo mundo no plano uma vez, com caminho até o host, `hop` coerente e sem ciclo.
    fn assert_valid_tree(plan: &RoutingPlan) {
        let by_id: HashMap<&str, &RelayHop> = plan.hops.iter().map(|hop| (hop.peer_id.as_str(), hop)).collect();
        assert_eq!(by_id.len(), plan.hops.len(), "peer repetido");
        assert_eq!(plan.hops.len(), plan.viewer_count as usize, "espectador fora do plano");
        for hop in &plan.hops {
            let (mut at, mut steps) = (hop, 1);
            while at.parent_id != "host" {
                at = by_id.get(at.parent_id.as_str()).expect("pai fora do plano");
                steps += 1;
                assert!(steps <= plan.hops.len(), "ciclo em {}", hop.peer_id);
            }
            assert_eq!(steps, usize::from(hop.hop));
            assert!(children_of(plan, &hop.peer_id).len() <= usize::from(MAX_RELAY_CHILDREN));
        }
    }

    #[test]
    fn one_viewer_stays_on_a_direct_path() {
        let mut engine = AiTopologyEngine::new();
        engine.local_cpu = 10.0;
        engine.local_upload_kbps = 8_000.0;
        engine.update_peer(capable_desktop("solo", 30.0));
        let plan = engine.compute_plan(1, false, "host", false, 0);
        assert_eq!(plan.viewer_count, 1);
        assert_eq!(plan.total_peers, 2);
        assert_eq!(plan.max_hops, 1);
        assert!(plan.primary_relay_id.is_none());
        assert_eq!(plan.host_desktop_streams, 1);
        assert_eq!(parent_of(&plan, "solo"), Some("host"));
        assert_eq!(plan.hops[0].hop, 1);
    }

    fn excluded(peer_id: &str, parent_id: &str) -> ExcludedRelayLink {
        ExcludedRelayLink { peer_id: peer_id.to_string(), parent_id: parent_id.to_string() }
    }

    #[test]
    fn cinquenta_espectadores_cabem_em_quatro_saltos_com_dois_troncos() {
        let plan = plan_of(&mut engine_with(50, 0));
        assert_valid_tree(&plan);
        assert_eq!(children_of(&plan, "host").len(), HOST_TRUNK_SLOTS);
        assert_eq!(plan.host_desktop_streams, 2);
        assert!(plan.hops.iter().all(|hop| hop.hop <= 4));
    }

    #[test]
    fn navegador_e_sempre_folha_atras_de_um_no_raso() {
        let plan = plan_of(&mut engine_with(10, 14));
        assert_valid_tree(&plan);
        for hop in plan.hops.iter().filter(|hop| hop.peer_id.starts_with('w')) {
            assert!(children_of(&plan, &hop.peer_id).is_empty());
            assert!(hop.parent_id.starts_with('d'), "{} no host", hop.peer_id);
            assert!((2..=3).contains(&hop.hop), "{} no salto {}", hop.peer_id, hop.hop);
        }
        assert_eq!(children_of(&plan, "host").len(), HOST_TRUNK_SLOTS);
    }

    #[test]
    fn desktop_que_chega_com_as_vagas_cheias_de_navegador_entra_e_vira_no() {
        let mut engine = engine_with(2, 6);
        assert_valid_tree(&plan_of(&mut engine));
        engine.update_peer(capable_desktop("d99", 20.0));
        let plan = plan_of(&mut engine);
        assert_valid_tree(&plan);
        assert_eq!(plan.hops.iter().find(|hop| hop.peer_id == "d99").unwrap().hop, 2);
        assert_eq!(children_of(&plan, "host").len(), HOST_TRUNK_SLOTS, "ninguém sobra no host");
    }

    #[test]
    fn navegador_fica_atras_de_profundidade_um_ou_dois_mesmo_com_cinquenta_entrando_aos_poucos() {
        let mut engine = engine_with(0, 0);
        for index in 0..38 {
            let mut desktop = capable_desktop(&format!("d{index:02}"), 20.0);
            // Entra sem vídeo; no plano seguinte já assiste.
            desktop.has_video = false;
            engine.update_peer(desktop.clone());
            if index < 12 {
                engine.update_peer(web_viewer(&format!("w{index:02}")));
            }
            assert_valid_tree(&plan_of(&mut engine));
            desktop.has_video = true;
            engine.update_peer(desktop);
            assert_valid_tree(&plan_of(&mut engine));
        }
        let plan = plan_of(&mut engine);
        assert_eq!(children_of(&plan, "host").len(), HOST_TRUNK_SLOTS);
        for hop in &plan.hops {
            let limit = if hop.peer_id.starts_with('w') { 3 } else { 5 };
            assert!(hop.hop <= limit, "{hop:?}");
        }
        assert_eq!(plan_of(&mut engine).hops, plan.hops, "estável sem ninguém entrar");
    }

    #[test]
    fn com_mais_navegadores_do_que_vagas_rasas_a_arvore_continua_valida_e_estavel() {
        let mut engine = engine_with(14, 30);
        plan_of(&mut engine);
        let settled = plan_of(&mut engine);
        assert_valid_tree(&settled);
        for _ in 0..5 {
            assert_eq!(plan_of(&mut engine).hops, settled.hops);
        }
    }

    #[test]
    fn dois_desktops_sao_os_dois_troncos_e_nao_ha_relay() {
        let plan = plan_of(&mut engine_with(2, 0));
        assert_eq!(children_of(&plan, "host").len(), 2);
        assert!(plan.primary_relay_id.is_none());
    }

    #[test]
    fn plano_nao_troca_o_pai_de_ninguem_quando_so_a_nota_muda() {
        let mut engine = engine_with(20, 6);
        let before = plan_of(&mut engine);
        for round in 0..10u32 {
            for index in 0..20u32 {
                let rtt = 10.0 + f64::from((index * 37 + round * 91) % 300);
                engine.update_peer(peer(&format!("d{index:02}"), rtt, 8.0, 20.0, 5_000.0, 0, true));
            }
            assert_eq!(plan_of(&mut engine).hops, before.hops, "rodada {round}");
        }
    }

    #[test]
    fn fan_out_segue_a_banda_livre_e_o_bitrate() {
        assert_eq!(fanout_for(25_000.0, 0, 8_000.0), 3);
        assert_eq!(fanout_for(25_000.0, 0, 14_000.0), 1);
        assert_eq!(fanout_for(4_000.0, 0, 4_500.0), 0);
        assert_eq!(fanout_for(100_000.0, 0, 4_500.0), MAX_RELAY_CHILDREN);
        // Cheio com três filhos: a banda que sobra é quase zero e os três continuam.
        assert_eq!(fanout_for(300.0, 3, 8_000.0), 3);
        // Enviando mais do que o link leva: solta um.
        assert_eq!(fanout_for(-3_600.0, 3, 8_000.0), 2);
    }

    #[test]
    fn capacidade_do_link_desce_com_perda_e_sobe_com_envio_sem_perda() {
        let mut link = LinkCapacity { kbps: INITIAL_LINK_CAPACITY_KBPS };
        assert_eq!(link.observe(1_000.0, None), 24_000.0);
        assert!(link.observe(10_000.0, Some(0.2)) < 0.0, "satura em 10 Mbps");
        assert!(link.kbps <= 8_500.0);
        let mut fast = LinkCapacity { kbps: INITIAL_LINK_CAPACITY_KBPS };
        assert!(fast.observe(40_000.0, Some(0.0)) > 0.0, "40 Mbps sem perda");
    }

    #[test]
    fn no_sem_banda_para_a_live_fica_como_folha() {
        let mut engine = engine_with(3, 0);
        engine.update_peer(peer("fraco", 5.0, 1.0, 10.0, 3_000.0, 0, true));
        let plan = plan_of(&mut engine);
        assert_valid_tree(&plan);
        assert!(children_of(&plan, "fraco").is_empty());
        assert_ne!(parent_of(&plan, "fraco"), Some("host"));
    }

    #[test]
    fn par_em_cooldown_recebe_outro_pai_e_sem_nenhum_vai_para_o_host() {
        let mut engine = engine_with(3, 0);
        let before = plan_of(&mut engine);
        let child = before.hops.iter().find(|hop| hop.hop == 2).expect("filho").clone();
        engine.set_excluded_links(vec![excluded(&child.peer_id, &child.parent_id)]);
        let after = plan_of(&mut engine);
        let other = parent_of(&after, &child.peer_id).unwrap().to_string();
        assert_ne!(other, child.parent_id);
        assert_ne!(other, "host");
        engine.set_excluded_links(vec![excluded(&child.peer_id, &child.parent_id), excluded(&child.peer_id, &other)]);
        assert_eq!(parent_of(&plan_of(&mut engine), &child.peer_id), Some("host"));
        engine.set_excluded_links(vec![]);
        assert_ne!(parent_of(&plan_of(&mut engine), &child.peer_id), Some("host"), "volta à árvore depois do cooldown");
    }

    #[test]
    fn quem_ainda_nao_tem_video_nao_recebe_filhos() {
        let mut engine = engine_with(0, 0);
        for index in 0..8 {
            let mut waiting = capable_desktop(&format!("d{index}"), 20.0);
            waiting.has_video = index < 2;
            engine.update_peer(waiting);
        }
        let plan = plan_of(&mut engine);
        assert_valid_tree(&plan);
        for hop in plan.hops.iter().filter(|hop| hop.parent_id != "host") {
            assert!(["d0", "d1"].contains(&hop.parent_id.as_str()), "{hop:?}");
        }
        assert_eq!(children_of(&plan, "d0").len() + children_of(&plan, "d1").len(), 6);
    }

    #[test]
    fn pai_acusado_por_dois_filhos_perde_todos() {
        let mut engine = engine_with(12, 0);
        let before = plan_of(&mut engine);
        let bad = before.primary_relay_id.clone().unwrap();
        let fed: Vec<String> = children_of(&before, &bad).iter().map(|id| id.to_string()).collect();
        engine.set_excluded_links(vec![excluded(&fed[0], &bad)]);
        assert!(!children_of(&plan_of(&mut engine), &bad).is_empty(), "um filho só: par ruim");
        engine.set_excluded_links(vec![excluded(&fed[0], &bad), excluded(&fed[1], &bad)]);
        let after = plan_of(&mut engine);
        assert_valid_tree(&after);
        assert!(children_of(&after, &bad).is_empty());
        assert!(!children_of(&after, "host").contains(&bad.as_str()));
    }

    #[test]
    fn tronco_que_cai_da_a_vaga_ao_orfao_com_mais_filhos() {
        let mut engine = engine_with(20, 0);
        let before = plan_of(&mut engine);
        let dead = before.primary_relay_id.clone().unwrap();
        let orphans: Vec<String> = children_of(&before, &dead).iter().map(|id| id.to_string()).collect();
        assert_eq!(orphans.len(), 3);
        engine.remove_peer(&dead);
        let after = plan_of(&mut engine);
        assert_valid_tree(&after);
        let trunks = children_of(&after, "host");
        assert_eq!(trunks.len(), HOST_TRUNK_SLOTS);
        assert!(trunks.iter().any(|id| orphans.iter().any(|orphan| orphan == id)), "{trunks:?}");
    }

    #[test]
    fn tronco_rebaixado_nao_fica_atras_de_quem_ele_alimenta_no_mesmo_plano() {
        let mut engine = engine_with(6, 0);
        let before = plan_of(&mut engine);
        let old = before.primary_relay_id.clone().unwrap();
        let fed: Vec<String> = children_of(&before, &old).iter().map(|id| id.to_string()).collect();
        for _ in 0..RELAY_UNFIT_LIMIT {
            engine.update_peer(peer(&old, 20.0, 5.0, 100.0, 20_000.0, 0, true));
        }
        let after = plan_of(&mut engine);
        assert_valid_tree(&after);
        assert!(children_of(&after, &old).is_empty());
        let parent = parent_of(&after, &old).unwrap();
        assert!(!fed.iter().any(|id| id == parent), "ciclo durante a troca");
    }

    #[test]
    fn um_pico_de_cpu_nao_tira_o_relay_em_uso() {
        let mut engine = engine_with(6, 0);
        let before = plan_of(&mut engine);
        let relay = before.primary_relay_id.clone().unwrap();
        for _ in 1..RELAY_UNFIT_LIMIT {
            engine.update_peer(peer(&relay, 20.0, 2.0, 99.0, 20_000.0, 0, true));
            assert_eq!(plan_of(&mut engine).hops, before.hops);
        }
        engine.update_peer(peer(&relay, 20.0, 2.0, 99.0, 20_000.0, 0, true));
        assert!(children_of(&plan_of(&mut engine), &relay).is_empty());
    }

    fn busy(id: &str, cpu: f64, loop_gap_ms: Option<f64>) -> PeerTelemetry {
        PeerTelemetry { loop_gap_ms, ..peer(id, 20.0, 8.0, cpu, 20_000.0, 0, true) }
    }

    #[test]
    fn no_carregado_perde_filhos_aos_poucos_e_todos_seguem_na_arvore() {
        // (CPU, volta do laço) → filhos que ficam.
        for (cpu, gap, kept) in [(72.0, None, 2), (80.0, None, 1), (15.0, Some(90.0), 2), (15.0, Some(150.0), 1), (15.0, Some(400.0), 0)] {
            let mut engine = engine_with(12, 0);
            let before = plan_of(&mut engine);
            let relay = before.primary_relay_id.clone().unwrap();
            assert_eq!(children_of(&before, &relay).len(), 3);
            for reading in 1..RELAY_UNFIT_LIMIT {
                engine.update_peer(busy(&relay, cpu + f64::from(reading) * 0.1, gap));
                assert_eq!(plan_of(&mut engine).hops, before.hops, "um pico não mexe na árvore");
            }
            engine.update_peer(busy(&relay, cpu, gap));
            let after = plan_of(&mut engine);
            assert_valid_tree(&after);
            assert_eq!(children_of(&after, &relay).len(), kept, "cpu={cpu} laço={gap:?}");
            assert_eq!(children_of(&after, "host").len(), HOST_TRUNK_SLOTS, "ninguém sobra no host");
        }
    }

    /// O app refaz o plano várias vezes por segundo com o último anúncio de cada um.
    #[test]
    fn o_mesmo_anuncio_repetido_conta_como_uma_leitura_so() {
        let mut engine = engine_with(12, 0);
        let before = plan_of(&mut engine);
        let relay = before.primary_relay_id.clone().unwrap();
        for _ in 0..10 {
            engine.update_peer(busy(&relay, 15.0, Some(400.0)));
            assert_eq!(plan_of(&mut engine).hops, before.hops);
        }
    }

    #[test]
    fn pico_na_abertura_do_app_nao_tira_filhos_de_quem_acabou_de_entrar() {
        let mut engine = engine_with(0, 0);
        for index in 0..6 {
            engine.update_peer(busy(&format!("d{index}"), 15.0, Some(400.0)));
        }
        let plan = plan_of(&mut engine);
        assert_valid_tree(&plan);
        assert_eq!(children_of(&plan, "host").len(), HOST_TRUNK_SLOTS);
    }

    #[test]
    fn teto_de_carga_so_volta_com_folga_e_leituras_seguidas() {
        let mut guard = LoadGuard::new(MAX_RELAY_CHILDREN);
        let mut feed = |cpu: f64, times: u8| {
            for _ in 0..times {
                guard.observe(cpu, None);
            }
            guard.cap
        };
        assert_eq!(feed(72.0, RELAY_UNFIT_LIMIT), 2);
        assert_eq!(feed(66.0, 20), 2, "logo abaixo do degrau ainda não devolve");
        assert_eq!(feed(40.0, RELAY_UNFIT_LIMIT - 1), 2);
        assert_eq!(feed(40.0, 1), MAX_RELAY_CHILDREN);
    }

    #[test]
    fn host_carregado_alimenta_um_tronco_so_e_volta_a_dois() {
        let mut engine = engine_with(12, 3);
        plan_of(&mut engine);
        for _ in 0..RELAY_UNFIT_LIMIT {
            engine.local_guard.observe(20.0, Some(150.0));
        }
        let plan = plan_of(&mut engine);
        assert_valid_tree(&plan);
        assert_eq!(children_of(&plan, "host").len(), 1);
        assert_eq!(plan.host_max_children, 1);
        for _ in 0..RELAY_UNFIT_LIMIT {
            engine.local_guard.observe(20.0, Some(5.0));
        }
        assert_eq!(children_of(&plan_of(&mut engine), "host").len(), HOST_TRUNK_SLOTS);
    }

    #[test]
    fn entradas_e_saidas_em_serie_mantem_a_arvore_valida() {
        let mut engine = engine_with(0, 0);
        let mut seed = 7u32;
        let mut present: Vec<String> = Vec::new();
        for step in 0..400u32 {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            let dice = (seed >> 16) % 100;
            if dice < 60 && present.len() < 50 {
                let id = format!("{}{step}", if dice < 40 { 'd' } else { 'w' });
                engine.update_peer(if dice < 40 { capable_desktop(&id, f64::from(dice)) } else { web_viewer(&id) });
                present.push(id);
            } else if !present.is_empty() {
                let id = present.swap_remove(dice as usize % present.len());
                engine.remove_peer(&id);
            }
            assert_valid_tree(&plan_of(&mut engine));
        }
    }

    #[test]
    fn leituras_coladas_repetem_a_ultima_medida() {
        let mut probe = SystemProbe::new();
        probe.measure();
        let first = probe.measure().expect("segunda leitura é medida");
        assert_eq!(probe.measure(), Some(first));
    }

    #[test]
    fn primeira_leitura_da_maquina_nao_conta_como_medida() {
        let mut probe = SystemProbe::new();
        assert!(probe.measure().is_none());
        assert!(probe.measure().is_some());
    }

    fn loaded(id: &str, rtt: f64, broadcasting: bool, relayed: u8) -> PeerTelemetry {
        let mut telemetry = peer(id, rtt, 6.0, 20.0, 30_000.0, 0, true);
        telemetry.is_currently_broadcasting = broadcasting;
        telemetry.active_relayed_streams = relayed;
        telemetry.refresh_capability();
        telemetry
    }

    /// Nem sendo o melhor da sala, nem já sendo o pai: começou a transmitir, sai na hora.
    #[test]
    fn quem_transmite_nunca_repassa_a_live_de_outro() {
        let mut engine = AiTopologyEngine::new();
        engine.local_cpu = 10.0;
        engine.local_upload_kbps = 30_000.0;
        let ids = ["a", "b", "c", "d", "e"];
        for id in ids {
            engine.update_peer(loaded(id, 10.0, false, 0));
        }
        let before = engine.compute_plan(7, true, "host", true, 0);
        let relay = before.primary_relay_id.expect("relay");

        engine.update_peer(loaded(&relay, 10.0, true, 0));
        let after = engine.compute_plan(7, true, "host", true, 0);
        assert!(after.hops.iter().all(|hop| hop.parent_id != relay), "{:?}", after.hops);
        assert_eq!(after.hops.len(), ids.len(), "ninguém fica fora do plano");

        for id in ids {
            engine.update_peer(loaded(id, 10.0, true, 0));
        }
        let all = engine.compute_plan(7, true, "host", true, 0);
        assert!(all.hops.iter().all(|hop| hop.parent_id == "host"), "{:?}", all.hops);
    }

    /// Três lives na mesma sala. Cada plano guarda a própria árvore, e o
    /// relay seguinte sai de um espectador que ainda não carrega stream.
    #[test]
    fn three_streams_spread_relays_across_pure_viewers() {
        let hosts = ["tela-1", "tela-2", "tela-3"];
        let viewers = ["puro-1", "puro-2", "puro-3"];
        let mut relayed = HashMap::new();
        let mut chosen = Vec::new();

        for (index, host) in hosts.iter().enumerate() {
            let mut engine = AiTopologyEngine::new();
            engine.local_cpu = 10.0;
            engine.local_upload_kbps = 30_000.0;
            for _ in 0..16 {
                for (other, _) in hosts.iter().enumerate() {
                    if hosts[other] == *host {
                        continue;
                    }
                    engine.update_peer(loaded(hosts[other], 8.0, true, 0));
                }
                for (viewer_index, viewer) in viewers.iter().enumerate() {
                    let already = relayed.get(*viewer).copied().unwrap_or(0);
                    engine.update_peer(loaded(
                        viewer,
                        40.0 + (viewer_index as f64) * 8.0,
                        false,
                        already,
                    ));
                }
            }
            let stream_id = (index as u32) + 1;
            let plan = engine.compute_plan(stream_id, true, host, true, 0);
            let primary = plan.primary_relay_id.clone().expect("relay");
            assert!(viewers.contains(&primary.as_str()), "{primary} não é espectador puro");
            assert!(!chosen.contains(&primary), "{primary} já era relay de outra live");
            assert!(plan.hops.iter().all(|hop| {
                hop.parent_id == *host || viewers.contains(&hop.parent_id.as_str())
            }), "{:?}", plan.hops);
            let stored = engine.trees.get(&stream_id).expect("árvore da live");
            assert_eq!(stored.stream_id, stream_id);
            assert_eq!(stored.primary_relay_id.as_deref(), Some(primary.as_str()));
            *relayed.entry(primary.clone()).or_insert(0) += 1;
            chosen.push(primary);
        }

        assert_eq!(chosen.len(), 3);
        for viewer in &chosen {
            assert_eq!(relayed.get(viewer.as_str()), Some(&1));
        }
    }
}
