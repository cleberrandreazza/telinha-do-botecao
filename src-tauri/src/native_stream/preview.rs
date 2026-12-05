//! Thumbnails JPEG (854×480) para `stream-preview` no WebSocket da sala e evento Tauri.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, ImageBuffer, Rgba, RgbaImage};
use serde_json::{json, Value};

use super::STOP;

// 854×480: a prévia vira o fundo do destaque das lives (≈1300 px de largura); com 320×180 ela
// ficava borrada. A cada 30 s, cerca de 50 KB: cabe folgado no teto de 256 KB do servidor.
const PREVIEW_W: u32 = 854;
const PREVIEW_H: u32 = 480;
const PREVIEW_INTERVAL: Duration = Duration::from_secs(30);
const PREVIEW_INITIAL_DELAY: Duration = Duration::from_secs(1);
const JPEG_QUALITY: u8 = 72;
/// Abaixo do teto do servidor (STREAM_PREVIEW_MAX_BYTES = 256 KB), com folga.
const PREVIEW_MAX_DATA_URL: usize = 240 * 1024;
/// Intervalo mínimo entre amostras do quadro capturado para o preview. O preview só sai a
/// cada `PREVIEW_INTERVAL`; copiar o quadro inteiro a cada chegada da captura custa CPU/GPU à toa.
const PREVIEW_SAMPLE_INTERVAL: Duration = Duration::from_millis(1000);

/// Prévia ao vivo para o próprio transmissor (modal "Sua tela ao vivo"). Só fica ligada enquanto
/// a modal está aberta; fora disso o custo é zero.
static LIVE_ACTIVE: AtomicBool = AtomicBool::new(false);
/// Miniatura: leve. Modal expandida: largura grande e JPEG de qualidade alta.
const LIVE_THUMB_W: u32 = 640;
const LIVE_THUMB_QUALITY: u8 = 60;
const LIVE_THUMB_INTERVAL_MS: u32 = 125;
const LIVE_EXPANDED_W: u32 = 1600;
const LIVE_EXPANDED_QUALITY: u8 = 85;
const LIVE_EXPANDED_INTERVAL_MS: u32 = 100;
static LIVE_EXPANDED: AtomicBool = AtomicBool::new(false);
static LIVE_INTERVAL_MS: AtomicU32 = AtomicU32::new(LIVE_THUMB_INTERVAL_MS);
static LIVE_LAST_SAMPLE: Mutex<Option<Instant>> = Mutex::new(None);

pub fn set_live_preview(active: bool, expanded: bool) {
    LIVE_EXPANDED.store(expanded, Ordering::SeqCst);
    LIVE_INTERVAL_MS.store(
        if expanded { LIVE_EXPANDED_INTERVAL_MS } else { LIVE_THUMB_INTERVAL_MS },
        Ordering::SeqCst,
    );
    LIVE_ACTIVE.store(active, Ordering::SeqCst);
    *LIVE_LAST_SAMPLE.lock().expect("live-sample") = None;
}

fn live_due() -> bool {
    if !LIVE_ACTIVE.load(Ordering::SeqCst) {
        return false;
    }
    let mut last = LIVE_LAST_SAMPLE.lock().expect("live-sample");
    let now = Instant::now();
    if last.map_or(true, |t| now.saturating_duration_since(t) >= Duration::from_millis(LIVE_INTERVAL_MS.load(Ordering::SeqCst) as u64)) {
        *last = Some(now);
        true
    } else {
        false
    }
}

