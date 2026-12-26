//! Fila em memória dos quadros H.264 (Annex B) que o relay entrega ao mpv da live.
//! Não conhece mpv nem Tauri: só fila, espera no Condvar e o tap ativo único.

use crate::native_stream::live_pacer::Pacer;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const AUD: [u8; 6] = [0, 0, 0, 1, 0x09, 0xF0];
const MAX_FRAMES: usize = 120;
const MAX_BYTES: usize = 32 * 1024 * 1024;
/// Janela da taxa de quadros medida.
const RATE_WINDOW: Duration = Duration::from_secs(2);

struct QueueState {
    frames: VecDeque<(Vec<u8>, usize, Instant)>,
    bytes: usize,
    awaiting_key: bool,
    closed: bool,
    wants_key: bool,
    pacer: Pacer,
    /// Horário e tamanho dos quadros já entregues ao mpv, só os da janela.
    delivered: VecDeque<(Instant, usize)>,
}

/// Fila de quadros do tap. `push` nunca espera pelo leitor; `read` bloqueia até dados ou `close`.
pub struct LiveQueue {
    state: Mutex<QueueState>,
    ready: Condvar,
    /// O mpv já mostrou imagem; o elo local passa a receber só quadros de vida.
    shown: AtomicBool,
    paced: bool,
    timer: AtomicBool,
}

impl LiveQueue {
    fn new() -> Self {
        let paced = !std::env::var("TELINHA_LIVE_PACER")
            .is_ok_and(|v| v.trim().eq_ignore_ascii_case("off"));
        if paced {
            begin_period();
        }
        Self {
            state: Mutex::new(QueueState {
                frames: VecDeque::new(),
                bytes: 0,
                awaiting_key: true,
                closed: false,
                wants_key: true,
                pacer: Pacer::new(),
                delivered: VecDeque::new(),
            }),
            ready: Condvar::new(),
            shown: AtomicBool::new(false),
            paced,
            timer: AtomicBool::new(paced),
        }
    }

    fn end_period(&self) {
        if self.timer.swap(false, Ordering::AcqRel) { end_period(); }
    }

    pub fn set_shown(&self) {
        self.shown.store(true, Ordering::Release);
    }

    pub fn is_shown(&self) -> bool {
        self.shown.load(Ordering::Acquire)
    }

    pub fn push(&self, data: &[u8], key: bool, gap: bool, ticks: u32) {
        if data.is_empty() {
            return;
        }
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.closed {
            return;
        }
        if gap {
            state.awaiting_key = true;
            state.pacer.reset();
        }
        if state.awaiting_key && !key {
            state.wants_key = true;
            return;
        }
        if key {
            state.awaiting_key = false;
        }
        let size = data.len() + AUD.len();
        if state.frames.len() >= MAX_FRAMES || state.bytes.saturating_add(size) > MAX_BYTES {
            state.frames.clear();
            state.bytes = 0;
            if !key {
                state.awaiting_key = true;
                state.wants_key = true;
                return;
            }
        }
        let now = Instant::now();
        let release = if self.paced {
            state.pacer.release_at(ticks, now)
        } else {
            now
        };
        let mut frame = Vec::with_capacity(size);
        frame.extend_from_slice(data);
        frame.extend_from_slice(&AUD);
        state.bytes += frame.len();
        state.frames.push_back((frame, 0, release));
        self.ready.notify_all();
    }

