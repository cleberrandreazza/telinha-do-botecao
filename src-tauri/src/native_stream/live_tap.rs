//! Fila em memória dos quadros H.264 (Annex B) que o relay entrega ao mpv da live.
//! Não conhece mpv nem Tauri: só fila, espera no Condvar e o tap ativo único.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};

const AUD: [u8; 6] = [0, 0, 0, 1, 0x09, 0xF0];
const MAX_FRAMES: usize = 120;
const MAX_BYTES: usize = 32 * 1024 * 1024;

struct QueueState {
    frames: VecDeque<(Vec<u8>, usize)>,
    bytes: usize,
    awaiting_key: bool,
    closed: bool,
    wants_key: bool,
}

/// Fila de quadros do tap. `push` nunca espera pelo leitor; `read` bloqueia até dados ou `close`.
pub struct LiveQueue {
    state: Mutex<QueueState>,
    ready: Condvar,
    /// O mpv já mostrou imagem; o elo local passa a receber só quadros de vida.
    shown: AtomicBool,
}

impl LiveQueue {
    fn new() -> Self {
        Self {
            state: Mutex::new(QueueState {
                frames: VecDeque::new(),
                bytes: 0,
                awaiting_key: true,
                closed: false,
                wants_key: true,
            }),
            ready: Condvar::new(),
            shown: AtomicBool::new(false),
        }
    }

    pub fn set_shown(&self) {
        self.shown.store(true, Ordering::Release);
    }

    pub fn is_shown(&self) -> bool {
        self.shown.load(Ordering::Acquire)
    }

    pub fn push(&self, data: &[u8], key: bool, gap: bool) {
        if data.is_empty() {
            return;
        }
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.closed {
            return;
        }
        if gap {
            state.awaiting_key = true;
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
        let mut frame = Vec::with_capacity(size);
        frame.extend_from_slice(data);
        frame.extend_from_slice(&AUD);
        state.bytes += frame.len();
        state.frames.push_back((frame, 0));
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
            if !state.frames.is_empty() {
                let (n, done) = {
                    let (frame, offset) = state.frames.front_mut().expect("fila não vazia");
                    let remaining = &frame[*offset..];
                    let n = remaining.len().min(buf.len());
                    buf[..n].copy_from_slice(&remaining[..n]);
                    *offset += n;
                    (n, *offset >= frame.len())
                };
                if done {
                    if let Some((frame, _)) = state.frames.pop_front() {
                        state.bytes = state.bytes.saturating_sub(frame.len());
                    }
                }
                return n;
            }
            state = self.ready.wait(state).unwrap_or_else(|e| e.into_inner());
        }
    }

    pub fn close(&self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.frames.clear();
        state.bytes = 0;
        state.closed = true;
        self.ready.notify_all();
    }

    pub fn take_wants_key(&self) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut state.wants_key)
    }

    pub fn queued(&self) -> usize {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).frames.len()
    }
}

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
