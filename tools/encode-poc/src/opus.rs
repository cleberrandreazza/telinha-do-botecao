//! Opus pelo `libopus` do FFmpeg LGPL (BtbN `win64-lgpl-shared`, `--enable-libopus`).
//!
//! 48 kHz, estéreo, f32 intercalado, quadros de 20 ms, 192 kbps por padrão (o teto da
//! Telinha; `--audio-kbps N` troca para testes A/B). O encoder nativo `opus`
//! do FFmpeg é experimental e não serve. Sem libopus na build, a abertura falha com o
//! motivo; não há outro encoder de áudio no POC.
//!
//! Nada de eco, ruído ou ganho aqui: o PCM entra como chegou do loopback.

use std::ffi::CString;
use std::ptr;

use ffmpeg_next::ffi;

use crate::encode::{ff_err, is_again, is_eof, set_opt};

pub const SAMPLE_RATE: i32 = 48_000;
pub const CHANNELS: usize = 2;
/// Amostras por canal em 20 ms.
pub const FRAME_SAMPLES: usize = 960;
/// Bitrate padrão dos testes. O do programa é `schedule::DEFAULT_AUDIO_KBPS` (192 kbps, o
/// `maxaveragebitrate` do SDP e o teto da Telinha); um teste confere que são o mesmo.
#[cfg(test)]
pub const DEFAULT_BITRATE_BPS: i64 = 192_000;
/// Faixa que o libopus aceita para estéreo (6 a 510 kbps).
pub const MIN_BITRATE_BPS: i64 = 6_000;
pub const MAX_BITRATE_BPS: i64 = 510_000;
/// Opções do `libopus`. `vbr=constrained` limita os picos ao bitrate, para o desconto na
/// banda de vídeo ser honesto. `dtx=0`: sem DTX, o fluxo é contínuo. `packet_loss=0`: o
/// encoder não assume perda de pacote, então o LBRR (FEC em banda) não é gerado. O `fec=1`
/// fica ligado e o SDP continua anunciando `useinbandfec=1`, mas com perda esperada zero o
/// libopus não acrescenta redundância; a 192 kbps o modo é CELT, que não tem FEC em banda.
const OPTIONS: [(&str, &str); 6] = [
    ("application", "audio"),
    ("frame_duration", "20"),
    ("vbr", "constrained"),
    ("fec", "1"),
    ("packet_loss", "0"),
    ("dtx", "0"),
];

pub struct OpusEncoder {
    ctx: *mut ffi::AVCodecContext,
    frame: *mut ffi::AVFrame,
    pts: i64,
}

// O contexto e o quadro do FFmpeg são usados por uma thread de cada vez: o encoder nasce
// na thread de `webrtc::run` e vai inteiro para a thread de áudio.
unsafe impl Send for OpusEncoder {}

