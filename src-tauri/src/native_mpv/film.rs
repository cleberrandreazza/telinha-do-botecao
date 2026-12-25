//! Qualidade do filme no libmpv: opções de imagem (quadros originais, sem interpolação) e
//! o `QualityGuard`, que reduz o trabalho do vídeo quando o mpv perde quadros.
#![cfg_attr(not(windows), allow(dead_code))]

use std::time::Instant;

/// Imagem melhor, sem interpolação: o mpv mostra os quadros originais do arquivo.
pub(super) const FILM_OPTIONS: &[(&str, &str)] = &[
    ("vo", "gpu-next"),
    ("gpu-context", "d3d11"),
    ("scale", "ewa_lanczossharp"),
    ("cscale", "spline36"),
    ("dscale", "mitchell"),
    ("correct-downscaling", "yes"),
    ("linear-downscaling", "yes"),
    ("sigmoid-upscaling", "yes"),
    ("deband", "yes"),
    ("dither-depth", "auto"),
    ("interpolation", "no"),
    // Medido em 2026-12-25 com monitores de 240 e 60 Hz juntos: `display-resample` segue o monitor
    // de 240 e tira do ritmo mais de 240 quadros em 12 s nos de 60; `audio` não atrasou nenhum.
    ("video-sync", "audio"),
];

/// Passo mais leve, aplicado por propriedade quando a janela ruim se repete.
pub(super) const LIGHTER_PROPERTIES: &[(&str, &str)] =
    &[("scale", "spline36"), ("cscale", "bilinear"), ("deband", "no")];

/// Aplica as opções de imagem. Opção recusada só gera aviso: o filme segue.
pub(super) fn apply_options(mut set: impl FnMut(&str, &str) -> i32) {
    for (name, value) in FILM_OPTIONS {
        let code = set(name, value);
        if code < 0 {
            eprintln!("[telinha] opção de filme recusada {name}={value}: código {code}");
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Step {
    Lighter,
}

/// Uma consulta do status: contadores acumulados do mpv e o estado de reprodução.
pub(super) struct Sample {
    pub playing: bool,
    pub time_pos: Option<f64>,
    pub drops: u64,
    pub delayed: u64,
    pub fps: f64,
}

const WINDOW_S: f64 = 10.0;
const QUIET_S: f64 = 5.0;
const MAX_BAD_RATIO: f64 = 0.05;
const DEFAULT_FPS: f64 = 24.0;
const JUMP_TOLERANCE_S: f64 = 1.0;

/// Conta quadros perdidos/atrasados em janelas de 10 s de reprodução e pede
/// `Lighter` na primeira janela ruim, uma única vez.
pub(super) struct QualityGuard {
    origin: Instant,
    window_start: Option<f64>,
    base: (u64, u64),
    last_now: Option<f64>,
    last_pos: Option<f64>,
    quiet: bool,
    ignore_until: f64,
    stage: u8,
}

impl QualityGuard {
    pub(super) fn new() -> Self {
        Self {
            origin: Instant::now(),
            window_start: None,
            base: (0, 0),
            last_now: None,
            last_pos: None,
            quiet: true,
            ignore_until: 0.0,
            stage: 0,
        }
    }

    /// Relógio real; `observe` recebe o tempo por parâmetro para os testes.
    pub(super) fn tick(&mut self, sample: &Sample) -> Option<Step> {
        let now = self.origin.elapsed().as_secs_f64();
        self.observe(now, sample)
    }

    pub(super) fn observe(&mut self, now: f64, s: &Sample) -> Option<Step> {
        let jumped = self.jumped(now, s);
        self.last_now = Some(now);
        self.last_pos = s.time_pos;
        if !s.playing || jumped {
            // Pausa, buffering ou salto: zera a janela e ignora os próximos 5 s de reprodução.
            self.window_start = None;
            self.quiet = true;
            return None;
        }
        if self.quiet {
            self.quiet = false;
            self.ignore_until = now + QUIET_S;
        }
        if now < self.ignore_until {
            self.window_start = None;
            return None;
        }
        let cur = (s.drops, s.delayed);
        let start = match self.window_start {
            Some(start) if cur.0 >= self.base.0 && cur.1 >= self.base.1 => start,
            _ => {
                self.begin(now, cur);
                return None;
            }
        };
        let elapsed = now - start;
        if elapsed < WINDOW_S {
            return None;
        }
        let fps = if s.fps.is_finite() && s.fps > 0.0 { s.fps } else { DEFAULT_FPS };
        let expected = elapsed * fps;
        let bad = ((cur.0 - self.base.0) + (cur.1 - self.base.1)) as f64;
        self.begin(now, cur);
        if bad > MAX_BAD_RATIO * expected {
            return self.escalate();
        }
        None
    }

    fn begin(&mut self, now: f64, counters: (u64, u64)) {
        self.window_start = Some(now);
        self.base = counters;
    }

    fn escalate(&mut self) -> Option<Step> {
        let step = match self.stage {
            0 => Step::Lighter,
            _ => return None,
        };
        self.stage += 1;
        Some(step)
    }

    /// Salto de posição: o tempo do filme andou bem diferente do relógio.
    fn jumped(&self, now: f64, s: &Sample) -> bool {
        match (self.last_now, self.last_pos, s.time_pos) {
            (Some(last_now), Some(last_pos), Some(pos)) if s.playing => {
                ((pos - last_pos) - (now - last_now)).abs() > JUMP_TOLERANCE_S
            }
            _ => false,
        }
    }
}

#[cfg(windows)]
pub(super) fn tick_quality(instance: &super::MpvInstance, playing: bool, time_pos: Option<f64>) {
    let read_u64 = |name: &str| {
        super::read_property(instance, name).ok().flatten().and_then(|v| v.parse::<u64>().ok())
    };
    let (Some(drops), Some(delayed)) = (read_u64("frame-drop-count"), read_u64("vo-delayed-frame-count")) else {
        return;
    };
    let fps = super::read_property(instance, "container-fps")
        .ok()
        .flatten()
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(DEFAULT_FPS);
    let Ok(mut guard) = instance.quality.lock() else { return };
    let sample = Sample { playing, time_pos, drops, delayed, fps };
    let props: &[(&str, &str)] = match guard.tick(&sample) {
        Some(Step::Lighter) => LIGHTER_PROPERTIES,
        None => return,
    };
    for (name, value) in props {
        let (Ok(name), Ok(value)) = (std::ffi::CString::new(*name), std::ffi::CString::new(*value)) else { continue };
        let code = unsafe { (instance.api.set_property_string)(instance.handle, name.as_ptr(), value.as_ptr()) };
        if code < 0 {
            eprintln!("[telinha] ajuste de qualidade recusado: código {code}");
        }
    }
}

#[cfg(test)]
#[path = "film_tests.rs"]
mod tests;
