//! Regras de vários espectadores com um encode só: o bitrate pelo espectador mais fraco
//! e a junção dos pedidos de IDR. Sem str0m nem GPU, para os testes.

use std::time::{Duration, Instant};

use crate::native_stream::rate;

/// Espectadores ao mesmo tempo, contando os que ainda negociam.
pub const MAX_VIEWERS: usize = 4;
/// Intervalo mínimo entre IDRs pedidos por PLI ou FIR (debounce ~500 ms; conexão nova não espera).
pub const IDR_INTERVAL: Duration = Duration::from_millis(500);
/// Quem entra numa sala ocupada fica fora do mínimo e da largada por este tempo,
/// salvo perda acima de 2%. A fila conta desde o início.
pub const JOIN_GRACE: Duration = Duration::from_secs(3);
/// IDR pedido ao encoder que não chegou nesse tempo é pedido de novo.
pub const IDR_RETRY: Duration = Duration::from_millis(500);

pub type ViewerId = u32;

/// Por que um IDR foi pedido ou saiu. A ordem é a prioridade: quando um IDR atende vários
/// pedidos, conta pelo primeiro desta lista.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum IdrReason {
    Connection,
    Pli,
    Fir,
    BitrateChange,
    Spontaneous,
    /// A fila de envio desse espectador passou de 300 ms.
    Fila,
}

impl IdrReason {
    pub const COUNT: usize = 6;
    pub const ALL: [Self; Self::COUNT] = [
        Self::Connection,
        Self::Pli,
        Self::Fir,
        Self::BitrateChange,
        Self::Spontaneous,
        Self::Fila,
    ];

    pub fn index(self) -> usize {
        self as usize
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Connection => "conexao",
            Self::Pli => "pli",
            Self::Fir => "fir",
            Self::BitrateChange => "troca_bitrate",
            Self::Spontaneous => "espontaneo",
            Self::Fila => "fila",
        }
    }
}

/// Estimativa de um espectador conectado e a banda que o áudio dele ocupa.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ViewerEstimate {
    pub id: ViewerId,
    /// `None` antes da primeira estimativa do str0m: esse espectador não entra no mínimo.
    pub estimate_bps: Option<i64>,
    pub audio_reserve_bps: i64,
    /// Fração de perda de egresso (0..=1). `None` antes do primeiro `PeerStats`.
    pub loss: Option<f32>,
    pub rtt: Option<Duration>,
    /// Bytes que saíram pelo socket nos últimos 2 s. `None` com janela curta demais.
    pub sent_bps: Option<i64>,
    /// Bytes entregues ao str0m na mesma janela.
    pub written_bps: Option<i64>,
    /// Fila estimada: (entregue − socket) ÷ taxa enviada.
    pub queue_ms: Option<u64>,
    /// Entra no mínimo, na perda, no RTT e na largada. A fila vale mesmo com `false`.
    pub in_policy: bool,
}

/// RTT acima do piso + limite precisa persistir esse tempo antes de derrubar o encoder.
const RTT_DROP_HOLD: Duration = Duration::from_secs(2);

/// Quem entrou com a sala ocupada fica fora do mínimo e da largada nos primeiros 3 s.
/// Perda acima de 2% antecipa a entrada. Quem abriu a sala (`late_join` falso) entra já.
pub fn in_rate_policy(late_join: bool, connected_for: Duration, loss: Option<f32>) -> bool {
    !late_join
        || connected_for >= JOIN_GRACE
        || loss.is_some_and(|loss| loss > rate::LOSS_LIMIT)
}

