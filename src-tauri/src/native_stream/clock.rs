//! Relógio comum de áudio e vídeo: o QPC do Windows em unidades de 100 ns.
//!
//! O `SystemRelativeTime` do quadro do WGC e o `qpc_position` do `GetBuffer` do WASAPI
//! (que o cpal repassa em `InputStreamTimestamp::capture`) contam o mesmo QPC. O
//! `Instant` do Rust no Windows também lê o QPC. Por isso um único par
//! (QPC, `Instant`), lido no início da etapa, converte qualquer instante de captura em:
//!
//! - timestamp RTP, a partir da mesma origem, em 90 kHz (vídeo) ou 48 kHz (áudio);
//! - `Instant` para o `wallclock` que o str0m usa nos Sender Reports.
//!
//! Com a mesma origem e o mesmo mapeamento, o par (NTP, RTP) de cada trilha aponta para
//! o instante real da captura, e o navegador consegue alinhar som e imagem.

#[cfg(windows)]
use std::sync::OnceLock;
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};

/// Relógio RTP do Opus.
pub const AUDIO_RATE: u64 = 48_000;
/// Relógio RTP do H.264.
pub const VIDEO_RATE: u64 = 90_000;
/// Unidades de 100 ns por segundo.
pub const UNITS_PER_SEC: i64 = 10_000_000;

/// Frequência do contador: QPC no Windows; no Linux, nanossegundos do `CLOCK_MONOTONIC`.
#[cfg(windows)]
fn frequency() -> i64 {
    static FREQUENCY: OnceLock<i64> = OnceLock::new();
    *FREQUENCY.get_or_init(|| {
        let mut value = 0i64;
        // Nunca falha em Windows XP ou mais novo.
        let _ = unsafe { QueryPerformanceFrequency(&mut value) };
        value.max(1)
    })
}

/// Contagens do QPC para unidades de 100 ns.
pub fn counts_to_100ns(counts: i64, frequency: i64) -> i64 {
    (i128::from(counts) * i128::from(UNITS_PER_SEC) / i128::from(frequency.max(1))) as i64
}

/// Frequência do contador no Linux: `CLOCK_MONOTONIC` conta em nanossegundos.
#[cfg(not(windows))]
fn frequency() -> i64 {
    1_000_000_000
}

/// Contagem atual do contador de alta resolução (QPC no Windows).
#[cfg(windows)]
fn counter_now() -> i64 {
    let mut counts = 0i64;
    let _ = unsafe { QueryPerformanceCounter(&mut counts) };
    counts
}

/// Contagem atual do `CLOCK_MONOTONIC`, em nanossegundos. O `Instant` do Rust no Linux lê
/// o mesmo relógio, então o par (relógio, `Instant`) continua valendo.
#[cfg(not(windows))]
fn counter_now() -> i64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    // SAFETY: `ts` é uma variável local viva; CLOCK_MONOTONIC existe em todo Linux.
    let _ = unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) };
    ts.tv_sec * 1_000_000_000 + ts.tv_nsec
}

/// Relógio de agora, em unidades de 100 ns (QPC no Windows, `CLOCK_MONOTONIC` no Linux).
pub fn qpc_now_100ns() -> i64 {
    counts_to_100ns(counter_now(), frequency())
}

/// Ticks de `rate` Hz em `delta_100ns`. Negativo vira zero.
pub fn ticks_at(rate: u64, delta_100ns: i64) -> u64 {
    (delta_100ns.max(0) as u128 * u128::from(rate) / UNITS_PER_SEC as u128) as u64
}

/// Quantas amostras (por canal) cabem em `span_100ns` a 48 kHz.
pub fn span_to_frames(span_100ns: i64) -> u64 {
    ticks_at(AUDIO_RATE, span_100ns)
}

/// Quanto duram `frames` amostras a 48 kHz, em 100 ns.
pub fn frames_to_span(frames: u64) -> i64 {
    (u128::from(frames) * UNITS_PER_SEC as u128 / u128::from(AUDIO_RATE)) as i64
}

