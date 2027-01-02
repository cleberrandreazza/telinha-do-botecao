//! Áudio da etapa `webrtc`: loopback do Windows -> quadros de 20 ms -> Opus -> str0m.
//!
//! O áudio é uma sequência contínua de amostras. Cada quadro de 960 amostras leva o RTP
//! do anterior mais 960, e nenhuma amostra sai ou entra por causa do timestamp de um
//! bloco: o relógio da placa de som contra o QPC varia alguns milissegundos de bloco para
//! bloco, e recortar por essa variação cortava o som e o preenchia com silêncio (estalos).
//!
//! O timestamp de captura (`pu64QPCPosition` do `GetBuffer`, em 100 ns) serve a outra coisa:
//! o `wallclock` que o str0m usa nos Sender Reports. O `ClockFit` ajusta uma reta
//! "índice da amostra -> QPC" sobre uma janela de 30 s de blocos. A reta suaviza o
//! jitter e carrega a deriva da placa (dezenas de ppm, limitada a ±100); ela chega ao
//! navegador pelos Sender Reports, e o navegador corrige a sincronia. As amostras ficam
//! como estão.
//!
//! Um bloco a mais de 15 ms da reta abre um trecho novo na janela. Se os seguintes
//! concordam com ele, é um salto do timestamp (`salto_ms`): o trecho novo tem o seu
//! deslocamento e a inclinação continua a mesma. Se voltam à reta antiga, era um pico
//! isolado, e o trecho é desfeito. Sem isso, a regressão lia o degrau como deriva e
//! saturava.
//!
//! Silêncio só entra em lacuna real: o bloco seguinte mais de 40 ms atrasado em relação
//! a quando era esperado (a chegada do anterior mais a duração dele). A lacuna fecha
//! quando o próximo bloco chega, e o timestamp dele, comparado com a reta de antes da
//! lacuna, diz o que foi:
//!
//! - `silencio_sem_fonte`: o QPC do bloco pulou (o WASAPI não entrega bloco com nada
//!   tocando). O silêncio é completado até o tamanho do buraco, para o RTP continuar
//!   acompanhando o tempo real;
//! - `lacuna`: o QPC do bloco é o esperado. Havia áudio e os dados atrasaram; o silêncio
//!   já enviado fica, e o som atrasado segue depois dele.
//!
//! Enquanto a lacuna está aberta o silêncio conta como `silencio_sem_fonte`, que é o caso
//! comum. Se o bloco seguinte mostrar atraso, a conta passa para `lacuna`.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::native_stream::clock::{frames_to_span, qpc_now_100ns, span_to_frames, ticks_at, MediaClock, AUDIO_RATE};
use crate::native_stream::loopback::{self, LoopbackStream, PcmChunk, PCM_QUEUE};
use super::audio_switch::{self, Capture, Command, SwitchThread};
use crate::native_stream::schedule::AudioSource;
use crate::native_stream::opus::{OpusEncoder, CHANNELS, FRAME_SAMPLES};

/// 20 ms em unidades de 100 ns.
pub const FRAME_100NS: i64 = 200_000;
/// Bloco seguinte atrasado mais que isto em relação ao esperado: a lacuna abre e entra
/// silêncio (40 ms).
pub const GAP_100NS: i64 = 400_000;
/// Depois de uma lacuna, o QPC do bloco que passa disto da reta é um buraco na fonte
/// (20 ms); abaixo, os dados só atrasaram.
pub const SOURCE_HOLE_100NS: i64 = 200_000;
/// Sem lacuna, um bloco a mais que isto da reta (1 s) é salto de relógio: a reta recomeça.
pub const RESYNC_100NS: i64 = 10_000_000;
/// Quadros de silêncio emitidos de uma vez. Uma parada maior (suspensão do PC) avança o
/// RTP sem gerar milhares de pacotes.
pub const MAX_SILENCE_BURST: u64 = 50;
/// Janela do ajuste: 30 s de amostras.
const FIT_WINDOW_SAMPLES: u64 = AUDIO_RATE * 30;
/// A inclinação só é estimada com pelo menos 4 s de janela. Antes disso vale a última (1,0).
const FIT_MIN_SPAN_100NS: f64 = 40_000_000.0;
/// Deriva de relógio de placa é de dezenas de ppm; 100 ppm é folga.
const FIT_MAX_SLOPE_ERROR: f64 = 100e-6;
/// Bloco a mais que isto da reta (15 ms) fica fora do ajuste: é pico ou começo de salto.
pub const STEP_100NS: i64 = 150_000;
/// Blocos seguintes que confirmam um salto e refinam o tamanho dele (~100 ms).
const STEP_CONFIRM_POINTS: usize = 5;
/// 100 ns por amostra a 48 kHz.
const UNITS_PER_SAMPLE: f64 = 10_000_000.0 / AUDIO_RATE as f64;
const FRAME_VALUES: usize = FRAME_SAMPLES * CHANNELS;

/// Contadores lidos pela thread do str0m no log por segundo. "Amostras" são amostras por
/// canal (um quadro de 20 ms tem 960).
#[derive(Default)]
pub struct AudioCounters {
    pub opus_frames: AtomicU64,
    pub opus_bytes: AtomicU64,
    /// Amostras de blocos que não couberam na fila (~100 ms) entre o loopback e a thread
    /// de áudio. É o único descarte: a latência não cresce, e o corte é contado.
    pub queue_dropped: AtomicU64,
    /// Vezes que o Opus falhou num quadro e o encoder foi reaberto.
    pub encoder_restarts: AtomicU64,
    /// Silêncio inserido porque o loopback não entregou bloco (nada tocando).
    pub silence_no_source: AtomicU64,
    /// Silêncio inserido porque havia áudio e os dados atrasaram.
    pub gap: AtomicU64,
    pub resyncs: AtomicU64,
    /// Saltos do timestamp absorvidos como deslocamento único.
    pub steps: AtomicU64,
    /// Blocos isolados a mais de 15 ms da reta, deixados fora do ajuste.
    pub spikes: AtomicU64,
    /// Deriva estimada da placa de som contra o QPC, em ppm (positivo: a placa é lenta).
    pub drift_ppm: AtomicI64,
    /// Menor e maior bloco que o loopback entregou, em amostras (0: nenhum ainda).
    pub block_min: AtomicU64,
    pub block_max: AtomicU64,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TimelineStats {
    pub frames: u64,
    pub no_source: u64,
    pub gap: u64,
    pub resyncs: u64,
    pub steps: u64,
    pub spikes: u64,
    pub block_min: u64,
    pub block_max: u64,
}

/// O que a linha do tempo tem para o log além dos contadores.
#[derive(Debug, Clone, PartialEq)]
pub enum TimelineEvent {
    /// Salto confirmado do timestamp, em 100 ns, e a deriva estimada naquele momento.
    Step { offset_100ns: i64, drift_ppm: f64 },
    /// Lacuna com os dados atrasados: quanto o bloco chegou depois do esperado, o silêncio
    /// que entrou e o tamanho do bloco que a fechou.
    Gap { late_100ns: i64, silence: u64, block_frames: u64 },
}

/// O que um ponto novo fez com a reta.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FitEvent {
    /// O ponto saiu da reta e abriu um trecho novo, à espera de confirmação.
    StepStarted,
    /// Os pontos seguintes confirmaram o salto; o tamanho dele, em 100 ns.
    StepConfirmed(i64),
    /// Os pontos seguintes voltaram à reta antiga: o trecho novo foi desfeito.
    Spike,
}

/// Salto ainda sem confirmação: os últimos `points` pontos da janela são o trecho novo.
#[derive(Debug, Clone, Copy)]
struct StepCandidate {
    start_index: u64,
    points: usize,
}

/// Médias de um trecho entre saltos, a partir de `x0` e `y0`.
#[derive(Debug, Clone, Copy)]
struct Segment {
    id: u32,
    mean_dx: f64,
    mean_dy: f64,
}

/// Reta "índice da amostra de saída -> QPC (100 ns)", ajustada por mínimos quadrados sobre
/// uma janela de blocos. A janela é dividida em trechos pelos saltos do timestamp: a
/// inclinação é uma só, estimada dentro de cada trecho, e cada trecho tem o seu
/// deslocamento. Assim um salto mal medido nos primeiros pontos não vira inclinação, e o
/// tamanho dele se refina com todos os pontos que vêm depois. Os índices e o QPC são
/// medidos a partir do primeiro ponto da janela, para a conta em `f64` não perder precisão
/// com horas de QPC.
#[derive(Debug, Clone)]
pub struct ClockFit {
    /// Índice, QPC e trecho de cada bloco. Os trechos são contíguos e crescentes.
    points: VecDeque<(u64, i64, u32)>,
    /// QPC avançado por unidade de tempo de amostra; 1,0 é a placa igual ao QPC.
    slope: f64,
    x0: u64,
    y0: i64,
    segments: Vec<Segment>,
    segment: u32,
    candidate: Option<StepCandidate>,
}