/// O espectador que limita: o de menor estimativa para o vídeo (estimativa menos o áudio
/// dele). Empate fica com o de id menor. Devolve o id, a estimativa do vídeo e a bruta.
pub fn limiting(viewers: &[ViewerEstimate]) -> Option<(ViewerId, i64, i64)> {
    viewers
        .iter()
        .filter_map(|viewer| {
            let estimate = viewer.estimate_bps?;
            Some((viewer.id, rate::video_estimate(estimate, viewer.audio_reserve_bps), estimate))
        })
        .min_by_key(|&(id, video, _)| (video, id))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateDecision {
    pub bps: i64,
    pub reason: &'static str,
    /// Estimativa bruta (com o áudio) do espectador limitante.
    pub estimate_bps: i64,
    pub limiting: ViewerId,
}

#[derive(Debug, Clone, Copy)]
struct EmaState {
    value: f64,
    updated: Instant,
}

/// O alvo do encoder: mínimo suavizado para subir, mínimo cru / perda / RTT para cair.
#[derive(Debug, Clone)]
pub struct RateGovernor {
    applied_bps: i64,
    last_change: Instant,
    limiting: Option<ViewerId>,
    emas: Vec<(ViewerId, EmaState)>,
    /// Desde quando o mínimo cru está abaixo de 70% do aplicado.
    below_since: Option<Instant>,
    /// RTT acima do piso + limite; a queda por `"rtt"` só vale após persistir 2 s.
    rtt_high_since: Option<Instant>,
    /// Menor RTT visto desde a última troca (ou desde o início).
    rtt_floor: Option<Duration>,
    changes: u64,
    /// Subidas já feitas desde o recomeço da sala. A primeira, nos 20 s iniciais, não espera.
    rises: u64,
    /// Início da contagem de trocas por minuto (primeira conexão / recomeço).
    rate_since: Instant,
    /// `Some`: adaptação desligada; o alvo fica neste bitrate.
    fixed: Option<i64>,
    /// Espera entre subidas. 10 s no FFmpeg, 3 s no Media Foundation.
    rise_interval: Duration,
    /// 90% da menor taxa enviada enquanto algum espectador esteve com fila.
    send_ceiling: Option<i64>,
    /// O teto continua valendo até aqui, mesmo depois que a fila esvazia.
    ceiling_until: Option<Instant>,
    /// Espectador cuja taxa enviada gerou o teto, e essa taxa.
    ceiling_pipe: Option<(ViewerId, i64)>,
}

impl RateGovernor {
    pub fn new(now: Instant, fixed: Option<i64>) -> Self {
        let applied = fixed.unwrap_or(rate::START_BPS);
        Self {
            applied_bps: applied,
            last_change: now,
            limiting: None,
            emas: Vec::new(),
            below_since: None,
            rtt_high_since: None,
            rtt_floor: None,
            changes: 0,
            rises: 0,
            rate_since: now,
            fixed,
            rise_interval: rate::RISE_INTERVAL,
            send_ceiling: None,
            ceiling_until: None,
            ceiling_pipe: None,
        }
    }

    pub fn set_rise_interval(&mut self, rise_interval: Duration) {
        self.rise_interval = rise_interval;
    }

    pub fn applied_bps(&self) -> i64 {
        self.applied_bps
    }

    /// Espectador que deu o limite na última avaliação com estimativa.
    pub fn limiting(&self) -> Option<ViewerId> {
        self.limiting
    }

    pub fn changes(&self) -> u64 {
        self.changes
    }

    /// Trocas por minuto desde `rate_since`.
    pub fn changes_per_minute(&self, now: Instant) -> f64 {
        let mins = now.saturating_duration_since(self.rate_since).as_secs_f64() / 60.0;
        if mins <= 0.0 {
            0.0
        } else {
            self.changes as f64 / mins
        }
    }

    /// Espectador saiu: tira o EMA e solta teto/limitante que era só dele.
    pub fn remove_viewer(&mut self, id: ViewerId) {
        self.emas.retain(|(viewer_id, _)| *viewer_id != id);
        if self.ceiling_pipe.is_some_and(|(pipe_id, _)| pipe_id == id) || self.limiting == Some(id) {
            self.send_ceiling = None;
            self.ceiling_until = None;
            self.ceiling_pipe = None;
            self.limiting = None;
            self.rtt_high_since = None;
        }
    }

    /// Primeiro espectador depois de a sala ficar vazia: volta ao bitrate inicial (ou ao
    /// fixo) e a política conta daqui. Devolve o bitrate antigo, se mudou.
    pub fn restart(&mut self, now: Instant) -> Option<i64> {
        let previous = self.applied_bps;
        let next = self.fixed.unwrap_or(rate::START_BPS);
        self.applied_bps = next;
        self.last_change = now;
        self.limiting = None;
        self.emas.clear();
        self.below_since = None;
        self.rtt_high_since = None;
        self.rtt_floor = None;
        self.changes = 0;
        self.rises = 0;
        self.rate_since = now;
        self.send_ceiling = None;
        self.ceiling_until = None;
        self.ceiling_pipe = None;
        (previous != next).then_some(previous)
    }

    /// Espectador novo, com a sala já ocupada: o alvo passa a ser o menor entre o
    /// atual e a taxa que o laço já envia. A subida seguinte espera o intervalo.
    pub fn join_sending(
        &mut self,
        send_bps: i64,
        now: Instant,
        limiting: ViewerId,
    ) -> Option<RateDecision> {
        if self.fixed.is_some() || send_bps <= 0 {
            return None;
        }
        let next = self.applied_bps.min(rate::clamp_target(send_bps));
        if next >= self.applied_bps {
            return None;
        }
        self.applied_bps = next;
        self.last_change = now;
        self.below_since = None;
        self.rtt_high_since = None;
        self.rtt_floor = None;
        self.changes += 1;
        self.limiting = Some(limiting);
        Some(RateDecision {
            bps: next,
            reason: "largada",
            estimate_bps: send_bps,
            limiting,
        })
    }

    #[cfg(test)]
    pub fn pin_applied(&mut self, bps: i64) {
        self.applied_bps = bps;
    }

    /// Fila de um espectador: o alvo desce já para 90% do que está saindo, e o teto
    /// segura a subida por 2 s. Com `--bitrate-fixo` não muda o alvo.
    pub fn engage_ceiling(
        &mut self,
        ceiling: i64,
        now: Instant,
        limiting: ViewerId,
        sent_bps: i64,
        reason: &'static str,
    ) -> Option<RateDecision> {
        if self.fixed.is_some() {
            return None;
        }
        self.send_ceiling = Some(ceiling);
        self.ceiling_until = Some(now + rate::SEND_WINDOW);
        self.ceiling_pipe = Some((limiting, sent_bps));
        if self.applied_bps <= ceiling {
            return None;
        }
        self.applied_bps = ceiling;
        self.last_change = now;
        self.below_since = None;
        self.rtt_high_since = None;
        self.rtt_floor = None;
        self.changes += 1;
        self.limiting = Some(limiting);
        Some(RateDecision {
            bps: ceiling,
            reason,
            estimate_bps: sent_bps,
            limiting,
        })
    }

    fn refresh_send_ceiling(&mut self, viewers: &[ViewerEstimate], now: Instant) {
        let mut slowest: Option<(ViewerId, i64)> = None;
        for viewer in viewers {
            let (Some(queue_ms), Some(sent), Some(written)) =
                (viewer.queue_ms, viewer.sent_bps, viewer.written_bps)
            else {
                continue;
            };
            if queue_ms <= rate::QUEUE_CAP_MS || !rate::producing_faster(written, sent) {
                continue;
            }
            slowest = Some(match slowest {
                Some((id, best)) if (best, id) <= (sent, viewer.id) => (id, best),
                _ => (viewer.id, sent),
            });
        }
        if let Some((id, sent)) = slowest {
            self.send_ceiling = Some(rate::send_ceiling(sent));
            self.ceiling_until = Some(now + rate::SEND_WINDOW);
            self.ceiling_pipe = Some((id, sent));
        }
    }

    fn active_ceiling(&self, now: Instant) -> Option<i64> {
        self.ceiling_until
            .is_some_and(|until| now < until)
            .then_some(self.send_ceiling)
            .flatten()
    }

    /// Aplica `bps` se for menor que o teto da taxa enviada. `None` quando nada muda.
    fn finish(
        &mut self,
        bps: i64,
        reason: &'static str,
        estimate_bps: i64,
        limiting: ViewerId,
        now: Instant,
    ) -> Option<RateDecision> {
        let ceiling = self.active_ceiling(now);
        let (bps, reason, estimate_bps, limiting) = match ceiling {
            Some(ceiling) if bps > ceiling => {
                let (id, sent) = self.ceiling_pipe.unwrap_or((limiting, estimate_bps));
                (ceiling, "envio", sent, id)
            }
            _ => (bps, reason, estimate_bps, limiting),
        };
        if bps == self.applied_bps {
            return None;
        }
        self.applied_bps = bps;
        self.last_change = now;
        self.below_since = None;
        self.rtt_high_since = None;
        self.rtt_floor = None;
        self.changes += 1;
        if reason == "subida" {
            self.rises += 1;
        }
        self.limiting = Some(limiting);
        Some(RateDecision {
            bps,
            reason,
            estimate_bps,
            limiting,
        })
    }

    pub fn update(&mut self, viewers: &[ViewerEstimate], now: Instant) -> Option<RateDecision> {
        if self.fixed.is_some() {
            self.limiting = limiting_in_policy(viewers);
            return None;
        }
        // A fila de quem ainda não entrou na política também segura o alvo.
        self.refresh_send_ceiling(viewers, now);
        let mut raw_min: Option<(ViewerId, i64, i64)> = None;
        let mut smoothed_min: Option<(ViewerId, i64, i64)> = None;
        let mut loss_high = false;
        let mut rtt_high = false;
        let mut alive = Vec::with_capacity(viewers.len());

        for viewer in viewers {
            if !viewer.in_policy {
                continue;
            }
            let Some(estimate) = viewer.estimate_bps else {
                continue;
            };
            alive.push(viewer.id);
            let raw_video = rate::video_estimate(estimate, viewer.audio_reserve_bps);
            let sample = raw_video as f64;
            let ema = match self.emas.iter().find(|(id, _)| *id == viewer.id).map(|(_, e)| *e) {
                Some(previous) => {
                    let dt = now.saturating_duration_since(previous.updated);
                    EmaState {
                        value: rate::ema_step(Some(previous.value), sample, dt),
                        updated: now,
                    }
                }
                None => EmaState {
                    value: rate::ema_step(None, sample, Duration::ZERO),
                    updated: now,
                },
            };
            if let Some(entry) = self.emas.iter_mut().find(|(id, _)| *id == viewer.id) {
                entry.1 = ema;
            } else {
                self.emas.push((viewer.id, ema));
            }
            let smoothed = ema.value.round() as i64;
            let raw_entry = (viewer.id, raw_video, estimate);
            let smooth_entry = (viewer.id, smoothed, estimate);
            raw_min = Some(match raw_min {
                Some(current) if (current.1, current.0) <= (raw_entry.1, raw_entry.0) => current,
                _ => raw_entry,
            });
            smoothed_min = Some(match smoothed_min {
                Some(current) if (current.1, current.0) <= (smooth_entry.1, smooth_entry.0) => {
                    current
                }
                _ => smooth_entry,
            });
            if viewer.loss.is_some_and(|loss| loss > rate::LOSS_LIMIT) {
                loss_high = true;
            }
            if let Some(rtt) = viewer.rtt {
                self.rtt_floor = Some(match self.rtt_floor {
                    Some(floor) => floor.min(rtt),
                    None => rtt,
                });
                if self
                    .rtt_floor
                    .is_some_and(|floor| rtt > floor.saturating_add(rate::RTT_RISE))
                {
                    rtt_high = true;
                }
            }
        }
        self.emas.retain(|(id, _)| alive.contains(id));

        if rtt_high {
            self.rtt_high_since.get_or_insert(now);
        } else {
            self.rtt_high_since = None;
        }
        let rtt_high_sustained = self
            .rtt_high_since
            .is_some_and(|since| now.saturating_duration_since(since) >= RTT_DROP_HOLD);

        let Some((raw_id, raw_video, raw_estimate)) = raw_min else {
            self.limiting = self.ceiling_pipe.map(|(id, _)| id);
            self.below_since = None;
            let applied = self.applied_bps;
            let (id, sent) = self.ceiling_pipe.unwrap_or((0, applied));
            return self.finish(applied, "envio", sent, id, now);
        };
        let (smooth_id, smooth_video, smooth_estimate) =
            smoothed_min.expect("tem cru, tem suavizado");
        // O limitante do log é o do mínimo suavizado (quem puxa a subida); na queda o
        // alvo segue o mínimo cru.
        self.limiting = Some(smooth_id);
        if rate::raw_below_drop(raw_video, self.applied_bps) {
            self.below_since.get_or_insert(now);
        } else {
            self.below_since = None;
        }
        let below_for = self
            .below_since
            .map(|since| now.saturating_duration_since(since));
        let change = rate::decide(rate::Decision {
            applied_bps: self.applied_bps,
            since_change: now.saturating_duration_since(self.last_change),
            below_for,
            raw_min_bps: raw_video,
            smoothed_min_bps: smooth_video,
            loss_high,
            rtt_high: rtt_high_sustained,
            early_rise: self.rises == 0
                && now.saturating_duration_since(self.rate_since) < rate::WARMUP,
            rise_interval: self.rise_interval,
        });
        let change = if matches!(change, Some(rate::Change::Rise(_)))
            && viewers.iter().any(|viewer| {
                viewer
                    .queue_ms
                    .is_some_and(|ms| ms > rate::QUEUE_RISE_BLOCK_MS)
            })
        {
            None
        } else {
            change
        };
        let (bps, reason, estimate, limit_id) = match change {
            Some(change) => {
                let (limit_id, estimate) = if matches!(change, rate::Change::Rise(_)) {
                    (smooth_id, smooth_estimate)
                } else {
                    (raw_id, raw_estimate)
                };
                (change.bps(), change.name(), estimate, limit_id)
            }
            None => (self.applied_bps, "envio", raw_estimate, raw_id),
        };
        self.finish(bps, reason, estimate, limit_id, now)
    }
}

fn limiting_in_policy(viewers: &[ViewerEstimate]) -> Option<ViewerId> {
    let policy: Vec<ViewerEstimate> = viewers
        .iter()
        .copied()
        .filter(|viewer| viewer.in_policy)
        .collect();
    limiting(&policy).map(|(id, _, _)| id)
}

/// O que um keyframe atendeu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyframeServed {
    /// O pedido mais forte entre os atendidos; `None` se ninguém pediu.
    pub reason: Option<IdrReason>,
    /// Cada espectador atendido, uma vez, com o pedido mais forte dele.
    pub viewers: Vec<(ViewerId, IdrReason)>,
}

