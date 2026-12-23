//! Nitidez da tela que parou.
//!
//! Na rolagem o encoder vai ao QP máximo e, quando a tela para, não volta sozinho: repetir
//! o quadro (ou pedir IDR) sai no mesmo QP e o texto fica borrado até algo mudar. Aqui o
//! teto de QP desce em degraus, um quadro por vez, e volta ao normal logo depois. O
//! movimento seguinte nunca é codificado com o teto apertado por mais de um quadro.

use std::time::{Duration, Instant};

const STEPS_QP: [u32; 4] = [40, 35, 30, 26];
const STEP_GAP: Duration = Duration::from_millis(200);
/// Um degrau que ocupa a rede por mais que isto encerra a melhora: a fila de envio
/// segura o vídeo aos 300 ms.
const STEP_MAX_SEND: Duration = Duration::from_millis(150);

#[derive(Debug)]
pub struct StillSharpen {
    step: usize,
    limit: usize,
    /// Último quadro com movimento de verdade, ou último degrau.
    quiet_from: Instant,
}

impl StillSharpen {
    pub fn new(now: Instant) -> Self {
        Self { step: 0, limit: STEPS_QP.len(), quiet_from: now }
    }

    /// Teto de QP do próximo quadro, se a tela está calma e ainda há o que melhorar.
    pub fn due(&self, now: Instant) -> Option<u32> {
        (self.step < self.limit && now.saturating_duration_since(self.quiet_from) >= STEP_GAP)
            .then(|| STEPS_QP[self.step])
    }

    /// Conta o quadro que saiu. `sharpened`: foi codificado com o teto de `due`.
    pub fn observe(&mut self, now: Instant, bytes: u64, key: bool, sharpened: bool, bps: i64) {
        let bps = bps.max(1) as u64;
        if sharpened {
            self.step += 1;
            self.quiet_from = now;
            if Duration::from_millis(bytes * 8 * 1000 / bps) > STEP_MAX_SEND {
                self.limit = self.step;
            }
        } else if key {
            // O IDR recomeça a imagem no QP do encoder; o limite da rede continua valendo.
            self.step = 0;
            self.quiet_from = now;
        } else if bytes * 8 * 60 * 3 > bps {
            // Mais de um terço do orçamento de um quadro a 60 FPS: a tela está mudando.
            // Cursor e texto digitado ficam bem abaixo disto.
            *self = Self::new(now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BPS: i64 = 4_500_000;
    const GAP: Duration = Duration::from_millis(200);

    #[test]
    fn a_tela_parada_desce_os_degraus_e_para() {
        let mut now = Instant::now();
        let mut still = StillSharpen::new(now);
        assert_eq!(still.due(now), None, "acabou de se mexer");
        for qp in STEPS_QP {
            now += GAP;
            assert_eq!(still.due(now), Some(qp));
            still.observe(now, 60_000, false, true, BPS);
            assert_eq!(still.due(now), None, "um degrau por vez");
        }
        assert_eq!(still.due(now + GAP * 10), None, "nada mais a melhorar");
    }

    #[test]
    fn o_cursor_nao_impede_e_a_rolagem_recomeca() {
        let start = Instant::now();
        let mut still = StillSharpen::new(start);
        still.observe(start + GAP / 2, 900, false, false, BPS);
        assert_eq!(still.due(start + GAP), Some(STEPS_QP[0]));
        still.observe(start + GAP, 60_000, false, true, BPS);
        let moved = start + GAP * 2;
        still.observe(moved, 12_000, false, false, BPS);
        assert_eq!(still.due(moved), None);
        assert_eq!(still.due(moved + GAP), Some(STEPS_QP[0]));
    }

    #[test]
    fn a_rede_lenta_encerra_a_melhora_mesmo_depois_de_um_idr() {
        let mut now = Instant::now();
        let mut still = StillSharpen::new(now);
        now += GAP;
        still.observe(now, 90_000, false, true, 2_000_000);
        assert_eq!(still.due(now + GAP), None);
        still.observe(now, 100_000, true, false, 2_000_000);
        now += GAP;
        assert_eq!(still.due(now), Some(STEPS_QP[0]), "refaz só o degrau que coube");
        still.observe(now, 20_000, false, true, 2_000_000);
        assert_eq!(still.due(now + GAP), None);
    }
}