/// Reduz direto do BGRA com média de uma pequena grade por pixel de saída (até 3×3), sem montar
/// um RGBA do quadro inteiro. Fica bem mais nítido que vizinho mais próximo (texto legível).
fn live_data_url(raw: &[u8], width: u32, height: u32, row_pitch: usize) -> Option<(String, u32, u32)> {
    if width == 0 || height == 0 {
        return None;
    }
    let expanded = LIVE_EXPANDED.load(Ordering::SeqCst);
    let (target_w, quality) = if expanded {
        (LIVE_EXPANDED_W, LIVE_EXPANDED_QUALITY)
    } else {
        (LIVE_THUMB_W, LIVE_THUMB_QUALITY)
    };
    let out_w = target_w.min(width);
    let out_h = ((height as u64 * out_w as u64) / width as u64).max(1) as u32;
    let k = ((width as f32 / out_w as f32).ceil() as usize).clamp(1, 3);
    let cell_w = width as f32 / out_w as f32;
    let cell_h = height as f32 / out_h as f32;
    let mut rgb = Vec::with_capacity((out_w * out_h * 3) as usize);
    for oy in 0..out_h {
        for ox in 0..out_w {
            let (mut r, mut g, mut b, mut n) = (0u32, 0u32, 0u32, 0u32);
            for ky in 0..k {
                let sy = ((oy as f32 + (ky as f32 + 0.5) / k as f32) * cell_h) as usize;
                let sy = sy.min(height as usize - 1);
                for kx in 0..k {
                    let sx = ((ox as f32 + (kx as f32 + 0.5) / k as f32) * cell_w) as usize;
                    let sx = sx.min(width as usize - 1);
                    let i = sy * row_pitch + sx * 4;
                    if i + 2 >= raw.len() {
                        return None;
                    }
                    b += raw[i] as u32;
                    g += raw[i + 1] as u32;
                    r += raw[i + 2] as u32;
                    n += 1;
                }
            }
            rgb.extend_from_slice(&[(r / n) as u8, (g / n) as u8, (b / n) as u8]);
        }
    }
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, quality)
        .encode(&rgb, out_w, out_h, ExtendedColorType::Rgb8)
        .ok()?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some((format!("data:image/jpeg;base64,{encoded}"), out_w, out_h))
}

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
    /// Gera também o JPEG da sala (854×480). Falso quando o quadro só serve à prévia ao vivo.
    room: bool,
    live: bool,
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
        if job.live {
            if let Some((data_url, w, h)) = live_data_url(&job.raw, job.width, job.height, job.row_pitch) {
                super::signal::emit_broadcaster_preview(&data_url, w, h);
            }
        }
        if !job.room {
            continue;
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
    // Tela cheia de detalhe pode passar do teto do servidor (256 KB, que descarta a prévia):
    // baixa a qualidade até caber.
    let mut last = None;
    for quality in [JPEG_QUALITY, 58, 44, 32] {
        let mut bytes = Vec::new();
        JpegEncoder::new_with_quality(&mut bytes, quality)
            .encode(rgb.as_raw(), rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
            .ok()?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let url = format!("data:image/jpeg;base64,{encoded}");
        if url.len() <= PREVIEW_MAX_DATA_URL {
            return Some(url);
        }
        last = Some(url);
    }
    last.filter(|url| url.len() <= PREVIEW_MAX_DATA_URL)
}

fn sample_due(last_sample: Option<Instant>, burst_requested: bool, now: Instant) -> bool {
    burst_requested
        || last_sample.map_or(true, |t| now.saturating_duration_since(t) >= PREVIEW_SAMPLE_INTERVAL)
}

/// Diz se vale amostrar este quadro para o preview. Deve ser consultado ANTES de qualquer
/// leitura/cópia do quadro: o WGC entrega um quadro a cada movimento do mouse (até ~1000/s)
/// e ler/copiar a tela inteira em cada um travava a captura e derrubava o FPS.
pub fn wants_frame() -> bool {
    // A prévia ao vivo é independente da sala: só amostra enquanto a modal está aberta.
    let live = live_due();
    let room = runtime_mut(|rt| {
        if !rt.audience.capture_needed() {
            return false;
        }
        let now = Instant::now();
        if !sample_due(rt.last_sample, rt.burst_requested, now) {
            return false;
        }
        rt.last_sample = Some(now);
        true
    });
    LIVE_FRAME.store(live, Ordering::SeqCst);
    ROOM_FRAME.store(room, Ordering::SeqCst);
    room || live
}

static LIVE_FRAME: AtomicBool = AtomicBool::new(false);
static ROOM_FRAME: AtomicBool = AtomicBool::new(true);

/// Enfileira o quadro BGRA para JPEG em thread dedicada (não bloqueia encode/WGC).
pub fn note_bgra_frame(raw: &[u8], width: u32, height: u32, row_pitch: usize) {
    let live = LIVE_FRAME.swap(false, Ordering::SeqCst);
    let room = ROOM_FRAME.swap(true, Ordering::SeqCst) && runtime_mut(|rt| rt.audience.capture_needed());
    if !room && !live {
        return;
    }
    let job = PreviewFrameJob {
        room,
        live,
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