/// Junta os pedidos de IDR de todos os espectadores num encode só. PLI/FIR esperam no
/// máximo `IDR_INTERVAL` (500 ms); o primeiro IDR de espectador novo sai na hora. O encoder
/// mas o pedido só fecha quando o espectador recebe SPS, PPS e IDR pelo `writer` do str0m
/// (evita dar por atendido um IDR descartado antes do DTLS/SRTP estar pronto).
#[derive(Debug, Default)]
pub struct IdrGate {
    last_key: Option<Instant>,
    /// Pedidos ainda não repassados ao encoder.
    pending: Vec<(ViewerId, IdrReason)>,
    /// Pedidos repassados, à espera do keyframe no encoder.
    in_flight: Vec<(ViewerId, IdrReason)>,
    /// IDR já codificado, à espera de chegar ao espectador.
    awaiting_decode: Vec<(ViewerId, IdrReason)>,
    sent_at: Option<Instant>,
    /// Espectadores conectados que ainda não receberam o primeiro keyframe.
    fresh: Vec<ViewerId>,
    /// Pedidos recebidos (antes da junção).
    pub requests: u64,
}

impl IdrGate {
    pub fn request(&mut self, viewer: ViewerId, reason: IdrReason) {
        self.requests += 1;
        if reason == IdrReason::Connection && !self.fresh.contains(&viewer) {
            self.fresh.push(viewer);
        }
        if !self.pending.contains(&(viewer, reason)) {
            self.pending.push((viewer, reason));
        }
    }

