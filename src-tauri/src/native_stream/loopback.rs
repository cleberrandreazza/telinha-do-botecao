//! Loopback do dispositivo de saída padrão do Windows, em f32, 48 kHz, estéreo.
//!
//! Copiado e reduzido de `src-tauri/src/loopback.rs` (`start_device_loopback`,
//! `build_f32`, `flush_pcm` e `ToStereo48k`), sem o loopback por processo. O cpal abre
//! o dispositivo de saída como entrada, e o WASAPI faz o loopback. Sem cancelamento de
//! eco, supressão de ruído nem controle de ganho. A única conversão é a de formato: se o
//! dispositivo não rodar a 48 kHz, o mesmo conversor linear do app reamostra.
//!
//! Diferenças para o app:
//! - cada bloco leva o QPC de captura da sua primeira amostra, para o RTP de áudio sair do
//!   mesmo relógio do vídeo (ver `clock.rs`);
//! - o bloco que não cabe na fila (cheia) é contado em `AudioCounters::queue_dropped`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{SyncSender, TrySendError};
use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::SampleFormat;

use crate::native_stream::audio::AudioCounters;
use crate::native_stream::clock::qpc_now_100ns;

const TARGET_RATE: u32 = 48_000;
const TARGET_CHANNELS: u16 = 2;
/// 20 ms. O bloco só sai da captura quando junta isto.
pub const FLUSH_FRAMES: usize = 960;
/// Blocos na fila entre a captura e a thread de áudio (5 x 20 ms, ~100 ms). Cheia, o bloco
/// novo sai, e as amostras entram em `queue_dropped`.
pub const PCM_QUEUE: usize = 5;

/// Amostras estéreo intercaladas e o QPC (100 ns) da primeira.
pub struct PcmChunk {
    pub capture_100ns: i64,
    pub samples: Vec<f32>,
}

/// O stream do cpal. Não é `Send`: fica na thread que o criou até o fim.
pub struct LoopbackStream {
    _stream: cpal::Stream,
    pub description: String,
}

/// Mais longe que isto do QPC de agora (1 s), o `capture` lido não é o QPC.
const CAPTURE_SANITY_100NS: i64 = 10_000_000;

/// QPC de captura da primeira amostra do bloco, em 100 ns: o `qpc_position` do
/// `GetBuffer`, que o cpal entrega em `timestamp().capture`.
///
/// O `callback` do cpal não é a hora do callback: é o QPC do `IAudioClock::GetPosition`,
/// que pode estar atrasado e mudar de patamar. Por isso o `capture` é lido como valor
/// absoluto. O cpal 0.15 não expõe os campos do `StreamInstant`; o valor sai do `Debug`
/// dele. Se o formato não for reconhecido ou o valor não for QPC, vale a conta antiga
/// (QPC de agora menos `callback - capture`), com um aviso no log.
fn capture_100ns(info: &cpal::InputCallbackInfo) -> i64 {
    static REPORTED: AtomicBool = AtomicBool::new(false);
    let now = qpc_now_100ns();
    let stamp = info.timestamp();
    let age = stamp
        .callback
        .duration_since(&stamp.capture)
        .map_or(0, |age| (age.as_nanos() / 100) as i64);
    let relative = now - age;
    let absolute = parse_stream_instant(&format!("{:?}", stamp.capture))
        .filter(|capture| (now - capture).abs() < CAPTURE_SANITY_100NS);
    if !REPORTED.swap(true, Ordering::Relaxed) {
        match absolute {
            Some(capture) => eprintln!(
                "[encode-poc] audio timestamp=qpc_position do GetBuffer; a conta antiga (agora - idade) daria {:+.1} ms",
                (relative - capture) as f64 / 10_000.0
            ),
            None => eprintln!(
                "[encode-poc] aviso: audio sem o qpc_position absoluto ({:?}); usando agora - (callback - capture)",
                stamp.capture
            ),
        }
    }
    absolute.unwrap_or(relative)
}