    pub fn read(&self, buf: &mut [u8]) -> usize {
        if buf.is_empty() {
            return 0;
        }
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if state.closed {
                return 0;
            }
            if state.frames.is_empty() {
                state = self.ready.wait(state).unwrap_or_else(|e| e.into_inner());
                continue;
            }
            let (offset, release) = {
                let front = state.frames.front().expect("fila não vazia");
                (front.1, front.2)
            };
            // Só o começo de um quadro novo espera; o resto continua na hora.
            if offset == 0 && self.paced && state.frames.len() <= 12 {
                let now = Instant::now();
                if let Some(wait) = release.checked_duration_since(now) {
                    let (next, _) = self
                        .ready
                        .wait_timeout(state, wait)
                        .unwrap_or_else(|e| e.into_inner());
                    state = next;
                    continue;
                }
            }
            let (n, done) = {
                let (frame, offset, _) = state.frames.front_mut().expect("fila não vazia");
                let remaining = &frame[*offset..];
                let n = remaining.len().min(buf.len());
                buf[..n].copy_from_slice(&remaining[..n]);
                *offset += n;
                (n, *offset >= frame.len())
            };
            if done {
                if let Some((frame, _, _)) = state.frames.pop_front() {
                    state.bytes = state.bytes.saturating_sub(frame.len());
                    let now = Instant::now();
                    state.delivered.push_back((now, frame.len()));
                    trim_rate(&mut state.delivered, now);
                }
            }
            return n;
        }
    }

    pub fn close(&self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.frames.clear();
        state.bytes = 0;
        state.closed = true;
        self.ready.notify_all();
        drop(state);
        self.end_period();
    }

    pub fn take_wants_key(&self) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut state.wants_key)
    }

    /// Quadros e bits por segundo entregues ao mpv nos últimos 2 s. O `estimated-vf-fps` do mpv não serve:
    /// o H.264 da live não traz horário, então ele só repete o `container-fps-override`.
    pub fn delivered_rate(&self) -> (f64, f64) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        trim_rate(&mut state.delivered, Instant::now());
        let seconds = RATE_WINDOW.as_secs_f64();
        let bytes: usize = state.delivered.iter().map(|(_, size)| size).sum();
        (state.delivered.len() as f64 / seconds, bytes as f64 * 8.0 / seconds)
    }

    pub fn queued(&self) -> usize {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).frames.len()
    }
}

impl Drop for LiveQueue {
    fn drop(&mut self) {
        self.end_period();
    }
}

fn trim_rate(delivered: &mut VecDeque<(Instant, usize)>, now: Instant) {
    while delivered.front().is_some_and(|(at, _)| now.duration_since(*at) > RATE_WINDOW) {
        delivered.pop_front();
    }
}

/// Resolução do timer em 1 ms para o `wait_timeout` acordar perto da liberação.
#[cfg(windows)]
fn begin_period() { unsafe { let _ = windows::Win32::Media::timeBeginPeriod(1); } }
#[cfg(windows)]
fn end_period() { unsafe { let _ = windows::Win32::Media::timeEndPeriod(1); } }
#[cfg(not(windows))]
fn begin_period() {}
#[cfg(not(windows))]
fn end_period() {}

struct ActiveTap {
    sharer_id: String,
    queue: Arc<LiveQueue>,
}

static ACTIVE_FLAG: AtomicBool = AtomicBool::new(false);
static ACTIVE: Mutex<Option<ActiveTap>> = Mutex::new(None);

/// Abre o tap de uma transmissão. Só um por vez.
pub fn open(sharer_id: &str) -> Result<Arc<LiveQueue>, String> {
    if ACTIVE_FLAG.load(Ordering::Acquire) {
        return Err("Já existe um tap de live ativo".into());
    }
    let mut slot = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_some() {
        return Err("Já existe um tap de live ativo".into());
    }
    let queue = Arc::new(LiveQueue::new());
    *slot = Some(ActiveTap {
        sharer_id: sharer_id.trim().to_string(),
        queue: Arc::clone(&queue),
    });
    ACTIVE_FLAG.store(true, Ordering::Release);
    Ok(queue)
}

/// Sem tap ativo, o relay paga só uma leitura atômica.
pub fn active(sharer_id: &str) -> Option<Arc<LiveQueue>> {
    if !ACTIVE_FLAG.load(Ordering::Acquire) {
        return None;
    }
    let slot = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    let wanted = sharer_id.trim();
    slot.as_ref()
        .filter(|tap| tap.sharer_id == wanted)
        .map(|tap| Arc::clone(&tap.queue))
}

pub fn close_active() {
    let tap = {
        let mut slot = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        let tap = slot.take();
        ACTIVE_FLAG.store(false, Ordering::Release);
        tap
    };
    if let Some(tap) = tap {
        tap.queue.close();
    }
}

#[cfg(test)]
#[path = "live_tap/tests.rs"]
mod tests;
