//! Ritmo da captura: decide quais quadros do WGC entram, para chegar ao `target_fps`.
//!
//! O WGC entrega um quadro por v-sync (16,7 ms a 60 Hz). Medir o intervalo desde o
//! último quadro aceito (`agora - último >= período`) arredonda para cima, para um
//! múltiplo do v-sync: a 40 FPS (25 ms) só passa um quadro a cada 33,3 ms, ou seja,
//! 30 FPS reais. O controlador vê 30 de 40 (75% < 80%), nunca promove e a live fica
//! "travada em 30". Aqui o prazo avança por período fixo (`prazo += período`), então a
//! média sai exata (40 = cadência 2-1-2 v-syncs) e o 48 também.

use std::time::{Duration, Instant};

/// Folga para o jitter do v-sync: aceitar um quadro até 5,5 ms antes do prazo não
/// muda a média, porque o próximo prazo parte do prazo anterior, não do instante aceito.
const EARLY_TOLERANCE: Duration = Duration::from_micros(5_500);

#[derive(Debug, Default)]
pub struct FramePacer {
    next_due: Option<Instant>,
}

impl FramePacer {
    /// `true` se o quadro que chegou agora deve seguir para o encode.
    pub fn admit(&mut self, now: Instant, fps: u32) -> bool {
        // 60 também passa pelo prazo: em monitor de 75/120/144 Hz o WGC entrega um quadro por
        // v-sync e, sem teto, o encode saía a 75-130 FPS (bitrate acima do alvo, PLI em rajada).
        // A 60 Hz o prazo fixo com a folga do jitter deixa passar todos os quadros.
        let period = Duration::from_micros(1_000_000 / u64::from(fps.max(1)));
        let Some(due) = self.next_due else {
            self.next_due = Some(now + period);
            return true;
        };
        if now + EARLY_TOLERANCE < due {
            return false;
        }
        // Atrasou mais de um período (tela parada, troca de fonte): recomeça daqui,
        // sem rajada para compensar.
        let next = due + period;
        self.next_due = Some(if next + period < now + EARLY_TOLERANCE { now + period } else { next });
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Quadros do WGC a cada v-sync, por `secs` segundos; devolve quantos passaram.
    fn accepted(refresh_hz: u32, fps: u32, secs: u32) -> u32 {
        let start = Instant::now();
        let vsync = Duration::from_nanos(1_000_000_000 / u64::from(refresh_hz));
        let mut pacer = FramePacer::default();
        let mut count = 0;
        for i in 0..(refresh_hz * secs) {
            if pacer.admit(start + vsync * i, fps) {
                count += 1;
            }
        }
        count
    }

    #[test]
    fn sixty_passes_everything() {
        assert_eq!(accepted(60, 60, 10), 600);
    }

    #[test]
    fn sixty_is_a_ceiling_on_faster_displays() {
        for hz in [75u32, 120, 144, 165] {
            let got = f64::from(accepted(hz, 60, 10)) / 10.0;
            assert!((got - 60.0).abs() <= 1.0, "{hz} Hz -> {got} FPS");
        }
    }

    #[test]
    fn sixty_hz_with_vsync_jitter_keeps_every_frame() {
        let start = Instant::now();
        let mut pacer = FramePacer::default();
        let mut count = 0;
        for i in 0..600u32 {
            // ±2 ms em volta do v-sync de 16,67 ms.
            let jitter = if i % 2 == 0 { 2_000i64 } else { -2_000 };
            let at = start + Duration::from_micros((u64::from(i) * 16_667).saturating_add_signed(jitter + 2_000));
            if pacer.admit(at, 60) {
                count += 1;
            }
        }
        assert_eq!(count, 600);
    }

    #[test]
    fn intermediate_steps_reach_their_target_on_a_60hz_display() {
        // Antes: 40 -> 30 reais e 48 -> 60 reais.
        for fps in [30u32, 40, 48] {
            let got = f64::from(accepted(60, fps, 10)) / 10.0;
            assert!((got - f64::from(fps)).abs() <= 1.0, "{fps} FPS -> {got}");
        }
    }

    #[test]
    fn intermediate_steps_reach_their_target_on_144hz() {
        for fps in [30u32, 40, 48] {
            let got = f64::from(accepted(144, fps, 10)) / 10.0;
            assert!((got - f64::from(fps)).abs() <= 1.0, "{fps} FPS -> {got}");
        }
    }

    #[test]
    fn restarts_after_a_long_gap_without_a_burst() {
        let start = Instant::now();
        let mut pacer = FramePacer::default();
        assert!(pacer.admit(start, 30));
        let later = start + Duration::from_secs(5);
        assert!(pacer.admit(later, 30));
        assert!(!pacer.admit(later + Duration::from_millis(10), 30));
        assert!(pacer.admit(later + Duration::from_millis(34), 30));
    }
}