/// `StreamInstant { secs: S, nanos: N }` -> 100 ns.
fn parse_stream_instant(debug: &str) -> Option<i64> {
    let field = |name: &str| -> Option<i64> {
        let rest = debug.split(&format!("{name}: ")).nth(1)?;
        let end = rest.find(|c: char| !(c.is_ascii_digit() || c == '-')).unwrap_or(rest.len());
        rest[..end].parse().ok()
    };
    let secs = field("secs")?;
    let nanos = field("nanos")?;
    if !(0..1_000_000_000).contains(&nanos) {
        return None;
    }
    secs.checked_mul(10_000_000)?.checked_add(nanos / 100)
}

struct Collector {
    converter: ToStereo48k,
    pending: Vec<f32>,
    start_100ns: i64,
    tx: SyncSender<PcmChunk>,
    stop: Arc<AtomicBool>,
    counters: Arc<AudioCounters>,
}

impl Collector {
    fn new(
        sample_rate: u32,
        channels: u16,
        tx: SyncSender<PcmChunk>,
        stop: Arc<AtomicBool>,
        counters: Arc<AudioCounters>,
    ) -> Self {
        Self {
            converter: ToStereo48k::new(sample_rate, channels),
            pending: Vec::new(),
            start_100ns: 0,
            tx,
            stop,
            counters,
        }
    }

    fn feed(&mut self, data: &[f32], capture_100ns: i64) {
        if self.stop.load(Ordering::Relaxed) {
            return;
        }
        // O que sobrou do callback anterior já tem o seu instante.
        if self.pending.is_empty() {
            self.start_100ns = capture_100ns;
        }
        self.converter.push(data, &mut self.pending);
        self.flush();
    }

    fn flush(&mut self) {
        if self.pending.len() < FLUSH_FRAMES * usize::from(TARGET_CHANNELS) {
            return;
        }
        let samples = std::mem::take(&mut self.pending);
        let frames = (samples.len() / usize::from(TARGET_CHANNELS)) as u64;
        let chunk = PcmChunk {
            capture_100ns: self.start_100ns,
            samples,
        };
        match self.tx.try_send(chunk) {
            Ok(()) | Err(TrySendError::Disconnected(_)) => {}
            // A fila já tem ~100 ms. O trecho novo sai para a latência não crescer.
            Err(TrySendError::Full(_)) => {
                self.counters.queue_dropped.fetch_add(frames, Ordering::Relaxed);
            }
        }
    }
}

