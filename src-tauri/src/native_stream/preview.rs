//! Thumbnails JPEG leves (80×45) para `stream-preview` no WebSocket da sala.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, ImageBuffer, Rgba, RgbaImage};
use serde_json::{json, Value};

const PREVIEW_W: u32 = 80;
const PREVIEW_H: u32 = 45;
const PREVIEW_INTERVAL: Duration = Duration::from_secs(30);
const JPEG_QUALITY: u8 = 45;

struct PreviewAudience {
    my_id: String,
    room_peers: HashSet<String>,
    watching: HashSet<String>,
}

impl PreviewAudience {
    fn capture_needed(&self) -> bool {
        if self.my_id.is_empty() {
            return false;
        }
        for peer in &self.room_peers {
            if peer == &self.my_id {
                continue;
            }
            if !self.watching.contains(peer) {
                return true;
            }
        }
        false
    }
}

struct PreviewRuntime {
    last_sent: Option<Instant>,
    pending: Option<String>,
    audience: PreviewAudience,
}

static RUNTIME: OnceLock<Mutex<PreviewRuntime>> = OnceLock::new();

fn runtime_mut<R>(f: impl FnOnce(&mut PreviewRuntime) -> R) -> R {
    let lock = RUNTIME.get_or_init(|| {
        Mutex::new(PreviewRuntime {
            last_sent: None,
            pending: None,
            audience: PreviewAudience {
                my_id: String::new(),
                room_peers: HashSet::new(),
                watching: HashSet::new(),
            },
        })
    });
    let mut rt = lock.lock().expect("preview");
    f(&mut rt)
}

pub fn reset_audience() {
    runtime_mut(|rt| {
        rt.audience = PreviewAudience {
            my_id: String::new(),
            room_peers: HashSet::new(),
            watching: HashSet::new(),
        };
        rt.pending = None;
        rt.last_sent = None;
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
        }
        "peer-left" => {
            let Some(peer) = value.get("peerId").and_then(Value::as_str) else {
                return;
            };
            remove_room_peer(peer);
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

/// Registra quadro BGRA bruto; envia no máximo um preview a cada 30 s quando há audiência.
pub fn note_bgra_frame(raw: &[u8], width: u32, height: u32, row_pitch: usize) {
    runtime_mut(|rt| {
        if !rt.audience.capture_needed() {
            return;
        }
        if matches!(rt.last_sent, Some(t) if t.elapsed() < PREVIEW_INTERVAL) {
            return;
        }
        let Some(rgba) = bgra_to_rgba(raw, width, height, row_pitch) else {
            return;
        };
        let Some(data_url) = jpeg_data_url(rgba) else {
            return;
        };
        let body = json!({
            "type": "stream-preview",
            "dataUrl": data_url,
            "width": PREVIEW_W,
            "height": PREVIEW_H,
            "fps": Value::Null,
        })
        .to_string();
        rt.pending = Some(body);
        rt.last_sent = Some(Instant::now());
    });
}

pub fn drain_pending_json() -> Option<String> {
    runtime_mut(|rt| rt.pending.take())
}