//! Thumbnails JPEG (320×180) para `stream-preview` no WebSocket da sala e evento Tauri.

use std::collections::HashSet;
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, ImageBuffer, Rgba, RgbaImage};
use serde_json::{json, Value};

use super::STOP;

const PREVIEW_W: u32 = 320;
const PREVIEW_H: u32 = 180;
const PREVIEW_INTERVAL: Duration = Duration::from_secs(30);
const PREVIEW_INITIAL_DELAY: Duration = Duration::from_secs(1);
const JPEG_QUALITY: u8 = 45;
/// Intervalo mínimo entre amostras do quadro capturado para o preview. O preview só sai a
/// cada `PREVIEW_INTERVAL`; copiar o quadro inteiro a cada chegada da captura custa CPU/GPU à toa.
const PREVIEW_SAMPLE_INTERVAL: Duration = Duration::from_millis(1000);

struct PreviewAudience {
    my_id: String,
    room_peers: HashSet<String>,
    watching: HashSet<String>,
}

impl PreviewAudience {
    /// Preview na sala independente de espectadores WebRTC (`viewer == false`).
    fn capture_needed(&self) -> bool {
        !self.my_id.is_empty()
    }
}

struct PreviewRuntime {
    last_sent: Option<Instant>,
    pending: Option<String>,
    /// Último JPEG gerado; reutilizado no burst quando um peer entra no meio do ciclo.
    last_preview_json: Option<String>,
    audience: PreviewAudience,
    stream_started: Option<Instant>,
    burst_requested: bool,
    last_sample: Option<Instant>,
}

struct PreviewFrameJob {
    raw: Vec<u8>,
    width: u32,
    height: u32,
    row_pitch: usize,
}

struct PreviewWorker {
    tx: SyncSender<PreviewFrameJob>,
    _handle: JoinHandle<()>,
}

static RUNTIME: OnceLock<Mutex<PreviewRuntime>> = OnceLock::new();
static WORKER: OnceLock<Mutex<Option<PreviewWorker>>> = OnceLock::new();

fn runtime_mut<R>(f: impl FnOnce(&mut PreviewRuntime) -> R) -> R {
    let lock = RUNTIME.get_or_init(|| {
        Mutex::new(PreviewRuntime {
            last_sent: None,
            pending: None,
            last_preview_json: None,
            audience: PreviewAudience {
                my_id: String::new(),
                room_peers: HashSet::new(),
                watching: HashSet::new(),
            },
            stream_started: None,
            burst_requested: false,
            last_sample: None,
        })
    });
    let mut rt = lock.lock().expect("preview");
    f(&mut rt)
}

fn preview_send_allowed(
    burst_requested: bool,
    last_sent: Option<Instant>,
    stream_started: Option<Instant>,
    now: Instant,
) -> bool {
    if burst_requested {
        return true;
    }
    if let Some(t) = last_sent {
        if now.duration_since(t) >= PREVIEW_INTERVAL {
            return true;
        }
    } else if let Some(started) = stream_started {
        if now.duration_since(started) >= PREVIEW_INITIAL_DELAY {
            return true;
        }
    }
    false
}

fn store_preview_body(body: &str, apply_timing: bool) {
    runtime_mut(|rt| {
        // Guarda sempre: o burst em peer-joined pode vir antes do room-joined preencher my_id.
        rt.last_preview_json = Some(body.to_string());
        if !rt.audience.capture_needed() {
            return;
        }
        if !apply_timing {
            return;
        }
        let now = Instant::now();
        if !preview_send_allowed(rt.burst_requested, rt.last_sent, rt.stream_started, now) {
            return;
        }
        rt.pending = Some(body.to_string());
        rt.last_sent = Some(now);
        rt.burst_requested = false;
    });
}

fn build_preview_json(raw: &[u8], width: u32, height: u32, row_pitch: usize) -> Option<String> {
    let rgba = bgra_to_rgba(raw, width, height, row_pitch)?;
    let data_url = jpeg_data_url(rgba)?;
    Some(
        json!({
            "type": "stream-preview",
            "dataUrl": data_url,
            "width": PREVIEW_W,
            "height": PREVIEW_H,
            "fps": Value::Null,
        })
        .to_string(),
    )
}