pub fn start(
    tx: SyncSender<PcmChunk>,
    stop: Arc<AtomicBool>,
    counters: Arc<AudioCounters>,
) -> Result<LoopbackStream, String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or("Sem dispositivo de saída para o loopback.")?;
    let name = device.name().unwrap_or_else(|_| "desconhecido".to_string());
    let preferred = [
        cpal::StreamConfig {
            channels: TARGET_CHANNELS,
            sample_rate: cpal::SampleRate(TARGET_RATE),
            buffer_size: cpal::BufferSize::Fixed(FLUSH_FRAMES as u32),
        },
        cpal::StreamConfig {
            channels: TARGET_CHANNELS,
            sample_rate: cpal::SampleRate(TARGET_RATE),
            buffer_size: cpal::BufferSize::Default,
        },
    ];
    for config in &preferred {
        let collector = Collector::new(
            config.sample_rate.0,
            config.channels,
            tx.clone(),
            Arc::clone(&stop),
            Arc::clone(&counters),
        );
        if let Ok(stream) = build_f32(&device, config, collector) {
            if stream.play().is_ok() {
                return Ok(LoopbackStream {
                    _stream: stream,
                    description: format!(
                        "dispositivo=\"{name}\" formato={TARGET_RATE}Hz {TARGET_CHANNELS}ch f32 buffer={}",
                        match config.buffer_size {
                            cpal::BufferSize::Fixed(frames) => format!("{frames}"),
                            cpal::BufferSize::Default => "padrao".to_string(),
                        }
                    ),
                });
            }
        }
    }

    let supported = device.default_output_config().map_err(|err| err.to_string())?;
    let sample_format = supported.sample_format();
    let sample_rate = supported.sample_rate().0;
    let channels = supported.channels();
    let config: cpal::StreamConfig = supported.into();
    let collector = Collector::new(sample_rate, channels, tx, stop, counters);
    let err_fn = |err| eprintln!("[captura] áudio: {err}");
    let stream = match sample_format {
        SampleFormat::F32 => build_f32(&device, &config, collector).map_err(|err| err.to_string())?,
        SampleFormat::I16 => {
            let mut collector = collector;
            device
                .build_input_stream::<i16, _, _>(
                    &config,
                    move |data, info| {
                        let converted: Vec<f32> =
                            data.iter().map(|sample| *sample as f32 / 32768.0).collect();
                        collector.feed(&converted, capture_100ns(info));
                    },
                    err_fn,
                    None,
                )
                .map_err(|err| err.to_string())?
        }
        SampleFormat::U16 => {
            let mut collector = collector;
            device
                .build_input_stream::<u16, _, _>(
                    &config,
                    move |data, info| {
                        let converted: Vec<f32> = data
                            .iter()
                            .map(|sample| (*sample as f32 - 32768.0) / 32768.0)
                            .collect();
                        collector.feed(&converted, capture_100ns(info));
                    },
                    err_fn,
                    None,
                )
                .map_err(|err| err.to_string())?
        }
        other => return Err(format!("Formato de áudio {other:?} sem conversão.")),
    };
    stream.play().map_err(|err| err.to_string())?;
    Ok(LoopbackStream {
        _stream: stream,
        description: format!(
            "dispositivo=\"{name}\" formato={sample_rate}Hz {channels}ch {sample_format:?} convertido para {TARGET_RATE}Hz {TARGET_CHANNELS}ch f32"
        ),
    })
}

fn build_f32(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    mut collector: Collector,
) -> Result<cpal::Stream, cpal::BuildStreamError> {
    let err_fn = |err| eprintln!("[captura] áudio: {err}");
    device.build_input_stream::<f32, _, _>(
        config,
        move |data, info| collector.feed(data, capture_100ns(info)),
        err_fn,
        None,
    )
}

/// Qualquer entrada vira estéreo a 48 kHz. Reamostragem linear, a mesma do app.
pub struct ToStereo48k {
    channels: usize,
    step: f64,
    cursor: f64,
    prev_l: f32,
    prev_r: f32,
}

impl ToStereo48k {
    pub fn new(sample_rate: u32, channels: u16) -> Self {
        Self {
            channels: usize::from(channels.max(1)),
            step: f64::from(sample_rate.max(1)) / f64::from(TARGET_RATE),
            cursor: 0.0,
            prev_l: 0.0,
            prev_r: 0.0,
        }
    }

    pub fn push(&mut self, input: &[f32], out: &mut Vec<f32>) {
        let channels = self.channels.max(1);
        if input.len() < channels {
            return;
        }
        if (self.step - 1.0).abs() < 1e-9 {
            for frame in input.chunks_exact(channels) {
                let left = frame[0];
                let right = if channels > 1 { frame[1] } else { left };
                out.push(left);
                out.push(right);
            }
            return;
        }
        let frames = input.len() / channels;
        let mut cursor = self.cursor;
        while cursor < frames as f64 {
            let index = cursor.floor() as isize;
            let frac = (cursor - index as f64) as f32;
            let next = index + 1;
            if next >= frames as isize {
                break;
            }
            let (left_0, right_0) = if index < 0 {
                (self.prev_l, self.prev_r)
            } else {
                stereo_at(input, channels, index as usize)
            };
            let (left_1, right_1) = stereo_at(input, channels, next as usize);
            out.push(left_0 + (left_1 - left_0) * frac);
            out.push(right_0 + (right_1 - right_0) * frac);
            cursor += self.step;
        }
        let (prev_l, prev_r) = stereo_at(input, channels, frames - 1);
        self.prev_l = prev_l;
        self.prev_r = prev_r;
        self.cursor = cursor - frames as f64;
    }
}