impl ClockFit {
    pub fn new() -> Self {
        Self {
            points: VecDeque::new(),
            slope: 1.0,
            x0: 0,
            y0: 0,
            segments: Vec::new(),
            segment: 0,
            candidate: None,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.points.is_empty()
    }

    /// Esquece os pontos e guarda a inclinação: a deriva da placa é propriedade do clock
    /// dela, não de uma lacuna.
    pub fn clear(&mut self) {
        self.points.clear();
        self.segments.clear();
        self.candidate = None;
    }

    /// Recomeça a janela neste ponto (depois de uma lacuna ou de um salto de relógio).
    pub fn rebase(&mut self, index: u64, qpc_100ns: i64) {
        self.clear();
        self.add(index, qpc_100ns);
    }

    /// Ponto novo com rejeição: a mais de `STEP_100NS` da reta, abre um trecho novo (ou
    /// desfaz o que estava aberto) em vez de entrar no trecho atual.
    pub fn observe(&mut self, index: u64, qpc_100ns: i64) -> Option<FitEvent> {
        if self.points.is_empty() {
            self.add(index, qpc_100ns);
            return None;
        }
        let residual = qpc_100ns - self.predict(index);
        let Some(mut candidate) = self.candidate.take() else {
            if residual.abs() <= STEP_100NS {
                self.add(index, qpc_100ns);
                return None;
            }
            self.start_step(index, qpc_100ns);
            return Some(FitEvent::StepStarted);
        };
        let previous = self.segment.wrapping_sub(1);
        // Distância ao trecho de antes do salto.
        let before = self
            .predict_in(previous, index)
            .map_or(i64::MAX, |predicted| qpc_100ns - predicted);
        if residual.abs() <= STEP_100NS && residual.abs() <= before.abs() {
            self.add(index, qpc_100ns);
            candidate.points += 1;
            if candidate.points > STEP_CONFIRM_POINTS {
                let start = candidate.start_index;
                let offset = self.predict(start) - self.predict_in(previous, start).unwrap_or(self.predict(start));
                return Some(FitEvent::StepConfirmed(offset));
            }
            self.candidate = Some(candidate);
            return None;
        }
        while self.points.len() > 1 && self.points.back().is_some_and(|point| point.2 == self.segment) {
            self.points.pop_back();
        }
        self.segment = previous;
        self.refit();
        if before.abs() <= STEP_100NS {
            self.add(index, qpc_100ns);
        } else {
            self.start_step(index, qpc_100ns);
        }
        Some(FitEvent::Spike)
    }

    fn start_step(&mut self, index: u64, qpc_100ns: i64) {
        self.segment = self.segment.wrapping_add(1);
        self.add(index, qpc_100ns);
        self.candidate = Some(StepCandidate {
            start_index: index,
            points: 1,
        });
    }

    pub fn add(&mut self, index: u64, qpc_100ns: i64) {
        self.points.push_back((index, qpc_100ns, self.segment));
        while let Some(&(first, _, _)) = self.points.front() {
            if index.saturating_sub(first) > FIT_WINDOW_SAMPLES {
                self.points.pop_front();
            } else {
                break;
            }
        }
        self.refit();
    }

    fn refit(&mut self) {
        self.segments.clear();
        let Some(&(x0, y0, _)) = self.points.front() else {
            return;
        };
        // Somas por trecho: id, soma dx, soma dy, pontos, primeiro e último índice.
        let mut sums: Vec<(u32, f64, f64, usize, u64, u64)> = Vec::new();
        for &(x, y, id) in &self.points {
            let dx = x.saturating_sub(x0) as f64;
            let dy = (y - y0) as f64;
            match sums.last_mut() {
                Some(sum) if sum.0 == id => {
                    sum.1 += dx;
                    sum.2 += dy;
                    sum.3 += 1;
                    sum.5 = x;
                }
                _ => sums.push((id, dx, dy, 1, x, x)),
            }
        }
        self.segments.extend(sums.iter().map(|&(id, sum_x, sum_y, count, _, _)| Segment {
            id,
            mean_dx: sum_x / count as f64,
            mean_dy: sum_y / count as f64,
        }));
        let (mut sxx, mut sxy) = (0.0, 0.0);
        let mut k = 0;
        for &(x, y, id) in &self.points {
            if self.segments[k].id != id {
                k += 1;
            }
            let segment = self.segments[k];
            let dx = (x.saturating_sub(x0) as f64 - segment.mean_dx) * UNITS_PER_SAMPLE;
            let dy = (y - y0) as f64 - segment.mean_dy;
            sxx += dx * dx;
            sxy += dx * dy;
        }
        let longest = sums
            .iter()
            .map(|&(_, _, _, _, first, last)| last.saturating_sub(first))
            .max()
            .unwrap_or(0) as f64
            * UNITS_PER_SAMPLE;
        if longest >= FIT_MIN_SPAN_100NS && sxx > 0.0 {
            self.slope = (sxy / sxx).clamp(1.0 - FIT_MAX_SLOPE_ERROR, 1.0 + FIT_MAX_SLOPE_ERROR);
        }
        self.x0 = x0;
        self.y0 = y0;
    }

    fn predict_in(&self, id: u32, index: u64) -> Option<i64> {
        let segment = self.segments.iter().rev().find(|segment| segment.id == id)?;
        let dx = index as f64 - (self.x0 as f64 + segment.mean_dx);
        Some((self.y0 as f64 + segment.mean_dy + dx * UNITS_PER_SAMPLE * self.slope).round() as i64)
    }

    /// QPC estimado da amostra de saída `index`, pelo trecho atual. Com a janela vazia
    /// devolve zero.
    pub fn predict(&self, index: u64) -> i64 {
        self.segments
            .last()
            .and_then(|segment| self.predict_in(segment.id, index))
            .unwrap_or(0)
    }

    /// Deriva da placa contra o QPC, em ppm. Positivo: a placa corre mais devagar que o QPC.
    pub fn drift_ppm(&self) -> f64 {
        (self.slope - 1.0) * 1e6
    }
}

impl Default for ClockFit {
    fn default() -> Self {
        Self::new()
    }
}

/// Um quadro de 20 ms pronto para o Opus.
#[derive(Debug, Clone, PartialEq)]
pub struct TimedFrame {
    /// QPC (100 ns) estimado da primeira amostra, pela reta suavizada. É o `wallclock`.
    pub capture_100ns: i64,
    pub rtp_ticks: u64,
    pub samples: Vec<f32>,
}

/// Lacuna aberta: o silêncio que já saiu e de onde ela começou.
#[derive(Debug, Clone, Copy)]
struct Spell {
    /// Índice de saída em que a lacuna começou, antes de completar o quadro parcial.
    start_index: u64,
    /// Amostras de silêncio já emitidas nesta lacuna.
    silence: u64,
    frames: u64,
    /// QPC em que o bloco que não veio era esperado.
    due_100ns: i64,
}

pub struct AudioTimeline {
    origin_100ns: i64,
    fifo: VecDeque<f32>,
    /// Amostras por canal já entregues em quadros, silêncio incluído.
    emitted: u64,
    fit: ClockFit,
    started: bool,
    /// Primeira vez que o relógio passou por aqui sem nenhum bloco, para iniciar a linha do
    /// tempo no silêncio quando o loopback nunca entrega.
    armed_at: Option<i64>,
    /// QPC em que o próximo bloco é esperado: a chegada do último mais a duração dele.
    due_100ns: i64,
    spell: Option<Spell>,
    next_ticks: Option<u64>,
    last_capture: Option<i64>,
    frames: u64,
    settled_no_source: u64,
    pending_no_source: u64,
    gap: u64,
    resyncs: u64,
    steps: u64,
    spikes: u64,
    block_min: Option<u64>,
    block_max: u64,
    events: Vec<TimelineEvent>,
}

impl AudioTimeline {
    pub fn new(origin_100ns: i64) -> Self {
        Self {
            origin_100ns,
            fifo: VecDeque::new(),
            emitted: 0,
            fit: ClockFit::new(),
            started: false,
            armed_at: None,
            due_100ns: 0,
            spell: None,
            next_ticks: None,
            last_capture: None,
            frames: 0,
            settled_no_source: 0,
            pending_no_source: 0,
            gap: 0,
            resyncs: 0,
            steps: 0,
            spikes: 0,
            block_min: None,
            block_max: 0,
            events: Vec::new(),
        }
    }

