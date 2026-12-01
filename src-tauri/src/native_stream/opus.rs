//! Opus pelo libopus, sem as DLLs do FFmpeg.
//!
//! 48 kHz, estéreo, f32 intercalado, quadros de 20 ms, 192 kbps por padrão.
//! VBR restrito, FEC ligado, sem DTX e sem assumir perda. O PCM entra como
//! chegou do loopback.

use opus_pure::{Application, OpusEncoder as Libopus, RateControl};

pub const SAMPLE_RATE: i32 = 48_000;
pub const CHANNELS: usize = 2;
/// Amostras por canal em 20 ms.
pub const FRAME_SAMPLES: usize = 960;
/// Bitrate padrão dos testes. O do programa é `schedule::DEFAULT_AUDIO_KBPS`.
#[cfg(test)]
pub const DEFAULT_BITRATE_BPS: i64 = 192_000;
/// Faixa que o libopus aceita para estéreo (6 a 510 kbps).
pub const MIN_BITRATE_BPS: i64 = 6_000;
pub const MAX_BITRATE_BPS: i64 = 510_000;

const OPTIONS: [(&str, &str); 6] = [
    ("application", "audio"),
    ("frame_duration", "20"),
    ("vbr", "constrained"),
    ("fec", "1"),
    ("packet_loss", "0"),
    ("dtx", "0"),
];

pub struct OpusEncoder {
    inner: Libopus,
}

impl OpusEncoder {
    pub fn open(bitrate_bps: i64) -> Result<Self, String> {
        if !(MIN_BITRATE_BPS..=MAX_BITRATE_BPS).contains(&bitrate_bps) {
            return Err(format!(
                "bitrate de áudio {bitrate_bps} bps fora de {MIN_BITRATE_BPS}-{MAX_BITRATE_BPS}"
            ));
        }
        let mut inner = Libopus::new(SAMPLE_RATE, CHANNELS, Application::Audio)
            .map_err(|err| format!("opus: {err}"))?;
        inner.bitrate_bps = bitrate_bps as i32;
        inner.rate_control = RateControl::ConstrainedVbr;
        inner.use_inband_fec = true;
        inner.packet_loss_perc = 0;
        inner.use_dtx = false;
        Ok(Self { inner })
    }

    /// Texto para o log de abertura.
    pub fn describe(bitrate_bps: i64) -> String {
        let options: Vec<String> = OPTIONS.iter().map(|(k, v)| format!("{k}={v}")).collect();
        format!(
            "libopus {SAMPLE_RATE}Hz estereo f32 quadro=20ms bitrate={}kbps {}",
            bitrate_bps / 1000,
            options.join(" ")
        )
    }

    /// Codifica exatamente 20 ms (960 amostras por canal, intercaladas).
    pub fn encode(&mut self, samples: &[f32]) -> Result<Option<Vec<u8>>, String> {
        if samples.len() != FRAME_SAMPLES * CHANNELS {
            return Err(format!(
                "o quadro Opus precisa de {} amostras, recebeu {}",
                FRAME_SAMPLES * CHANNELS,
                samples.len()
            ));
        }
        let mut packet = vec![0u8; 4000];
        let len = self
            .inner
            .encode(samples, FRAME_SAMPLES, &mut packet)
            .map_err(|err| format!("opus encode: {err}"))?;
        if len == 0 {
            return Ok(None);
        }
        packet.truncate(len);
        Ok(Some(packet))
    }
}

/// O que o byte TOC (RFC 6716 §3.1) de um pacote Opus diz. Só os testes conferem o TOC.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Toc {
    pub frame_ms: f32,
    pub stereo: bool,
    pub frame_count_code: u8,
}

