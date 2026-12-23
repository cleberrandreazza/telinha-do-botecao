//! Quantos envios o host abre ao mesmo tempo quando a árvore de relay está ligada.
//!
//! São 3 slots: 2 troncos, que alimentam a árvore, e 1 trampolim, que dá vídeo a quem chega
//! enquanto o relay dela negocia. Quem não cabe espera na fila. Se a espera passa de
//! `EMERGENCY_AFTER`, o host abre envios extras até `EMERGENCY_LIMIT` e volta a 3 quando a
//! árvore absorve essas pessoas. Sem árvore, vale o limite antigo e não há fila.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

pub const HOST_SLOTS: usize = 3;
pub const EMERGENCY_LIMIT: usize = 6;
pub const EMERGENCY_AFTER: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Waiting {
    pub peer: String,
    pub transmission_id: Option<String>,
    pub link_id: Option<String>,
    since: Instant,
    trunk: bool,
}

#[derive(Debug, Default)]
pub struct HostSlots {
    queue: VecDeque<Waiting>,
}

impl HostSlots {
    /// Quem perdeu o relay está sem imagem: não espera o prazo da emergência.
    pub fn hurry(&mut self, peer: &str, now: Instant) {
        if let Some(item) = self.queue.iter_mut().find(|item| item.peer == peer) {
            item.since = item.since.min(now.checked_sub(EMERGENCY_AFTER).unwrap_or(now));
        }
    }

    /// Pede um envio direto. Repetir o pedido não perde o lugar nem duplica a vaga.
    pub fn request(
        &mut self,
        peer: &str,
        trunk: bool,
        now: Instant,
        transmission_id: Option<String>,
        link_id: Option<String>,
    ) {
        let since = self.queue.iter().find(|item| item.peer == peer).map_or(now, |item| item.since);
        self.remove(peer);
        // Tronco passa na frente: é ele que abre vaga na árvore para os demais.
        let at = if trunk { self.queue.iter().position(|item| !item.trunk) } else { None };
        let at = at.unwrap_or_else(|| {
            self.queue
                .iter()
                .position(|item| item.trunk == trunk && item.since > since)
                .unwrap_or(self.queue.len())
        });
        self.queue.insert(at, Waiting { peer: peer.to_string(), transmission_id, link_id, since, trunk });
    }

    pub fn remove(&mut self, peer: &str) {
        self.queue.retain(|item| item.peer != peer);
    }

    pub fn waiting(&self) -> usize {
        self.queue.len()
    }

    /// Próximo a abrir, dado quantos envios estão abertos agora e para quantas pessoas. A segunda
    /// conexão de quem troca de rota dura pouco e não pode deixar outra pessoa sem imagem.
    pub fn next(&mut self, active: usize, people: usize, now: Instant) -> Option<Waiting> {
        if active < HOST_SLOTS {
            return self.queue.pop_front();
        }
        if people >= EMERGENCY_LIMIT {
            return None;
        }
        let late = self
            .queue
            .iter()
            .position(|item| now.saturating_duration_since(item.since) >= EMERGENCY_AFTER)?;
        self.queue.remove(late)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(slots: &mut HostSlots, peer: &str, trunk: bool, now: Instant) {
        slots.request(peer, trunk, now, None, None);
    }

    fn open(slots: &mut HostSlots, active: usize, now: Instant) -> Option<String> {
        slots.next(active, active, now).map(|item| item.peer)
    }

    #[test]
    fn cinquenta_pedidos_juntos_abrem_so_tres_envios() {
        let now = Instant::now();
        let mut slots = HostSlots::default();
        for index in 0..50 {
            ask(&mut slots, &format!("p{index}"), false, now);
        }
        let mut active = 0;
        while open(&mut slots, active, now).is_some() {
            active += 1;
        }
        assert_eq!(active, HOST_SLOTS);
        assert_eq!(slots.waiting(), 47);
    }

    #[test]
    fn slot_liberado_vai_para_quem_espera_ha_mais_tempo() {
        let now = Instant::now();
        let mut slots = HostSlots::default();
        ask(&mut slots, "a", false, now);
        ask(&mut slots, "b", false, now + Duration::from_millis(10));
        ask(&mut slots, "a", false, now + Duration::from_millis(20));
        assert_eq!(slots.waiting(), 2, "pedido repetido não duplica");
        assert_eq!(open(&mut slots, HOST_SLOTS, now), None);
        assert_eq!(open(&mut slots, 2, now).as_deref(), Some("a"));
        assert_eq!(open(&mut slots, 2, now).as_deref(), Some("b"));
    }

    #[test]
    fn tronco_passa_na_frente_da_fila() {
        let now = Instant::now();
        let mut slots = HostSlots::default();
        ask(&mut slots, "folha", false, now);
        ask(&mut slots, "tronco-1", true, now);
        ask(&mut slots, "tronco-2", true, now);
        assert_eq!(open(&mut slots, 0, now).as_deref(), Some("tronco-1"));
        assert_eq!(open(&mut slots, 0, now).as_deref(), Some("tronco-2"));
        assert_eq!(open(&mut slots, 0, now).as_deref(), Some("folha"));
    }

    #[test]
    fn emergencia_abre_extras_depois_da_espera_e_tem_teto() {
        let now = Instant::now();
        let mut slots = HostSlots::default();
        for index in 0..10 {
            ask(&mut slots, &format!("p{index}"), false, now);
        }
        let late = now + EMERGENCY_AFTER;
        assert_eq!(open(&mut slots, HOST_SLOTS, late - Duration::from_millis(1)), None);
        let mut active = HOST_SLOTS;
        while open(&mut slots, active, late).is_some() {
            active += 1;
        }
        assert_eq!(active, EMERGENCY_LIMIT);
    }

    #[test]
    fn orfao_de_relay_nao_espera_o_prazo_da_emergencia() {
        let now = Instant::now() + EMERGENCY_AFTER;
        let mut slots = HostSlots::default();
        ask(&mut slots, "novo", false, now);
        ask(&mut slots, "orfao", false, now);
        slots.hurry("orfao", now);
        assert_eq!(open(&mut slots, HOST_SLOTS, now).as_deref(), Some("orfao"));
        assert_eq!(open(&mut slots, HOST_SLOTS, now), None);
        assert_eq!(slots.waiting(), 1);
    }

    #[test]
    fn conexao_dobrada_na_troca_de_rota_nao_tira_a_vaga_de_quem_esta_sem_imagem() {
        let now = Instant::now() + EMERGENCY_AFTER;
        let mut slots = HostSlots::default();
        ask(&mut slots, "orfao", true, now);
        slots.hurry("orfao", now);
        assert_eq!(slots.next(EMERGENCY_LIMIT, 4, now).map(|item| item.peer).as_deref(), Some("orfao"));
    }

    #[test]
    fn quem_saiu_ou_ja_recebe_pelo_relay_sai_da_fila() {
        let now = Instant::now();
        let mut slots = HostSlots::default();
        ask(&mut slots, "a", false, now);
        slots.remove("a");
        assert_eq!(open(&mut slots, 0, now), None);
    }
}