    pub fn stats(&self) -> TimelineStats {
        TimelineStats {
            frames: self.frames,
            no_source: self.settled_no_source + self.pending_no_source,
            gap: self.gap,
            resyncs: self.resyncs,
            steps: self.steps,
            spikes: self.spikes,
            block_min: self.block_min.unwrap_or(0),
            block_max: self.block_max,
        }
    }

    /// Eventos desde a última chamada, para o log.
    pub fn take_events(&mut self) -> Vec<TimelineEvent> {
        std::mem::take(&mut self.events)
    }

    pub fn drift_ppm(&self) -> f64 {
        self.fit.drift_ppm()
    }

    /// Recomeça do próximo bloco: espectador novo, ou ninguém assistindo. Os contadores
    /// ficam, e a deriva já estimada também.
    pub fn reset(&mut self) {
        if let Some(spell) = self.spell.take() {
            self.pending_no_source -= spell.silence;
            self.settled_no_source += spell.silence;
        }
        self.fifo.clear();
        self.emitted = 0;
        self.fit.clear();
        self.started = false;
        self.armed_at = None;
        self.next_ticks = None;
        self.last_capture = None;
    }

    fn fifo_frames(&self) -> u64 {
        (self.fifo.len() / CHANNELS) as u64
    }

    /// Entrega um bloco do loopback. `capture_100ns` é o QPC da primeira amostra, do
    /// WASAPI; `now_100ns` é a hora em que o bloco foi processado. Os quadros completos
    /// saem em `out`. Nenhuma amostra do bloco é descartada.
    pub fn push(&mut self, capture_100ns: i64, samples: &[f32], now_100ns: i64, out: &mut Vec<TimedFrame>) {
        let frames_in = samples.len() / CHANNELS;
        if frames_in == 0 {
            return;
        }
        let samples = &samples[..frames_in * CHANNELS];
        let block = frames_in as u64;
        self.block_min = Some(self.block_min.map_or(block, |min| min.min(block)));
        self.block_max = self.block_max.max(block);
        if !self.started {
            self.started = true;
            self.fit.rebase(self.emitted + self.fifo_frames(), capture_100ns);
        } else if let Some(spell) = self.spell.take() {
            self.close_spell(spell, capture_100ns, now_100ns, block);
            self.fit.rebase(self.emitted + self.fifo_frames(), capture_100ns);
            self.last_capture = None;
        } else {
            let index = self.emitted + self.fifo_frames();
            if self.fit.is_empty() || (capture_100ns - self.fit.predict(index)).abs() > RESYNC_100NS {
                if !self.fit.is_empty() {
                    self.resyncs += 1;
                }
                self.fit.rebase(index, capture_100ns);
                self.last_capture = None;
            } else {
                match self.fit.observe(index, capture_100ns) {
                    None => {}
                    Some(FitEvent::StepConfirmed(offset_100ns)) => {
                        self.steps += 1;
                        self.events.push(TimelineEvent::Step {
                            offset_100ns,
                            drift_ppm: self.fit.drift_ppm(),
                        });
                    }
                    Some(event) => {
                        if event == FitEvent::Spike {
                            self.spikes += 1;
                        }
                        // O wallclock acompanha o deslocamento, inclusive para trás.
                        self.last_capture = None;
                    }
                }
            }
        }
        self.fifo.extend(samples);
        self.due_100ns = now_100ns + frames_to_span(block);
        self.drain(out);
    }

    /// Fecha a lacuna com o QPC do primeiro bloco depois dela.
    fn close_spell(&mut self, spell: Spell, capture_100ns: i64, now_100ns: i64, block: u64) {
        // O QPC que o bloco teria se nada tivesse faltado, pela reta de antes da lacuna.
        let continuity = self.fit.predict(spell.start_index);
        let delta = capture_100ns - continuity;
        self.pending_no_source -= spell.silence;
        if delta > SOURCE_HOLE_100NS {
            let hole = span_to_frames(delta);
            let top_up = hole.saturating_sub(spell.silence);
            self.fifo.extend(std::iter::repeat(0.0).take(top_up as usize * CHANNELS));
            self.settled_no_source += spell.silence + top_up;
        } else {
            self.gap += spell.silence;
            self.events.push(TimelineEvent::Gap {
                late_100ns: now_100ns - spell.due_100ns,
                silence: spell.silence,
                block_frames: block,
            });
        }
    }

    /// Chamado com o QPC de agora, várias vezes por quadro. Com o bloco seguinte mais de
    /// 40 ms atrasado, completa com silêncio, um quadro a cada 20 ms de atraso.
    pub fn tick(&mut self, now_100ns: i64, out: &mut Vec<TimedFrame>) {
        if !self.started {
            let armed = *self.armed_at.get_or_insert(now_100ns);
            if now_100ns - armed < GAP_100NS {
                return;
            }
            // Nenhum bloco desde a conexão: a linha do tempo começa no silêncio.
            self.started = true;
            self.fit.rebase(0, armed);
            self.due_100ns = armed;
        }
        let late = now_100ns - self.due_100ns;
        if late < GAP_100NS {
            return;
        }
        let due = ((late - GAP_100NS) / FRAME_100NS) as u64 + 1;
        let mut spell = self.spell.unwrap_or(Spell {
            start_index: self.emitted + self.fifo_frames(),
            silence: 0,
            frames: 0,
            due_100ns: self.due_100ns,
        });
        let mut todo = due.saturating_sub(spell.frames);
        while todo > 0 {
            if todo > MAX_SILENCE_BURST && self.fifo.is_empty() {
                let skip = todo - MAX_SILENCE_BURST;
                self.skip_silence(skip);
                let samples = skip * FRAME_SAMPLES as u64;
                spell.silence += samples;
                spell.frames += skip;
                self.pending_no_source += samples;
                todo -= skip;
                continue;
            }
            // O primeiro quadro da lacuna fecha o que sobrou do bloco anterior.
            let pad = FRAME_SAMPLES as u64 - self.fifo_frames().min(FRAME_SAMPLES as u64);
            self.fifo.extend(std::iter::repeat(0.0).take(pad as usize * CHANNELS));
            self.emit(out);
            spell.silence += pad;
            spell.frames += 1;
            self.pending_no_source += pad;
            todo -= 1;
        }
        self.spell = Some(spell);
    }

    /// Avança o RTP e o índice sem gerar pacote (parada longa).
    fn skip_silence(&mut self, frames: u64) {
        let samples = frames * FRAME_SAMPLES as u64;
        let ticks = self.next_ticks.unwrap_or_else(|| {
            let capture = self.fit.predict(self.emitted);
            ticks_at(AUDIO_RATE, capture - self.origin_100ns)
        });
        self.next_ticks = Some(ticks + samples);
        self.emitted += samples;
    }

    fn drain(&mut self, out: &mut Vec<TimedFrame>) {
        while self.fifo.len() >= FRAME_VALUES {
            self.emit(out);
        }
    }

    fn emit(&mut self, out: &mut Vec<TimedFrame>) {
        let samples: Vec<f32> = self.fifo.drain(..FRAME_VALUES).collect();
        let predicted = self.fit.predict(self.emitted);
        let capture_100ns = match self.last_capture {
            Some(last) => predicted.max(last + 1),
            None => predicted,
        };
        self.last_capture = Some(capture_100ns);
        let rtp_ticks = self
            .next_ticks
            .unwrap_or_else(|| ticks_at(AUDIO_RATE, capture_100ns - self.origin_100ns));
        self.next_ticks = Some(rtp_ticks + FRAME_SAMPLES as u64);
        self.emitted += FRAME_SAMPLES as u64;
        self.frames += 1;
        out.push(TimedFrame {
            capture_100ns,
            rtp_ticks,
            samples,
        });
    }
}

/// Um pacote Opus, com o RTP e o wallclock da captura, para a thread do str0m.
pub struct AudioUnit {
    pub data: Vec<u8>,
    pub rtp_ticks: u64,
    pub wallclock: Instant,
}

/// O áudio em execução. Fica na thread que o criou, porque o stream do cpal não é `Send`.
pub struct AudioHandle {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    /// Dona da captura: troca a fonte e finaliza a captura atual. `None` no sintético.
    switch: Option<SwitchThread>,
    pub counters: Arc<AudioCounters>,
    /// Ligado pela thread do str0m enquanto há espectador conectado. Desligado, a
    /// captura roda mas nada é codificado nem enviado.
    pub active: Arc<AtomicBool>,
    pub description: String,
}

impl AudioHandle {
    pub fn finish(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // A thread de captura finaliza a fonte atual; a `run` sai pela flag.
        if let Some(switch) = self.switch.take() {
            switch.finish();
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }

    /// Canal para trocar a fonte enquanto a transmissão roda. `None` no áudio sintético.
    pub fn switch_commands(&self) -> Option<Sender<Command>> {
        self.switch.as_ref().map(|switch| switch.commands.clone())
    }
}

impl Drop for AudioHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Sem `finish`, a thread de captura ainda precisa sair (o `Stop` não bloqueia).
        if let Some(switch) = &self.switch {
            let _ = switch.commands.send(Command::Stop);
        }
    }
}

