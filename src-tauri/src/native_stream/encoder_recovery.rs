//! Recuperação do encoder no meio da transmissão.
//!
//! O MFT de hardware (Intel/AMD) e o NVENC podem falhar de repente quando outro programa
//! disputa a GPU: OBS, Discord ou um jogo gravando, troca de monitor, driver reiniciando.
//! O sintoma típico é `ProcessOutput: Falha catastrófica (0x8000FFFF)`. Antes, a live caía
//! na hora. Agora o encoder é fechado e reaberto; na segunda falha seguida, troca de
//! encoder (NVENC <-> Media Foundation). Passou de 3 falhas em 1 minuto, desiste.

use std::time::{Duration, Instant};

use super::schedule::VideoEncoderKind;

/// Quantas reaberturas cabem na janela antes de desistir.
pub const MAX_RECOVERIES: usize = 3;
pub const RECOVERY_WINDOW: Duration = Duration::from_secs(60);

#[derive(Debug, PartialEq, Eq)]
pub enum RecoveryStep {
    /// Reabrir com este encoder primeiro (o outro continua de reserva).
    Reopen(VideoEncoderKind),
    /// Falhou demais em pouco tempo: encerrar com o erro.
    GiveUp,
}

#[derive(Debug)]
pub struct EncoderRecovery {
    failures: Vec<Instant>,
}

impl EncoderRecovery {
    pub fn new() -> Self {
        Self { failures: Vec::new() }
    }

    /// Registra uma falha do encoder `current` e diz o que fazer.
    pub fn on_failure(&mut self, current: VideoEncoderKind, now: Instant) -> RecoveryStep {
        self.failures
            .retain(|at| now.saturating_duration_since(*at) < RECOVERY_WINDOW);
        if self.failures.len() >= MAX_RECOVERIES {
            return RecoveryStep::GiveUp;
        }
        self.failures.push(now);
        // A primeira falha costuma ser passageira (GPU disputada por um instante): mesmo
        // encoder. Se volta a falhar logo, o problema é dele: tenta o outro.
        if self.failures.len() >= 2 {
            RecoveryStep::Reopen(other_encoder(current))
        } else {
            RecoveryStep::Reopen(current)
        }
    }
}

/// O par de hardware: NVENC e Media Foundation se cobrem.
pub fn other_encoder(kind: VideoEncoderKind) -> VideoEncoderKind {
    match kind {
        VideoEncoderKind::Nvenc => VideoEncoderKind::Mf,
        VideoEncoderKind::Mf => VideoEncoderKind::Nvenc,
        other => other,
    }
}

/// O nome que `encoder_name()` devolve vira o tipo, para saber qual falhou.
pub fn kind_from_name(name: &str) -> Option<VideoEncoderKind> {
    match name {
        "mf" => Some(VideoEncoderKind::Mf),
        "nvenc" => Some(VideoEncoderKind::Nvenc),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn primeira_falha_reabre_o_mesmo_e_a_segunda_troca() {
        let mut recovery = EncoderRecovery::new();
        let start = Instant::now();
        assert_eq!(recovery.on_failure(VideoEncoderKind::Mf, start), RecoveryStep::Reopen(VideoEncoderKind::Mf));
        assert_eq!(
            recovery.on_failure(VideoEncoderKind::Mf, start + Duration::from_secs(5)),
            RecoveryStep::Reopen(VideoEncoderKind::Nvenc)
        );
    }

    #[test]
    fn desiste_depois_de_tres_falhas_no_minuto() {
        let mut recovery = EncoderRecovery::new();
        let start = Instant::now();
        for second in 0..3 {
            assert_ne!(recovery.on_failure(VideoEncoderKind::Mf, start + Duration::from_secs(second)), RecoveryStep::GiveUp);
        }
        assert_eq!(recovery.on_failure(VideoEncoderKind::Mf, start + Duration::from_secs(10)), RecoveryStep::GiveUp);
    }

    #[test]
    fn falhas_antigas_saem_da_janela() {
        let mut recovery = EncoderRecovery::new();
        let start = Instant::now();
        for second in 0..3 {
            recovery.on_failure(VideoEncoderKind::Nvenc, start + Duration::from_secs(second));
        }
        assert_eq!(
            recovery.on_failure(VideoEncoderKind::Nvenc, start + Duration::from_secs(120)),
            RecoveryStep::Reopen(VideoEncoderKind::Nvenc)
        );
    }

    #[test]
    fn nomes_dos_encoders() {
        assert_eq!(kind_from_name("mf"), Some(VideoEncoderKind::Mf));
        assert_eq!(kind_from_name("nvenc"), Some(VideoEncoderKind::Nvenc));
        assert_eq!(kind_from_name("x"), None);
    }
}
