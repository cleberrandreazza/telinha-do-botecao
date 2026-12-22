//! Topologia de relay escolhida no próprio app.
//!
//! O UCB1 trata cada peer desktop como um braço. O filtro de Kalman 1D
//! suaviza RTT e jitter antes da recompensa. Quem não roda o Tauri, está
//! com CPU alta, sem upload ou já tem 2 filhos não entra na eleição.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sysinfo::{Networks, System};

/// CPU a partir daqui o nó não aceita mais um filho.
pub const MAX_RELAY_CPU: f64 = 85.0;
/// Upload mínimo para encaminhar um fluxo sem re-codificar.
pub const MIN_RELAY_UPLOAD_KBPS: f64 = 2_500.0;
/// Cada relay carrega no máximo dois espectadores desktop.
pub const MAX_RELAY_CHILDREN: u8 = 2;
/// Upload reservado por stream que o nó já envia (a própria live ou um relay).
pub const STREAM_UPLOAD_BUDGET_KBPS: f64 = 5_000.0;
/// Quem já é host de uma live desce na eleição do UCB1.
pub const BROADCAST_LOAD_PENALTY: f64 = 0.45;
/// Cada stream diferente já retransmitida desce mais um pouco.
pub const RELAYED_STREAM_PENALTY: f64 = 0.30;
/// Com relay saudável, o host só envia um fluxo para um desktop.
pub const HOST_DESKTOP_CHILD_LIMIT: u8 = 1;
/// Bônus UCB1 para manter o relay primário atual quando ainda está saudável.
pub const PRIMARY_RELAY_STICKINESS: f64 = 0.35;
/// O desafiante precisa superar o score base do relay atual em pelo menos esta fração para migrar.
pub const PRIMARY_RELAY_MIGRATION_MARGIN: f64 = 0.25;
/// Capacidade base de upload estimada (link ativo, ocioso), em kbps (25 Mbps).
const IDLE_LINK_CAPACITY_KBPS: f64 = 25_000.0;
/// RTT de referência da recompensa do modo jogo, em ms.
/// Leituras ruins seguidas (uma a cada ~2 s) que tiram o posto do relay em uso.
const RELAY_UNFIT_LIMIT: u8 = 3;
const MIN_PROBE_INTERVAL: Duration = Duration::from_secs(1);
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

/// Relay primário ainda elegível entre os espectadores atuais.
fn primary_relay_still_healthy(telemetry: &PeerTelemetry) -> bool {
    telemetry.is_desktop_relay_capable
        && telemetry.cpu_percent.is_finite()
        && telemetry.cpu_percent < MAX_RELAY_CPU
        && telemetry.available_upload_kbps() >= MIN_RELAY_UPLOAD_KBPS
}