/// Uma captura aberta pelo `open_capture`: loopback do sistema ou do processo.
struct AudioCapture {
    /// Loopback do dispositivo (sistema ou tela). Soltar o stream encerra os callbacks.
    pump: Option<LoopbackStream>,
    /// Loopback por processo (janela), com a sua thread.
    #[cfg(windows)]
    process: Option<ProcessPump>,
    description: String,
}

impl Capture for AudioCapture {
    fn description(&self) -> String {
        self.description.clone()
    }

    fn finish(mut self) {
        drop(self.pump.take());
        #[cfg(windows)]
        if let Some(process) = self.process.take() {
            process.finish();
        }
    }
}

/// Áudio de uma janela: o loopback WASAPI do processo, o mesmo do app.
#[cfg(windows)]
struct ProcessPump {
    stop: Arc<AtomicBool>,
    pump: Option<crate::loopback::AudioPump>,
    bridge: Option<JoinHandle<()>>,
}

#[cfg(windows)]
impl ProcessPump {
    fn finish(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(pump) = self.pump.take() {
            pump.stop(&self.stop);
        }
        if let Some(bridge) = self.bridge.take() {
            let _ = bridge.join();
        }
    }
}

#[cfg(windows)]
fn start_process(
    kind: &str,
    window_id: u32,
    tx: mpsc::SyncSender<PcmChunk>,
    stop: Arc<AtomicBool>,
    counters: Arc<AudioCounters>,
) -> Result<ProcessPump, String> {
    let (pcm_tx, pcm_rx) = mpsc::sync_channel(PCM_QUEUE);
    let pump = crate::loopback::start_timed(kind, window_id, pcm_tx, Arc::clone(&stop))?;
    let bridge_stop = Arc::clone(&stop);
    let bridge_counters = Arc::clone(&counters);
    let bridge = thread::Builder::new()
        .name("native-stream-pcm".into())
        .spawn(move || {
            let mut warned = false;
            while let Ok(block) = pcm_rx.recv() {
                if bridge_stop.load(Ordering::SeqCst) {
                    break;
                }
                let frames = (block.samples.len() / 2) as u64;
                let capture_100ns = match block.qpc_100ns {
                    Some(qpc) => qpc,
                    None => {
                        if !warned {
                            warned = true;
                            eprintln!("[encode-poc] áudio sem pu64QPCPosition; o carimbo deste bloco é o QPC de agora.");
                        }
                        qpc_now_100ns()
                    }
                };
                let chunk = PcmChunk {
                    capture_100ns,
                    samples: block.samples,
                };
                match tx.try_send(chunk) {
                    Ok(()) => {}
                    Err(mpsc::TrySendError::Full(_)) => {
                        bridge_counters.queue_dropped.fetch_add(frames, Ordering::Relaxed);
                    }
                    Err(mpsc::TrySendError::Disconnected(_)) => break,
                }
            }
        })
        .map_err(|err| format!("thread do áudio da janela: {err}"))?;
    Ok(ProcessPump {
        stop,
        pump: Some(pump),
        bridge: Some(bridge),
    })
}

/// Abre o loopback e o Opus e liga a thread de áudio. Qualquer falha volta como erro: com
/// `--audio sistema` pedido, seguir mudo em silêncio esconderia o problema.
pub fn start(clock: MediaClock, units: Sender<AudioUnit>, bitrate_bps: i64) -> Result<AudioHandle, String> {
    start_source(clock, units, bitrate_bps, AudioSource::System)
}

/// Opus de silêncio contínuo para QA headless (`TELINHA_SYNTHETIC_HOST`).
pub fn start_synthetic_silence(
    clock: MediaClock,
    units: Sender<AudioUnit>,
    bitrate_bps: i64,
) -> Result<AudioHandle, String> {
    let mut encoder = OpusEncoder::open(bitrate_bps)?;
    let counters = Arc::new(AudioCounters::default());
    let active = Arc::new(AtomicBool::new(false));
    let stop = Arc::new(AtomicBool::new(false));
    let silence = vec![0f32; FRAME_SAMPLES * CHANNELS];
    let description = format!("QA silêncio | {}", OpusEncoder::describe(bitrate_bps));
    let thread = {
        let active = Arc::clone(&active);
        let stop = Arc::clone(&stop);
        let counters = Arc::clone(&counters);
        let units = units;
        thread::Builder::new()
            .name("encode-poc-audio-synthetic".into())
            .spawn(move || {
                let mut rtp_ticks = 0u64;
                while !stop.load(Ordering::SeqCst) {
                    thread::sleep(Duration::from_millis(20));
                    if !active.load(Ordering::SeqCst) {
                        rtp_ticks = 0;
                        continue;
                    }
                    let capture_100ns = qpc_now_100ns();
                    match encoder.encode(&silence) {
                        Ok(Some(data)) => {
                            counters.opus_frames.fetch_add(1, Ordering::Relaxed);
                            counters.opus_bytes.fetch_add(data.len() as u64, Ordering::Relaxed);
                            let unit = AudioUnit {
                                data,
                                rtp_ticks,
                                wallclock: clock.instant(capture_100ns),
                            };
                            rtp_ticks += FRAME_SAMPLES as u64;
                            if units.send(unit).is_err() {
                                break;
                            }
                        }
                        Ok(None) => {}
                        Err(err) => {
                            eprintln!("[encode-poc] áudio sintético parou: {err}");
                            break;
                        }
                    }
                }
            })
            .map_err(|err| format!("thread de áudio sintético: {err}"))?
    };
    Ok(AudioHandle {
        stop,
        thread: Some(thread),
        switch: None,
        counters,
        active,
        description,
    })
}

/// Abre uma captura da fonte no canal dado. Roda na thread de `audio_switch`, que é dona dela.
#[cfg(windows)]
fn open_capture(
    source: AudioSource,
    tx: mpsc::SyncSender<PcmChunk>,
    stop: Arc<AtomicBool>,
    counters: Arc<AudioCounters>,
) -> Result<AudioCapture, String> {
    match source {
        AudioSource::System => {
            let pump = loopback::start(tx, Arc::clone(&stop), Arc::clone(&counters))?;
            Ok(AudioCapture {
                pump: Some(pump),
                process: None,
                description: "dispositivo de saída".into(),
            })
        }
        AudioSource::Monitor => {
            let process = start_process("monitor", 0, tx, stop, counters)?;
            Ok(AudioCapture {
                pump: None,
                process: Some(process),
                description: "tela, sem o som deste app".into(),
            })
        }
        AudioSource::Window(window_id) => {
            let process = start_process("window", window_id, tx, stop, counters)?;
            Ok(AudioCapture {
                pump: None,
                process: Some(process),
                description: format!("janela {window_id}"),
            })
        }
        AudioSource::Muted => Err("a fonte muda não abre captura".into()),
    }
}

/// No Linux toda fonte é o nó `telinha-som-do-pc`, que já exclui o som deste app.
#[cfg(not(windows))]
fn open_capture(
    source: AudioSource,
    tx: mpsc::SyncSender<PcmChunk>,
    stop: Arc<AtomicBool>,
    counters: Arc<AudioCounters>,
) -> Result<AudioCapture, String> {
    if matches!(source, AudioSource::Muted) {
        return Err("a fonte muda não abre captura".into());
    }
    Ok(AudioCapture {
        pump: Some(loopback::start(tx, stop, counters)?),
        description: "som do PC, sem o deste app".into(),
    })
}

