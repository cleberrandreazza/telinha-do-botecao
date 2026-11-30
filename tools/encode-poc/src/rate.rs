//! Bitrate do encoder a partir da estimativa de banda do str0m.
//!
//! O NVENC pelo FFmpeg solta um IDR e zera o controle de taxa a cada troca de
//! bitrate (`reconfig_encoder` em `libavcodec/nvenc.c`), então a troca é rara de
//! propósito. A regra é assimétrica: uma queda forte reduz logo, porque a rede já
//! não aguenta; o resto espera diferença grande e tempo desde a última troca.

use std::time::Duration;

/// Bitrate da abertura do encoder e de cada espectador novo. Também é a
/// estimativa inicial do str0m.
pub const START_BPS: i64 = 4_000_000;
pub const MIN_BPS: i64 = 2_000_000;
pub const MAX_BPS: i64 = 10_000_000;

/// Alvo abaixo desta fração do bitrate aplicado reduz sem esperar os 3 s.
pub const DROP_RATIO: f64 = 0.75;
/// Intervalo mínimo entre trocas pela queda forte.
pub const DROP_INTERVAL: Duration = Duration::from_secs(1);
/// Fora da queda forte, a diferença relativa precisa passar disto.
pub const CHANGE_RATIO: f64 = 0.20;
/// Fora da queda forte, o intervalo mínimo desde a última troca.
pub const CHANGE_INTERVAL: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    /// O alvo ficou abaixo de 75% do aplicado.
    Drop(i64),
    /// Subida, ou queda menor, depois de 3 s e acima de 20%.
    Step(i64),
}

impl Change {
    pub fn bps(self) -> i64 {
        match self {
            Self::Drop(bps) | Self::Step(bps) => bps,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Drop(_) => "queda",
            Self::Step(_) => "histerese",
        }
    }
}

/// A estimativa presa entre 2 e 10 Mbps.
pub fn clamp_target(estimate_bps: i64) -> i64 {
    estimate_bps.clamp(MIN_BPS, MAX_BPS)
}

/// `None` mantém o bitrate. `since_change` conta desde a última troca de
/// qualquer tipo (ou desde a abertura do encoder ou a conexão do espectador).
pub fn decide(applied_bps: i64, estimate_bps: i64, since_change: Duration) -> Option<Change> {
    let target = clamp_target(estimate_bps);
    if applied_bps <= 0 {
        return Some(Change::Step(target));
    }
    if target == applied_bps {
        return None;
    }
    let applied = applied_bps as f64;
    let target_f = target as f64;
    if target_f < applied * DROP_RATIO {
        return (since_change >= DROP_INTERVAL).then_some(Change::Drop(target));
    }
    let diff = (target_f - applied).abs() / applied;
    (since_change >= CHANGE_INTERVAL && diff > CHANGE_RATIO).then_some(Change::Step(target))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MBPS: i64 = 1_000_000;

    fn secs(value: f64) -> Duration {
        Duration::from_secs_f64(value)
    }

    #[test]
    fn strong_drop_applies_after_one_second_without_waiting_three() {
        // 5,9 de 8 Mbps é 73,75%: abaixo de 75%.
        assert_eq!(decide(8 * MBPS, 5_900_000, secs(0.5)), None);
        assert_eq!(decide(8 * MBPS, 5_900_000, secs(0.99)), None);
        assert_eq!(
            decide(8 * MBPS, 5_900_000, secs(1.0)),
            Some(Change::Drop(5_900_000))
        );
        assert_eq!(
            decide(8 * MBPS, 5_900_000, secs(1.5)),
            Some(Change::Drop(5_900_000))
        );
    }

    #[test]
    fn exactly_seventy_five_percent_is_not_a_strong_drop() {
        // 6 de 8 Mbps: 25% de diferença, mas cai na regra dos 3 s.
        assert_eq!(decide(8 * MBPS, 6 * MBPS, secs(1.0)), None);
        assert_eq!(decide(8 * MBPS, 6 * MBPS, secs(2.9)), None);
        assert_eq!(
            decide(8 * MBPS, 6 * MBPS, secs(3.0)),
            Some(Change::Step(6 * MBPS))
        );
    }

    #[test]
    fn moderate_drop_waits_three_seconds_and_needs_more_than_twenty_percent() {
        // 7,6 de 10 Mbps: 76% do aplicado e 24% de diferença.
        assert_eq!(decide(10 * MBPS, 7_600_000, secs(2.0)), None);
        assert_eq!(
            decide(10 * MBPS, 7_600_000, secs(3.0)),
            Some(Change::Step(7_600_000))
        );
        // 4,2 de 5 Mbps: 16%, nunca troca.
        assert_eq!(decide(5 * MBPS, 4_200_000, secs(30.0)), None);
    }

    #[test]
    fn rise_needs_more_than_twenty_percent() {
        assert_eq!(decide(4 * MBPS, 4_800_000, secs(10.0)), None);
        assert_eq!(
            decide(4 * MBPS, 4_810_000, secs(10.0)),
            Some(Change::Step(4_810_000))
        );
    }

    #[test]
    fn rise_waits_three_seconds_since_the_last_change() {
        assert_eq!(decide(4 * MBPS, 8 * MBPS, secs(0.0)), None);
        assert_eq!(decide(4 * MBPS, 8 * MBPS, secs(2.9)), None);
        assert_eq!(
            decide(4 * MBPS, 8 * MBPS, secs(3.0)),
            Some(Change::Step(8 * MBPS))
        );
    }

    #[test]
    fn estimate_is_clamped_between_two_and_ten() {
        // Já no teto: estimativa maior não troca.
        assert_eq!(decide(10 * MBPS, 50 * MBPS, secs(10.0)), None);
        // 8 Mbps com estimativa de 50 sobe só até 10.
        assert_eq!(
            decide(8 * MBPS, 50 * MBPS, secs(3.0)),
            Some(Change::Step(10 * MBPS))
        );
        // Já no piso: estimativa menor não troca.
        assert_eq!(decide(2 * MBPS, 500_000, secs(10.0)), None);
        // 3 Mbps com estimativa zero cai até 2 (66%, queda forte).
        assert_eq!(decide(3 * MBPS, 0, secs(1.0)), Some(Change::Drop(2 * MBPS)));
        // 2,5 Mbps com estimativa zero: alvo 2 é 80% e 20% exatos, não troca.
        assert_eq!(decide(2_500_000, 0, secs(10.0)), None);
        assert_eq!(clamp_target(-5), MIN_BPS);
    }

    #[test]
    fn same_target_never_changes() {
        assert_eq!(decide(START_BPS, START_BPS, secs(100.0)), None);
    }
}