    /// Pedido que não espera o intervalo de 1 s. A fila descartou o IDR que já estava
    /// na fila de envio, então o próximo tem de sair agora.
    pub fn request_immediate(&mut self, viewer: ViewerId, reason: IdrReason) {
        self.sent_at = None;
        self.request(viewer, reason);
    }

    fn merge_bucket(dst: &mut Vec<(ViewerId, IdrReason)>, src: Vec<(ViewerId, IdrReason)>) {
        for (viewer, reason) in src {
            match dst.iter_mut().find(|(id, _)| *id == viewer) {
                Some(entry) => entry.1 = entry.1.min(reason),
                None => dst.push((viewer, reason)),
            }
        }
    }

    /// Motivo do IDR a pedir ao encoder agora, se for a hora.
    pub fn poll(&mut self, now: Instant) -> Option<IdrReason> {
        if !self.awaiting_decode.is_empty()
            && self
                .last_key
                .is_some_and(|key| now.saturating_duration_since(key) >= IDR_RETRY)
        {
            Self::merge_bucket(&mut self.pending, std::mem::take(&mut self.awaiting_decode));
        }
        if self.pending.is_empty() && self.in_flight.is_empty() {
            return None;
        }
        let fila = self
            .pending
            .iter()
            .any(|(_, reason)| *reason == IdrReason::Fila);
        if !fila
            && self
                .sent_at
                .is_some_and(|sent| now.saturating_duration_since(sent) < IDR_RETRY)
        {
            return None;
        }
        let new_viewer = self
            .pending
            .iter()
            .chain(&self.in_flight)
            .any(|(viewer, reason)| *reason == IdrReason::Connection && self.fresh.contains(viewer));
        let interval_ok = self
            .last_key
            .is_none_or(|last| now.saturating_duration_since(last) >= IDR_INTERVAL);
        if !fila && !new_viewer && !interval_ok {
            return None;
        }
        self.in_flight.append(&mut self.pending);
        self.sent_at = Some(now);
        self.in_flight.iter().map(|(_, reason)| *reason).min()
    }

    /// O encoder produziu um acesso com SPS, PPS e IDR; o pedido continua até a entrega.
    pub fn on_keyframe_encoded(&mut self, now: Instant) {
        self.last_key = Some(now);
        self.sent_at = None;
        Self::merge_bucket(&mut self.awaiting_decode, std::mem::take(&mut self.in_flight));
    }

    fn absorb_viewer(&mut self, viewer: ViewerId) -> Option<IdrReason> {
        self.fresh.retain(|id| *id != viewer);
        let mut reasons = Vec::new();
        for bucket in [
            &mut self.awaiting_decode,
            &mut self.in_flight,
            &mut self.pending,
        ] {
            bucket.retain(|(id, reason)| {
                if *id == viewer {
                    reasons.push(*reason);
                    false
                } else {
                    true
                }
            });
        }
        reasons.into_iter().min()
    }

    /// O espectador recebeu o acesso no `writer`. Só então o PLI/FIR/conexão está atendido.
    pub fn on_keyframe_delivered(&mut self, delivered: &[ViewerId]) -> KeyframeServed {
        let mut viewers: Vec<(ViewerId, IdrReason)> = Vec::new();
        for &viewer in delivered {
            if let Some(reason) = self.absorb_viewer(viewer) {
                viewers.push((viewer, reason));
            }
        }
        viewers.sort();
        KeyframeServed {
            reason: viewers.iter().map(|(_, reason)| *reason).min(),
            viewers,
        }
    }

