//! Quadro de vida enviado ao `<video>` local enquanto o mpv mostra a live.
//! A decisão é uma função pura, testável sem rede nem mpv.

use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

const INTERVAL: Duration = Duration::from_millis(66);

static FRAME_A: LazyLock<Arc<[u8]>> =
    LazyLock::new(|| Arc::from(&include_bytes!("assets/live_heartbeat_a.bin")[..]));
static FRAME_B: LazyLock<Arc<[u8]>> =
    LazyLock::new(|| Arc::from(&include_bytes!("assets/live_heartbeat_b.bin")[..]));

pub(super) fn heartbeat_frame(use_b: bool) -> Arc<[u8]> {
    Arc::clone(if use_b { &FRAME_B } else { &FRAME_A })
}

#[derive(Clone, Copy, Default)]
pub(super) struct HeartbeatState {
    /// Estava em modo de vida no passo anterior.
    showing: bool,
    last_sent: Option<Instant>,
    next_b: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HeartbeatAction {
    /// Fora do modo: repassa as unidades normalmente.
    Pass,
    /// Saiu do modo agora: pede quadro-chave uma vez e volta ao normal.
    Resume,
    /// No modo de vida sem enviar nada neste lote.
    Suppress,
    /// No modo de vida: suprime o vídeo real e envia o quadro `bool` (B?).
    Send(bool),
}

impl HeartbeatAction {
    pub(super) fn is_heartbeat(self) -> bool {
        matches!(self, Self::Suppress | Self::Send(_))
    }
}

pub(super) fn heartbeat_step(
    state: HeartbeatState,
    showing: bool,
    has_video: bool,
    now: Instant,
) -> (HeartbeatAction, HeartbeatState) {
    if !showing {
        if state.showing {
            return (
                HeartbeatAction::Resume,
                HeartbeatState {
                    showing: false,
                    last_sent: None,
                    next_b: state.next_b,
                },
            );
        }
        return (HeartbeatAction::Pass, state);
    }
    let mut next = HeartbeatState {
        showing: true,
        last_sent: if state.showing { state.last_sent } else { None },
        next_b: state.next_b,
    };
    if !has_video {
        return (HeartbeatAction::Suppress, next);
    }
    if next
        .last_sent
        .is_some_and(|last| now.saturating_duration_since(last) < INTERVAL)
    {
        return (HeartbeatAction::Suppress, next);
    }
    next.last_sent = Some(now);
    next.next_b = !state.next_b;
    (HeartbeatAction::Send(state.next_b), next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn antes_de_mostrar_repassa_tudo() {
        let now = Instant::now();
        let state = HeartbeatState::default();
        let (action, next) = heartbeat_step(state, false, true, now);
        assert_eq!(action, HeartbeatAction::Pass);
        assert!(!action.is_heartbeat());
        assert_eq!(next.showing, state.showing);
        let (action, _) = heartbeat_step(state, false, false, now);
        assert_eq!(action, HeartbeatAction::Pass);
    }

    #[test]
    fn mostrando_envia_no_maximo_um_a_cada_66ms_e_so_com_video() {
        let now = Instant::now();
        let (action, state) = heartbeat_step(HeartbeatState::default(), true, false, now);
        assert_eq!(action, HeartbeatAction::Suppress);
        let (action, state) = heartbeat_step(state, true, false, now);
        assert_eq!(action, HeartbeatAction::Suppress, "sem vídeo não envia");

        let (action, state) = heartbeat_step(state, true, true, now);
        assert_eq!(action, HeartbeatAction::Send(false));

        let (action, state) = heartbeat_step(state, true, true, now + Duration::from_millis(65));
        assert_eq!(action, HeartbeatAction::Suppress, "menos de 66 ms");
        let (action, state) = heartbeat_step(state, true, true, now + Duration::from_millis(66));
        assert_eq!(action, HeartbeatAction::Send(true), "alterna A/B");
        let (action, state) = heartbeat_step(state, true, true, now + Duration::from_millis(80));
        assert_eq!(action, HeartbeatAction::Suppress);
        let (action, _) = heartbeat_step(state, true, true, now + Duration::from_millis(132));
        assert_eq!(action, HeartbeatAction::Send(false));
    }

    #[test]
    fn ao_sair_pede_quadro_chave_uma_unica_vez() {
        let now = Instant::now();
        let (_, state) = heartbeat_step(HeartbeatState::default(), true, true, now);
        let (action, state) = heartbeat_step(state, false, true, now + Duration::from_millis(10));
        assert_eq!(action, HeartbeatAction::Resume);
        let (action, state) = heartbeat_step(state, false, true, now + Duration::from_millis(20));
        assert_eq!(action, HeartbeatAction::Pass);
        let (action, _) = heartbeat_step(state, false, false, now + Duration::from_millis(30));
        assert_eq!(action, HeartbeatAction::Pass);
    }

    #[test]
    fn quadros_de_vida_sao_distintos_e_nao_vazios() {
        let a = heartbeat_frame(false);
        let b = heartbeat_frame(true);
        assert!(!a.is_empty() && !b.is_empty());
        assert_ne!(a, b);
        assert!(Arc::ptr_eq(&a, &heartbeat_frame(false)), "sem cópia");
    }
}