#[derive(Debug, Clone, Copy)]
pub struct MediaClock {
    anchor_qpc_100ns: i64,
    anchor_instant: Instant,
}

impl MediaClock {
    /// Lê o QPC e o `Instant` em seguida, para o par descrever o mesmo momento.
    pub fn start() -> Self {
        let anchor_instant = Instant::now();
        let anchor_qpc_100ns = qpc_now_100ns();
        Self {
            anchor_qpc_100ns,
            anchor_instant,
        }
    }

    #[cfg(test)]
    pub fn from_parts(anchor_qpc_100ns: i64, anchor_instant: Instant) -> Self {
        Self {
            anchor_qpc_100ns,
            anchor_instant,
        }
    }

    /// Origem comum dos timestamps RTP de áudio e vídeo.
    pub fn origin_100ns(&self) -> i64 {
        self.anchor_qpc_100ns
    }

    /// Timestamp RTP de um instante de captura. Antes da origem vira zero.
    #[cfg(test)]
    pub fn rtp_ticks(&self, rate: u64, capture_100ns: i64) -> u64 {
        ticks_at(rate, capture_100ns.saturating_sub(self.anchor_qpc_100ns))
    }

    /// `Instant` correspondente ao QPC de captura, sem passar de `now`: o str0m
    /// descarta o Sender Report quando o wallclock do último pacote está no futuro.
    pub fn instant_at(&self, capture_100ns: i64, now: Instant) -> Instant {
        let delta = capture_100ns.saturating_sub(self.anchor_qpc_100ns);
        let instant = if delta >= 0 {
            self.anchor_instant + Duration::from_nanos(delta as u64 * 100)
        } else {
            self.anchor_instant
                .checked_sub(Duration::from_nanos(delta.unsigned_abs() * 100))
                .unwrap_or(self.anchor_instant)
        };
        instant.min(now)
    }

    pub fn instant(&self, capture_100ns: i64) -> Instant {
        self.instant_at(capture_100ns, Instant::now())
    }
}

/// Quanto o QPC de agora está à frente de `capture_100ns`, em ms. Serve para conferir
/// no início que a captura e o QPC estão na mesma escala.
pub fn lag_ms(capture_100ns: i64) -> f64 {
    (qpc_now_100ns() - capture_100ns) as f64 / 10_000.0
}

