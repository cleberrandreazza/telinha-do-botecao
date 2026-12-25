//! Bitrate do encoder a partir da estimativa de banda do str0m.
//!
//! O NVENC pelo FFmpeg solta um IDR e zera o controle de taxa a cada troca de
//! bitrate (`reconfig_encoder` em `libavcodec/nvenc.c`), então a troca é rara de
//! propósito. Com vários espectadores a estimativa oscila e o limitante alterna: a
//! política suaviza cada estimativa (EMA de ~3 s), sobe no máximo a cada 10 s
//! (3 s com o Media Foundation, cuja troca não solta IDR) até 90% do mínimo
//! suavizado, e só cai se o mínimo cru ficar abaixo de 70% por 2 s, ou com perda
//! > 2%, ou com RTT 50 ms acima do piso desde a última troca.

use std::time::Duration;

/// Bitrate da abertura do encoder e de cada espectador novo. Também é a
/// estimativa inicial do str0m.
pub const START_BPS: i64 = 4_500_000;
pub const MIN_BPS: i64 = 2_000_000;
/// Teto para cena rápida em 1080p60. Cena parada gasta menos sozinha (QP mínimo do encoder).
pub const MAX_BPS: i64 = 24_000_000;

/// Folga somada ao bitrate do Opus para os cabeçalhos RTP e SRTP. É uma aproximação, não
/// uma medida: 50 pacotes por segundo.
pub const AUDIO_OVERHEAD_BPS: i64 = 2_000;

/// Constante de tempo da EMA por espectador (~3 s).
pub const EMA_TAU: Duration = Duration::from_secs(3);
/// Intervalo mínimo entre subidas com o FFmpeg, que solta um IDR em cada troca.
pub const RISE_INTERVAL: Duration = Duration::from_secs(10);
/// Intervalo mínimo entre subidas com o Media Foundation e com o NVENC direto.
/// A troca não solta IDR.
pub const RISE_INTERVAL_MF: Duration = Duration::from_secs(3);
/// A subida vai no máximo a esta fração do mínimo suavizado.
pub const RISE_FRACTION: f64 = 0.90;
/// Queda por razão: mínimo cru abaixo desta fração do bitrate aplicado.
pub const DROP_RATIO: f64 = 0.70;
/// Quanto tempo o mínimo cru precisa ficar abaixo de `DROP_RATIO` para cair.
pub const DROP_HOLD: Duration = Duration::from_secs(2);
/// Perda de egresso (fração) que dispara queda na hora.
pub const LOSS_LIMIT: f32 = 0.02;
/// Quanto o RTT pode subir acima do piso (desde a última troca) antes de cair.
pub const RTT_RISE: Duration = Duration::from_millis(50);
/// Abaixo disto o encoder não reconfigura. No FFmpeg cada troca ainda custa um IDR.
pub const MIN_CHANGE_RATIO: f64 = 0.15;
/// Nos primeiros 20 s de uma sala, a primeira subida não espera o intervalo.
pub const WARMUP: Duration = Duration::from_secs(20);
/// O alvo não passa desta fração da menor taxa que realmente saiu pelo socket.
pub const SEND_CAP_FRACTION: f64 = 0.90;
/// Janela da taxa enviada e o tempo que o teto continua valendo depois que a fila esvazia.
pub const SEND_WINDOW: Duration = Duration::from_secs(2);
/// Fila a partir da qual a taxa enviada limita o alvo.
pub const QUEUE_CAP_MS: u64 = 50;
/// Fila a partir da qual nenhuma subida sai. Qualquer espectador acima disto segura o alvo.
pub const QUEUE_RISE_BLOCK_MS: u64 = 100;
/// Fila a partir da qual o vídeo daquele espectador é descartado e o próximo IDR é pedido.
pub const QUEUE_HARD_MS: u64 = 300;