#[cfg(test)]
pub fn parse_toc(packet: &[u8]) -> Option<Toc> {
    let toc = *packet.first()?;
    let config = toc >> 3;
    let frame_ms = match config {
        0..=11 => [10.0, 20.0, 40.0, 60.0][usize::from(config % 4)],
        12..=15 => [10.0, 20.0][usize::from(config % 2)],
        _ => [2.5, 5.0, 10.0, 20.0][usize::from(config % 4)],
    };
    Some(Toc {
        frame_ms,
        stereo: toc & 0x04 != 0,
        frame_count_code: toc & 0x03,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(frame_index: usize, amplitude: f32) -> Vec<f32> {
        let mut samples = Vec::with_capacity(FRAME_SAMPLES * CHANNELS);
        for i in 0..FRAME_SAMPLES {
            let t = (frame_index * FRAME_SAMPLES + i) as f32 / SAMPLE_RATE as f32;
            let left = (t * 440.0 * std::f32::consts::TAU).sin() * amplitude;
            let right = (t * 660.0 * std::f32::consts::TAU).sin() * amplitude;
            samples.push(left);
            samples.push(right);
        }
        samples
    }

    #[test]
    fn toc_reads_frame_duration_and_stereo() {
        assert_eq!(
            parse_toc(&[(31 << 3) | 0x04]),
            Some(Toc {
                frame_ms: 20.0,
                stereo: true,
                frame_count_code: 0
            })
        );
        let toc = parse_toc(&[30 << 3]).unwrap();
        assert_eq!((toc.frame_ms, toc.stereo), (10.0, false));
        assert_eq!(parse_toc(&[1 << 3]).unwrap().frame_ms, 20.0);
        assert_eq!(parse_toc(&[13 << 3]).unwrap().frame_ms, 20.0);
        assert_eq!(parse_toc(&[]), None);
    }

    #[test]
    fn libopus_makes_one_20ms_stereo_packet_per_frame() {
        let mut encoder = OpusEncoder::open(DEFAULT_BITRATE_BPS).unwrap_or_else(|err| panic!("{err}"));
        let mut packets = 0usize;
        let mut bytes = 0usize;
        for frame in 0..50 {
            let packet = encoder
                .encode(&sine(frame, 0.5))
                .unwrap()
                .expect("um pacote por quadro");
            let toc = parse_toc(&packet).unwrap();
            assert_eq!(toc.frame_ms, 20.0, "quadro {frame}");
            assert!(toc.stereo, "quadro {frame}");
            assert_eq!(toc.frame_count_code, 0, "quadro {frame}");
            packets += 1;
            bytes += packet.len();
        }
        assert_eq!(packets, 50);
        assert!(bytes > 0);
    }

    #[test]
    fn digital_silence_still_makes_a_packet_every_20ms() {
        let mut encoder = OpusEncoder::open(DEFAULT_BITRATE_BPS).unwrap();
        let silence = vec![0f32; FRAME_SAMPLES * CHANNELS];
        for frame in 0..25 {
            let packet = encoder.encode(&silence).unwrap().expect("sem DTX");
            assert!(!packet.is_empty(), "quadro {frame}");
            assert!(packet.len() < 100, "quadro {frame}: {} bytes", packet.len());
        }
    }

    #[test]
    fn the_default_bitrate_is_the_cli_default_and_the_sdp_ceiling() {
        assert_eq!(
            DEFAULT_BITRATE_BPS,
            i64::from(crate::native_stream::schedule::DEFAULT_AUDIO_KBPS) * 1000
        );
        assert_eq!(DEFAULT_BITRATE_BPS, 192_000);
    }

    #[test]
    fn the_bitrate_is_configurable_inside_the_libopus_range() {
        assert!(OpusEncoder::open(MIN_BITRATE_BPS - 1).is_err());
        assert!(OpusEncoder::open(MAX_BITRATE_BPS + 1).is_err());
        assert!(OpusEncoder::describe(96_000).contains("bitrate=96kbps"));
        let mut low = OpusEncoder::open(64_000).unwrap();
        let mut high = OpusEncoder::open(DEFAULT_BITRATE_BPS).unwrap();
        let (mut low_bytes, mut high_bytes) = (0usize, 0usize);
        for frame in 0..100 {
            let wave = sine(frame, 0.5);
            low_bytes += low.encode(&wave).unwrap().unwrap().len();
            high_bytes += high.encode(&wave).unwrap().unwrap().len();
        }
        assert!(
            low_bytes < high_bytes,
            "64 kbps ({low_bytes} B) não ficou abaixo de 192 kbps ({high_bytes} B)"
        );
    }

    #[test]
    fn a_frame_of_the_wrong_size_is_refused() {
        let mut encoder = OpusEncoder::open(DEFAULT_BITRATE_BPS).unwrap();
        assert!(encoder.encode(&[0.0; 100]).is_err());
        assert!(encoder.encode(&vec![0.0; FRAME_SAMPLES]).is_err());
    }

    #[test]
    fn describe_lists_the_negotiated_options() {
        let text = OpusEncoder::describe(DEFAULT_BITRATE_BPS);
        for part in [
            "48000Hz",
            "quadro=20ms",
            "bitrate=192kbps",
            "vbr=constrained",
            "fec=1",
            "packet_loss=0",
            "dtx=0",
        ] {
            assert!(text.contains(part), "{text}");
        }
    }
}