/// Mantém o relay primário enquanto saudável, salvo se outro peer superar o score base em 25%+.
fn enforce_primary_relay_stickiness(
    ranked: &mut Vec<(String, f64)>,
    base_scores: &HashMap<String, f64>,
    previous_primary: Option<&str>,
    peers: &HashMap<String, Arm>,
) {
    let Some(prev_id) = previous_primary else {
        return;
    };
    let Some(arm) = peers.get(prev_id) else {
        return;
    };
    if !primary_relay_still_healthy(&arm.telemetry) && arm.unfit_streak >= RELAY_UNFIT_LIMIT {
        return;
    }
    if ranked.first().is_some_and(|(id, _)| id == prev_id) {
        return;
    }
    let Some(incumbent_base) = base_scores.get(prev_id).copied() else {
        return;
    };
    if !incumbent_base.is_finite() {
        return;
    }
    let challenger_base = ranked
        .first()
        .and_then(|(id, _)| base_scores.get(id).copied())
        .unwrap_or(f64::NEG_INFINITY);
    let migration_threshold = incumbent_base * (1.0 + PRIMARY_RELAY_MIGRATION_MARGIN);
    if challenger_base.is_finite() && challenger_base >= migration_threshold {
        return;
    }
    if let Some(index) = ranked.iter().position(|(id, _)| id == prev_id) {
        let incumbent = ranked.remove(index);
        ranked.insert(0, incumbent);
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
    pub is_desktop: bool,
    pub active_children: u8,
    pub is_desktop_relay_capable: bool,
    /// Já é a raiz de uma das lives da sala.
    #[serde(default)]
    pub is_currently_broadcasting: bool,
    /// Quantas streams diferentes este peer já retransmite.
    #[serde(default)]
    pub active_relayed_streams: u8,
}

impl PeerTelemetry {
    /// A live própria conta como uma stream enviada, mais cada relay.
    pub fn streams_already_sent(&self) -> u8 {
        let own: u8 = if self.is_currently_broadcasting { 1 } else { 0 };
        own.saturating_add(self.active_relayed_streams)
    }

    /// Upload que ainda sobra para adotar um filho.
    pub fn available_upload_kbps(&self) -> f64 {
        let reserved = f64::from(self.streams_already_sent()) * STREAM_UPLOAD_BUDGET_KBPS;
        (self.upload_kbps - reserved).max(0.0)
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
    /// Filhos desktop diretos do host. Vale 1 quando existe relay desktop saudável e há 2+ espectadores.
    pub host_max_children: u8,
    /// Fluxos que o host envia para desktops. Com relay, é 1 para qualquer N.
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
    pub is_desktop: bool,
}

struct Arm {
    telemetry: PeerTelemetry,
    rtt_filter: Kalman1D,
    jitter_filter: Kalman1D,
    gaming_reward: f64,
    cinema_reward: f64,
    pulls: u64,
    /// Telemetrias seguidas sem condição de retransmitir.
    unfit_streak: u8,
}

struct SystemProbe {
    system: System,
    networks: Networks,
    last_transmitted: u64,
    last_at: Instant,
    cpu_percent: f64,
    upload_kbps: f64,
    primed: bool,
    /// Já há uma medida real guardada.
    sampled: bool,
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
            primed: false,
            sampled: false,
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
        self.networks.refresh(false);
        let transmitted: u64 = self
            .networks
            .iter()
            .map(|(_, data)| data.total_transmitted())
            .sum();
        let now = Instant::now();
        let elapsed = now.duration_since(self.last_at).as_secs_f64();
        let mut measured_occupied_kbps = self.upload_kbps;
        if self.last_transmitted > 0 && elapsed >= 0.05 && transmitted >= self.last_transmitted {
            let bits = (transmitted - self.last_transmitted) as f64 * 8.0;
            measured_occupied_kbps = bits / elapsed / 1000.0;
        }
        self.last_transmitted = transmitted;
        self.last_at = now;
        let active = has_active_interface(&self.networks);
        self.upload_kbps = if active && self.cpu_percent < MAX_RELAY_CPU {
            (IDLE_LINK_CAPACITY_KBPS - measured_occupied_kbps).max(0.0)
        } else {
            measured_occupied_kbps
        };
        (self.cpu_percent, self.upload_kbps)
    }
}

pub struct AiTopologyEngine {
    peers: HashMap<String, Arm>,
    /// Uma árvore por transmissão ativa.
    trees: HashMap<u32, RoutingPlan>,
    /// Quem já foi relay alimentado pelo host em cada live e perdeu o posto: segue direto.
    /// Pôr esse peer atrás do relay novo derrubava os dois ao mesmo tempo.
    kept_direct: HashMap<u32, HashSet<String>>,
    total_pulls: u64,
    local_peer_id: String,
    local_cpu: f64,
    local_upload_kbps: f64,
    local_children: u8,
    exploration: f64,
    /// Esteira QA: desktop com telemetria ruim ainda entra na árvore.
    qa_relay: bool,
    /// Pares (filho, pai) que já falharam nesta live.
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
            kept_direct: HashMap::new(),
            total_pulls: 0,
            local_peer_id: String::new(),
            local_cpu: 0.0,
            local_upload_kbps: 0.0,
            local_children: 0,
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
            telemetry: telemetry.clone(),
        });
        let smoothed_rtt = arm.rtt_filter.update(reward_rtt);
        let smoothed_jitter = arm.jitter_filter.update(reward_jitter);
        arm.unfit_streak = if telemetry.is_desktop_relay_capable { 0 } else { arm.unfit_streak.saturating_add(1) };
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
        for kept in self.kept_direct.values_mut() {
            kept.remove(peer_id);
        }
        true
    }

    /// `false` enquanto ainda não existe medida real desta máquina.
    pub fn refresh_local_probe(&mut self) -> bool {
        let Some((cpu, upload)) = self.probe.measure() else {
            return false;
        };
        self.local_cpu = cpu;
        self.local_upload_kbps = upload;
        true
    }

    pub fn local_load(&self) -> LocalSystemLoad {
        LocalSystemLoad {
            cpu_percent: self.local_cpu,
            upload_kbps: self.local_upload_kbps,
            is_desktop: true,
        }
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
        let previous_primary = self
            .trees
            .get(&stream_id)
            .and_then(|plan| plan.primary_relay_id.clone());
        let qa_relay = self.qa_relay;
        // O relay em uso só perde o posto depois de leituras ruins seguidas: trocar por um
        // pico isolado custa uma reconexão a cada filho.
        let incumbent_spared = previous_primary
            .as_ref()
            .filter(|id| self.peers.get(*id).is_some_and(|arm| arm.telemetry.is_desktop && arm.unfit_streak < RELAY_UNFIT_LIMIT))
            .cloned();
        let can_relay = |telemetry: &PeerTelemetry| -> bool {
            telemetry.is_desktop_relay_capable
                || incumbent_spared.as_deref() == Some(telemetry.peer_id.as_str())
                || (qa_relay && telemetry.is_desktop && telemetry.active_children < MAX_RELAY_CHILDREN)
        };
        let mut base_scores = HashMap::new();
        let mut ranked: Vec<(String, f64)> = self
            .peers
            .iter()
            .filter(|(_, arm)| can_relay(&arm.telemetry))
            .map(|(id, arm)| {
                let accumulated = if gaming_mode { arm.gaming_reward } else { arm.cinema_reward };
                let raw = ucb1_score(accumulated, arm.pulls, self.total_pulls.max(1), self.exploration);
                let base = apply_load_penalty(raw, arm.telemetry.load_penalty());
                let mut score = base;
                if previous_primary.as_deref() == Some(id.as_str())
                    && (primary_relay_still_healthy(&arm.telemetry) || arm.unfit_streak < RELAY_UNFIT_LIMIT)
                {
                    score += PRIMARY_RELAY_STICKINESS;
                }
                // A troca do relay em uso compara só o que foi medido. Com o bônus de
                // exploração, quem acabava de entrar tomava o posto de um relay saudável.
                let mean = accumulated / arm.pulls.max(1) as f64;
                base_scores.insert(id.clone(), apply_load_penalty(mean, arm.telemetry.load_penalty()));
                (id.clone(), score)
            })
            .collect();
        ranked.sort_by(|left, right| {
            right
                .1
                .partial_cmp(&left.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| left.0.cmp(&right.0))
        });
        enforce_primary_relay_stickiness(
            &mut ranked,
            &base_scores,
            previous_primary.as_deref(),
            &self.peers,
        );
        let viewer_count = self.peers.len() as u32;
        let total_peers = viewer_count.saturating_add(1);
        let max_hops = max_hops_for(viewer_count, total_peers);
        let host_id = if self.local_peer_id.is_empty() {
            "host".to_string()
        } else {
            self.local_peer_id.clone()
        };
        if let Some(previous) = self.trees.get(&stream_id) {
            let relays: Vec<String> = previous
                .hops
                .iter()
                .filter(|hop| hop.parent_id == host_id && previous.hops.iter().any(|child| child.parent_id == hop.peer_id))
                .map(|hop| hop.peer_id.clone())
                .filter(|id| self.peers.contains_key(id))
                .collect();
            self.kept_direct.entry(stream_id).or_default().extend(relays);
        }
        let kept_direct = self.kept_direct.get(&stream_id).cloned().unwrap_or_default();
        let healthy_relay = !ranked.is_empty();
        let use_tree = viewer_count >= 2 && healthy_relay;
        let mut hops = Vec::with_capacity(self.peers.len());
        let mut child_count: HashMap<String, u8> = HashMap::new();

        let place = |hops: &mut Vec<RelayHop>, child_count: &mut HashMap<String, u8>, peer_id: String, parent_id: &str, hop: u8| {
            *child_count.entry(parent_id.to_string()).or_insert(0) += 1;
            hops.push(RelayHop { peer_id, parent_id: parent_id.to_string(), hop });
        };

        if !use_tree {
            for id in self.peers.keys() {
                place(&mut hops, &mut child_count, id.clone(), &host_id, 1);
            }
        } else {
            let primary = ranked[0].0.clone();
            place(&mut hops, &mut child_count, primary.clone(), &host_id, 1);
            let mut rest: Vec<String> = ranked.iter().skip(1).map(|(id, _)| id.clone()).collect();
            let mut leaves: Vec<String> = self
                .peers
                .iter()
                .filter(|(id, arm)| *id != &primary && !can_relay(&arm.telemetry) && arm.telemetry.is_desktop)
                .map(|(id, _)| id.clone())
                .collect();
            leaves.sort();
            rest.append(&mut leaves);
            // Relays rebaixados entram antes, direto no host.
            let (former, rest): (Vec<String>, Vec<String>) =
                rest.into_iter().partition(|id| kept_direct.contains(id));
            for peer_id in former {
                place(&mut hops, &mut child_count, peer_id, &host_id, 1);
            }
            for peer_id in rest {
                let parent = hops
                    .iter()
                    .filter(|hop| {
                        !self.excluded_links.contains(&(peer_id.clone(), hop.peer_id.clone()))
                            && self.peers.get(&hop.peer_id).is_some_and(|arm| can_relay(&arm.telemetry))
                            && hop.hop < max_hops
                            && child_count.get(&hop.peer_id).copied().unwrap_or(0) < MAX_RELAY_CHILDREN
                    })
                    .min_by(|left, right| left.hop.cmp(&right.hop).then_with(|| left.peer_id.cmp(&right.peer_id)))
                    .map(|hop| (hop.peer_id.clone(), hop.hop));
                if let Some((parent_id, parent_hop)) = parent {
                    place(&mut hops, &mut child_count, peer_id, &parent_id, parent_hop.saturating_add(1));
                } else if self.excluded_links.iter().any(|(child, _)| child == &peer_id) {
                    // Sem pai permitido (todos já falharam com ele): fica direto no host.
                    place(&mut hops, &mut child_count, peer_id, &host_id, 1);
                }
            }
        }

        if use_tree {
            let mut web: Vec<String> = self
                .peers
                .iter()
                .filter(|(_, arm)| !arm.telemetry.is_desktop)
                .map(|(id, _)| id.clone())
                .collect();
            web.sort();
            for id in web {
                place(&mut hops, &mut child_count, id, &host_id, 1);
            }
        }

        let host_desktop_streams = hops
            .iter()
            .filter(|hop| hop.parent_id == host_id && self.peers.get(&hop.peer_id).is_some_and(|arm| arm.telemetry.is_desktop))
            .count() as u8;
        let host_max_children = if use_tree {
            HOST_DESKTOP_CHILD_LIMIT
        } else {
            host_desktop_streams
        };
        let primary_relay_id = if use_tree { ranked.first().map(|(id, _)| id.clone()) } else { None };
        let secondary_relay_id = if use_tree { ranked.get(1).map(|(id, _)| id.clone()) } else { None };
        let sent = u8::from(local_broadcasting).saturating_add(local_relayed_streams);
        // `local_upload_kbps` vem do probe como capacidade livre estimada no link, não o upload medido.
        let local_available =
            (self.local_upload_kbps - f64::from(sent) * STREAM_UPLOAD_BUDGET_KBPS).max(0.0);
        let plan = RoutingPlan {
            stream_id,
            primary_relay_id,
            secondary_relay_id,
            // O host não reparte o upload: o segundo relay fica na árvore, não como segundo envio.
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
                    format!("rtt={:.0} cpu={:.0} upload={:.0}", t.rtt_ms, t.cpu_percent, t.upload_kbps)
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
            is_desktop: desktop,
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
        assert!(!peer("a", 20.0, 5.0, 10.0, 4_000.0, 2, true).is_desktop_relay_capable);
    }

    #[test]
    fn gaming_picks_lower_rtt_and_cinema_picks_lower_jitter() {
        let mut engine = AiTopologyEngine::new();
        engine.local_cpu = 10.0;
        engine.local_upload_kbps = 8_000.0;
        for _ in 0..40 {
            engine.update_peer(peer("baixa-latencia", 20.0, 70.0, 20.0, 8_000.0, 0, true));
            engine.update_peer(peer("estavel", 300.0, 5.0, 20.0, 8_000.0, 0, true));
            engine.update_peer(peer("celular", 15.0, 2.0, 10.0, 9_000.0, 0, false));
        }
        let gaming = engine.compute_plan(1, true, "eu", false, 0);
        assert_eq!(gaming.primary_relay_id.as_deref(), Some("baixa-latencia"));
        assert_eq!(gaming.secondary_relay_id.as_deref(), Some("estavel"));
        assert!(!gaming.split_even_odd);
        assert_eq!(gaming.host_max_children, 1);
        assert_eq!(gaming.host_desktop_streams, 1);
        assert_eq!(parent_of(&gaming, "celular"), Some("eu"));
        assert!(gaming.can_local_node_relay);
        let cinema = engine.compute_plan(1, false, "eu", false, 0);
        assert_eq!(cinema.primary_relay_id.as_deref(), Some("estavel"));
        assert_eq!(cinema.secondary_relay_id.as_deref(), Some("baixa-latencia"));
        // Já era o relay desta live: perde o posto, mas segue direto no host.
        assert_eq!(parent_of(&cinema, "baixa-latencia"), Some("eu"));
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
        peer(id, rtt, 8.0, 20.0, 8_000.0, 0, true)
    }

    fn room_of(viewers: u32) -> RoutingPlan {
        let mut engine = AiTopologyEngine::new();
        engine.local_cpu = 10.0;
        engine.local_upload_kbps = 8_000.0;
        for _ in 0..6 {
            for index in 0..viewers {
                engine.update_peer(capable_desktop(&format!("d{index:02}"), 20.0 + f64::from(index)));
            }
        }
        engine.compute_plan(1, true, "host", false, 0)
    }

    fn assert_one_desktop_upload(plan: &RoutingPlan) {
        assert_eq!(plan.host_max_children, HOST_DESKTOP_CHILD_LIMIT);
        assert_eq!(plan.host_desktop_streams, 1);
        assert!(!plan.split_even_odd);
        let mut children: HashMap<&str, u8> = HashMap::new();
        for hop in &plan.hops {
            assert!(hop.hop >= 1 && hop.hop <= plan.max_hops);
            let count = children.entry(hop.parent_id.as_str()).or_insert(0);
            *count += 1;
            if hop.parent_id != "host" {
                assert!(*count <= MAX_RELAY_CHILDREN);
            }
        }
        let direct = plan.hops.iter().filter(|hop| hop.parent_id == "host").count();
        assert_eq!(direct, 1);
        assert_eq!(plan.hops.len(), plan.viewer_count as usize);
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

    fn qa_engine(ids: &[&str]) -> AiTopologyEngine {
        let mut engine = AiTopologyEngine::new();
        engine.qa_relay = true;
        engine.local_cpu = 40.0;
        engine.local_upload_kbps = 8_000.0;
        for (index, id) in ids.iter().enumerate() {
            engine.update_peer(peer(id, 40.0 + index as f64, 8.0, 95.0, 100.0, 0, true));
        }
        engine
    }

    fn excluded(peer_id: &str, parent_id: &str) -> ExcludedRelayLink {
        ExcludedRelayLink { peer_id: peer_id.to_string(), parent_id: parent_id.to_string() }
    }

    #[test]
    fn par_excluido_nao_vira_filho_daquele_pai() {
        let mut engine = qa_engine(&["v1", "v2", "v3"]);
        let before = engine.compute_plan(1, true, "host", true, 0);
        let relayed = before.hops.iter().find(|hop| hop.parent_id != "host").expect("filho de relay").clone();
        engine.set_excluded_links(vec![excluded(&relayed.peer_id, &relayed.parent_id)]);
        let after = engine.compute_plan(1, true, "host", true, 0);
        let parent = parent_of(&after, &relayed.peer_id).expect("continua no plano");
        assert_ne!(parent, relayed.parent_id);
    }

    #[test]
    fn relay_rebaixado_volta_ao_direto_e_nao_fica_atras_do_novo() {
        let mut engine = AiTopologyEngine::new();
        engine.update_peer(capable_desktop("a", 20.0));
        engine.update_peer(capable_desktop("b", 20.0));
        let before = engine.compute_plan(1, true, "host", true, 0);
        let old = before.primary_relay_id.clone().expect("relay");
        let child = before.hops.iter().find(|hop| hop.peer_id != old).expect("filho").peer_id.clone();
        // CPU no teto por leituras seguidas: perde o posto de relay.
        for _ in 0..RELAY_UNFIT_LIMIT {
            engine.update_peer(peer(&old, 20.0, 5.0, 100.0, 0.0, 1, true));
        }
        for _ in 0..3 {
            let after = engine.compute_plan(1, true, "host", true, 0);
            assert_eq!(after.primary_relay_id.as_deref(), Some(child.as_str()));
            assert_eq!(parent_of(&after, &old), Some("host"));
            assert_eq!(parent_of(&after, &child), Some("host"));
        }
    }

    #[test]
    fn quem_entra_depois_nao_toma_o_posto_de_um_relay_saudavel() {
        let mut engine = AiTopologyEngine::new();
        for _ in 0..60 {
            engine.update_peer(capable_desktop("a", 20.0));
            engine.update_peer(capable_desktop("b", 20.0));
        }
        let before = engine.compute_plan(1, true, "host", true, 0);
        engine.update_peer(capable_desktop("novo", 20.0));
        let after = engine.compute_plan(1, true, "host", true, 0);
        assert_eq!(after.primary_relay_id, before.primary_relay_id);
    }

    #[test]
    fn uma_leitura_ruim_nao_tira_o_relay_em_uso() {
        let mut engine = AiTopologyEngine::new();
        for _ in 0..10 {
            engine.update_peer(capable_desktop("a", 20.0));
            engine.update_peer(capable_desktop("b", 20.0));
        }
        let relay = engine.compute_plan(1, true, "host", true, 0).primary_relay_id.unwrap();
        let bad = || peer(&relay, 20.0, 2.0, 10.0, 27.0, 0, true);
        for _ in 1..RELAY_UNFIT_LIMIT {
            engine.update_peer(bad());
            assert_eq!(engine.compute_plan(1, true, "host", true, 0).primary_relay_id.as_deref(), Some(relay.as_str()));
        }
        engine.update_peer(bad());
        assert_ne!(engine.compute_plan(1, true, "host", true, 0).primary_relay_id.as_deref(), Some(relay.as_str()));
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

    #[test]
    fn filho_sem_pai_permitido_fica_no_host() {
        let mut engine = qa_engine(&["v1", "v2"]);
        let before = engine.compute_plan(1, true, "host", true, 0);
        let primary = before.primary_relay_id.clone().expect("relay");
        let child = before.hops.iter().find(|hop| hop.peer_id != primary).expect("filho").peer_id.clone();
        engine.set_excluded_links(vec![excluded(&child, &primary)]);
        let after = engine.compute_plan(1, true, "host", true, 0);
        let hop = after.hops.iter().find(|hop| hop.peer_id == child).expect("filho continua no plano");
        assert_eq!(hop.parent_id, "host");
        assert_eq!(hop.hop, 1);
    }

    #[test]
    fn qa_relay_elects_a_parent_when_measured_upload_is_too_low() {
        let mut direct = AiTopologyEngine::new();
        direct.local_cpu = 40.0;
        direct.local_upload_kbps = 8_000.0;
        direct.update_peer(peer("v1", 40.0, 8.0, 95.0, 100.0, 0, true));
        direct.update_peer(peer("v2", 55.0, 8.0, 95.0, 100.0, 0, true));
        let flat = direct.compute_plan(1, true, "host", true, 0);
        assert!(flat.primary_relay_id.is_none());
        assert_eq!(flat.host_desktop_streams, 2);

        let mut engine = AiTopologyEngine::new();
        engine.qa_relay = true;
        engine.local_cpu = 40.0;
        engine.local_upload_kbps = 8_000.0;
        engine.update_peer(peer("v1", 40.0, 8.0, 95.0, 100.0, 0, true));
        engine.update_peer(peer("v2", 55.0, 8.0, 95.0, 100.0, 0, true));
        let plan = engine.compute_plan(1, true, "host", true, 0);
        assert_eq!(plan.viewer_count, 2);
        assert_eq!(plan.host_desktop_streams, 1);
        let primary = plan.primary_relay_id.clone().expect("ai-relay");
        assert_eq!(parent_of(&plan, &primary), Some("host"));
        let child = plan.hops.iter().find(|hop| hop.peer_id != primary).expect("filho");
        assert_eq!(child.parent_id, primary);
        assert_eq!(child.hop, 2);
    }

    #[test]
    fn two_desktop_viewers_make_the_host_send_one_stream() {
        let mut engine = AiTopologyEngine::new();
        engine.local_cpu = 10.0;
        engine.local_upload_kbps = 8_000.0;
        for _ in 0..12 {
            engine.update_peer(capable_desktop("relay-1", 20.0));
            engine.update_peer(capable_desktop("espectador-2", 180.0));
        }
        let plan = engine.compute_plan(1, true, "host", false, 0);
        assert_eq!(plan.viewer_count, 2);
        assert_eq!(plan.total_peers, 3);
        assert_eq!(plan.max_hops, max_hops_for(2, 3));
        assert_eq!(plan.max_hops, 3);
        assert_eq!(plan.primary_relay_id.as_deref(), Some("relay-1"));
        assert_eq!(parent_of(&plan, "relay-1"), Some("host"));
        assert_eq!(parent_of(&plan, "espectador-2"), Some("relay-1"));
        assert_eq!(plan.hops.iter().find(|hop| hop.peer_id == "espectador-2").unwrap().hop, 2);
        assert_one_desktop_upload(&plan);
    }

    #[test]
    fn idle_link_capacity_enables_relay_tree_for_two_desktop_viewers() {
        let mut engine = AiTopologyEngine::new();
        engine.local_cpu = 40.0;
        engine.local_upload_kbps = IDLE_LINK_CAPACITY_KBPS;
        for _ in 0..12 {
            engine.update_peer(capable_desktop("relay-1", 22.0));
            engine.update_peer(capable_desktop("espectador-2", 60.0));
        }
        let plan = engine.compute_plan(1, true, "host", true, 0);
        assert!(plan.primary_relay_id.is_some());
        assert_eq!(plan.host_desktop_streams, 1);
        assert!(plan.can_local_node_relay);
        assert_one_desktop_upload(&plan);
    }

    #[test]
    fn probe_turns_occupied_bandwidth_into_available_headroom() {
        let mut probe = SystemProbe::new();
        probe.cpu_percent = 20.0;
        probe.upload_kbps = 500.0;
        probe.last_transmitted = 1;
        probe.last_at = Instant::now();
        let active = has_active_interface(&probe.networks);
        let occupied = 800.0;
        let available = if active && probe.cpu_percent < MAX_RELAY_CPU {
            (IDLE_LINK_CAPACITY_KBPS - occupied).max(0.0)
        } else {
            occupied
        };
        if active {
            assert!(available >= IDLE_LINK_CAPACITY_KBPS - occupied - 1.0);
        }
        let (_, reported) = probe.sample();
        if active && probe.cpu_percent < MAX_RELAY_CPU {
            assert!(reported >= (IDLE_LINK_CAPACITY_KBPS - 500.0).max(0.0) - 1.0);
        }
    }

    #[test]
    fn ten_viewers_keep_a_single_host_desktop_stream() {
        let plan = room_of(10);
        assert_eq!(plan.viewer_count, 10);
        assert_eq!(plan.total_peers, 11);
        assert_eq!(plan.max_hops, 5);
        assert_eq!(plan.primary_relay_id.as_deref(), Some("d00"));
        assert_one_desktop_upload(&plan);
    }

    #[test]
    fn fifty_viewers_stay_inside_six_hops_with_one_host_stream() {
        let plan = room_of(50);
        assert_eq!(plan.viewer_count, 50);
        assert_eq!(plan.total_peers, 51);
        assert_eq!(plan.max_hops, 6);
        assert_eq!(plan.primary_relay_id.as_deref(), Some("d00"));
        assert_one_desktop_upload(&plan);
    }

    #[test]
    fn removing_the_primary_relay_promotes_the_next_peer() {
        let mut engine = AiTopologyEngine::new();
        engine.local_cpu = 10.0;
        engine.local_upload_kbps = 8_000.0;
        for _ in 0..8 {
            engine.update_peer(capable_desktop("relay-1", 12.0));
            engine.update_peer(capable_desktop("relay-2", 28.0));
            engine.update_peer(capable_desktop("folha", 40.0));
        }
        let before = engine.compute_plan(1, true, "host", false, 0);
        assert_eq!(before.primary_relay_id.as_deref(), Some("relay-1"));
        assert!(before.hops.iter().any(|hop| hop.parent_id == "relay-1"));
        assert!(engine.remove_peer("relay-1"));
        assert!(!engine.remove_peer("relay-1"));
        let after = engine.compute_plan(1, true, "host", false, 0);
        assert_eq!(after.viewer_count, 2);
        assert_eq!(after.primary_relay_id.as_deref(), Some("relay-2"));
        assert!(after.hops.iter().all(|hop| hop.peer_id != "relay-1" && hop.parent_id != "relay-1"));
        assert_one_desktop_upload(&after);
    }

    fn loaded(id: &str, rtt: f64, broadcasting: bool, relayed: u8) -> PeerTelemetry {
        let mut telemetry = peer(id, rtt, 6.0, 20.0, 30_000.0, 0, true);
        telemetry.is_currently_broadcasting = broadcasting;
        telemetry.active_relayed_streams = relayed;
        telemetry.refresh_capability();
        telemetry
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
            }));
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