fn preview_worker_loop(rx: Receiver<PreviewFrameJob>) {
    while let Ok(job) = rx.recv() {
        if STOP.load(std::sync::atomic::Ordering::SeqCst) {
            break;
        }
        let Some(body) = build_preview_json(&job.raw, job.width, job.height, job.row_pitch) else {
            continue;
        };
        store_preview_body(&body, true);
    }
}

fn ensure_preview_worker() -> SyncSender<PreviewFrameJob> {
    let mut slot = WORKER.get_or_init(|| Mutex::new(None)).lock().expect("preview-worker");
    if let Some(worker) = slot.as_ref() {
        return worker.tx.clone();
    }
    let (tx, rx) = mpsc::sync_channel::<PreviewFrameJob>(1);
    let handle = thread::Builder::new()
        .name("native-preview".into())
        .spawn(move || preview_worker_loop(rx))
        .expect("native-preview thread");
    *slot = Some(PreviewWorker {
        tx: tx.clone(),
        _handle: handle,
    });
    tx
}

pub fn reset_audience() {
    runtime_mut(|rt| {
        rt.audience = PreviewAudience {
            my_id: String::new(),
            room_peers: HashSet::new(),
            watching: HashSet::new(),
        };
        rt.pending = None;
        rt.last_preview_json = None;
        rt.last_sent = None;
        rt.stream_started = None;
        rt.burst_requested = false;
    });
}

pub fn mark_stream_started() {
    runtime_mut(|rt| {
        rt.stream_started = Some(Instant::now());
        rt.last_sample = None;
        rt.last_sent = None;
        rt.burst_requested = false;
    });
}

pub fn request_preview_burst() {
    runtime_mut(|rt| {
        rt.burst_requested = true;
    });
}

pub fn set_room_peers(my_id: &str, peers: &[String]) {
    runtime_mut(|rt| {
        rt.audience.my_id = my_id.to_string();
        rt.audience.room_peers = peers.iter().cloned().collect();
        rt.audience.room_peers.insert(my_id.to_string());
    });
}

pub fn add_room_peer(peer_id: &str) {
    runtime_mut(|rt| {
        rt.audience.room_peers.insert(peer_id.to_string());
    });
}

pub fn remove_room_peer(peer_id: &str) {
    runtime_mut(|rt| {
        rt.audience.room_peers.remove(peer_id);
        rt.audience.watching.remove(peer_id);
    });
}

pub fn unmark_peer_watching(peer_id: &str) {
    runtime_mut(|rt| {
        rt.audience.watching.remove(peer_id);
    });
}

pub fn mark_peer_watching(peer_id: &str) {
    runtime_mut(|rt| {
        rt.audience.watching.insert(peer_id.to_string());
    });
}

pub fn apply_signal_message(text: &str) {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return;
    };
    let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "room-joined" => {
            let Some(my_id) = value.get("peerId").and_then(Value::as_str) else {
                return;
            };
            let peers: Vec<String> = value
                .get("peers")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("id").and_then(Value::as_str))
                        .map(str::trim)
                        .filter(|id| !id.is_empty())
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_default();
            set_room_peers(my_id, &peers);
            request_preview_burst();
            flush_burst_from_last_frame();
        }
        "peer-joined" => {
            let Some(peer) = value
                .get("peer")
                .and_then(|peer| peer.get("id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
            else {
                return;
            };
            add_room_peer(peer);
            runtime_mut(|rt| {
                rt.burst_requested = true;
                if rt.last_preview_json.is_none() {
                    rt.last_sent = None;
                }
            });
            flush_burst_from_last_frame();
        }
        "peer-left" => {
            let Some(peer) = value.get("peerId").and_then(Value::as_str) else {
                return;
            };
            remove_room_peer(peer);
        }
        "stop-watching" => {
            let Some(from) = value
                .get("from")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
            else {
                return;
            };
            unmark_peer_watching(from);
        }
        "stream-requested" => {
            let Some(from) = value
                .get("from")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
            else {
                return;
            };
            mark_peer_watching(from);
        }
        _ => {}
    }
}

fn bgra_to_rgba(raw: &[u8], width: u32, height: u32, row_pitch: usize) -> Option<RgbaImage> {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 {
        return None;
    }
    let mut out = ImageBuffer::new(width, height);
    for y in 0..h {
        let row_start = y * row_pitch;
        if row_start + w * 4 > raw.len() {
            return None;
        }
        for x in 0..w {
            let i = row_start + x * 4;
            let b = raw[i];
            let g = raw[i + 1];
            let r = raw[i + 2];
            let a = raw[i + 3];
            out.put_pixel(x as u32, y as u32, Rgba([r, g, b, a]));
        }
    }
    Some(out)
}

