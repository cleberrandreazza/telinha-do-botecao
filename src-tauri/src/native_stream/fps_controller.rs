//! Automático começa em 60 FPS; histerese desce 60 → 48 → 40 → 30 e sobe de novo após backoff.

use std::time::{Duration, Instant};

pub const FPS_STEPS: [u32; 4] = [30, 40, 48, 60];

const STABLE_RISE: Duration = Duration::from_secs(5);
const LOW_FPS_HOLD: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FpsMode {
    Auto,
    Fixed30,
    Fixed60,
}

impl FpsMode {
    pub fn initial_fps(self) -> u32 {
        match self {
            Self::Fixed30 => FPS_STEPS[0],
            Self::Auto | Self::Fixed60 => *FPS_STEPS.last().expect("fps steps"),
        }
    }
}

pub fn parse_fps_mode(raw: &str) -> FpsMode {
    match raw.trim().to_ascii_lowercase().as_str() {
        "30" => FpsMode::Fixed30,
        "60" => FpsMode::Fixed60,
        _ => FpsMode::Auto,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct FpsMetrics {
    pub connected_viewers: usize,
    pub delivered_fps: f64,
    pub avg_encode_ms: f64,
    pub max_queue_ms: u64,
    pub max_loss: f32,
    pub applied_bps: i64,
}

pub struct FpsController {
    mode: FpsMode,
    current_fps: u32,
    stable_since: Option<Instant>,
    low_delivered_since: Option<Instant>,
    drops: u32,
    backoff_until: Option<Instant>,
}

impl FpsController {
    pub fn new(mode: FpsMode) -> Self {
        Self {
            mode,
            current_fps: mode.initial_fps(),
            stable_since: None,
            low_delivered_since: None,
            drops: 0,
            backoff_until: None,
        }
    }

    pub fn mode(&self) -> FpsMode {
        self.mode
    }

    pub fn current_fps(&self) -> u32 {
        self.current_fps
    }

    pub fn evaluate(&mut self, now: Instant, input: FpsMetrics) -> Option<u32> {
        match self.mode {
            FpsMode::Fixed30 | FpsMode::Fixed60 => return None,
            FpsMode::Auto => {}
        }
        let before = self.current_fps;

        if input.max_queue_ms > 100
            || input.max_loss >= 0.02
            || input.avg_encode_ms > 15.0
        {
            self.step_down(now);
        } else if self.low_delivered_sustained(now, &input) {
            self.step_down(now);
        } else if self.rise_ready(now, &input) {
            self.step_up(now);
        } else {
            self.track_stable(now, &input);
        }

        (self.current_fps != before).then_some(self.current_fps)
    }

    /// Queda por FPS entregue baixo só se encode, fila ou perda indicarem gargalo.
    fn low_delivered_sustained(&mut self, now: Instant, input: &FpsMetrics) -> bool {
        if !Self::delivered_shortfall_is_bottleneck(input) {
            self.low_delivered_since = None;
            return false;
        }
        let floor = (self.current_fps as f64) * 0.75;
        if input.delivered_fps < floor {
            let since = *self.low_delivered_since.get_or_insert(now);
            if now.saturating_duration_since(since) >= LOW_FPS_HOLD {
                self.low_delivered_since = None;
                return true;
            }
        } else {
            self.low_delivered_since = None;
        }
        false
    }

    fn delivered_shortfall_is_bottleneck(input: &FpsMetrics) -> bool {
        input.avg_encode_ms > 10.0 || input.max_queue_ms > 50 || input.max_loss >= 0.01
    }

    fn track_stable(&mut self, now: Instant, input: &FpsMetrics) {
        if self.rise_conditions(input) && !self.in_backoff(now) && input.connected_viewers > 0 {
            self.stable_since.get_or_insert(now);
        } else {
            self.stable_since = None;
        }
    }

    fn rise_ready(&self, now: Instant, input: &FpsMetrics) -> bool {
        if input.connected_viewers == 0 || self.in_backoff(now) || !self.rise_conditions(input) {
            return false;
        }
        self.stable_since
            .is_some_and(|since| now.saturating_duration_since(since) >= STABLE_RISE)
    }

    fn in_backoff(&self, now: Instant) -> bool {
        self.backoff_until.is_some_and(|until| now < until)
    }

    fn rise_conditions(&self, input: &FpsMetrics) -> bool {
        let current = self.current_fps as f64;
        let Some(next) = self.next_fps() else {
            return false;
        };
        let min_bps = min_bps_for_step(next);
        input.delivered_fps >= current * 0.80
            && input.max_queue_ms <= 40
            && input.max_loss < 0.01
            && input.avg_encode_ms < 12.0
            && input.applied_bps >= min_bps
    }

    fn step_index(&self) -> usize {
        FPS_STEPS
            .iter()
            .position(|fps| *fps == self.current_fps)
            .unwrap_or(0)
    }

    fn next_fps(&self) -> Option<u32> {
        let idx = self.step_index();
        FPS_STEPS.get(idx + 1).copied()
    }

    fn step_down(&mut self, now: Instant) {
        let idx = self.step_index();
        if idx == 0 {
            return;
        }
        self.current_fps = FPS_STEPS[idx - 1];
        self.drops = self.drops.saturating_add(1);
        let backoff_secs = 20_u64 * u64::from(self.drops.min(3));
        self.backoff_until = Some(now + Duration::from_secs(backoff_secs));
        self.stable_since = Some(now);
        self.low_delivered_since = None;
    }

    fn step_up(&mut self, now: Instant) {
        let idx = self.step_index();
        if idx + 1 >= FPS_STEPS.len() {
            return;
        }
        self.current_fps = FPS_STEPS[idx + 1];
        self.stable_since = Some(now);
        self.low_delivered_since = None;
    }
}

pub fn min_bps_for_step(fps: u32) -> i64 {
    match fps {
        40 => 6_000_000,
        48 => 8_000_000,
        60 => 10_000_000,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn healthy_at(fps: u32, applied_bps: i64) -> FpsMetrics {
        FpsMetrics {
            connected_viewers: 1,
            delivered_fps: f64::from(fps) * 0.85,
            avg_encode_ms: 8.0,
            max_queue_ms: 10,
            max_loss: 0.0,
            applied_bps,
        }
    }

    #[test]
    fn auto_starts_at_sixty_and_never_rises_further() {
        let ctrl = FpsController::new(FpsMode::Auto);
        assert_eq!(ctrl.current_fps(), 60);
        let mut ctrl = ctrl;
        let now = Instant::now();
        assert_eq!(ctrl.evaluate(now, healthy_at(60, 12_000_000)), None);
        assert_eq!(ctrl.current_fps(), 60);
    }

    #[test]
    fn auto_steps_down_the_ladder_on_pressure() {
        let mut ctrl = FpsController::new(FpsMode::Auto);
        assert_eq!(ctrl.current_fps(), 60);
        let now = Instant::now();
        for (from, to) in [(60, 48), (48, 40), (40, 30)] {
            ctrl.current_fps = from;
            assert_eq!(
                ctrl.evaluate(
                    now,
                    FpsMetrics {
                        connected_viewers: 1,
                        delivered_fps: f64::from(from) * 0.95,
                        avg_encode_ms: 16.0,
                        max_queue_ms: 10,
                        max_loss: 0.0,
                        applied_bps: 12_000_000,
                    },
                ),
                Some(to),
            );
        }
    }

    #[test]
    fn auto_recovers_up_after_backoff_with_hysteresis() {
        let mut ctrl = FpsController::new(FpsMode::Auto);
        let now = Instant::now();
        ctrl.current_fps = 30;
        ctrl.backoff_until = Some(now + Duration::from_secs(20));
        let mut promote_at = now + Duration::from_secs(21);
        for (expected, applied) in [(40, 6_000_000), (48, 8_000_000), (60, 10_000_000)] {
            ctrl.stable_since = Some(promote_at);
            promote_at += STABLE_RISE;
            assert_eq!(
                ctrl.evaluate(promote_at, healthy_at(ctrl.current_fps(), applied)),
                Some(expected),
            );
        }
    }

    #[test]
    fn drops_immediately_on_queue_or_encode() {
        let mut ctrl = FpsController::new(FpsMode::Auto);
        assert_eq!(ctrl.current_fps(), 60);
        let now = Instant::now();
        assert_eq!(
            ctrl.evaluate(
                now,
                FpsMetrics {
                    connected_viewers: 1,
                    delivered_fps: 58.0,
                    avg_encode_ms: 8.0,
                    max_queue_ms: 101,
                    max_loss: 0.0,
                    applied_bps: 12_000_000,
                },
            ),
            Some(48)
        );
        assert_eq!(ctrl.drops, 1);
        assert!(ctrl.backoff_until.is_some());
    }

    #[test]
    fn sustained_low_delivered_fps_drops_after_three_seconds() {
        let mut ctrl = FpsController::new(FpsMode::Auto);
        ctrl.current_fps = 40;
        let start = Instant::now();
        let weak = FpsMetrics {
            connected_viewers: 1,
            delivered_fps: 20.0,
            avg_encode_ms: 11.0,
            max_queue_ms: 10,
            max_loss: 0.0,
            applied_bps: 8_000_000,
        };
        assert_eq!(ctrl.evaluate(start, weak), None);
        let later = start + LOW_FPS_HOLD;
        assert_eq!(ctrl.evaluate(later, weak), Some(30));
    }

    #[test]
    fn fixed_modes_never_change() {
        let mut thirty = FpsController::new(FpsMode::Fixed30);
        let mut sixty = FpsController::new(FpsMode::Fixed60);
        let input = FpsMetrics {
            connected_viewers: 0,
            delivered_fps: 0.0,
            avg_encode_ms: 99.0,
            max_queue_ms: 500,
            max_loss: 1.0,
            applied_bps: 0,
        };
        let now = Instant::now();
        assert_eq!(thirty.evaluate(now, input), None);
        assert_eq!(sixty.evaluate(now, input), None);
        assert_eq!(thirty.current_fps(), 30);
        assert_eq!(sixty.current_fps(), 60);
    }

    #[test]
    fn rise_blocked_during_backoff() {
        let mut ctrl = FpsController::new(FpsMode::Auto);
        ctrl.current_fps = 48;
        let now = Instant::now();
        assert_eq!(
            ctrl.evaluate(
                now,
                FpsMetrics {
                    connected_viewers: 1,
                    delivered_fps: 46.0,
                    avg_encode_ms: 8.0,
                    max_queue_ms: 120,
                    max_loss: 0.0,
                    applied_bps: 10_000_000,
                },
            ),
            Some(40)
        );
        ctrl.stable_since = Some(now);
        let later = now + STABLE_RISE;
        assert_eq!(ctrl.evaluate(later, healthy_at(40, 8_000_000)), None);
        let after_backoff = now + Duration::from_secs(61);
        ctrl.stable_since = Some(after_backoff);
        let promote_at = after_backoff + STABLE_RISE;
        assert_eq!(
            ctrl.evaluate(promote_at, healthy_at(40, 8_000_000)),
            Some(48)
        );
    }
}