//! Som do PC no Linux, para a transmissão nativa.
//!
//! Quem junta o som dos programas (menos o deste app e o de chamadas de voz) é o nó virtual
//! `telinha-som-do-pc`, criado pela janela do app em `desktop-linux/system-audio.mjs`. Aqui
//! só se lê dele. Mesmos nomes de `loopback.rs` do Windows.
//!
//! O nó precisa existir antes. Sem ele o stream é recusado, e nunca cai no microfone.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use super::audio::AudioCounters;
use super::clock::qpc_now_100ns;
use super::pipewire_linux::{self as pw, Connect, Handler, ObjectBuilder, PodView, Quit, Stream};

/// Fila de blocos entre a captura e o encode, igual ao Windows.
pub const PCM_QUEUE: usize = 5;

/// `desktop-linux/system-audio.mjs` cria o nó com este nome.
const NODE: &str = "telinha-som-do-pc";
const OPEN_WAIT: Duration = Duration::from_secs(4);

const MEDIA_AUDIO: u32 = 1;
const SUBTYPE_RAW: u32 = 1;
const AUDIO_FORMAT: u32 = 0x10001;
const AUDIO_RATE: u32 = 0x10003;
const AUDIO_CHANNELS: u32 = 0x10004;
const AUDIO_POSITION: u32 = 0x10005;
const FORMAT_F32: u32 = 0x11b;
const CHANNEL_LEFT: u32 = 3;
const CHANNEL_RIGHT: u32 = 4;

/// Bloco de PCM f32 estéreo 48 kHz com o instante da primeira amostra.
pub struct PcmChunk {
    pub capture_100ns: i64,
    pub samples: Vec<f32>,
}

/// Leitura ligada. Ao soltar, para e espera a thread sair.
pub struct LoopbackStream {
    quit: Quit,
    thread: Option<JoinHandle<()>>,
}

impl Drop for LoopbackStream {
    fn drop(&mut self) {
        self.quit.quit();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct Samples {
    tx: SyncSender<PcmChunk>,
    stop: Arc<AtomicBool>,
    counters: Arc<AudioCounters>,
    ready: Option<mpsc::Sender<Result<(), String>>>,
}

impl Handler for Samples {
    fn format(&mut self, _stream: &Stream, _format: PodView<'_>) {}

    fn streaming(&mut self) {
        if let Some(ready) = self.ready.take() {
            let _ = ready.send(Ok(()));
        }
    }

    fn process(&mut self, stream: &Stream) {
        stream.with_each(|buffer| {
            let Some(data) = buffer.datas().first() else { return };
            if self.stop.load(Ordering::Relaxed) || data.data.is_null() || data.chunk.is_null() {
                return;
            }
            // SAFETY: `chunk` conferido; o PipeWire mapeou `maxsize` bytes (MAP_BUFFERS) e o
            // trecho lido cabe neles.
            let bytes = unsafe {
                let chunk = &*data.chunk;
                let offset = chunk.offset.min(data.maxsize) as usize;
                let size = (chunk.size as usize).min(data.maxsize as usize - offset);
                std::slice::from_raw_parts((data.data as *const u8).add(offset), size)
            };
            let samples: Vec<f32> = bytes
                .chunks_exact(8)
                .flat_map(|frame| [&frame[..4], &frame[4..]])
                .map(|sample| f32::from_ne_bytes(sample.try_into().expect("4 bytes")))
                .collect();
            let frames = samples.len() as i64 / 2;
            if frames == 0 {
                return;
            }
            let chunk = PcmChunk {
                capture_100ns: qpc_now_100ns() - frames * 10_000_000 / 48_000,
                samples,
            };
            if let Err(TrySendError::Full(_)) = self.tx.try_send(chunk) {
                self.counters.queue_dropped.fetch_add(frames as u64, Ordering::Relaxed);
            }
        });
    }
}

pub fn start(
    tx: SyncSender<PcmChunk>,
    stop: Arc<AtomicBool>,
    counters: Arc<AudioCounters>,
) -> Result<LoopbackStream, String> {
    let quit = Quit::default();
    let inner = quit.clone();
    let (ready, opened) = mpsc::channel();
    let thread = thread::Builder::new()
        .name("native-loopback".into())
        .spawn(move || {
            let mut samples = Samples { tx, stop, counters, ready: Some(ready.clone()) };
            let result = pw::run_stream(
                Connect {
                    remote: None,
                    name: "telinha-live-som",
                    properties: &format!(
                        "{{ media.type = Audio media.category = Capture media.role = Music \
                         target.object = {NODE} node.dont-reconnect = true node.dont-fallback = true \
                         node.latency = 480/48000 }}"
                    ),
                    target: pw::ID_ANY,
                    flags: pw::STREAM_AUTOCONNECT | pw::STREAM_MAP_BUFFERS | pw::STREAM_DONT_RECONNECT,
                    params: vec![ObjectBuilder::new(pw::OBJECT_FORMAT, pw::PARAM_ENUM_FORMAT)
                        .id(1, MEDIA_AUDIO)
                        .id(2, SUBTYPE_RAW)
                        .id(AUDIO_FORMAT, FORMAT_F32)
                        .int(AUDIO_RATE, 48_000)
                        .int(AUDIO_CHANNELS, 2)
                        .id_array(AUDIO_POSITION, &[CHANNEL_LEFT, CHANNEL_RIGHT])
                        .build()],
                },
                &mut samples,
                &inner,
            );
            if let Err(err) = result {
                eprintln!("[encode-poc] som do PC parou: {err}");
                let _ = ready.send(Err(err));
            }
        })
        .map_err(|err| format!("thread do som do PC: {err}"))?;
    let stream = LoopbackStream { quit, thread: Some(thread) };
    match opened.recv_timeout(OPEN_WAIT) {
        Ok(Ok(())) => Ok(stream),
        Ok(Err(err)) => Err(format!("som do PC: {err}")),
        Err(_) => Err("o som do PC não ligou a tempo".into()),
    }
}