/// Loga a distância entre a primeira captura de uma trilha e o QPC de agora. Esperado:
/// poucos ms, positivos. Se passar de 1 s, a captura não está na escala do QPC e o
/// alinhamento entre áudio e vídeo não vale.
pub fn report_scale(track: &str, capture_100ns: i64) {
    let lag = lag_ms(capture_100ns);
    if lag.abs() > 1000.0 {
        eprintln!(
            "[encode-poc] aviso: o relogio de captura de {track} nao esta na escala do QPC (atraso {lag:.0}ms); o alinhamento de audio e video nao vale"
        );
    } else {
        eprintln!("[encode-poc] relogio {track} na escala do QPC: captura_atras_ms={lag:.1}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_convert_to_100ns_with_the_given_frequency() {
        assert_eq!(counts_to_100ns(10_000_000, 10_000_000), 10_000_000);
        assert_eq!(counts_to_100ns(48_000, 24_000), 20_000_000);
        // Frequência que não divide 10^7: trunca para baixo.
        assert_eq!(counts_to_100ns(5, 3), 16_666_666);
        assert_eq!(counts_to_100ns(1, 0), 10_000_000);
    }

    #[test]
    fn audio_ticks_follow_the_100ns_clock_at_48khz() {
        assert_eq!(ticks_at(AUDIO_RATE, 0), 0);
        assert_eq!(ticks_at(AUDIO_RATE, 200_000), 960);
        assert_eq!(ticks_at(AUDIO_RATE, UNITS_PER_SEC), 48_000);
        assert_eq!(ticks_at(AUDIO_RATE, 333_333), 1_599);
        assert_eq!(ticks_at(AUDIO_RATE, -5), 0);
        assert_eq!(span_to_frames(200_000), 960);
        assert_eq!(frames_to_span(960), 200_000);
        assert_eq!(frames_to_span(48_000), UNITS_PER_SEC);
    }

    #[test]
    fn video_ticks_match_the_90khz_rule_of_the_rtp_clock() {
        assert_eq!(ticks_at(VIDEO_RATE, 10_000_000), 90_000);
        assert_eq!(ticks_at(VIDEO_RATE, 333_333), 2_999);
    }

    #[test]
    fn the_same_instant_gives_the_same_seconds_on_both_tracks() {
        let clock = MediaClock::from_parts(1_000_000_000, Instant::now());
        for capture in [1_000_000_000i64, 1_003_333_333, 1_250_000_001, 4_600_000_000] {
            let audio = clock.rtp_ticks(AUDIO_RATE, capture) as f64 / AUDIO_RATE as f64;
            let video = clock.rtp_ticks(VIDEO_RATE, capture) as f64 / VIDEO_RATE as f64;
            assert!((audio - video).abs() < 1.0 / AUDIO_RATE as f64 + 1.0 / VIDEO_RATE as f64);
        }
    }

    #[test]
    fn ticks_start_at_the_shared_origin_and_never_go_negative() {
        let clock = MediaClock::from_parts(5_000_000, Instant::now());
        assert_eq!(clock.origin_100ns(), 5_000_000);
        assert_eq!(clock.rtp_ticks(AUDIO_RATE, 5_000_000), 0);
        assert_eq!(clock.rtp_ticks(AUDIO_RATE, 4_000_000), 0);
        assert_eq!(clock.rtp_ticks(VIDEO_RATE, 15_000_000), 90_000);
    }

    #[test]
    fn wallclock_is_the_capture_instant_and_never_in_the_future() {
        let anchor = Instant::now();
        let clock = MediaClock::from_parts(1_000_000, anchor);
        let now = anchor + Duration::from_secs(10);
        assert_eq!(clock.instant_at(1_000_000, now), anchor);
        assert_eq!(clock.instant_at(11_000_000, now), anchor + Duration::from_secs(1));
        assert_eq!(clock.instant_at(1_000_000 - 20_000, now), anchor - Duration::from_millis(2));
        // Captura "depois de agora": segura em `now`.
        assert_eq!(clock.instant_at(1_000_000_000_000, now), now);
    }

    #[test]
    fn audio_and_video_of_the_same_capture_share_one_wallclock() {
        let anchor = Instant::now();
        let clock = MediaClock::from_parts(2_000_000, anchor);
        let now = anchor + Duration::from_secs(5);
        let capture = 2_000_000 + 12_345_678;
        let wall = clock.instant_at(capture, now);
        // Cada trilha manda (rtp, wallclock). O str0m extrapola o RTP até o "agora" do SR
        // com `rtp + (agora - wallclock) * taxa`; os dois lados têm de dar o mesmo segundo.
        let sr_now = now;
        let audio = clock.rtp_ticks(AUDIO_RATE, capture) as f64
            + (sr_now - wall).as_secs_f64() * AUDIO_RATE as f64;
        let video = clock.rtp_ticks(VIDEO_RATE, capture) as f64
            + (sr_now - wall).as_secs_f64() * VIDEO_RATE as f64;
        let audio_s = audio / AUDIO_RATE as f64;
        let video_s = video / VIDEO_RATE as f64;
        assert!((audio_s - video_s).abs() < 0.0001, "{audio_s} {video_s}");
        assert!((audio_s - 5.0).abs() < 0.0001);
    }

    #[test]
    fn the_real_qpc_moves_forward() {
        let first = qpc_now_100ns();
        let second = qpc_now_100ns();
        assert!(first > 0);
        assert!(second >= first);
        assert!(lag_ms(first) >= 0.0);
    }
}