fn jpeg_data_url(image: RgbaImage) -> Option<String> {
    let thumb = image::imageops::resize(
        &image,
        PREVIEW_W,
        PREVIEW_H,
        image::imageops::FilterType::Triangle,
    );
    let rgb = image::DynamicImage::ImageRgba8(thumb).into_rgb8();
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, JPEG_QUALITY)
        .encode(rgb.as_raw(), rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
        .ok()?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:image/jpeg;base64,{encoded}"))
}

fn sample_due(last_sample: Option<Instant>, burst_requested: bool, now: Instant) -> bool {
    burst_requested
        || last_sample.map_or(true, |t| now.saturating_duration_since(t) >= PREVIEW_SAMPLE_INTERVAL)
}

/// Diz se vale amostrar este quadro para o preview. Deve ser consultado ANTES de qualquer
/// leitura/cópia do quadro: o WGC entrega um quadro a cada movimento do mouse (até ~1000/s)
/// e ler/copiar a tela inteira em cada um travava a captura e derrubava o FPS.
pub fn wants_frame() -> bool {
    runtime_mut(|rt| {
        if !rt.audience.capture_needed() {
            return false;
        }
        let now = Instant::now();
        if !sample_due(rt.last_sample, rt.burst_requested, now) {
            return false;
        }
        rt.last_sample = Some(now);
        true
    })
}

/// Enfileira o quadro BGRA para JPEG em thread dedicada (não bloqueia encode/WGC).
pub fn note_bgra_frame(raw: &[u8], width: u32, height: u32, row_pitch: usize) {
    if !runtime_mut(|rt| rt.audience.capture_needed()) {
        return;
    }
    let job = PreviewFrameJob {
        raw: raw.to_vec(),
        width,
        height,
        row_pitch,
    };
    let tx = ensure_preview_worker();
    match tx.try_send(job) {
        Ok(()) => {}
        Err(TrySendError::Full(_)) => {}
        Err(TrySendError::Disconnected(_)) => {}
    }
}

/// Dispara `stream-preview` com o último quadro capturado quando `peer-joined` pede burst.
pub fn flush_burst_from_last_frame() {
    runtime_mut(|rt| {
        if !rt.burst_requested || !rt.audience.capture_needed() {
            return;
        }
        let Some(body) = rt.last_preview_json.clone() else {
            return;
        };
        rt.pending = Some(body);
        rt.last_sent = Some(Instant::now());
        rt.burst_requested = false;
    });
}

pub fn drain_pending_json() -> Option<String> {
    runtime_mut(|rt| rt.pending.take())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_gate_throttles_bursts_of_frames() {
        let t0 = Instant::now();
        assert!(sample_due(None, false, t0));
        assert!(!sample_due(Some(t0), false, t0 + Duration::from_millis(5)));
        assert!(!sample_due(Some(t0), false, t0 + Duration::from_millis(999)));
        assert!(sample_due(Some(t0), false, t0 + PREVIEW_SAMPLE_INTERVAL));
        assert!(sample_due(Some(t0), true, t0 + Duration::from_millis(5)));
    }

    #[test]
    fn preview_burst_allows_immediate_send() {
        let now = Instant::now();
        assert!(preview_send_allowed(true, Some(now), None, now));
    }

    #[test]
    fn preview_initial_waits_one_second() {
        let now = Instant::now();
        let started = now - Duration::from_millis(500);
        assert!(!preview_send_allowed(false, None, Some(started), now));
        let started_ready = now - Duration::from_millis(1_100);
        assert!(preview_send_allowed(false, None, Some(started_ready), now));
    }

    #[test]
    fn preview_respects_interval_after_first_send() {
        let now = Instant::now();
        let last = now - Duration::from_secs(5);
        assert!(!preview_send_allowed(false, Some(last), Some(now - Duration::from_secs(60)), now));
        let last_old = now - Duration::from_secs(31);
        assert!(preview_send_allowed(false, Some(last_old), Some(now - Duration::from_secs(60)), now));
    }
}