fn stereo_at(input: &[f32], channels: usize, index: usize) -> (f32, f32) {
    let offset = index * channels;
    let left = input.get(offset).copied().unwrap_or(0.0);
    let right = if channels > 1 {
        input.get(offset + 1).copied().unwrap_or(left)
    } else {
        left
    };
    (left, right)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::sync_channel;

    #[test]
    fn stereo_48k_passes_samples_through() {
        let mut converter = ToStereo48k::new(48_000, 2);
        let mut out = Vec::new();
        converter.push(&[0.25, -0.5, 1.0, 0.0], &mut out);
        assert_eq!(out, vec![0.25, -0.5, 1.0, 0.0]);
    }

    #[test]
    fn mono_48k_is_copied_to_both_channels() {
        let mut converter = ToStereo48k::new(48_000, 1);
        let mut out = Vec::new();
        converter.push(&[0.5, -0.25], &mut out);
        assert_eq!(out, vec![0.5, 0.5, -0.25, -0.25]);
    }

    #[test]
    fn a_full_queue_counts_the_dropped_samples_and_keeps_the_old_blocks() {
        let (tx, rx) = sync_channel(1);
        let counters = Arc::new(AudioCounters::default());
        let mut collector = Collector::new(
            48_000,
            2,
            tx,
            Arc::new(AtomicBool::new(false)),
            Arc::clone(&counters),
        );
        let block = vec![0.1f32; FLUSH_FRAMES * 2];
        collector.feed(&block, 1_000);
        collector.feed(&block, 201_000);
        assert_eq!(counters.queue_dropped.load(Ordering::Relaxed), FLUSH_FRAMES as u64);
        let kept = rx.try_recv().expect("o primeiro bloco ficou na fila");
        assert_eq!(kept.capture_100ns, 1_000);
        assert_eq!(kept.samples.len(), FLUSH_FRAMES * 2);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn a_block_is_flushed_only_with_20ms_and_keeps_the_time_of_its_first_sample() {
        let (tx, rx) = sync_channel(PCM_QUEUE);
        let mut collector = Collector::new(
            48_000,
            2,
            tx,
            Arc::new(AtomicBool::new(false)),
            Arc::new(AudioCounters::default()),
        );
        // Dois callbacks de 10 ms: o bloco sai no segundo, com o instante do primeiro.
        let half = vec![0.2f32; FLUSH_FRAMES]; // 480 amostras estéreo
        collector.feed(&half, 5_000_000);
        assert!(rx.try_recv().is_err());
        collector.feed(&half, 5_100_000);
        let chunk = rx.try_recv().expect("20 ms juntos");
        assert_eq!(chunk.capture_100ns, 5_000_000);
        assert_eq!(chunk.samples.len(), FLUSH_FRAMES * 2);
        // O próximo callback abre um bloco novo com o seu próprio instante.
        collector.feed(&half, 5_200_000);
        collector.feed(&half, 5_300_000);
        assert_eq!(rx.try_recv().unwrap().capture_100ns, 5_200_000);
    }

    #[test]
    fn the_stream_instant_debug_is_read_as_qpc_in_100ns() {
        assert_eq!(
            parse_stream_instant("StreamInstant { secs: 123456, nanos: 789012300 }"),
            Some(1_234_567_890_123)
        );
        assert_eq!(parse_stream_instant("StreamInstant { secs: 0, nanos: 99 }"), Some(0));
        assert_eq!(parse_stream_instant("StreamInstant { secs: 1, nanos: 1000000000 }"), None);
        assert_eq!(parse_stream_instant("StreamInstant(12.5s)"), None);
    }

    #[test]
    fn the_stop_flag_silences_the_collector() {
        let (tx, rx) = sync_channel(PCM_QUEUE);
        let stop = Arc::new(AtomicBool::new(true));
        let mut collector = Collector::new(48_000, 2, tx, stop, Arc::new(AudioCounters::default()));
        collector.feed(&vec![0.0f32; FLUSH_FRAMES * 2], 1);
        assert!(rx.try_recv().is_err());
    }
}