    /// O espectador saiu: os pedidos dele deixam de contar.
    pub fn remove(&mut self, viewer: ViewerId) {
        self.pending.retain(|(id, _)| *id != viewer);
        self.in_flight.retain(|(id, _)| *id != viewer);
        self.awaiting_decode.retain(|(id, _)| *id != viewer);
        self.fresh.retain(|id| *id != viewer);
        if self.in_flight.is_empty() {
            self.sent_at = None;
        }
    }

    /// Sala vazia: nada pendente, e o próximo espectador pede o seu IDR sem esperar.
    pub fn clear(&mut self) {
        self.pending.clear();
        self.in_flight.clear();
        self.awaiting_decode.clear();
        self.fresh.clear();
        self.sent_at = None;
    }
}

/// Por que o keyframe saiu, para a contagem: o pedido mais forte que ele atendeu; sem
/// pedido, a troca de bitrate (o NVENC solta IDR sozinho) ou espontâneo.
pub fn keyframe_reason(served: Option<IdrReason>, bitrate_changed: bool) -> IdrReason {
    match served {
        Some(reason) => reason,
        None if bitrate_changed => IdrReason::BitrateChange,
        None => IdrReason::Spontaneous,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MBPS: i64 = 1_000_000;

    fn viewer(id: ViewerId, estimate_bps: Option<i64>, audio_reserve_bps: i64) -> ViewerEstimate {
        ViewerEstimate {
            id,
            estimate_bps,
            audio_reserve_bps,
            loss: None,
            rtt: None,
            sent_bps: None,
            written_bps: None,
            queue_ms: None,
            in_policy: true,
        }
    }

    fn at(start: Instant, ms: u64) -> Instant {
        start + Duration::from_millis(ms)
    }

    #[test]
    fn the_limit_is_the_smallest_video_estimate_and_ignores_viewers_without_one() {
        let reserve = rate::audio_reserve(192_000);
        let viewers = [
            viewer(1, Some(9 * MBPS), 0),
            viewer(2, Some(6 * MBPS), reserve),
            viewer(3, None, 0),
            viewer(4, Some(7 * MBPS), 0),
        ];
        assert_eq!(limiting(&viewers), Some((2, 6 * MBPS - reserve, 6 * MBPS)));
        // O áudio de cada um conta: 6,2 com 194 kbps de áudio deixa 6,006 para o vídeo,
        // menos que os 6,05 de quem não tem áudio.
        let viewers = [viewer(1, Some(6_200_000), reserve), viewer(2, Some(6_050_000), 0)];
        assert_eq!(limiting(&viewers), Some((1, 6_200_000 - reserve, 6_200_000)));
        // Empate: o de id menor.
        let viewers = [viewer(3, Some(5 * MBPS), 0), viewer(1, Some(5 * MBPS), 0)];
        assert_eq!(limiting(&viewers).map(|limit| limit.0), Some(1));
        assert_eq!(limiting(&[viewer(1, None, 0)]), None);
        assert_eq!(limiting(&[]), None);
    }

    #[test]
    fn the_weakest_viewer_drives_the_encoder_with_the_new_policy() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        // Dois a 9 Mbps: a primeira subida da sala sai na hora, a 85%.
        let strong = [viewer(1, Some(9 * MBPS), 0), viewer(2, Some(9 * MBPS), 0)];
        let rise = governor.update(&strong, at(start, 100)).expect("subida");
        assert_eq!(
            (rise.bps, rise.reason, rise.limiting),
            (rate::rise_target(9 * MBPS), "subida", 1)
        );
        // A segunda, ainda nos 20 s, espera 10 s.
        assert_eq!(governor.update(&strong, at(start, 9_000)), None);

        // O 2 cai para 5 Mbps (abaixo de 70% de 7,65): queda depois de 2 s.
        let weak = [viewer(1, Some(9 * MBPS), 0), viewer(2, Some(5 * MBPS), 0)];
        assert_eq!(governor.update(&weak, at(start, 11_000)), None);
        assert_eq!(governor.update(&weak, at(start, 11_900)), None);
        let drop = governor.update(&weak, at(start, 13_000)).expect("queda");
        assert_eq!(drop.reason, "queda");
        assert_eq!(drop.limiting, 2);
        assert!(drop.bps <= 5 * MBPS, "{}", drop.bps);

        // 5,5 Mbps no 2: acima de 70% do aplicado, nada muda.
        let close = [viewer(1, Some(9 * MBPS), 0), viewer(2, Some(5_500_000), 0)];
        assert_eq!(governor.update(&close, at(start, 20_000)), None);
    }

    #[test]
    fn when_the_limiting_viewer_leaves_the_next_weakest_takes_over() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        let three = [
            viewer(1, Some(8 * MBPS), 0),
            viewer(2, Some(2_500_000), 0),
            viewer(3, Some(6 * MBPS), 0),
        ];
        assert_eq!(governor.update(&three, at(start, 1_000)), None);
        assert_eq!(governor.update(&three, at(start, 2_500)), None);
        let drop = governor.update(&three, at(start, 3_000)).expect("queda pelo 2");
        assert_eq!((drop.bps, drop.limiting), (2_500_000, 2));
        // O 2 sai. A sala ainda não subiu, então a primeira subida sai na hora, a 85% de 6.
        let without_two = [viewer(1, Some(8 * MBPS), 0), viewer(3, Some(6 * MBPS), 0)];
        let rise = governor
            .update(&without_two, at(start, 4_000))
            .expect("primeira subida");
        assert_eq!((rise.bps, rise.limiting), (rate::rise_target(6 * MBPS), 3));
        assert_eq!(governor.limiting(), Some(3));
        // A segunda subida espera 10 s, e 85% de 6 já é o que está aplicado.
        assert_eq!(governor.update(&without_two, at(start, 14_000)), None);
        assert_eq!(governor.update(&[viewer(1, None, 0)], at(start, 30_000)), None);
        assert_eq!(governor.limiting(), None);
    }

    #[test]
    fn the_first_viewer_after_an_empty_room_starts_again_at_start_bps() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        governor.update(&[viewer(1, Some(9 * MBPS), 0)], at(start, 100));
        assert_eq!(governor.applied_bps(), rate::rise_target(9 * MBPS));
        assert!(governor.restart(at(start, 1_000)).is_some());
        assert_eq!(governor.applied_bps(), rate::START_BPS);
        assert_eq!(governor.restart(at(start, 1_100)), None);
        // Sala nova: a primeira subida sai na hora de novo.
        let again = governor
            .update(&[viewer(2, Some(9 * MBPS), 0)], at(start, 1_200))
            .expect("subida da sala nova");
        assert_eq!(again.bps, rate::rise_target(9 * MBPS));
        assert_eq!(
            governor.update(&[viewer(2, Some(9 * MBPS), 0)], at(start, 5_000)),
            None
        );
    }

    #[test]
    fn oscillating_estimates_change_at_most_once_every_ten_seconds() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        let mut changes = 0u64;
        let mut last_change_at = start - rate::RISE_INTERVAL;
        // Três espectadores em torno de 5 Mbps ±30%, a cada 200 ms, por 60 s.
        for step in 0..300 {
            let now = at(start, step * 200);
            let phase = (step % 10) as f64 / 10.0;
            let wave = |offset: f64| {
                let t = (phase + offset) * std::f64::consts::TAU;
                (8.0 * MBPS as f64) * (1.0 + 0.30 * t.sin())
            };
            let viewers = [
                viewer(1, Some(wave(0.0).round() as i64), 0),
                viewer(2, Some(wave(0.33).round() as i64), 0),
                viewer(3, Some(wave(0.66).round() as i64), 0),
            ];
            if let Some(decision) = governor.update(&viewers, now) {
                if decision.reason == "subida" {
                    assert!(
                        now.saturating_duration_since(last_change_at) >= rate::RISE_INTERVAL,
                        "duas subidas em menos de 10 s: {:?}ms desde a anterior",
                        now.saturating_duration_since(last_change_at).as_millis(),
                    );
                }
                changes += 1;
                last_change_at = now;
            }
        }
        // No máximo uma troca a cada 10 s: 60 s → ≤ 6. A oscilação não deve disparar queda.
        assert!(changes <= 6, "trocas={changes}");
        assert_eq!(governor.changes(), changes);
    }

    #[test]
    fn a_real_fifty_percent_drop_reduces_within_two_seconds() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        let steady = [
            viewer(1, Some(8 * MBPS), 0),
            viewer(2, Some(8 * MBPS), 0),
            viewer(3, Some(8 * MBPS), 0),
        ];
        // Sobe na hora (sala nova) e estabiliza em 85% de 8 Mbps.
        governor.update(&steady, start);
        let applied = governor.applied_bps();
        assert_eq!(applied, rate::rise_target(8 * MBPS));
        let low = applied / 2;
        let dropped = [
            viewer(1, Some(low), 0),
            viewer(2, Some(low), 0),
            viewer(3, Some(low), 0),
        ];
        assert_eq!(governor.update(&dropped, at(start, 500)), None);
        assert_eq!(governor.update(&dropped, at(start, 1_500)), None);
        let drop = governor
            .update(&dropped, at(start, 2_500))
            .expect("queda em até 2 s");
        assert_eq!(drop.reason, "queda");
        assert_eq!(drop.bps, rate::clamp_target(low));
        assert!(at(start, 2_500).saturating_duration_since(at(start, 500)) <= Duration::from_secs(2));
    }

    #[test]
    fn a_step_under_fifteen_percent_does_not_reconfigure() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        // 4,5 Mbps: 85% fica abaixo de 15% de diferença contra os 4 iniciais.
        assert_eq!(
            governor.update(&[viewer(1, Some(4_500_000), 0)], at(start, 100)),
            None
        );
        assert_eq!(governor.applied_bps(), rate::START_BPS);
        let rise = governor
            .update(&[viewer(1, Some(10 * MBPS), 0)], at(start, 30_000))
            .expect("subida depois do aquecimento, acima de 15%");
        assert_eq!(rise.reason, "subida");
        assert!(rise.bps - rate::START_BPS > rate::START_BPS * 15 / 100);
    }

    #[test]
    fn mf_rises_every_three_seconds_and_keeps_the_fifteen_percent_floor() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        governor.set_rise_interval(rate::RISE_INTERVAL_MF);
        let first = governor
            .update(&[viewer(1, Some(8 * MBPS), 0)], at(start, 100))
            .expect("primeira subida na hora");
        assert_eq!(first.bps, rate::rise_target(8 * MBPS));
        // 12 Mbps passa de 15%. Antes de 3 s, não.
        assert_eq!(governor.update(&[viewer(1, Some(12 * MBPS), 0)], at(start, 2_900)), None);
        let second = governor
            .update(&[viewer(1, Some(12 * MBPS), 0)], at(start, 3_100))
            .expect("segunda subida aos 3 s");
        assert_eq!(second.reason, "subida");
        assert!(second.bps > first.bps);
        // A EMA anda, mas o passo fica abaixo de 15%.
        assert_eq!(governor.update(&[viewer(1, Some(12 * MBPS), 0)], at(start, 7_000)), None);
    }

    #[test]
    fn a_fixed_bitrate_never_adapts() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, Some(6 * MBPS));
        assert_eq!(governor.applied_bps(), 6 * MBPS);
        let viewers = [viewer(1, Some(2 * MBPS), 0), viewer(2, Some(9 * MBPS), 0)];
        assert_eq!(governor.update(&viewers, at(start, 2_000)), None);
        assert_eq!(governor.update(&viewers, at(start, 20_000)), None);
        assert_eq!(governor.applied_bps(), 6 * MBPS);
        assert_eq!(governor.restart(at(start, 21_000)), None);
        assert_eq!(governor.applied_bps(), 6 * MBPS);
    }

    #[test]
    fn three_plis_in_the_same_second_become_one_idr() {
        let start = Instant::now();
        let mut gate = IdrGate::default();
        gate.request(1, IdrReason::Connection);
        assert_eq!(gate.poll(start), Some(IdrReason::Connection));
        gate.on_keyframe_encoded(at(start, 30));
        gate.on_keyframe_delivered(&[1]);

        gate.request(1, IdrReason::Pli);
        gate.request(2, IdrReason::Pli);
        gate.request(1, IdrReason::Pli);
        gate.request(3, IdrReason::Fir);
        // Menos de 500 ms desde o último keyframe: espera.
        assert_eq!(gate.poll(at(start, 200)), None);
        assert_eq!(gate.poll(at(start, 500)), None);
        assert_eq!(gate.poll(at(start, 530)), Some(IdrReason::Pli));
        // Já pedido: não pede de novo enquanto o keyframe não vem (debounce de 500 ms).
        assert_eq!(gate.poll(at(start, 1_020)), None);
        gate.on_keyframe_encoded(at(start, 560));
        let served = gate.on_keyframe_delivered(&[1, 2, 3]);
        assert_eq!(served.reason, Some(IdrReason::Pli));
        assert_eq!(served.viewers, vec![(1, IdrReason::Pli), (2, IdrReason::Pli), (3, IdrReason::Fir)]);
        assert_eq!(gate.requests, 5);
        assert_eq!(gate.poll(at(start, 5_000)), None);
    }

    #[test]
    fn a_new_viewer_gets_its_first_idr_right_away() {
        let start = Instant::now();
        let mut gate = IdrGate::default();
        gate.request(1, IdrReason::Connection);
        assert!(gate.poll(start).is_some());
        gate.on_keyframe_encoded(at(start, 20));
        gate.on_keyframe_delivered(&[1]);
        // 100 ms depois, o 2 conecta: não espera o segundo.
        gate.request(2, IdrReason::Connection);
        gate.request(1, IdrReason::Pli);
        assert_eq!(gate.poll(at(start, 120)), Some(IdrReason::Connection));
        gate.on_keyframe_encoded(at(start, 150));
        let served = gate.on_keyframe_delivered(&[1, 2]);
        assert_eq!(served.viewers, vec![(1, IdrReason::Pli), (2, IdrReason::Connection)]);
        assert_eq!(served.reason, Some(IdrReason::Connection));
        // Um PLI do 2 logo depois já entra na regra de 500 ms.
        gate.request(2, IdrReason::Pli);
        assert_eq!(gate.poll(at(start, 300)), None);
        assert_eq!(gate.poll(at(start, 650)), Some(IdrReason::Pli));
    }

    #[test]
    fn a_keyframe_from_a_bitrate_change_serves_the_pending_requests() {
        let start = Instant::now();
        let mut gate = IdrGate::default();
        gate.request(1, IdrReason::Connection);
        gate.poll(start);
        gate.on_keyframe_encoded(at(start, 10));
        gate.on_keyframe_delivered(&[1]);
        gate.request(2, IdrReason::Pli);
        assert_eq!(gate.poll(at(start, 400)), None);
        // O NVENC soltou IDR na troca de bitrate: o PLI pendente está atendido.
        gate.on_keyframe_encoded(at(start, 500));
        let served = gate.on_keyframe_delivered(&[2]);
        assert_eq!(served.viewers, vec![(2, IdrReason::Pli)]);
        assert_eq!(keyframe_reason(served.reason, true), IdrReason::Pli);
        assert_eq!(gate.poll(at(start, 2_000)), None);
        // Sem pedido aberto, o keyframe conta pela troca de bitrate ou como espontâneo.
        gate.on_keyframe_encoded(at(start, 3_000));
        let served = gate.on_keyframe_delivered(&[]);
        assert_eq!(served, KeyframeServed { reason: None, viewers: vec![] });
        assert_eq!(keyframe_reason(served.reason, true), IdrReason::BitrateChange);
        assert_eq!(keyframe_reason(None, false), IdrReason::Spontaneous);
    }

    #[test]
    fn a_lost_request_is_retried_and_a_viewer_that_leaves_takes_its_requests() {
        let start = Instant::now();
        let mut gate = IdrGate::default();
        gate.request(1, IdrReason::Connection);
        assert!(gate.poll(start).is_some());
        // O keyframe não veio: depois de 1 s o pedido é refeito, junto com o PLI do 2.
        gate.request(2, IdrReason::Pli);
        assert_eq!(gate.poll(at(start, 500)), Some(IdrReason::Connection));
        assert_eq!(gate.poll(at(start, 750)), None);
        assert_eq!(gate.poll(at(start, 1_000)), Some(IdrReason::Connection));
        // O 2 sai antes do keyframe; o 1 também: nada fica pendente.
        gate.remove(2);
        gate.remove(1);
        assert_eq!(gate.poll(at(start, 5_000)), None);
        gate.on_keyframe_encoded(at(start, 5_100));
        let served = gate.on_keyframe_delivered(&[]);
        assert!(served.viewers.is_empty());
        gate.request(3, IdrReason::Connection);
        assert_eq!(gate.poll(at(start, 5_200)), Some(IdrReason::Connection));
        gate.clear();
        assert_eq!(gate.poll(at(start, 9_000)), None);
    }

    #[test]
    fn a_stuck_queue_asks_for_an_idr_without_waiting() {
        let start = Instant::now();
        let mut gate = IdrGate::default();
        gate.request(1, IdrReason::Connection);
        assert!(gate.poll(start).is_some());
        gate.on_keyframe_encoded(at(start, 20));
        gate.on_keyframe_delivered(&[1]);
        gate.request_immediate(2, IdrReason::Fila);
        assert_eq!(gate.poll(at(start, 40)), Some(IdrReason::Fila));
    }

    #[test]
    fn a_growing_queue_caps_the_target_at_ninety_percent_of_what_left() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        governor.pin_applied(9_500_000);
        let mut slow = viewer(1, Some(11_500_000), 0);
        slow.sent_bps = Some(7_500_000);
        slow.written_bps = Some(9_500_000);
        slow.queue_ms = Some(80);
        let fast = viewer(2, Some(11_500_000), 0);
        let capped = governor
            .update(&[slow, fast], at(start, 100))
            .expect("teto");
        assert_eq!(capped.reason, "envio");
        assert_eq!(capped.bps, rate::send_ceiling(7_500_000));
        assert_eq!(capped.limiting, 1);
        // A fila esvaziou, mas o teto segura a subida que a estimativa pediria.
        let mut caught_up = viewer(1, Some(11_500_000), 0);
        caught_up.sent_bps = Some(6_750_000);
        caught_up.written_bps = Some(6_700_000);
        caught_up.queue_ms = Some(0);
        assert_eq!(
            governor.update(&[caught_up, fast], at(start, 200)),
            None
        );
    }

    #[test]
    fn a_queue_above_100ms_blocks_the_rise_but_not_the_drop() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        let mut hot = viewer(1, Some(10 * MBPS), 0);
        hot.queue_ms = Some(101);
        assert_eq!(governor.update(&[hot], at(start, 100)), None);
        assert_eq!(governor.applied_bps(), rate::START_BPS);
        hot.queue_ms = Some(100);
        let rise = governor
            .update(&[hot], at(start, 200))
            .expect("100 ms ainda deixa subir");
        assert_eq!(rise.reason, "subida");

        let mut governor = RateGovernor::new(start, None);
        governor.pin_applied(8 * MBPS);
        let mut slow = viewer(1, Some(2 * MBPS), 0);
        slow.queue_ms = Some(250);
        assert_eq!(governor.update(&[slow], at(start, 100)), None);
        let drop = governor
            .update(&[slow], at(start, 2_200))
            .expect("fila alta não segura a queda");
        assert_eq!(drop.reason, "queda");
        assert_eq!(drop.bps, 2 * MBPS);
    }

    #[test]
    fn a_new_viewer_starts_at_the_lower_of_target_and_send_rate() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        governor
            .update(&[viewer(1, Some(10 * MBPS), 0)], at(start, 50))
            .expect("primeira subida");
        governor.pin_applied(10 * MBPS);
        let join = governor
            .join_sending(6_500_000, at(start, 100), 1)
            .expect("largada");
        assert_eq!((join.bps, join.reason, join.limiting), (6_500_000, "largada", 1));
        assert_eq!(
            governor.update(
                &[viewer(1, Some(12 * MBPS), 0), viewer(2, Some(12 * MBPS), 0)],
                at(start, 200),
            ),
            None,
            "a subida seguinte espera o intervalo"
        );
        assert_eq!(governor.applied_bps(), 6_500_000);

        assert!(governor.join_sending(9_000_000, at(start, 300), 2).is_none());
        assert_eq!(governor.applied_bps(), 6_500_000);

        let mut fixed = RateGovernor::new(start, Some(6 * MBPS));
        assert!(fixed.join_sending(3 * MBPS, start, 1).is_none());
        assert_eq!(fixed.applied_bps(), 6 * MBPS);
    }

    #[test]
    fn a_late_join_stays_out_of_the_minimum_for_three_seconds_unless_loss_is_high() {
        assert!(!in_rate_policy(true, Duration::from_millis(2_999), None));
        assert!(!in_rate_policy(true, Duration::from_millis(2_999), Some(0.02)));
        assert!(in_rate_policy(true, Duration::from_millis(2_999), Some(0.021)));
        assert!(in_rate_policy(true, JOIN_GRACE, None));
        assert!(in_rate_policy(false, Duration::ZERO, None));

        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        let settled = viewer(1, Some(9 * MBPS), 0);
        let mut fresh = viewer(2, Some(500_000), 0);
        fresh.in_policy = false;
        let rise = governor
            .update(&[settled, fresh], at(start, 100))
            .expect("o mínimo é quem já está na sala");
        assert_eq!((rise.limiting, rise.bps), (1, rate::rise_target(9 * MBPS)));

        fresh.in_policy = true;
        assert_eq!(governor.update(&[settled, fresh], at(start, 200)), None);
        let drop = governor
            .update(&[settled, fresh], at(start, 2_300))
            .expect("depois dos 3 s a estimativa baixa entra no mínimo");
        assert_eq!(drop.reason, "queda");
        assert_eq!(drop.limiting, 2);
        assert_eq!(drop.bps, rate::MIN_BPS);
    }

    #[test]
    fn a_late_join_queue_blocks_the_rise_before_they_enter_the_minimum() {
        let start = Instant::now();
        let mut governor = RateGovernor::new(start, None);
        let settled = viewer(1, Some(9 * MBPS), 0);
        let mut fresh = viewer(2, Some(9 * MBPS), 0);
        fresh.in_policy = false;
        fresh.queue_ms = Some(150);
        assert_eq!(governor.update(&[settled, fresh], at(start, 100)), None);
        assert_eq!(governor.applied_bps(), rate::START_BPS);
        fresh.queue_ms = Some(0);
        let rise = governor
            .update(&[settled, fresh], at(start, 200))
            .expect("sem fila, a subida segue quem já está na política");
        assert_eq!(rise.limiting, 1);
        assert_eq!(rise.reason, "subida");
    }
}
