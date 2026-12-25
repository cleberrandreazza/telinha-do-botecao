//! Ritmo de saída dos quadros H.264 no tap da live.
//!
//! O relay entrega cada quadro assim que a rede o traz; liberar na hora transforma o
//! jitter de chegada em jitter de imagem. Aqui a liberação segue o relógio da mídia
//! (ticks RTP de 90 kHz) com a folga mínima que cobre o jitter recente. Módulo puro:
//! o tempo vem por parâmetro e não há mpv/Tauri.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

const TICK_HZ: f64 = 90_000.0;
const WINDOW_MS: f64 = 10_000.0;
const VAR_COUNT: usize = 240;
const MIN_SLACK: f64 = 4.0;
const MAX_SLACK: f64 = 60.0;
const SLACK_UP: f64 = 1.0;
const SLACK_DOWN: f64 = 0.05;
const MAX_WAIT_MS: f64 = 80.0;
const JUMP_MS: f64 = 1_000.0;

pub struct Pacer {
    last_ticks: Option<u32>,
    base: Instant,
    last_now: Instant,
    media_ms: f64,
    last_release_ms: f64,
    /// Mínimo de (chegada - mídia) numa janela de 10 s; acompanha a deriva de relógio.
    min_window: VecDeque<(f64, f64)>,
    variations: [f64; VAR_COUNT],
    var_len: usize,
    var_pos: usize,
    slack_ms: f64,
}

impl Pacer {
    pub fn new() -> Self {
        Self {
            last_ticks: None,
            base: Instant::now(),
            last_now: Instant::now(),
            media_ms: 0.0,
            last_release_ms: 0.0,
            min_window: VecDeque::new(),
            variations: [0.0; VAR_COUNT],
            var_len: 0,
            var_pos: 0,
            slack_ms: MIN_SLACK,
        }
    }

    pub fn reset(&mut self) {
        self.last_ticks = None;
        self.min_window.clear();
        self.var_len = 0;
        self.var_pos = 0;
        self.slack_ms = MIN_SLACK;
    }

    /// Devolve o instante em que o quadro de `ticks` pode sair, nunca antes de `now`.
    pub fn release_at(&mut self, ticks: u32, now: Instant) -> Instant {
        let Some(prev) = self.last_ticks else {
            return self.start(ticks, now);
        };
        let delta = ticks.wrapping_sub(prev) as i32;
        if delta < 0 {
            return self.start(ticks, now);
        }
        let dt_ms = now.saturating_duration_since(self.last_now).as_secs_f64() * 1000.0;
        let dm_ms = f64::from(delta) * 1000.0 / TICK_HZ;
        if (dm_ms - dt_ms).abs() > JUMP_MS {
            return self.start(ticks, now);
        }
        self.last_ticks = Some(ticks);
        self.last_now = now;
        self.media_ms += dm_ms;
        let now_ms = now.saturating_duration_since(self.base).as_secs_f64() * 1000.0;
        let delay = now_ms - self.media_ms;

        while let Some(&(t, _)) = self.min_window.front() {
            if now_ms - t > WINDOW_MS {
                self.min_window.pop_front();
            } else {
                break;
            }
        }
        while let Some(&(_, back)) = self.min_window.back() {
            if back >= delay {
                self.min_window.pop_back();
            } else {
                break;
            }
        }
        self.min_window.push_back((now_ms, delay));
        let min_delay = self.min_window.front().map_or(delay, |&(_, d)| d);
        self.record_var(delay - min_delay);

        let p95 = self.percentile95();
        let target = (p95 + 2.0).clamp(MIN_SLACK, MAX_SLACK);
        self.slack_ms = if self.slack_ms < target {
            (self.slack_ms + SLACK_UP).min(target)
        } else {
            (self.slack_ms - SLACK_DOWN).max(target)
        };

        let mut release = self.media_ms + min_delay + self.slack_ms;
        release = release.max(now_ms).max(self.last_release_ms);
        release = release.min(now_ms + MAX_WAIT_MS);
        self.last_release_ms = release;
        now + Duration::from_secs_f64(((release - now_ms) / 1000.0).max(0.0))
    }

    fn start(&mut self, ticks: u32, now: Instant) -> Instant {
        // Descontinuidade: ancora a mídia em zero e libera este quadro já.
        self.reset();
        self.last_ticks = Some(ticks);
        self.base = now;
        self.last_now = now;
        self.media_ms = 0.0;
        self.last_release_ms = 0.0;
        self.min_window.push_back((0.0, 0.0));
        self.record_var(0.0);
        now
    }

    fn record_var(&mut self, value: f64) {
        if self.var_len < VAR_COUNT {
            self.variations[self.var_len] = value;
            self.var_len += 1;
            if self.var_len == VAR_COUNT {
                self.var_pos = 0;
            }
        } else {
            self.variations[self.var_pos] = value;
            self.var_pos = (self.var_pos + 1) % VAR_COUNT;
        }
    }

    fn percentile95(&self) -> f64 {
        let len = self.var_len;
        if len == 0 {
            return 0.0;
        }
        // Cópia fixa na pilha: sem alocação por quadro.
        let mut sorted = self.variations;
        sorted[..len].sort_unstable_by(|a, b| a.total_cmp(b));
        let rank = ((len as f64) * 0.95).ceil() as usize;
        sorted[rank.saturating_sub(1).min(len - 1)]
    }
}

#[cfg(test)]
#[path = "live_pacer/tests.rs"]
mod tests;