/// Banda que o áudio tira da estimativa do str0m, que mede a conexão toda: o bitrate do
/// Opus mais a folga dos cabeçalhos. O vídeo recebe o resto.
pub fn audio_reserve(audio_bps: i64) -> i64 {
    audio_bps.max(0) + AUDIO_OVERHEAD_BPS
}

/// Estimativa que sobra para o vídeo depois de descontar o áudio. Nunca negativa.
pub fn video_estimate(estimate_bps: i64, audio_reserve_bps: i64) -> i64 {
    estimate_bps.saturating_sub(audio_reserve_bps.max(0)).max(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    Rise(i64),
    Drop(i64),
    Loss(i64),
    Rtt(i64),
}

impl Change {
    pub fn bps(self) -> i64 {
        match self {
            Self::Rise(bps) | Self::Drop(bps) | Self::Loss(bps) | Self::Rtt(bps) => bps,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Rise(_) => "subida",
            Self::Drop(_) => "queda",
            Self::Loss(_) => "perda",
            Self::Rtt(_) => "rtt",
        }
    }
}

/// A estimativa presa entre 2 e 24 Mbps.
pub fn clamp_target(estimate_bps: i64) -> i64 {
    estimate_bps.clamp(MIN_BPS, MAX_BPS)
}

/// 90% da taxa que saiu pelo socket, presa em 2–24 Mbps.
pub fn send_ceiling(sent_bps: i64) -> i64 {
    if sent_bps <= 0 {
        return MIN_BPS;
    }
    let ceiling = ((sent_bps as f64) * SEND_CAP_FRACTION).round() as i64;
    clamp_target(ceiling)
}

/// O encoder está entregando mais bytes do que saem pelo socket.
///
/// O socket leva cabeçalho RTP/SRTP (e padding) em cima do payload. Quando o laço
/// acompanha, `sent` fica acima de `written`. `written > sent` é fila de verdade.
pub fn producing_faster(written_bps: i64, sent_bps: i64) -> bool {
    sent_bps > 0 && written_bps > sent_bps
}

/// Atraso da fila: bytes ainda não enviados ÷ taxa que está saindo, em ms.
pub fn queue_delay_ms(backlog_bytes: u64, sent_bps: i64) -> Option<u64> {
    if sent_bps <= 0 {
        return None;
    }
    Some((backlog_bytes as u128 * 8 * 1000 / sent_bps as u128) as u64)
}

/// Fila crescendo além de 300 ms: o espectador está acumulando vídeo, não só um quadro grande.
pub fn queue_is_stuck(queue_ms: u64, written_bps: i64, sent_bps: i64) -> bool {
    queue_ms > QUEUE_HARD_MS && producing_faster(written_bps, sent_bps)
}

/// Um passo da EMA com constante de tempo `EMA_TAU`. O primeiro valor é a própria amostra.
pub fn ema_step(previous: Option<f64>, sample: f64, dt: Duration) -> f64 {
    let Some(previous) = previous else {
        return sample;
    };
    let secs = dt.as_secs_f64();
    if secs <= 0.0 {
        return previous;
    }
    let alpha = 1.0 - (-secs / EMA_TAU.as_secs_f64()).exp();
    alpha * sample + (1.0 - alpha) * previous
}

/// Alvo de uma subida: 90% do mínimo suavizado, preso em 2–24 Mbps.
pub fn rise_target(smoothed_min_bps: i64) -> i64 {
    clamp_target(((smoothed_min_bps as f64) * RISE_FRACTION).round() as i64)
}

/// O mínimo cru está baixo o bastante para contar no temporizador de queda.
pub fn raw_below_drop(raw_min_bps: i64, applied_bps: i64) -> bool {
    applied_bps > 0 && (raw_min_bps as f64) < (applied_bps as f64) * DROP_RATIO
}

/// Entrada pura da decisão (sem estado de EMA).
#[derive(Debug, Clone, Copy)]
pub struct Decision {
    pub applied_bps: i64,
    pub since_change: Duration,
    /// Tempo contínuo com o mínimo cru abaixo de 70% do aplicado. `None` se não está.
    pub below_for: Option<Duration>,
    pub raw_min_bps: i64,
    pub smoothed_min_bps: i64,
    /// Algum espectador com perda acima de `LOSS_LIMIT`.
    pub loss_high: bool,
    /// Algum espectador com RTT > piso + 50 ms.
    pub rtt_high: bool,
    /// Primeira subida da sala, ainda nos 20 s iniciais: não espera o intervalo.
    pub early_rise: bool,
    /// Espera entre subidas. 10 s no FFmpeg, 3 s no Media Foundation.
    pub rise_interval: Duration,
}

/// Diferença relativa contra o bitrate em uso. `None` se não vale reconfigurar.
pub fn meaningful_change(applied_bps: i64, target_bps: i64) -> bool {
    if applied_bps <= 0 || target_bps == applied_bps {
        return false;
    }
    let diff = (target_bps as f64 - applied_bps as f64).abs() / applied_bps as f64;
    diff >= MIN_CHANGE_RATIO
}

/// `None` mantém o bitrate. Queda por perda/RTT/razão vence a subida.
pub fn decide(input: Decision) -> Option<Change> {
    let applied = input.applied_bps;
    if applied <= 0 {
        return Some(Change::Rise(clamp_target(input.smoothed_min_bps)));
    }
    let drop_to = clamp_target(input.raw_min_bps);
    let drop = |kind: fn(i64) -> Change| {
        (drop_to < applied && meaningful_change(applied, drop_to)).then_some(kind(drop_to))
    };
    if input.loss_high {
        if let Some(change) = drop(Change::Loss) {
            return Some(change);
        }
    }
    if input.rtt_high {
        if let Some(change) = drop(Change::Rtt) {
            return Some(change);
        }
    }
    if input.below_for.is_some_and(|held| held >= DROP_HOLD) {
        if let Some(change) = drop(Change::Drop) {
            return Some(change);
        }
    }
    if !input.early_rise && input.since_change < input.rise_interval {
        return None;
    }
    let target = rise_target(input.smoothed_min_bps);
    (target > applied && meaningful_change(applied, target)).then_some(Change::Rise(target))
}

/// Mbps inteiro de `--bitrate-fixo`, no mesmo intervalo do alvo adaptativo.
pub fn parse_fixed_mbps(value: &str) -> Result<i64, String> {
    let mbps: u32 = value
        .parse()
        .map_err(|_| format!("--bitrate-fixo precisa de um inteiro, recebeu {value}"))?;
    let min = (MIN_BPS / 1_000_000) as u32;
    let max = (MAX_BPS / 1_000_000) as u32;
    if !(min..=max).contains(&mbps) {
        return Err(format!(
            "--bitrate-fixo precisa de um inteiro de {min} a {max} Mbps, recebeu {value}"
        ));
    }
    Ok(i64::from(mbps) * 1_000_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MBPS: i64 = 1_000_000;

    fn secs(value: f64) -> Duration {
        Duration::from_secs_f64(value)
    }

    #[test]
    fn ema_starts_at_the_sample_and_moves_with_tau() {
        assert_eq!(ema_step(None, 5.0, secs(1.0)), 5.0);
        // Depois de 3 s com amostra 1, falta 1/e do caminho 5→1.
        let mid = ema_step(Some(5.0), 1.0, secs(3.0));
        assert!((mid - (1.0 + 4.0 / std::f64::consts::E)).abs() < 1e-9);
        assert_eq!(ema_step(Some(5.0), 1.0, secs(0.0)), 5.0);
    }

    #[test]
    fn rise_waits_ten_seconds_and_caps_at_ninety_percent() {
        let base = Decision {
            applied_bps: 6 * MBPS,
            since_change: secs(9.9),
            below_for: None,
            raw_min_bps: 8 * MBPS,
            smoothed_min_bps: 8 * MBPS,
            loss_high: false,
            rtt_high: false,
            early_rise: false,
            rise_interval: RISE_INTERVAL,
        };
        assert_eq!(decide(base), None);
        assert_eq!(
            decide(Decision {
                since_change: secs(10.0),
                ..base
            }),
            Some(Change::Rise(rise_target(8 * MBPS)))
        );
        assert_eq!(rise_target(8 * MBPS), 7_200_000);
        // Já no teto da fração: não sobe.
        assert_eq!(
            decide(Decision {
                applied_bps: 7_200_000,
                since_change: secs(60.0),
                ..base
            }),
            None
        );
    }

    #[test]
    fn drop_needs_two_seconds_below_seventy_percent() {
        let base = Decision {
            applied_bps: 4 * MBPS,
            since_change: secs(60.0),
            below_for: Some(secs(1.9)),
            raw_min_bps: 2 * MBPS,
            smoothed_min_bps: 3 * MBPS,
            loss_high: false,
            rtt_high: false,
            early_rise: false,
            rise_interval: RISE_INTERVAL,
        };
        assert!(raw_below_drop(2 * MBPS, 4 * MBPS));
        assert!(!raw_below_drop(2_800_000, 4 * MBPS));
        assert_eq!(decide(base), None);
        assert_eq!(
            decide(Decision {
                below_for: Some(secs(2.0)),
                ..base
            }),
            Some(Change::Drop(2 * MBPS))
        );
    }

    #[test]
    fn loss_and_rtt_drop_right_away() {
        let base = Decision {
            applied_bps: 5 * MBPS,
            since_change: secs(0.0),
            below_for: None,
            raw_min_bps: 3 * MBPS,
            smoothed_min_bps: 4 * MBPS,
            loss_high: false,
            rtt_high: false,
            early_rise: false,
            rise_interval: RISE_INTERVAL,
        };
        assert_eq!(
            decide(Decision {
                loss_high: true,
                ..base
            }),
            Some(Change::Loss(3 * MBPS))
        );
        assert_eq!(
            decide(Decision {
                rtt_high: true,
                ..base
            }),
            Some(Change::Rtt(3 * MBPS))
        );
    }

    #[test]
    fn estimate_is_clamped_between_two_and_twenty_four() {
        assert_eq!(clamp_target(50 * MBPS), MAX_BPS);
        assert_eq!(clamp_target(500_000), MIN_BPS);
        assert_eq!(
            decide(Decision {
                applied_bps: 8 * MBPS,
                since_change: secs(10.0),
                below_for: None,
                raw_min_bps: 50 * MBPS,
                smoothed_min_bps: 50 * MBPS,
                loss_high: false,
                rtt_high: false,
                early_rise: false,
                rise_interval: RISE_INTERVAL,
            }),
            Some(Change::Rise(MAX_BPS))
        );
        assert_eq!(
            decide(Decision {
                applied_bps: 3 * MBPS,
                since_change: secs(0.0),
                below_for: Some(secs(2.0)),
                raw_min_bps: 0,
                smoothed_min_bps: 0,
                loss_high: false,
                rtt_high: false,
                early_rise: false,
                rise_interval: RISE_INTERVAL,
            }),
            Some(Change::Drop(MIN_BPS))
        );
    }

    #[test]
    fn audio_is_discounted_from_the_estimate_before_the_video_target() {
        let reserve = audio_reserve(192_000);
        assert_eq!(reserve, 194_000);
        assert_eq!(audio_reserve(128_000), 130_000);
        assert_eq!(video_estimate(5_000_000, reserve), 4_806_000);
        assert_eq!(video_estimate(5_000_000, 0), 5_000_000);
        assert_eq!(video_estimate(100_000, reserve), 0);
        assert_eq!(video_estimate(5_000_000, -1), 5_000_000);
        assert_eq!(
            clamp_target(video_estimate(START_BPS + reserve, reserve)),
            START_BPS
        );
    }

    #[test]
    fn a_change_under_fifteen_percent_does_not_reconfigure() {
        // 85% de 4,6 Mbps é 3,91: queda de 2% contra 4. Não reconfigura.
        assert_eq!(
            decide(Decision {
                applied_bps: 4 * MBPS,
                since_change: secs(60.0),
                below_for: Some(secs(5.0)),
                raw_min_bps: 3_910_000,
                smoothed_min_bps: 4_600_000,
                loss_high: false,
                rtt_high: false,
                early_rise: false,
                rise_interval: RISE_INTERVAL,
            }),
            None
        );
        assert!(!meaningful_change(4 * MBPS, 4_500_000));
        assert!(meaningful_change(6 * MBPS, 7_200_000));
    }

    #[test]
    fn the_first_rise_of_a_room_does_not_wait_ten_seconds() {
        let base = Decision {
            applied_bps: 6 * MBPS,
            since_change: secs(0.0),
            below_for: None,
            raw_min_bps: 8 * MBPS,
            smoothed_min_bps: 8 * MBPS,
            loss_high: false,
            rtt_high: false,
            early_rise: true,
            rise_interval: RISE_INTERVAL,
        };
        assert_eq!(decide(base), Some(Change::Rise(rise_target(8 * MBPS))));
        // A segunda subida, ainda cedo, espera o intervalo.
        assert_eq!(
            decide(Decision {
                applied_bps: rise_target(8 * MBPS),
                smoothed_min_bps: 10 * MBPS,
                raw_min_bps: 10 * MBPS,
                early_rise: false,
                rise_interval: RISE_INTERVAL,
                ..base
            }),
            None
        );
    }

    #[test]
    fn mf_rise_waits_three_seconds_and_keeps_the_fifteen_percent_floor() {
        let base = Decision {
            applied_bps: 4 * MBPS,
            since_change: secs(2.9),
            below_for: None,
            raw_min_bps: 8 * MBPS,
            smoothed_min_bps: 8 * MBPS,
            loss_high: false,
            rtt_high: false,
            early_rise: false,
            rise_interval: RISE_INTERVAL_MF,
        };
        assert_eq!(decide(base), None);
        assert_eq!(
            decide(Decision {
                since_change: secs(3.0),
                ..base
            }),
            Some(Change::Rise(rise_target(8 * MBPS)))
        );
        // 90% de 5,1 Mbps fica acima dos 4 em uso e abaixo do piso de 15%.
        let small = rise_target(5_100_000);
        assert!(small > 4 * MBPS);
        assert!(!meaningful_change(4 * MBPS, small));
        assert_eq!(
            decide(Decision {
                since_change: secs(3.0),
                raw_min_bps: 5_100_000,
                smoothed_min_bps: 5_100_000,
                ..base
            }),
            None
        );
    }

    #[test]
    fn send_ceiling_is_ninety_percent_and_a_stuck_queue_needs_a_real_deficit() {
        assert_eq!(send_ceiling(7_500_000), 6_750_000);
        assert_eq!(send_ceiling(30 * MBPS), MAX_BPS);
        assert_eq!(send_ceiling(1_000_000), MIN_BPS);
        assert_eq!(queue_delay_ms(168_750, 7_500_000), Some(180));
        assert!(queue_is_stuck(301, 9_500_000, 7_500_000));
        assert!(!queue_is_stuck(301, 7_000_000, 7_500_000));
        assert!(!queue_is_stuck(200, 9_500_000, 7_500_000));
        assert!(!producing_faster(12 * MBPS, 13 * MBPS));
    }

    #[test]
    fn fixed_mbps_stays_inside_the_adaptive_range() {
        assert_eq!(parse_fixed_mbps("5"), Ok(5_000_000));
        assert_eq!(START_BPS, 4_500_000);
        assert_eq!(parse_fixed_mbps("2"), Ok(MIN_BPS));
        assert_eq!(parse_fixed_mbps("24"), Ok(MAX_BPS));
        assert!(parse_fixed_mbps("1").is_err());
        assert!(parse_fixed_mbps("25").is_err());
        assert!(parse_fixed_mbps("x").is_err());
    }
}