/// Liga o Opus, a thread de linha do tempo e a captura inicial da fonte. A troca depois
/// usa `switch_commands`. Falha ao abrir a captura inicial volta como erro.
pub fn start_source(
    clock: MediaClock,
    units: Sender<AudioUnit>,
    bitrate_bps: i64,
    source: AudioSource,
) -> Result<AudioHandle, String> {
    let encoder = OpusEncoder::open(bitrate_bps)?;
    let counters = Arc::new(AudioCounters::default());
    let active = Arc::new(AtomicBool::new(false));
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::sync_channel::<PcmChunk>(PCM_QUEUE);
    let open_counters = Arc::clone(&counters);
    let (switch, captured) = audio_switch::spawn(
        source,
        move |source, pcm_tx, capture_stop| {
            open_capture(source, pcm_tx, capture_stop, Arc::clone(&open_counters))
        },
        tx,
        Arc::clone(&counters),
    )?;
    let description = format!("{captured} | {}", OpusEncoder::describe(bitrate_bps));

    let thread = {
        let counters = Arc::clone(&counters);
        let active = Arc::clone(&active);
        let stop = Arc::clone(&stop);
        thread::Builder::new()
            .name("encode-poc-audio".into())
            .spawn(move || run(clock, encoder, bitrate_bps, rx, units, counters, active, stop))
            .map_err(|err| format!("thread de áudio: {err}"))
    };
    let thread = match thread {
        Ok(thread) => thread,
        Err(err) => {
            switch.finish();
            return Err(err);
        }
    };
    Ok(AudioHandle {
        stop,
        thread: Some(thread),
        switch: Some(switch),
        counters,
        active,
        description,
    })
}

const ENCODER_REOPEN_TRIES: u32 = 5;

/// Reabre o Opus, esperando um pouco entre as tentativas (100 ms, 200 ms, ...).
fn reopen_encoder(bitrate_bps: i64, stop: &AtomicBool) -> Option<OpusEncoder> {
    for attempt in 1..=ENCODER_REOPEN_TRIES {
        match OpusEncoder::open(bitrate_bps) {
            Ok(encoder) => return Some(encoder),
            Err(err) => eprintln!("[encode-poc] áudio: reabrir o Opus ({attempt}/{ENCODER_REOPEN_TRIES}): {err}"),
        }
        if stop.load(Ordering::SeqCst) {
            return None;
        }
        thread::sleep(Duration::from_millis(100 * u64::from(attempt)));
    }
    None
}