impl OpusEncoder {
    pub fn open(bitrate_bps: i64) -> Result<Self, String> {
        if !(MIN_BITRATE_BPS..=MAX_BITRATE_BPS).contains(&bitrate_bps) {
            return Err(format!(
                "bitrate de áudio {bitrate_bps} bps fora de {MIN_BITRATE_BPS}-{MAX_BITRATE_BPS}"
            ));
        }
        unsafe {
            let name = CString::new("libopus").expect("nome constante");
            let codec = ffi::avcodec_find_encoder_by_name(name.as_ptr());
            if codec.is_null() {
                return Err(
                    "esta build do FFmpeg não tem libopus (--enable-libopus). Use o win64-lgpl-shared do BtbN"
                        .into(),
                );
            }
            let mut ctx = ffi::avcodec_alloc_context3(codec);
            if ctx.is_null() {
                return Err("avcodec_alloc_context3(libopus) falhou".into());
            }
            (*ctx).sample_fmt = ffi::AVSampleFormat::AV_SAMPLE_FMT_FLT;
            (*ctx).sample_rate = SAMPLE_RATE;
            (*ctx).bit_rate = bitrate_bps;
            (*ctx).time_base = ffi::AVRational {
                num: 1,
                den: SAMPLE_RATE,
            };
            ffi::av_channel_layout_default(&mut (*ctx).ch_layout, CHANNELS as i32);
            for (key, value) in OPTIONS {
                if let Err(err) = set_opt(ctx, key, value) {
                    ffi::avcodec_free_context(&mut ctx);
                    return Err(format!("libopus: {err}"));
                }
            }
            let err = ffi::avcodec_open2(ctx, codec, ptr::null_mut());
            if err < 0 {
                ffi::avcodec_free_context(&mut ctx);
                return Err(format!("avcodec_open2(libopus): {}", ff_err(err)));
            }
            if (*ctx).frame_size != FRAME_SAMPLES as i32 {
                let size = (*ctx).frame_size;
                ffi::avcodec_free_context(&mut ctx);
                return Err(format!(
                    "libopus abriu com frame_size={size}, esperado {FRAME_SAMPLES} (20 ms)"
                ));
            }
            let mut frame = ffi::av_frame_alloc();
            if frame.is_null() {
                ffi::avcodec_free_context(&mut ctx);
                return Err("av_frame_alloc falhou".into());
            }
            (*frame).nb_samples = FRAME_SAMPLES as i32;
            (*frame).format = ffi::AVSampleFormat::AV_SAMPLE_FMT_FLT as i32;
            (*frame).sample_rate = SAMPLE_RATE;
            let err = ffi::av_channel_layout_copy(&mut (*frame).ch_layout, &(*ctx).ch_layout);
            if err < 0 {
                ffi::av_frame_free(&mut frame);
                ffi::avcodec_free_context(&mut ctx);
                return Err(format!("av_channel_layout_copy: {}", ff_err(err)));
            }
            let err = ffi::av_frame_get_buffer(frame, 0);
            if err < 0 {
                ffi::av_frame_free(&mut frame);
                ffi::avcodec_free_context(&mut ctx);
                return Err(format!("av_frame_get_buffer: {}", ff_err(err)));
            }
            Ok(Self { ctx, frame, pts: 0 })
        }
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

    /// Codifica exatamente 20 ms (960 amostras por canal, intercaladas). O libopus devolve
    /// um pacote por quadro; `None` só se o encoder segurar o quadro.
    pub fn encode(&mut self, samples: &[f32]) -> Result<Option<Vec<u8>>, String> {
        if samples.len() != FRAME_SAMPLES * CHANNELS {
            return Err(format!(
                "o quadro Opus precisa de {} amostras, recebeu {}",
                FRAME_SAMPLES * CHANNELS,
                samples.len()
            ));
        }
        unsafe {
            let err = ffi::av_frame_make_writable(self.frame);
            if err < 0 {
                return Err(format!("av_frame_make_writable: {}", ff_err(err)));
            }
            ptr::copy_nonoverlapping(
                samples.as_ptr().cast::<u8>(),
                (*self.frame).data[0],
                std::mem::size_of_val(samples),
            );
            (*self.frame).pts = self.pts;
            self.pts += FRAME_SAMPLES as i64;
            let err = ffi::avcodec_send_frame(self.ctx, self.frame);
            if err < 0 {
                return Err(format!("avcodec_send_frame(opus): {}", ff_err(err)));
            }
            let mut packet = ffi::av_packet_alloc();
            if packet.is_null() {
                return Err("av_packet_alloc falhou".into());
            }
            let mut out: Option<Vec<u8>> = None;
            let result = loop {
                let err = ffi::avcodec_receive_packet(self.ctx, packet);
                if is_again(err) || is_eof(err) {
                    break Ok(());
                }
                if err < 0 {
                    break Err(format!("avcodec_receive_packet(opus): {}", ff_err(err)));
                }
                let size = (*packet).size;
                if size > 0 {
                    if out.is_some() {
                        break Err("o libopus devolveu mais de um pacote por quadro".to_string());
                    }
                    out = Some(std::slice::from_raw_parts((*packet).data, size as usize).to_vec());
                }
                ffi::av_packet_unref(packet);
            };
            ffi::av_packet_free(&mut packet);
            result.map(|()| out)
        }
    }
}

impl Drop for OpusEncoder {
    fn drop(&mut self) {
        unsafe {
            ffi::av_frame_free(&mut self.frame);
            ffi::avcodec_free_context(&mut self.ctx);
        }
    }
}

/// O que o byte TOC (RFC 6716 §3.1) de um pacote Opus diz. Só os testes conferem o TOC.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Toc {
    /// Duração de cada quadro dentro do pacote, em ms.
    pub frame_ms: f32,
    pub stereo: bool,
    /// Código de contagem de quadros: 0 é um quadro por pacote.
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
        // CELT fullband 20 ms estéreo, um quadro: config 31.
        assert_eq!(
            parse_toc(&[(31 << 3) | 0x04]),
            Some(Toc {
                frame_ms: 20.0,
                stereo: true,
                frame_count_code: 0
            })
        );
        // CELT fullband 10 ms mono.
        let toc = parse_toc(&[30 << 3]).unwrap();
        assert_eq!((toc.frame_ms, toc.stereo), (10.0, false));
        // SILK 20 ms (config 1) e híbrido 20 ms (config 13).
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
        // Sem DTX: o fluxo continua, e o pacote de silêncio é pequeno.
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
        assert_eq!(DEFAULT_BITRATE_BPS, i64::from(crate::schedule::DEFAULT_AUDIO_KBPS) * 1000);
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
        assert!(low_bytes < high_bytes, "64 kbps ({low_bytes} B) não ficou abaixo de 192 kbps ({high_bytes} B)");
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
        for part in ["48000Hz", "quadro=20ms", "bitrate=192kbps", "vbr=constrained", "fec=1", "packet_loss=0", "dtx=0"] {
            assert!(text.contains(part), "{text}");
        }
    }
}