fn run(
    clock: MediaClock,
    mut encoder: OpusEncoder,
    bitrate_bps: i64,
    chunks: mpsc::Receiver<PcmChunk>,
    units: Sender<AudioUnit>,
    counters: Arc<AudioCounters>,
    active: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
) {
    let mut timeline = AudioTimeline::new(clock.origin_100ns());
    let mut frames: Vec<TimedFrame> = Vec::new();
    let mut checked_clock = false;
    while !stop.load(Ordering::SeqCst) {
        let mut batch = Vec::new();
        match chunks.recv_timeout(Duration::from_millis(10)) {
            Ok(chunk) => batch.push(chunk),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        batch.extend(chunks.try_iter());
        let listening = active.load(Ordering::SeqCst);
        if !listening {
            // Sem espectador a fila é esvaziada, e a linha do tempo recomeça na conexão.
            timeline.reset();
            continue;
        }
        let now = qpc_now_100ns();
        for chunk in batch {
            if !checked_clock {
                checked_clock = true;
                crate::native_stream::clock::report_scale("audio", chunk.capture_100ns);
            }
            timeline.push(chunk.capture_100ns, &chunk.samples, now, &mut frames);
        }
        timeline.tick(now, &mut frames);
        for event in timeline.take_events() {
            match event {
                TimelineEvent::Step { offset_100ns, drift_ppm } => eprintln!(
                    "[encode-poc] audio salto_ms={:+.1} deriva_ppm={drift_ppm:.0}",
                    offset_100ns as f64 / 10_000.0
                ),
                TimelineEvent::Gap { late_100ns, silence, block_frames } => eprintln!(
                    "[encode-poc] audio lacuna atraso_bloco_ms={:.1} silencio_ms={:.1} bloco_amostras={block_frames}",
                    late_100ns as f64 / 10_000.0,
                    silence as f64 * 1000.0 / AUDIO_RATE as f64
                ),
            }
        }

        for frame in frames.drain(..) {
            match encoder.encode(&frame.samples) {
                Ok(Some(data)) => {
                    counters.opus_frames.fetch_add(1, Ordering::Relaxed);
                    counters.opus_bytes.fetch_add(data.len() as u64, Ordering::Relaxed);
                    let unit = AudioUnit {
                        data,
                        rtp_ticks: frame.rtp_ticks,
                        wallclock: clock.instant(frame.capture_100ns),
                    };
                    if units.send(unit).is_err() {
                        return;
                    }
                }
                Ok(None) => {}
                Err(err) => {
                    // Um quadro ruim não pode calar a transmissão até o fim: reabre o
                    // encoder e segue. Só desiste se a reabertura falhar de vez.
                    eprintln!("[encode-poc] áudio: erro no Opus ({err}); reiniciando o encoder");
                    match reopen_encoder(bitrate_bps, &stop) {
                        Some(fresh) => {
                            encoder = fresh;
                            counters.encoder_restarts.fetch_add(1, Ordering::Relaxed);
                        }
                        None => {
                            eprintln!("[encode-poc] áudio parou: o encoder não reabriu");
                            return;
                        }
                    }
                    break;
                }
            }
        }
        let stats = timeline.stats();
        counters.silence_no_source.store(stats.no_source, Ordering::Relaxed);
        counters.gap.store(stats.gap, Ordering::Relaxed);
        counters.resyncs.store(stats.resyncs, Ordering::Relaxed);
        counters.steps.store(stats.steps, Ordering::Relaxed);
        counters.spikes.store(stats.spikes, Ordering::Relaxed);
        counters.block_min.store(stats.block_min, Ordering::Relaxed);
        counters.block_max.store(stats.block_max, Ordering::Relaxed);
        counters.drift_ppm.store(timeline.drift_ppm().round() as i64, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_stream::clock::frames_to_span;

    #[test]
    fn reopen_encoder_returns_a_working_encoder() {
        let stop = AtomicBool::new(false);
        let mut encoder = reopen_encoder(crate::native_stream::opus::DEFAULT_BITRATE_BPS, &stop)
            .expect("bitrate válido reabre");
        let silence = vec![0f32; FRAME_SAMPLES * CHANNELS];
        assert!(encoder.encode(&silence).is_ok());
    }

    #[test]
    fn reopen_encoder_gives_up_when_stopped() {
        let stop = AtomicBool::new(true);
        let started = std::time::Instant::now();
        assert!(reopen_encoder(1, &stop).is_none());
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    const ORIGIN: i64 = 1_000_000_000;
    /// 5 s depois da origem.
    const T0: i64 = ORIGIN + 50_000_000;
    const MS: i64 = 10_000;
    const SEC: i64 = 10_000_000;

    /// Gerador pseudoaleatório fixo, para o jitter dos testes ser repetível.
    struct Lcg(u64);

    impl Lcg {
        fn unit(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }

        /// Uniforme em [-limit, limit].
        fn within(&mut self, limit: i64) -> i64 {
            ((self.unit() * 2.0 - 1.0) * limit as f64) as i64
        }
    }

    /// Bloco que o loopback entregaria: o QPC da primeira amostra, a hora em que chega e
    /// o conteúdo (rampa pelo índice da amostra, igual nos dois canais).
    struct Chunk {
        ts: i64,
        now: i64,
        samples: Vec<f32>,
    }

    fn ramp(first_sample: u64, frames: usize) -> Vec<f32> {
        let mut samples = Vec::with_capacity(frames * CHANNELS);
        for i in 0..frames as u64 {
            let value = (((first_sample + i) % 997) as f32 + 1.0) / 1000.0;
            samples.push(value);
            samples.push(-value);
        }
        samples
    }

    /// Reproduz o laço de `run`: os blocos que já chegaram entram, depois o `tick`, a cada
    /// 10 ms de QPC.
    fn drive(line: &mut AudioTimeline, chunks: &[Chunk], start: i64, end: i64) -> Vec<TimedFrame> {
        let mut out = Vec::new();
        let mut next = 0;
        let mut now = start;
        while now <= end {
            while next < chunks.len() && chunks[next].now <= now {
                let chunk = &chunks[next];
                line.push(chunk.ts, &chunk.samples, chunk.now, &mut out);
                next += 1;
            }
            line.tick(now, &mut out);
            now += 10 * MS;
        }
        assert_eq!(next, chunks.len(), "sobrou bloco sem entregar");
        out
    }

    /// Placa de som a `drift_ppm` contra o QPC. A amostra `i` é capturada no QPC
    /// `start + i * 100ns/amostra * (1 + deriva)`; o bloco leva ±`jitter` no timestamp e
    /// chega 0 a 3 ms depois de completo.
    fn device_stream(
        seconds: i64,
        chunk_frames: usize,
        drift_ppm: f64,
        jitter_100ns: i64,
    ) -> (Vec<Chunk>, impl Fn(u64) -> i64) {
        let true_qpc = move |sample: u64| -> i64 {
            T0 + (sample as f64 * UNITS_PER_SAMPLE * (1.0 + drift_ppm * 1e-6)) as i64
        };
        let mut rng = Lcg(7);
        let total = (seconds * AUDIO_RATE as i64) as u64;
        let mut chunks = Vec::new();
        let mut first = 0u64;
        while first + chunk_frames as u64 <= total {
            let ts = true_qpc(first) + rng.within(jitter_100ns);
            let complete = true_qpc(first + chunk_frames as u64);
            let now = complete + (rng.unit() * 3.0 * MS as f64) as i64;
            chunks.push(Chunk {
                ts,
                now,
                samples: ramp(first, chunk_frames),
            });
            first += chunk_frames as u64;
        }
        (chunks, true_qpc)
    }

    fn assert_continuous_rtp(frames: &[TimedFrame]) {
        for pair in frames.windows(2) {
            assert_eq!(pair[1].rtp_ticks - pair[0].rtp_ticks, FRAME_SAMPLES as u64);
        }
    }

    fn concat(frames: &[TimedFrame]) -> Vec<f32> {
        frames.iter().flat_map(|frame| frame.samples.iter().copied()).collect()
    }

    #[test]
    fn a_frame_is_20ms_in_100ns_and_960_samples() {
        assert_eq!(FRAME_100NS, frames_to_span(FRAME_SAMPLES as u64));
        assert_eq!(span_to_frames(FRAME_100NS), FRAME_SAMPLES as u64);
        assert_eq!(GAP_100NS, 2 * FRAME_100NS);
    }

    #[test]
    fn jitter_of_5ms_and_50ppm_of_drift_cut_nothing_and_insert_nothing() {
        let (chunks, true_qpc) = device_stream(60, FRAME_SAMPLES, 50.0, 5 * MS);
        let mut line = AudioTimeline::new(ORIGIN);
        let end = chunks.last().unwrap().now + 30 * MS;
        let frames = drive(&mut line, &chunks, chunks[0].now, end);

        let stats = line.stats();
        assert_eq!(stats.no_source, 0, "{stats:?}");
        assert_eq!(stats.gap, 0, "{stats:?}");
        assert_eq!(stats.resyncs, 0, "{stats:?}");
        assert_eq!(frames.len(), chunks.len());
        assert_continuous_rtp(&frames);

        // As amostras saem na ordem em que entraram, todas.
        let expected: Vec<f32> = chunks.iter().flat_map(|chunk| chunk.samples.iter().copied()).collect();
        assert_eq!(concat(&frames), expected);

        // O wallclock acompanha o relógio real da placa, sem o jitter de 5 ms, depois de aquecer.
        for (k, frame) in frames.iter().enumerate().skip(250) {
            let truth = true_qpc((k * FRAME_SAMPLES) as u64);
            let error = (frame.capture_100ns - truth).abs();
            assert!(error < 15 * MS / 10, "quadro {k}: erro de {} ms", error as f64 / MS as f64);
        }
        // A deriva vai para o wallclock: entre 5 s e 55 s a placa perde 50 s * 50 ppm = 2,5 ms.
        let (a, b) = (250usize, 2750usize);
        let rtp_span = frames[b].rtp_ticks - frames[a].rtp_ticks;
        let nominal = frames_to_span(rtp_span);
        let measured = frames[b].capture_100ns - frames[a].capture_100ns;
        let drift_ms = (measured - nominal) as f64 / MS as f64;
        assert!((1.3..3.7).contains(&drift_ms), "deriva vista no wallclock: {drift_ms} ms");
        assert!((30.0..70.0).contains(&line.drift_ppm()), "deriva estimada: {} ppm", line.drift_ppm());
        // O wallclock nunca anda para trás.
        assert!(frames.windows(2).all(|pair| pair[1].capture_100ns > pair[0].capture_100ns));
    }

    #[test]
    fn jitter_and_negative_drift_with_blocks_that_are_not_a_frame_also_cut_nothing() {
        // Blocos de 1024 amostras (callbacks de outro tamanho): o resto de cada bloco
        // espera o seguinte, sem silêncio nem corte.
        let (chunks, _) = device_stream(40, 1024, -50.0, 5 * MS);
        let mut line = AudioTimeline::new(ORIGIN);
        let end = chunks.last().unwrap().now + 30 * MS;
        let frames = drive(&mut line, &chunks, chunks[0].now, end);

        let stats = line.stats();
        assert_eq!((stats.no_source, stats.gap, stats.resyncs), (0, 0, 0), "{stats:?}");
        assert_continuous_rtp(&frames);
        let expected: Vec<f32> = chunks.iter().flat_map(|chunk| chunk.samples.iter().copied()).collect();
        let sent = concat(&frames);
        assert_eq!(sent[..], expected[..sent.len()]);
        assert!(expected.len() - sent.len() < FRAME_VALUES, "o resto fica abaixo de um quadro");
        assert!((-70.0..-30.0).contains(&line.drift_ppm()), "{} ppm", line.drift_ppm());
    }

    #[test]
    fn a_pause_of_2_seconds_is_silence_without_source_and_the_rtp_keeps_up_with_real_time() {
        // 1 s tocando, 2 s sem nenhum bloco (o loopback calou), 1 s tocando.
        let mut chunks = Vec::new();
        let mut rng = Lcg(3);
        let mut sample = 0u64;
        let push = |chunks: &mut Vec<Chunk>, rng: &mut Lcg, sample: &mut u64, ts_base: i64| {
            chunks.push(Chunk {
                ts: ts_base + rng.within(5 * MS),
                now: ts_base + FRAME_100NS + 2 * MS,
                samples: ramp(*sample, FRAME_SAMPLES),
            });
            *sample += FRAME_SAMPLES as u64;
        };
        for j in 0..50 {
            push(&mut chunks, &mut rng, &mut sample, T0 + j * FRAME_100NS);
        }
        let resume = T0 + 3 * SEC;
        for j in 0..50 {
            push(&mut chunks, &mut rng, &mut sample, resume + j * FRAME_100NS);
        }
        let mut line = AudioTimeline::new(ORIGIN);
        // Termina menos de 40 ms depois do último bloco: sem lacuna nova no fim.
        let end = chunks.last().unwrap().now + 30 * MS;
        let frames = drive(&mut line, &chunks, chunks[0].now, end);

        let stats = line.stats();
        assert_eq!(stats.gap, 0, "{stats:?}");
        assert_eq!(stats.resyncs, 0, "{stats:?}");
        let silence = stats.no_source as i64;
        assert!((silence - 96_000).abs() <= 1_000, "silêncio sem fonte: {silence} amostras");
        assert_continuous_rtp(&frames);

        // Todas as amostras de áudio saíram, nenhuma cortada, em ordem; o resto é silêncio.
        let sent = concat(&frames);
        let audio: Vec<f32> = sent.iter().copied().filter(|value| *value != 0.0).collect();
        let pushed: Vec<f32> = chunks.iter().flat_map(|chunk| chunk.samples.iter().copied()).collect();
        assert_eq!(audio[..], pushed[..audio.len()]);

        // O RTP acompanha o tempo real: 4 s de relógio, 4 s de amostras emitidas, sem folga de mais.
        let emitted = frames.len() as i64 * FRAME_SAMPLES as i64;
        let real = 4 * AUDIO_RATE as i64;
        assert!((emitted - real).abs() <= 2_500, "emitido {emitted}, tempo real {real}");

        // Depois da pausa o wallclock volta ao QPC do bloco (ao tempo real).
        let first_after = frames
            .iter()
            .position(|frame| frame.capture_100ns >= resume - 6 * MS && frame.samples.iter().any(|v| *v != 0.0) && frame.capture_100ns > T0 + 2 * SEC)
            .expect("quadro depois da pausa");
        assert!((frames[first_after].capture_100ns - resume).abs() < 30 * MS);
    }

    #[test]
    fn data_that_arrives_late_after_a_gap_is_a_gap_not_a_source_pause() {
        // Havia áudio e os dados atrasaram 100 ms: os 5 blocos chegam juntos, com o QPC de
        // captura contínuo.
        let mut chunks = Vec::new();
        let mut sample = 0u64;
        for j in 0..60i64 {
            let ts = T0 + j * FRAME_100NS;
            let now = if (20..25).contains(&j) {
                T0 + 25 * FRAME_100NS + 2 * MS
            } else {
                ts + FRAME_100NS + 2 * MS
            };
            chunks.push(Chunk {
                ts,
                now,
                samples: ramp(sample, FRAME_SAMPLES),
            });
            sample += FRAME_SAMPLES as u64;
        }
        let mut line = AudioTimeline::new(ORIGIN);
        let frames = drive(&mut line, &chunks, chunks[0].now, chunks[59].now + 30 * MS);

        let stats = line.stats();
        assert_eq!(stats.no_source, 0, "{stats:?}");
        assert!(stats.gap >= FRAME_SAMPLES as u64 && stats.gap <= 5 * FRAME_SAMPLES as u64, "{stats:?}");
        assert_continuous_rtp(&frames);
        // Nenhuma amostra de áudio foi descartada.
        let audio: Vec<f32> = concat(&frames).into_iter().filter(|value| *value != 0.0).collect();
        let pushed: Vec<f32> = chunks.iter().flat_map(|chunk| chunk.samples.iter().copied()).collect();
        assert_eq!(audio[..], pushed[..audio.len()]);
        assert!(pushed.len() - audio.len() < FRAME_VALUES, "o resto fica abaixo de um quadro");
    }

    #[test]
    fn nothing_is_inserted_for_a_wait_under_40ms() {
        // Um bloco falta, mas o intervalo entre os dois que chegam é de 40 ms: não passa
        // do limite, não há lacuna.
        let mut chunks = Vec::new();
        let mut sample = 0u64;
        for j in 0..40i64 {
            if j == 10 {
                sample += FRAME_SAMPLES as u64;
                continue;
            }
            let ts = T0 + j * FRAME_100NS;
            chunks.push(Chunk {
                ts,
                now: ts + FRAME_100NS,
                samples: ramp(sample, FRAME_SAMPLES),
            });
            sample += FRAME_SAMPLES as u64;
        }
        let mut line = AudioTimeline::new(ORIGIN);
        let frames = drive(&mut line, &chunks, chunks[0].now, chunks[38].now + 30 * MS);
        let stats = line.stats();
        assert_eq!((stats.no_source, stats.gap, stats.resyncs), (0, 0, 0), "{stats:?}");
        assert_eq!(frames.len(), 39);
        assert_continuous_rtp(&frames);
    }

    #[test]
    fn a_loopback_that_never_delivers_sends_continuous_silence_from_the_clock() {
        let mut line = AudioTimeline::new(ORIGIN);
        let frames = drive(&mut line, &[], T0, T0 + SEC);
        // Armado em T0; o primeiro quadro sai com 40 ms de espera, depois um a cada 20 ms.
        assert!((48..=50).contains(&frames.len()), "{} quadros", frames.len());
        assert_continuous_rtp(&frames);
        assert!(frames.iter().all(|frame| frame.samples.iter().all(|v| *v == 0.0)));
        assert_eq!(frames[0].rtp_ticks, 240_000, "5 s depois da origem, a 48 kHz");
        let stats = line.stats();
        assert_eq!(stats.gap, 0);
        assert_eq!(stats.no_source, frames.len() as u64 * FRAME_SAMPLES as u64);
    }

    #[test]
    fn the_first_sound_after_idle_tops_up_the_silence_to_the_real_time_that_passed() {
        let mut line = AudioTimeline::new(ORIGIN);
        let ts = T0 + 12 * SEC / 10;
        let chunks = [Chunk {
            ts,
            now: ts + FRAME_100NS,
            samples: ramp(0, FRAME_SAMPLES),
        }];
        let frames = drive(&mut line, &chunks, T0, ts + 3 * FRAME_100NS);
        let stats = line.stats();
        assert_eq!(stats.gap, 0, "{stats:?}");
        // 1,2 s de tempo real desde o começo da linha do tempo.
        assert!((stats.no_source as i64 - 57_600).abs() <= FRAME_SAMPLES as i64, "{stats:?}");
        assert_continuous_rtp(&frames);
        // O áudio do bloco está inteiro e o relógio dele é o do bloco.
        let audio: Vec<f32> = concat(&frames).into_iter().filter(|value| *value != 0.0).collect();
        assert_eq!(audio, chunks[0].samples);
    }

    #[test]
    fn a_jump_of_the_clock_without_a_gap_restarts_the_fit_and_touches_no_sample() {
        let mut chunks = Vec::new();
        let mut sample = 0u64;
        for j in 0..200i64 {
            let jump = if j >= 100 { 5 * SEC } else { 0 };
            let ts = T0 + j * FRAME_100NS + jump;
            chunks.push(Chunk {
                ts,
                now: T0 + (j + 1) * FRAME_100NS,
                samples: ramp(sample, FRAME_SAMPLES),
            });
            sample += FRAME_SAMPLES as u64;
        }
        let mut line = AudioTimeline::new(ORIGIN);
        let frames = drive(&mut line, &chunks, chunks[0].now, chunks[199].now + 30 * MS);
        let stats = line.stats();
        assert_eq!((stats.no_source, stats.gap, stats.resyncs), (0, 0, 1), "{stats:?}");
        assert_eq!(frames.len(), 200);
        assert_continuous_rtp(&frames);
        let expected: Vec<f32> = chunks.iter().flat_map(|chunk| chunk.samples.iter().copied()).collect();
        assert_eq!(concat(&frames), expected);
    }

    #[test]
    fn a_stall_of_an_hour_advances_the_rtp_without_an_hour_of_packets() {
        let mut line = AudioTimeline::new(ORIGIN);
        let mut out = Vec::new();
        line.tick(T0, &mut out);
        assert!(out.is_empty());
        line.tick(T0 + 3600 * SEC, &mut out);
        assert!(out.len() as u64 <= MAX_SILENCE_BURST + 1, "{} quadros", out.len());
        let stats = line.stats();
        let hour = 3600 * AUDIO_RATE as i64;
        assert!((stats.no_source as i64 - hour).abs() <= 2 * FRAME_SAMPLES as i64, "{stats:?}");
        let last = out.last().unwrap();
        assert!(last.rtp_ticks as i64 > hour - 2 * MAX_SILENCE_BURST as i64 * FRAME_SAMPLES as i64);
        assert_continuous_rtp(&out);
    }

    #[test]
    fn reset_restarts_the_timeline_and_keeps_the_counters_and_the_drift() {
        let (chunks, _) = device_stream(40, FRAME_SAMPLES, 50.0, 2 * MS);
        let mut line = AudioTimeline::new(ORIGIN);
        let end = chunks.last().unwrap().now;
        drive(&mut line, &chunks, chunks[0].now, end + 30 * MS);
        let drift = line.drift_ppm();
        assert!(drift > 20.0, "{drift}");

        let mut out = Vec::new();
        line.tick(end + SEC, &mut out);
        line.tick(end + SEC + 500 * MS, &mut out);
        assert!(line.stats().no_source > 0);
        let before = line.stats().no_source;
        line.reset();
        assert_eq!(line.stats().no_source, before, "o silêncio aberto vira definitivo");
        assert_eq!(line.drift_ppm(), drift);

        // Espectador novo: o RTP recomeça do QPC do primeiro bloco.
        let ts = end + 5 * SEC;
        let mut out = Vec::new();
        line.push(ts, &ramp(0, FRAME_SAMPLES), ts + FRAME_100NS, &mut out);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].rtp_ticks, ticks_at(AUDIO_RATE, ts - ORIGIN));
        assert_eq!(out[0].capture_100ns, ts);
    }

    #[test]
    fn audio_and_video_share_the_clock_origin() {
        let mut line = AudioTimeline::new(ORIGIN);
        let mut out = Vec::new();
        line.push(T0, &ramp(0, FRAME_SAMPLES), T0 + FRAME_100NS, &mut out);
        let video_ticks = ticks_at(crate::native_stream::clock::VIDEO_RATE, T0 - ORIGIN);
        assert_eq!(video_ticks, 450_000);
        assert_eq!(out[0].rtp_ticks, 240_000);
        assert_eq!(out[0].rtp_ticks * crate::native_stream::clock::VIDEO_RATE / AUDIO_RATE, video_ticks);
    }

    #[test]
    fn the_fit_recovers_a_line_and_predicts_one_point_exactly() {
        let mut fit = ClockFit::new();
        fit.rebase(10_000, 123_456_789);
        assert_eq!(fit.predict(10_000), 123_456_789);
        assert_eq!(fit.drift_ppm(), 0.0);

        let mut fit = ClockFit::new();
        for k in 0..600u64 {
            let index = k * 960;
            let qpc = T0 + (index as f64 * UNITS_PER_SAMPLE * 1.000_030) as i64;
            fit.add(index, qpc);
        }
        assert!((fit.drift_ppm() - 30.0).abs() < 0.5, "{}", fit.drift_ppm());
        let index = 600 * 960;
        let truth = T0 + (index as f64 * UNITS_PER_SAMPLE * 1.000_030) as i64;
        assert!((fit.predict(index) - truth).abs() < 20);
    }

    #[test]
    fn the_slope_is_clamped_and_survives_a_rebase() {
        let mut fit = ClockFit::new();
        for k in 0..600u64 {
            let index = k * 960;
            // Relógio 2% mais rápido: absurdo para uma placa; a inclinação fica no teto.
            fit.add(index, T0 + (index as f64 * UNITS_PER_SAMPLE * 1.02) as i64);
        }
        assert!((fit.drift_ppm() - 100.0).abs() < 1e-6, "{}", fit.drift_ppm());
        let kept = fit.drift_ppm();
        fit.rebase(1_000_000, T0 + 5 * SEC);
        assert_eq!(fit.drift_ppm(), kept);
    }

    /// Placa a 20 ppm, ±`jitter` no timestamp e um salto de +40 ms no timestamp a cada
    /// 30 s, com a entrega dos blocos contínua (o que o log real mostrou: o atraso pula e
    /// não há lacuna). A verdade é a linha com os saltos.
    fn stepped_stream(seconds: i64, jitter_100ns: i64) -> (Vec<Chunk>, impl Fn(u64) -> i64) {
        let period = 30 * AUDIO_RATE;
        let smooth = |sample: u64| -> i64 { T0 + (sample as f64 * UNITS_PER_SAMPLE * (1.0 + 20e-6)) as i64 };
        let true_qpc = move |sample: u64| -> i64 { smooth(sample) + (sample / period) as i64 * 40 * MS };
        let mut rng = Lcg(11);
        let total = (seconds * AUDIO_RATE as i64) as u64;
        let mut chunks = Vec::new();
        let mut first = 0u64;
        while first + FRAME_SAMPLES as u64 <= total {
            chunks.push(Chunk {
                ts: true_qpc(first) + rng.within(jitter_100ns),
                now: smooth(first + FRAME_SAMPLES as u64) + (rng.unit() * 3.0 * MS as f64) as i64,
                samples: ramp(first, FRAME_SAMPLES),
            });
            first += FRAME_SAMPLES as u64;
        }
        (chunks, true_qpc)
    }

    /// Roda o fluxo com saltos e confere o que vale com qualquer jitter: 5 saltos de
    /// 40 ms, nenhuma lacuna, pico nem resync, amostras intactas e RTP contínuo, e todo
    /// quadro depois de 5 s, inclusive o do salto, a menos de 5 ms do timestamp real.
    /// Devolve a menor e a maior deriva estimada com a janela já cheia (a partir de 30 s).
    fn run_stepped(jitter_100ns: i64) -> (f64, f64) {
        let (chunks, true_qpc) = stepped_stream(180, jitter_100ns);
        let mut line = AudioTimeline::new(ORIGIN);
        let mut frames = Vec::new();
        let (mut drift_min, mut drift_max) = (f64::MAX, f64::MIN);
        let mut steps = Vec::new();
        for (j, chunk) in chunks.iter().enumerate() {
            line.push(chunk.ts, &chunk.samples, chunk.now, &mut frames);
            line.tick(chunk.now, &mut frames);
            for event in line.take_events() {
                if let TimelineEvent::Step { offset_100ns, .. } = event {
                    steps.push(offset_100ns);
                }
            }
            if j * FRAME_SAMPLES >= 30 * AUDIO_RATE as usize {
                drift_min = drift_min.min(line.drift_ppm());
                drift_max = drift_max.max(line.drift_ppm());
            }
        }

        let stats = line.stats();
        assert_eq!((stats.no_source, stats.gap, stats.resyncs, stats.spikes), (0, 0, 0, 0), "{stats:?}");
        assert_eq!(stats.steps, 5, "{stats:?}");
        for offset in &steps {
            assert!((offset - 40 * MS).abs() < 2 * MS, "salto de {} ms", *offset as f64 / MS as f64);
        }

        assert_eq!(frames.len(), chunks.len());
        assert_continuous_rtp(&frames);
        let expected: Vec<f32> = chunks.iter().flat_map(|chunk| chunk.samples.iter().copied()).collect();
        assert_eq!(concat(&frames), expected);

        let mut worst = 0;
        for (k, frame) in frames.iter().enumerate().skip(250) {
            let error = (frame.capture_100ns - true_qpc((k * FRAME_SAMPLES) as u64)).abs();
            worst = worst.max(error);
        }
        assert!(worst < 5 * MS, "pior erro do wallclock: {} ms", worst as f64 / MS as f64);
        (drift_min, drift_max)
    }

    #[test]
    fn jumps_of_40ms_every_30s_are_offsets_not_drift() {
        let (drift_min, drift_max) = run_stepped(MS);
        assert!(
            drift_min >= 10.0 && drift_max <= 30.0,
            "deriva estimada entre {drift_min:.1} e {drift_max:.1} ppm"
        );
    }

    #[test]
    fn jumps_with_3ms_of_jitter_keep_the_wallclock_within_5ms() {
        // Com ±3 ms a deriva estimada numa janela de 30 s varia mais que ±10 ppm (o ruído
        // da regressão), mas não satura nem segue os saltos.
        let (drift_min, drift_max) = run_stepped(3 * MS);
        assert!(drift_min > -20.0 && drift_max < 60.0, "{drift_min:.1} a {drift_max:.1} ppm");
    }

    #[test]
    fn a_single_block_off_by_40ms_is_a_spike_and_moves_nothing() {
        let (mut chunks, true_qpc) = device_stream(40, FRAME_SAMPLES, 20.0, 0);
        chunks[1000].ts += 40 * MS;
        let mut line = AudioTimeline::new(ORIGIN);
        let end = chunks.last().unwrap().now + 30 * MS;
        let frames = drive(&mut line, &chunks, chunks[0].now, end);

        let stats = line.stats();
        assert_eq!((stats.steps, stats.spikes, stats.resyncs, stats.gap), (0, 1, 0, 0), "{stats:?}");
        assert!((15.0..25.0).contains(&line.drift_ppm()), "{} ppm", line.drift_ppm());
        // Só o quadro do pico sai deslocado; o seguinte já volta à reta.
        for (k, frame) in frames.iter().enumerate().skip(250) {
            if k == 1000 {
                continue;
            }
            let error = (frame.capture_100ns - true_qpc((k * FRAME_SAMPLES) as u64)).abs();
            assert!(error < MS, "quadro {k}: erro de {} ms", error as f64 / MS as f64);
        }
    }

    #[test]
    fn a_block_35ms_later_than_expected_is_not_a_gap() {
        // O bloco 10 chega 35 ms depois da hora esperada (55 ms depois do anterior). Pela
        // regra antiga (40 ms desde a chegada do anterior) isso virava lacuna.
        let mut chunks = Vec::new();
        for j in 0..40i64 {
            let ts = T0 + j * FRAME_100NS;
            let late = if j == 10 { 35 * MS } else { 0 };
            chunks.push(Chunk {
                ts,
                now: ts + FRAME_100NS + late,
                samples: ramp(j as u64 * FRAME_SAMPLES as u64, FRAME_SAMPLES),
            });
        }
        let mut line = AudioTimeline::new(ORIGIN);
        let frames = drive(&mut line, &chunks, chunks[0].now, chunks[39].now + 30 * MS);
        let stats = line.stats();
        assert_eq!((stats.no_source, stats.gap, stats.resyncs), (0, 0, 0), "{stats:?}");
        assert_eq!(frames.len(), 40);
        assert!(line.take_events().is_empty());
    }

    #[test]
    fn a_real_gap_is_logged_with_the_lateness_the_silence_and_the_block_size() {
        // Blocos de 1200 amostras (25 ms), e o 20º chega 100 ms atrasado com o timestamp
        // contínuo: lacuna, com parte do quadro parcial completada de silêncio.
        let block = 1200usize;
        let span = frames_to_span(block as u64);
        let mut chunks = Vec::new();
        for j in 0..40i64 {
            let ts = T0 + j * span;
            let late = if j == 20 { 100 * MS } else { 0 };
            chunks.push(Chunk {
                ts,
                now: ts + span + late,
                samples: ramp(j as u64 * block as u64, block),
            });
        }
        let mut line = AudioTimeline::new(ORIGIN);
        drive(&mut line, &chunks, chunks[0].now, chunks[39].now + 30 * MS);
        let stats = line.stats();
        assert_eq!(stats.no_source, 0, "{stats:?}");
        assert!(stats.gap > 0, "{stats:?}");
        assert_eq!((stats.block_min, stats.block_max), (block as u64, block as u64));
        let events = line.take_events();
        assert_eq!(events.len(), 1, "{events:?}");
        let TimelineEvent::Gap { late_100ns, silence, block_frames } = events[0] else {
            panic!("{events:?}");
        };
        assert!((40 * MS..=100 * MS).contains(&late_100ns), "{late_100ns}");
        assert_eq!(silence, stats.gap);
        assert_eq!(block_frames, block as u64);
    }
}
