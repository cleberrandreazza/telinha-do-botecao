//! Descobre monitores e janelas e captura quadro + áudio fora do seletor do WebView2.
//!
//! As miniaturas do seletor são JPEG. Se o GDI não consegue ler a janela, entra
//! um JPEG escuro no lugar: a fonte continua na lista e o quadro ao vivo segue
//! pelo Windows Graphics Capture. O quadro ao vivo vem do
//! Windows Graphics Capture (Direct3D11) em BGRA8, com cabeçalho de largura,
//! altura e número de sequência, num WebSocket local. O WGC recebe um intervalo
//! mínimo igual ao período do FPS ao vivo, menos 2 ms. Sem espectador o descarte
//! por ritmo continua em 250 ms. Se o Windows recusar o intervalo, a captura
//! segue com o padrão do sistema. As threads de captura ficam em prioridade
//! normal. A troca de R e B fica no shader. Só existe um quadro em voo. O que
//! ainda não foi enviado é trocado pelo mais novo. A página devolve o número
//! daquele quadro; o próximo só sai quando esse número chega. O tempo não
//! confirma. O áudio vai noutro WebSocket, já em 48 kHz estéreo.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, RgbaImage};
use serde::Serialize;
use windows_capture::capture::{CaptureControl, Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};
use windows_capture::window::Window;
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, TRUE};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
    IsWindow, IsWindowVisible,
};

use crate::loopback;
use crate::ws_local;

const THUMB_WIDTH: u32 = 320;
const THUMB_QUALITY: u8 = 70;
/// Largura, altura e sequência, cada um `u32` little-endian.
const FRAME_HEADER_LEN: usize = 12;
const FRAME_SEQ_OFFSET: usize = 8;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSourceDto {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub app_name: String,
    pub width: u32,
    pub height: u32,
    pub thumbnail: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSessionInfo {
    pub session_id: u64,
    pub video_url: String,
    pub audio_url: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub width: u32,
    pub height: u32,
    pub audio: bool,
}

struct StopFlag {
    flag: Arc<AtomicBool>,
}

impl StopFlag {
    fn new() -> Self {
        Self {
            flag: Arc::new(AtomicBool::new(false)),
        }
    }

    fn requested(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }

    fn request(&self) {
        self.flag.store(true, Ordering::SeqCst);
    }

    fn share(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.flag)
    }
}

struct Session {
    stop: Arc<StopFlag>,
    shutdown: Option<std::sync::mpsc::Sender<()>>,
    thread: Option<JoinHandle<()>>,
    stats: Arc<CaptureStats>,
    pace_us: Arc<AtomicU64>,
    live_pace_us: u64,
}

/// Sem espectador o quadro segue saindo, só que devagar, para a imagem não ficar velha.
const IDLE_PACE_US: u64 = 250_000;
/// Folga para um monitor a 60 Hz não cair para metade da taxa.
const PACE_SLACK: Duration = Duration::from_millis(2);

fn pace_for_viewers(live_us: u64, viewers: u32) -> u64 {
    if viewers == 0 { IDLE_PACE_US } else { live_us.max(1_000) }
}

/// Intervalo mínimo pedido ao Windows: período do FPS ao vivo, menos `PACE_SLACK`.
/// O ritmo ocioso de 250 ms não entra aqui.
fn capture_update_interval(live_pace_us: u64) -> Duration {
    Duration::from_micros(live_pace_us.max(1_000)).saturating_sub(PACE_SLACK)
}

/// Horário da leitura, em milissegundos desde o Unix epoch. As taxas usam a diferença entre leituras.
fn wall_time_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Contadores da captura nativa. Um campo sem amostra fica ausente no JSON, nunca zero emprestado.
struct CaptureStats {
    arrived: AtomicU64,
    dropped_inflight: AtomicU64,
    dropped_budget: AtomicU64,
    dropped_pool: AtomicU64,
    sent: AtomicU64,
    ack_wait_us: AtomicU64,
    ack_samples: AtomicU64,
    reopened: AtomicU64,
}

impl CaptureStats {
    fn new() -> Self {
        Self {
            arrived: AtomicU64::new(0),
            dropped_inflight: AtomicU64::new(0),
            dropped_budget: AtomicU64::new(0),
            dropped_pool: AtomicU64::new(0),
            sent: AtomicU64::new(0),
            ack_wait_us: AtomicU64::new(0),
            ack_samples: AtomicU64::new(0),
            reopened: AtomicU64::new(0),
        }
    }

    fn snapshot(&self) -> CaptureStatsDto {
        let samples = self.ack_samples.load(Ordering::Relaxed);
        let ack_wait_ms = if samples == 0 {
            None
        } else {
            let waited = self.ack_wait_us.load(Ordering::Relaxed);
            Some(waited as f64 / samples as f64 / 1000.0)
        };
        CaptureStatsDto {
            read_at_ms: wall_time_ms(),
            arrived: self.arrived.load(Ordering::Relaxed),
            dropped_inflight: self.dropped_inflight.load(Ordering::Relaxed),
            dropped_budget: self.dropped_budget.load(Ordering::Relaxed),
            dropped_pool: self.dropped_pool.load(Ordering::Relaxed),
            sent: self.sent.load(Ordering::Relaxed),
            ack_wait_ms,
            reopened: self.reopened.load(Ordering::Relaxed),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStatsDto {
    pub read_at_ms: u64,
    pub arrived: u64,
    pub dropped_inflight: u64,
    pub dropped_budget: u64,
    pub dropped_pool: u64,
    pub sent: u64,
    pub ack_wait_ms: Option<f64>,
    pub reopened: u64,
}

/// Um buffer livre. O socket devolve o mesmo vetor; reabrir a captura não perde o canal.
struct FramePool {
    slots: Mutex<Vec<Vec<u8>>>,
}

impl FramePool {
    fn with_two_buffers() -> Self {
        Self {
            slots: Mutex::new(vec![Vec::new(), Vec::new()]),
        }
    }

    fn take(&self) -> Option<Vec<u8>> {
        self.slots
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .pop()
    }

    fn give(&self, buffer: Vec<u8>) {
        let mut slots = self.slots.lock().unwrap_or_else(|err| err.into_inner());
        if slots.len() < 2 {
            slots.push(buffer);
        }
    }

    fn ensure_one(&self) {
        let mut slots = self.slots.lock().unwrap_or_else(|err| err.into_inner());
        if slots.is_empty() {
            slots.push(Vec::new());
        }
    }
}

/// O socket envia um quadro. Outro pode esperar, e um mais novo substitui esse.
struct FrameQueue {
    pending: Mutex<Option<Vec<u8>>>,
    wake: SyncSender<()>,
}

impl FrameQueue {
    fn publish(&self, packet: Vec<u8>) -> Result<Option<Vec<u8>>, ()> {
        let previous = {
            let mut slot = self.pending.lock().unwrap_or_else(|err| err.into_inner());
            slot.replace(packet)
        };
        match self.wake.try_send(()) {
            Ok(()) | Err(TrySendError::Full(())) => Ok(previous),
            Err(TrySendError::Disconnected(())) => Err(()),
        }
    }

    fn take(&self) -> Option<Vec<u8>> {
        self.pending
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take()
    }
}

/// `false` deixa a thread em prioridade normal. `true` pede acima do normal.
const CAPTURE_THREAD_PRIORITY_ABOVE_NORMAL: bool = false;

fn raise_thread_priority() {
    if !CAPTURE_THREAD_PRIORITY_ABOVE_NORMAL {
        return;
    }
    unsafe {
        use windows::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL,
        };
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL);
    }
}

pub struct CaptureHost {
    sessions: Mutex<std::collections::HashMap<u64, Session>>,
    next_id: AtomicU64,
}

impl Default for CaptureHost {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(std::collections::HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }
}

impl CaptureHost {
    pub async fn start(
        &self,
        source_id: String,
        kind: String,
        target_height: u32,
        fps: u32,
        capture_audio: bool,
    ) -> Result<CaptureSessionInfo, String> {
        let kind = kind.trim().to_ascii_lowercase();
        if kind != "window" && kind != "monitor" {
            return Err("Tipo de fonte inválido.".into());
        }
        let source_id: u32 = source_id
            .parse()
            .map_err(|_| "Identificador da fonte inválido.".to_string())?;
        let fps = fps.clamp(1, 60);
        let live_pace_us = (1_000_000 / u64::from(fps)).max(1_000);
        let pace_us = Arc::new(AtomicU64::new(live_pace_us));
        let session_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let stop = Arc::new(StopFlag::new());
        let stats = Arc::new(CaptureStats::new());
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let (shutdown_tx, shutdown_rx) = std::sync::mpsc::channel();
        let stop_thread = Arc::clone(&stop);
        let stats_thread = Arc::clone(&stats);
        let pace_thread = Arc::clone(&pace_us);
        let thread = std::thread::Builder::new()
            .name("telinha-capture".into())
            .spawn(move || {
                capture_thread(
                    source_id,
                    kind,
                    target_height,
                    fps,
                    capture_audio,
                    stop_thread,
                    shutdown_rx,
                    ready_tx,
                    stats_thread,
                    pace_thread,
                    live_pace_us,
                );
            })
            .map_err(|err| err.to_string())?;

        let ready = tauri::async_runtime::spawn_blocking(move || {
            ready_rx.recv_timeout(Duration::from_secs(8))
        })
        .await
        .map_err(|err| err.to_string())?;
        let ready = match ready {
            Ok(Ok(ready)) => ready,
            Ok(Err(err)) => {
                stop.request();
                let _ = shutdown_tx.send(());
                let _ = tauri::async_runtime::spawn_blocking(move || thread.join()).await;
                return Err(err);
            }
            Err(_) => {
                stop.request();
                let _ = shutdown_tx.send(());
                let _ = tauri::async_runtime::spawn_blocking(move || thread.join()).await;
                return Err("A captura não devolveu o primeiro quadro.".into());
            }
        };

        let mut sessions = self.sessions.lock().unwrap_or_else(|err| err.into_inner());
        sessions.insert(
            session_id,
            Session {
                stop,
                shutdown: Some(shutdown_tx),
                thread: Some(thread),
                stats,
                pace_us,
                live_pace_us,
            },
        );
        Ok(CaptureSessionInfo {
            session_id,
            video_url: format!("ws://127.0.0.1:{}", ready.video_port),
            audio_url: if ready.audio_port == 0 {
                String::new()
            } else {
                format!("ws://127.0.0.1:{}", ready.audio_port)
            },
            sample_rate: ready.sample_rate,
            channels: ready.channels,
            width: ready.width,
            height: ready.height,
            audio: ready.audio,
        })
    }

    fn set_viewers(&self, session_id: u64, viewers: u32) -> Result<(), String> {
        let sessions = self.sessions.lock().unwrap_or_else(|err| err.into_inner());
        let session = sessions
            .get(&session_id)
            .ok_or_else(|| "Sessão de captura encerrada.".to_string())?;
        session
            .pace_us
            .store(pace_for_viewers(session.live_pace_us, viewers), Ordering::Relaxed);
        Ok(())
    }

    fn stats(&self, session_id: u64) -> Option<CaptureStatsDto> {
        let sessions = self.sessions.lock().unwrap_or_else(|err| err.into_inner());
        sessions.get(&session_id).map(|session| session.stats.snapshot())
    }

    fn detach(&self, session_id: u64) -> Option<Session> {
        let session = {
            let mut sessions = self.sessions.lock().unwrap_or_else(|err| err.into_inner());
            sessions.remove(&session_id)
        }?;
        session.stop.request();
        Some(session)
    }
}

struct ReadyFrame {
    width: u32,
    height: u32,
    sample_rate: u32,
    channels: u16,
    audio: bool,
    video_port: u16,
    audio_port: u16,
}

fn capture_thread(
    source_id: u32,
    kind: String,
    target_height: u32,
    fps: u32,
    capture_audio: bool,
    stop: Arc<StopFlag>,
    shutdown_rx: std::sync::mpsc::Receiver<()>,
    ready_tx: std::sync::mpsc::Sender<Result<ReadyFrame, String>>,
    stats: Arc<CaptureStats>,
    pace_us: Arc<AtomicU64>,
    live_pace_us: u64,
) {
    raise_thread_priority();
    let mut runtime = match boot_capture(
        source_id,
        kind.clone(),
        target_height,
        fps,
        capture_audio,
        Arc::clone(&stop),
        stats,
        pace_us,
        live_pace_us,
    ) {
        Ok(runtime) => runtime,
        Err(err) => {
            let _ = ready_tx.send(Err(err));
            return;
        }
    };
    let ready = ReadyFrame {
        width: runtime.width,
        height: runtime.height,
        sample_rate: runtime.sample_rate,
        channels: runtime.channels,
        audio: runtime.audio,
        video_port: runtime.video_port,
        audio_port: runtime.audio_port,
    };
    if ready_tx.send(Ok(ready)).is_err() {
        release_side_threads(
            &stop,
            runtime.control.take(),
            runtime.audio_pump.take(),
            runtime.video_thread.take(),
            runtime.audio_thread.take(),
        );
        return;
    }
    // A sessão fechada com a janela ainda viva reabre no máximo uma vez a cada 2 s.
    loop {
        match shutdown_rx.recv_timeout(Duration::from_secs(2)) {
            Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {
                if stop.requested() {
                    break;
                }
                if !runtime.reopen.swap(false, Ordering::SeqCst) {
                    continue;
                }
                if !source_still_open(&kind, source_id) {
                    stop.request();
                    break;
                }
                reopen_capture(&mut runtime, &kind, source_id);
            }
        }
    }
    release_side_threads(
        &stop,
        runtime.control.take(),
        runtime.audio_pump.take(),
        runtime.video_thread.take(),
        runtime.audio_thread.take(),
    );
}

struct BootedCapture {
    control: Option<CaptureControl<LiveVideo, String>>,
    audio_pump: Option<loopback::AudioPump>,
    video_thread: Option<JoinHandle<()>>,
    audio_thread: Option<JoinHandle<()>>,
    frames: Arc<FrameQueue>,
    pool: Arc<FramePool>,
    inflight: Arc<AtomicBool>,
    reopen: Arc<AtomicBool>,
    stats: Arc<CaptureStats>,
    pace_us: Arc<AtomicU64>,
    live_pace_us: u64,
    target_height: u32,
    stop: Arc<StopFlag>,
    width: u32,
    height: u32,
    sample_rate: u32,
    channels: u16,
    audio: bool,
    video_port: u16,
    audio_port: u16,
}

struct LiveFlags {
    target_height: u32,
    frames: Arc<FrameQueue>,
    pool: Arc<FramePool>,
    stop: Arc<AtomicBool>,
    reopen: Arc<AtomicBool>,
    stats: Arc<CaptureStats>,
    pace_us: Arc<AtomicU64>,
    live_pace_us: u64,
    start_announced: bool,
    ready: Mutex<Option<std::sync::mpsc::Sender<Result<(u32, u32), String>>>>,
}

impl LiveFlags {
    /// Segunda cópia para repetir a abertura se o Windows recusar o intervalo.
    fn duplicate(&self) -> Self {
        let ready = self
            .ready
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone();
        Self {
            target_height: self.target_height,
            frames: Arc::clone(&self.frames),
            pool: Arc::clone(&self.pool),
            stop: Arc::clone(&self.stop),
            reopen: Arc::clone(&self.reopen),
            stats: Arc::clone(&self.stats),
            pace_us: Arc::clone(&self.pace_us),
            live_pace_us: self.live_pace_us,
            start_announced: self.start_announced,
            ready: Mutex::new(ready),
        }
    }
}

struct LiveVideo {
    flags: LiveFlags,
    last_sent: Option<Instant>,
    announced: bool,
}

impl GraphicsCaptureApiHandler for LiveVideo {
    type Flags = LiveFlags;
    type Error = String;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        raise_thread_priority();
        let announced = ctx.flags.start_announced;
        Ok(Self {
            flags: ctx.flags,
            last_sent: None,
            announced,
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        capture_control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        self.flags.stats.arrived.fetch_add(1, Ordering::Relaxed);
        if self.flags.stop.load(Ordering::SeqCst) {
            capture_control.stop();
            return Ok(());
        }
        let now = Instant::now();
        if self.too_early(now) {
            self.flags
                .stats
                .dropped_budget
                .fetch_add(1, Ordering::Relaxed);
            return Ok(());
        }
        let Some(mut packet) = self.flags.pool.take() else {
            self.flags
                .stats
                .dropped_pool
                .fetch_add(1, Ordering::Relaxed);
            return Ok(());
        };

        let mut buffer = match frame.buffer() {
            Ok(buffer) => buffer,
            Err(err) => {
                self.flags.pool.give(packet);
                return self.fail_frame(err.to_string());
            }
        };
        if buffer.color_format() != ColorFormat::Bgra8 {
            drop(buffer);
            self.flags.pool.give(packet);
            return self.fail_frame("Formato de cor da captura não é BGRA8.".into());
        }
        let width = buffer.width();
        let height = buffer.height();
        let row_pitch = buffer.row_pitch();
        let packed = pack_live_frame(
            buffer.as_raw_buffer(),
            width,
            height,
            row_pitch,
            self.flags.target_height,
            &mut packet,
        );
        drop(buffer);
        let (width, height) = match packed {
            Ok(size) => size,
            Err(err) => {
                self.flags.pool.give(packet);
                return self.fail_frame(err);
            }
        };

        if !self.announced {
            self.announced = true;
            self.notify_ready(Ok((width, height)));
        }
        match self.flags.frames.publish(packet) {
            Ok(replaced) => {
                self.last_sent = Some(now);
                if let Some(previous) = replaced {
                    self.flags
                        .stats
                        .dropped_inflight
                        .fetch_add(1, Ordering::Relaxed);
                    self.flags.pool.give(previous);
                }
            }
            Err(()) => capture_control.stop(),
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        // Antes do primeiro quadro isso falha a sessão. Depois, a thread reabre se a janela seguir viva.
        self.notify_ready(Err("A janela de captura foi fechada.".into()));
        self.flags.reopen.store(true, Ordering::SeqCst);
        Ok(())
    }
}

impl LiveVideo {
    fn too_early(&self, now: Instant) -> bool {
        let Some(last) = self.last_sent else {
            return false;
        };
        // Folga de 2 ms para um monitor a 60 Hz não cair para metade da taxa.
        let pace_us = self.flags.pace_us.load(Ordering::Relaxed).max(1_000);
        let budget = Duration::from_micros(pace_us).saturating_sub(PACE_SLACK);
        now.saturating_duration_since(last) < budget
    }

    fn notify_ready(&self, result: Result<(u32, u32), String>) {
        let mut slot = self.flags.ready.lock().unwrap_or_else(|err| err.into_inner());
        if let Some(tx) = slot.take() {
            let _ = tx.send(result);
        }
    }

    fn fail_frame(&mut self, err: String) -> Result<(), String> {
        if self.announced {
            eprintln!("[captura] quadro ignorado: {err}");
            Ok(())
        } else {
            self.notify_ready(Err(err.clone()));
            Err(err)
        }
    }
}

fn boot_capture(
    source_id: u32,
    kind: String,
    target_height: u32,
    _fps: u32,
    capture_audio: bool,
    stop: Arc<StopFlag>,
    stats: Arc<CaptureStats>,
    pace_us: Arc<AtomicU64>,
    live_pace_us: u64,
) -> Result<BootedCapture, String> {
    let (video_listener, video_port) = ws_local::bind()?;
    let audio_bound = if capture_audio { ws_local::bind().ok() } else { None };

    let (wake_tx, wake_rx) = sync_channel::<()>(1);
    let frames = Arc::new(FrameQueue {
        pending: Mutex::new(None),
        wake: wake_tx,
    });
    let pool = Arc::new(FramePool::with_two_buffers());
    let inflight = Arc::new(AtomicBool::new(false));
    let reopen = Arc::new(AtomicBool::new(false));
    let stop_video = Arc::clone(&stop);
    let inflight_video = Arc::clone(&inflight);
    let pool_video = Arc::clone(&pool);
    let stats_video = Arc::clone(&stats);
    let frames_video = Arc::clone(&frames);
    let video_thread = std::thread::Builder::new()
        .name("telinha-video-ws".into())
        .spawn(move || {
            video_socket(
                video_listener,
                wake_rx,
                frames_video,
                pool_video,
                inflight_video,
                stats_video,
                stop_video,
            )
        })
        .ok();

    let (audio_tx, audio_rx) = sync_channel::<Vec<f32>>(loopback::PCM_QUEUE);
    let audio_port = audio_bound.as_ref().map(|(_, port)| *port).unwrap_or(0);
    let mut audio_thread = None;
    let audio_pump = if let Some((listener, _)) = audio_bound {
        let stop_audio = Arc::clone(&stop);
        audio_thread = std::thread::Builder::new()
            .name("telinha-audio-ws".into())
            .spawn(move || audio_socket(listener, audio_rx, stop_audio))
            .ok();
        // Tela inteira exclui o áudio deste processo. Build antiga cai no loopback do dispositivo.
        match loopback::start(&kind, source_id, audio_tx, stop.share()) {
            Ok(pump) => Some(pump),
            Err(err) => {
                eprintln!("[captura] áudio indisponível: {err}");
                None
            }
        }
    } else {
        None
    };

    let mut runtime = BootedCapture {
        control: None,
        audio_pump,
        video_thread,
        audio_thread,
        frames,
        pool,
        inflight,
        reopen,
        stats,
        pace_us,
        live_pace_us,
        target_height,
        stop,
        width: 0,
        height: 0,
        sample_rate: 0,
        channels: 0,
        audio: false,
        video_port,
        audio_port,
    };
    let (control, size) = match open_announced(&kind, source_id, &runtime) {
        Ok(opened) => opened,
        Err(err) => {
            release_side_threads(
                &runtime.stop,
                None,
                runtime.audio_pump.take(),
                runtime.video_thread.take(),
                runtime.audio_thread.take(),
            );
            return Err(err);
        }
    };
    let audio_on = runtime.audio_pump.is_some();
    runtime.control = Some(control);
    runtime.width = size.0;
    runtime.height = size.1;
    runtime.sample_rate = if audio_on { 48_000 } else { 0 };
    runtime.channels = if audio_on { 2 } else { 0 };
    runtime.audio = audio_on;
    runtime.audio_port = if audio_on { audio_port } else { 0 };
    Ok(runtime)
}

fn open_announced(
    kind: &str,
    source_id: u32,
    runtime: &BootedCapture,
) -> Result<(CaptureControl<LiveVideo, String>, (u32, u32)), String> {
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    let flags = live_flags(runtime, false, Some(ready_tx));
    let control = match open_graphics_capture(kind, source_id, flags) {
        Ok(control) => control,
        Err(err) => return Err(err),
    };
    match ready_rx.recv_timeout(Duration::from_secs(8)) {
        Ok(Ok(size)) => Ok((control, size)),
        Ok(Err(err)) => {
            if let Err(stop_err) = control.stop() {
                eprintln!("[captura] encerrar WGC: {stop_err}");
            }
            Err(err)
        }
        Err(_) => {
            if let Err(stop_err) = control.stop() {
                eprintln!("[captura] encerrar WGC: {stop_err}");
            }
            Err("A captura não devolveu o primeiro quadro.".into())
        }
    }
}

fn reopen_capture(runtime: &mut BootedCapture, kind: &str, source_id: u32) {
    if let Some(control) = runtime.control.take() {
        if let Err(err) = control.stop() {
            eprintln!("[captura] reabrir: {err}");
        }
    }
    runtime.inflight.store(false, Ordering::Release);
    runtime.pool.ensure_one();
    match open_graphics_capture(kind, source_id, live_flags(runtime, true, None)) {
        Ok(control) => {
            runtime.control = Some(control);
            runtime.stats.reopened.fetch_add(1, Ordering::Relaxed);
        }
        Err(err) => {
            eprintln!("[captura] reabrir: {err}");
            runtime.reopen.store(true, Ordering::SeqCst);
        }
    }
}

fn live_flags(
    runtime: &BootedCapture,
    start_announced: bool,
    ready: Option<std::sync::mpsc::Sender<Result<(u32, u32), String>>>,
) -> LiveFlags {
    LiveFlags {
        target_height: runtime.target_height,
        frames: Arc::clone(&runtime.frames),
        pool: Arc::clone(&runtime.pool),
        stop: runtime.stop.share(),
        reopen: Arc::clone(&runtime.reopen),
        stats: Arc::clone(&runtime.stats),
        pace_us: Arc::clone(&runtime.pace_us),
        live_pace_us: runtime.live_pace_us,
        start_announced,
        ready: Mutex::new(ready),
    }
}

fn source_still_open(kind: &str, source_id: u32) -> bool {
    if kind == "monitor" {
        return find_monitor(source_id).is_ok();
    }
    unsafe { IsWindow(Some(HWND(handle_from_id(source_id)))).as_bool() }
}

fn open_graphics_capture(
    kind: &str,
    source_id: u32,
    flags: LiveFlags,
) -> Result<CaptureControl<LiveVideo, String>, String> {
    if kind == "monitor" {
        let monitor = find_monitor(source_id)?;
        return start_live(monitor, flags);
    }
    let window = find_window(source_id)?;
    start_live(window, flags)
}

fn start_live<T>(item: T, flags: LiveFlags) -> Result<CaptureControl<LiveVideo, String>, String>
where
    T: Copy + TryInto<windows_capture::settings::GraphicsCaptureItemType> + Send + 'static,
{
    let interval = MinimumUpdateIntervalSettings::Custom(capture_update_interval(flags.live_pace_us));
    let retry_item = item;
    let retry_flags = flags.duplicate();
    match start_live_with(item, flags, interval) {
        Ok(control) => Ok(control),
        Err(err) if update_interval_refused(&err) => {
            eprintln!(
                "[captura] Windows recusou o intervalo mínimo ({err}); captura segue com o padrão"
            );
            start_live_with(
                retry_item,
                retry_flags,
                MinimumUpdateIntervalSettings::Default,
            )
        }
        Err(err) => Err(err),
    }
}

fn update_interval_refused(err: &str) -> bool {
    err.to_ascii_lowercase().contains("minimum update interval")
}

fn start_live_with<T>(
    item: T,
    flags: LiveFlags,
    interval: MinimumUpdateIntervalSettings,
) -> Result<CaptureControl<LiveVideo, String>, String>
where
    T: TryInto<windows_capture::settings::GraphicsCaptureItemType> + Send + 'static,
{
    let settings = Settings::new(
        item,
        CursorCaptureSettings::WithCursor,
        DrawBorderSettings::WithoutBorder,
        SecondaryWindowSettings::Default,
        interval,
        DirtyRegionSettings::Default,
        ColorFormat::Bgra8,
        flags,
    );
    LiveVideo::start_free_threaded(settings).map_err(|err| err.to_string())
}

fn find_monitor(source_id: u32) -> Result<Monitor, String> {
    if let Ok(monitors) = Monitor::enumerate() {
        if let Some(monitor) = monitors
            .into_iter()
            .find(|monitor| handle_id(monitor.as_raw_hmonitor()) == source_id)
        {
            return Ok(monitor);
        }
    }
    let monitor = Monitor::from_raw_hmonitor(handle_from_id(source_id));
    if monitor.as_raw_hmonitor().is_null() {
        return Err("Tela não encontrada.".into());
    }
    Ok(monitor)
}

fn find_window(source_id: u32) -> Result<Window, String> {
    if let Ok(windows) = Window::enumerate() {
        if let Some(window) = windows
            .into_iter()
            .find(|window| handle_id(window.as_raw_hwnd()) == source_id)
        {
            return Ok(window);
        }
    }
    let window = Window::from_raw_hwnd(handle_from_id(source_id));
    if window.as_raw_hwnd().is_null() {
        return Err("Janela não encontrada.".into());
    }
    Ok(window)
}

fn handle_id(handle: *mut std::ffi::c_void) -> u32 {
    handle as usize as u32
}

fn handle_from_id(source_id: u32) -> *mut std::ffi::c_void {
    source_id as i32 as isize as *mut std::ffi::c_void
}

fn release_side_threads(
    stop: &StopFlag,
    control: Option<CaptureControl<LiveVideo, String>>,
    audio_pump: Option<loopback::AudioPump>,
    video_thread: Option<JoinHandle<()>>,
    audio_thread: Option<JoinHandle<()>>,
) {
    stop.request();
    if let Some(control) = control {
        if let Err(err) = control.stop() {
            eprintln!("[captura] encerrar WGC: {err}");
        }
    }
    if let Some(pump) = audio_pump {
        pump.stop(&stop.share());
    }
    if let Some(thread) = video_thread {
        let _ = thread.join();
    }
    if let Some(thread) = audio_thread {
        let _ = thread.join();
    }
}

fn video_socket(
    listener: std::net::TcpListener,
    wake: Receiver<()>,
    frames: Arc<FrameQueue>,
    pool: Arc<FramePool>,
    inflight: Arc<AtomicBool>,
    stats: Arc<CaptureStats>,
    stop: Arc<StopFlag>,
) {
    raise_thread_priority();
    let Ok(mut stream) = ws_local::accept(&listener, &stop.share()) else {
        inflight.store(false, Ordering::Release);
        return;
    };
    // O tempo só reconsulta a parada. Um byte atrasado não confirma o quadro seguinte.
    let _ = stream.set_read_timeout(Some(Duration::from_millis(50)));
    let mut next_sequence: u32 = 1;
    while !stop.requested() {
        let mut buffer = if let Some(buffer) = frames.take() {
            buffer
        } else {
            match wake.recv_timeout(Duration::from_millis(50)) {
                Ok(()) => match frames.take() {
                    Some(buffer) => buffer,
                    None => continue,
                },
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        };
        while wake.try_recv().is_ok() {}
        let sequence = next_sequence;
        next_sequence = next_sequence.wrapping_add(1);
        if !stamp_frame_sequence(&mut buffer, sequence) {
            pool.give(buffer);
            continue;
        }
        inflight.store(true, Ordering::Release);
        if ws_local::write_binary(&mut stream, &buffer).is_err() {
            inflight.store(false, Ordering::Release);
            pool.give(buffer);
            break;
        }
        stats.sent.fetch_add(1, Ordering::Relaxed);
        let waited = Instant::now();
        match wait_for_ack(&mut stream, sequence, &stop) {
            AckWait::Matched => {
                let micros = waited.elapsed().as_micros() as u64;
                stats.ack_wait_us.fetch_add(micros, Ordering::Relaxed);
                stats.ack_samples.fetch_add(1, Ordering::Relaxed);
                pool.give(buffer);
                inflight.store(false, Ordering::Release);
            }
            AckWait::Stopped | AckWait::Closed => {
                pool.give(buffer);
                inflight.store(false, Ordering::Release);
                break;
            }
        }
    }
}

enum AckWait {
    Matched,
    Stopped,
    Closed,
}

/// Um quadro enviado fica sem confirmação. Outro número não libera o próximo.
fn wait_for_ack(stream: &mut std::net::TcpStream, sequence: u32, stop: &StopFlag) -> AckWait {
    loop {
        if stop.requested() {
            return AckWait::Stopped;
        }
        match ws_local::read_client(stream) {
            Ok(None) => continue,
            Ok(Some(payload)) if ack_matches(&payload, sequence) => return AckWait::Matched,
            Ok(Some(_)) => continue,
            Err(_) => return AckWait::Closed,
        }
    }
}

fn stamp_frame_sequence(packet: &mut [u8], sequence: u32) -> bool {
    let Some(slot) = packet.get_mut(FRAME_SEQ_OFFSET..FRAME_SEQ_OFFSET + 4) else {
        return false;
    };
    slot.copy_from_slice(&sequence.to_le_bytes());
    true
}

fn ack_matches(payload: &[u8], sequence: u32) -> bool {
    let Some(bytes) = payload.get(..4) else {
        return false;
    };
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == sequence
}

fn audio_socket(listener: std::net::TcpListener, pcm: Receiver<Vec<f32>>, stop: Arc<StopFlag>) {
    let Ok(mut stream) = ws_local::accept(&listener, &stop.share()) else {
        return;
    };
    let mut packet = Vec::with_capacity(960 * 2 * 4);
    while !stop.requested() {
        let samples = match pcm.recv_timeout(Duration::from_millis(50)) {
            Ok(samples) => samples,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        packet.clear();
        packet.reserve(samples.len() * 4);
        for sample in &samples {
            packet.extend_from_slice(&sample.to_le_bytes());
        }
        if ws_local::write_binary(&mut stream, &packet).is_err() {
            break;
        }
    }
}

/// `u32` little-endian de largura, `u32` de altura, `u32` de sequência (o envio
/// preenche), depois BGRA8 sem folga.
///
/// Os bytes saem como o Windows Graphics Capture entregou. O shader troca R e B.
/// A imagem entra na caixa 16:9 da altura pedida. Zero mantém o tamanho nativo.
fn pack_live_frame(
    src: &[u8],
    src_width: u32,
    src_height: u32,
    row_pitch: u32,
    target_height: u32,
    dest: &mut Vec<u8>,
) -> Result<(u32, u32), String> {
    if src_width < 2 || src_height < 2 {
        return Err("Quadro pequeno demais.".into());
    }
    let pitch = row_pitch as usize;
    let tight = src_width as usize * 4;
    if pitch < tight {
        return Err("Passo de linha inválido.".into());
    }
    let need = (src_height as usize - 1)
        .checked_mul(pitch)
        .and_then(|offset| offset.checked_add(tight))
        .ok_or("Quadro grande demais.")?;
    if src.len() < need {
        return Err("Buffer de vídeo curto.".into());
    }
    let (dst_w, dst_h) = output_size(src_width, src_height, target_height);
    let pixels = (dst_w as usize)
        .checked_mul(dst_h as usize)
        .and_then(|count| count.checked_mul(4))
        .ok_or("Quadro grande demais.")?;
    dest.clear();
    dest.reserve(FRAME_HEADER_LEN + pixels);
    dest.extend_from_slice(&dst_w.to_le_bytes());
    dest.extend_from_slice(&dst_h.to_le_bytes());
    dest.extend_from_slice(&0u32.to_le_bytes());
    let src_w = even_dim(src_width);
    let src_h = even_dim(src_height);
    if dst_w == src_w && dst_h == src_h {
        copy_plane(src, pitch, src_w, src_h, dest);
    } else {
        let start = dest.len();
        dest.resize(start + pixels, 0);
        scale_nearest(src, pitch, src_w, src_h, dst_w, dst_h, &mut dest[start..]);
    }
    Ok((dst_w, dst_h))
}

fn output_size(src_width: u32, src_height: u32, target_height: u32) -> (u32, u32) {
    let src_w = even_dim(src_width).max(2);
    let src_h = even_dim(src_height).max(2);
    if target_height == 0 {
        return (src_w, src_h);
    }
    let max_h = even_dim(target_height).max(2);
    let max_w = even_dim(max_h.saturating_mul(16) / 9).max(2);
    if src_w <= max_w && src_h <= max_h {
        return (src_w, src_h);
    }
    let width_bound = u64::from(max_w) * u64::from(src_h);
    let height_bound = u64::from(max_h) * u64::from(src_w);
    if width_bound <= height_bound {
        let dst_h = even_dim(((u64::from(src_h) * u64::from(max_w)) / u64::from(src_w)) as u32).max(2);
        (max_w, dst_h)
    } else {
        let dst_w = even_dim(((u64::from(src_w) * u64::from(max_h)) / u64::from(src_h)) as u32).max(2);
        (dst_w, max_h)
    }
}

fn copy_plane(src: &[u8], pitch: usize, width: u32, height: u32, dest: &mut Vec<u8>) {
    let row_bytes = width as usize * 4;
    if pitch == row_bytes {
        let bytes = row_bytes * height as usize;
        dest.extend_from_slice(&src[..bytes]);
        return;
    }
    for y in 0..height as usize {
        let start = y * pitch;
        dest.extend_from_slice(&src[start..start + row_bytes]);
    }
}

fn scale_nearest(
    src: &[u8],
    pitch: usize,
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
    dest: &mut [u8],
) {
    for y in 0..dst_h {
        let sy = (u64::from(y) * u64::from(src_h) / u64::from(dst_h)) as usize;
        let src_row = &src[sy * pitch..];
        let dst_row = &mut dest[(y as usize) * (dst_w as usize) * 4..];
        for x in 0..dst_w {
            let sx = (u64::from(x) * u64::from(src_w) / u64::from(dst_w)) as usize;
            let pixel = &src_row[sx * 4..sx * 4 + 4];
            let out = &mut dst_row[(x as usize) * 4..(x as usize) * 4 + 4];
            out.copy_from_slice(pixel);
        }
    }
}

/// `u32` little-endian de largura, `u32` de altura, `u32` de sequência, depois RGBA8 sem folga.
#[cfg(test)]
fn pack_into(buf: &mut Vec<u8>, image: &RgbaImage) -> Result<(), String> {
    let raw = image.as_raw();
    let pixels = (image.width() as usize)
        .checked_mul(image.height() as usize)
        .ok_or("Quadro grande demais.")?;
    let bytes = pixels.checked_mul(4).ok_or("Quadro grande demais.")?;
    if raw.len() != bytes {
        return Err("Buffer de vídeo inconsistente.".into());
    }
    buf.clear();
    buf.reserve(FRAME_HEADER_LEN + bytes);
    buf.extend_from_slice(&image.width().to_le_bytes());
    buf.extend_from_slice(&image.height().to_le_bytes());
    buf.extend_from_slice(&0u32.to_le_bytes());
    buf.extend_from_slice(raw);
    Ok(())
}

#[cfg(test)]
fn pack_rgba(image: &RgbaImage) -> Vec<u8> {
    let mut bytes = Vec::new();
    pack_into(&mut bytes, image).expect("quadro de teste");
    bytes
}

pub fn list_sources() -> Result<Vec<CaptureSourceDto>, String> {
    let mut sources = Vec::new();
    let own_pid = std::process::id();

    let mut monitors = xcap::Monitor::all().map_err(|err| err.to_string())?;
    monitors.sort_by_key(|monitor| !monitor.is_primary().unwrap_or(false));
    for monitor in monitors {
        let id = monitor.id().map_err(|err| err.to_string())?;
        let name = monitor.name().unwrap_or_else(|_| "Tela".into());
        let width = monitor.width().unwrap_or(0);
        let height = monitor.height().unwrap_or(0);
        if width < 16 || height < 16 {
            continue;
        }
        let Ok(image) = monitor.capture_image() else { continue };
        let thumbnail = match thumbnail_data_url(&image) {
            Ok(url) => url,
            Err(_) => continue,
        };
        sources.push(CaptureSourceDto {
            id: id.to_string(),
            kind: "monitor".into(),
            title: name.clone(),
            app_name: "Tela".into(),
            width,
            height,
            thumbnail,
        });
    }

    sources.extend(list_window_sources(own_pid)?);
    Ok(sources)
}

/// Janelas pelo Win32, sem depender de `OpenProcess`.
///
/// O `id` é o `HWND` truncado do mesmo jeito que `find_window` compara na
/// captura ao vivo. Nome de executável negado pelo anti-cheat vira string
/// vazia. Miniatura GDI que falha vira um JPEG escuro, e a janela fica.
fn list_window_sources(own_pid: u32) -> Result<Vec<CaptureSourceDto>, String> {
    let hwnds = enum_hwnds()?;
    let captured = xcap::Window::all().unwrap_or_default();
    let mut sources = Vec::new();
    for hwnd in hwnds {
        if let Some(source) = window_source(hwnd, own_pid, &captured) {
            sources.push(source);
        }
    }
    Ok(sources)
}

fn enum_hwnds() -> Result<Vec<HWND>, String> {
    let mut hwnds = Vec::new();
    unsafe {
        EnumWindows(Some(push_hwnd), LPARAM(&mut hwnds as *mut Vec<HWND> as isize))
            .map_err(|err| err.to_string())?;
    }
    Ok(hwnds)
}

unsafe extern "system" fn push_hwnd(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
    if let Some(list) = (lparam.0 as *mut Vec<HWND>).as_mut() {
        list.push(hwnd);
    }
    TRUE
}

fn window_source(hwnd: HWND, own_pid: u32, captured: &[xcap::Window]) -> Option<CaptureSourceDto> {
    if unsafe { !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() } {
        return None;
    }
    if is_cloaked(hwnd) || is_shell_class(&window_class(hwnd)) {
        return None;
    }
    let pid = window_pid(hwnd);
    if pid == own_pid {
        return None;
    }
    let title = window_title(hwnd);
    let app_name = executable_name(pid);
    if skip_window(&title, &app_name) {
        return None;
    }
    let (width, height) = window_size(hwnd)?;
    let id = handle_id(hwnd.0);
    if id == 0 {
        return None;
    }
    Some(CaptureSourceDto {
        id: id.to_string(),
        kind: "window".into(),
        title,
        app_name,
        width,
        height,
        thumbnail: window_thumbnail(id, captured),
    })
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    let read = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    // Falha aqui não esconde a janela: alguns processos bloqueiam a consulta.
    read.is_ok() && cloaked != 0
}

fn window_class(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

fn is_shell_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Progman" | "Button" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    )
}

fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid
}

fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 512];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

/// Caminho do executável. `ACCESS_DENIED` devolve vazio e a janela continua.
fn executable_name(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    let Ok(handle) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else {
        return String::new();
    };
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    let read = unsafe {
        QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
    };
    unsafe {
        CloseHandle(handle).ok();
    }
    if read.is_err() || len == 0 {
        return String::new();
    }
    let path = String::from_utf16_lossy(&buf[..len as usize]);
    path.rsplit(['\\', '/']).next().unwrap_or("").to_string()
}

fn window_size(hwnd: HWND) -> Option<(u32, u32)> {
    let mut rect = RECT::default();
    let bounds = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut core::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        )
    };
    if bounds.is_err() {
        rect = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut rect) }.ok()?;
    }
    let width = rect.right.saturating_sub(rect.left);
    let height = rect.bottom.saturating_sub(rect.top);
    if width < 16 || height < 16 {
        return None;
    }
    Some((width as u32, height as u32))
}

fn window_thumbnail(id: u32, captured: &[xcap::Window]) -> String {
    let image = captured
        .iter()
        .find(|window| window.id().unwrap_or(0) == id)
        .and_then(|window| window.capture_image().ok());
    thumbnail_from_image(image.as_ref())
}

fn skip_window(title: &str, app_name: &str) -> bool {
    let title = title.trim();
    if title.is_empty() {
        return true;
    }
    let title_l = title.to_lowercase();
    let app_l = app_name.trim().to_lowercase();
    // Só o processo do app sai da lista. O título da página fica: o Brave com a
    // aba do Telinha aberta se chama "Telinha do Botecao - Brave".
    if app_l.contains("telinha-do-botecao") || app_l.contains("telinha do botecao") {
        return true;
    }
    const EXACT: &[&str] = &[
        "program manager",
        "windows input experience",
        "windows shell experience host",
        "microsoft text input application",
        "msctfime ui",
        "default ime",
    ];
    EXACT.iter().any(|name| title_l == *name || app_l == *name)
        || (title_l.starts_with("ole") && title_l.contains("wnd"))
}

#[cfg(test)]
fn even_crop(image: RgbaImage) -> RgbaImage {
    let width = even_dim(image.width()).max(2);
    let height = even_dim(image.height()).max(2);
    if width == image.width() && height == image.height() {
        return image;
    }
    let width = width.min(image.width());
    let height = height.min(image.height());
    image::imageops::crop_imm(&image, 0, 0, width, height).to_image()
}

fn even_dim(value: u32) -> u32 {
    value - (value % 2)
}

/// JPEG da captura, ou um retângulo escuro quando o GDI não lê a janela.
fn thumbnail_from_image(image: Option<&RgbaImage>) -> String {
    if let Some(image) = image {
        if let Ok(url) = thumbnail_data_url(image) {
            return url;
        }
    }
    dark_thumbnail()
}

fn dark_thumbnail() -> String {
    let image = RgbaImage::from_pixel(16, 9, image::Rgba([15, 20, 25, 255]));
    thumbnail_data_url(&image).unwrap_or_default()
}

fn thumbnail_data_url(image: &RgbaImage) -> Result<String, String> {
    let (width, height) = image.dimensions();
    let thumb = if width > THUMB_WIDTH && width > 0 {
        let next_h = ((u64::from(height) * u64::from(THUMB_WIDTH)) / u64::from(width)).max(1) as u32;
        image::imageops::resize(image, THUMB_WIDTH, next_h, image::imageops::FilterType::Triangle)
    } else {
        image.clone()
    };
    let jpeg = encode_jpeg(thumb, THUMB_QUALITY)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(jpeg);
    Ok(format!("data:image/jpeg;base64,{encoded}"))
}

fn encode_jpeg(image: RgbaImage, quality: u8) -> Result<Vec<u8>, String> {
    let rgb = image::DynamicImage::ImageRgba8(image).into_rgb8();
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, quality)
        .encode(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            ExtendedColorType::Rgb8,
        )
        .map_err(|err| err.to_string())?;
    Ok(bytes)
}

#[tauri::command]
pub async fn list_capture_sources() -> Result<Vec<CaptureSourceDto>, String> {
    tauri::async_runtime::spawn_blocking(list_sources)
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn start_native_capture(
    host: tauri::State<'_, CaptureHost>,
    source_id: String,
    kind: String,
    target_height: u32,
    fps: u32,
    capture_audio: bool,
) -> Result<CaptureSessionInfo, String> {
    host.start(source_id, kind, target_height, fps, capture_audio)
        .await
}

#[tauri::command]
pub async fn set_native_capture_viewers(
    host: tauri::State<'_, CaptureHost>,
    session_id: u64,
    viewers: u32,
) -> Result<(), String> {
    host.set_viewers(session_id, viewers)
}

#[tauri::command]
pub async fn native_capture_stats(
    host: tauri::State<'_, CaptureHost>,
    session_id: u64,
) -> Result<CaptureStatsDto, String> {
    host.stats(session_id)
        .ok_or_else(|| "Sessão de captura encerrada.".to_string())
}

#[tauri::command]
pub async fn stop_native_capture(
    host: tauri::State<'_, CaptureHost>,
    session_id: u64,
) -> Result<(), String> {
    let Some(session) = host.detach(session_id) else { return Ok(()) };
    if let Some(shutdown) = session.shutdown {
        let _ = shutdown.send(());
    }
    if let Some(thread) = session.thread {
        tauri::async_runtime::spawn_blocking(move || thread.join())
            .await
            .map_err(|err| err.to_string())?
            .map_err(|_| "A thread de captura não encerrou.".to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_stats_stamp_the_read() {
        let stats = CaptureStats::new();
        let before = wall_time_ms();
        let snap = stats.snapshot();
        let after = wall_time_ms();
        assert!(snap.read_at_ms >= before && snap.read_at_ms <= after);
        assert_eq!(snap.sent, 0);
        assert!(snap.ack_wait_ms.is_none());
    }

    #[test]
    fn protected_window_without_exe_name_stays_listed() {
        assert!(!skip_window("Jogo", ""));
        assert!(!skip_window("Jogo", "game.exe"));
    }

    #[test]
    fn failed_thumbnail_is_a_dark_jpeg() {
        use base64::Engine;
        let url = thumbnail_from_image(None);
        let encoded = url
            .strip_prefix("data:image/jpeg;base64,")
            .expect("data url");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .expect("base64");
        assert_eq!(&bytes[..3], &[0xFF, 0xD8, 0xFF]);
        let image = image::load_from_memory(&bytes).expect("jpeg");
        assert_eq!((image.width(), image.height()), (16, 9));
    }

    #[test]
    fn browser_showing_the_site_stays_listed() {
        assert!(!skip_window("Telinha do Botecao - Brave", "brave.exe"));
        assert!(!skip_window("Telinha do Botecão - Google Chrome", "chrome.exe"));
        assert!(skip_window("Telinha do Botecao", "telinha-do-botecao.exe"));
        assert!(skip_window("", "brave.exe"));
    }

    #[test]
    fn rgba_header_is_width_height_sequence_then_pixels() {
        let image = RgbaImage::from_pixel(2, 2, image::Rgba([1, 2, 3, 255]));
        let packed = pack_rgba(&image);
        assert_eq!(&packed[..4], &2u32.to_le_bytes());
        assert_eq!(&packed[4..8], &2u32.to_le_bytes());
        assert_eq!(&packed[8..12], &0u32.to_le_bytes());
        assert_eq!(packed.len(), FRAME_HEADER_LEN + 2 * 2 * 4);
        assert_eq!(&packed[12..16], &[1, 2, 3, 255]);
    }

    #[test]
    fn ack_matches_only_the_sent_sequence() {
        assert!(ack_matches(&7u32.to_le_bytes(), 7));
        assert!(!ack_matches(&6u32.to_le_bytes(), 7));
        assert!(!ack_matches(&[1], 1));
        assert!(!ack_matches(&[], 0));
    }

    #[test]
    fn stamp_writes_the_sequence_without_touching_pixels() {
        let mut packet = vec![0u8; 16];
        packet[0..4].copy_from_slice(&2u32.to_le_bytes());
        packet[4..8].copy_from_slice(&2u32.to_le_bytes());
        packet[12..16].copy_from_slice(&[1, 2, 3, 255]);
        assert!(stamp_frame_sequence(&mut packet, 7));
        assert_eq!(&packet[8..12], &7u32.to_le_bytes());
        assert_eq!(&packet[12..16], &[1, 2, 3, 255]);
        assert!(!stamp_frame_sequence(&mut [0u8; 11], 8));
    }

    #[test]
    fn odd_frame_is_cropped_without_resampling() {
        let image = RgbaImage::from_fn(3, 3, |x, y| image::Rgba([x as u8, y as u8, 0, 255]));
        let cropped = even_crop(image);
        assert_eq!(cropped.dimensions(), (2, 2));
        assert_eq!(cropped.get_pixel(1, 1).0, [1, 1, 0, 255]);
    }

    #[test]
    fn bgra_rows_are_copied_without_swapping_and_skip_pitch_padding() {
        let mut src = vec![0u8; 12 * 2];
        src[0..4].copy_from_slice(&[1, 2, 3, 255]);
        src[4..8].copy_from_slice(&[4, 5, 6, 255]);
        src[12..16].copy_from_slice(&[7, 8, 9, 255]);
        src[16..20].copy_from_slice(&[10, 11, 12, 255]);
        let mut packed = Vec::new();
        let (width, height) = pack_live_frame(&src, 2, 2, 12, 0, &mut packed).unwrap();
        assert_eq!((width, height), (2, 2));
        assert_eq!(&packed[..4], &2u32.to_le_bytes());
        assert_eq!(&packed[4..8], &2u32.to_le_bytes());
        assert_eq!(&packed[8..12], &0u32.to_le_bytes());
        assert_eq!(&packed[12..16], &[1, 2, 3, 255]);
        assert_eq!(&packed[16..20], &[4, 5, 6, 255]);
        assert_eq!(&packed[20..24], &[7, 8, 9, 255]);
        assert_eq!(&packed[24..28], &[10, 11, 12, 255]);
        assert_eq!(packed.len(), FRAME_HEADER_LEN + 16);
    }

    #[test]
    fn idle_pace_is_four_frames_a_second_until_someone_watches() {
        assert_eq!(pace_for_viewers(33_333, 0), 250_000);
        assert_eq!(pace_for_viewers(33_333, 1), 33_333);
        assert_eq!(pace_for_viewers(16_666, 3), 16_666);
    }

    #[test]
    fn capture_update_interval_is_the_live_period_minus_two_ms() {
        assert_eq!(
            capture_update_interval(1_000_000 / 30),
            Duration::from_micros(31_333)
        );
        assert_eq!(
            capture_update_interval(1_000_000 / 60),
            Duration::from_micros(14_666)
        );
    }

    #[test]
    fn refused_minimum_update_interval_falls_back_without_hiding_other_errors() {
        let refused = "Graphics capture error: Setting a minimum update interval is not supported by the Graphics Capture API on this platform.";
        assert!(update_interval_refused(refused));
        assert!(!update_interval_refused("Tela não encontrada."));
    }

    #[test]
    fn output_fits_inside_the_16_by_9_box() {
        assert_eq!(output_size(2560, 1080, 1080), (1920, 810));
        assert_eq!(output_size(2560, 1080, 720), (1280, 540));
        assert_eq!(output_size(1920, 1080, 1080), (1920, 1080));
        assert_eq!(output_size(1280, 720, 0), (1280, 720));
        assert_eq!(output_size(3440, 1440, 1080), (1920, 802));
    }

    #[test]
    fn live_frame_scales_when_it_does_not_fit_the_box() {
        let mut src = vec![0u8; 4 * 4 * 4];
        for y in 0..4 {
            for x in 0..4 {
                let i = (y * 4 + x) * 4;
                src[i] = x as u8;
                src[i + 1] = y as u8;
                src[i + 2] = 9;
                src[i + 3] = 255;
            }
        }
        let mut native = Vec::new();
        let native_size = pack_live_frame(&src, 4, 4, 16, 0, &mut native).unwrap();
        assert_eq!(native_size, (4, 4));
        assert_eq!(&native[8..12], &0u32.to_le_bytes());
        assert_eq!(&native[12..16], &[0, 0, 9, 255]);

        let mut scaled = Vec::new();
        let scaled_size = pack_live_frame(&src, 4, 4, 16, 2, &mut scaled).unwrap();
        assert_eq!(scaled_size, (2, 2));
        assert_eq!(&scaled[12..16], &[0, 0, 9, 255]);
        assert_eq!(&scaled[16..20], &[2, 0, 9, 255]);
        assert_eq!(&scaled[20..24], &[0, 2, 9, 255]);
    }

    /// Cabe a imagem em largura e altura. O `output_size` de 1080p usa 1920×1080.
    fn fit_box(src_w: u32, src_h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
        let w = even_dim(src_w).max(2);
        let h = even_dim(src_h).max(2);
        if w <= max_w && h <= max_h {
            return (w, h);
        }
        let scale = (f64::from(max_w) / f64::from(w)).min(f64::from(max_h) / f64::from(h));
        let out_w = even_dim((f64::from(w) * scale).round() as u32).max(2);
        let out_h = even_dim((f64::from(h) * scale).round() as u32).max(2);
        (out_w, out_h)
    }

    fn percentile(samples: &[u128], fraction: f64) -> u128 {
        let index = ((samples.len() - 1) as f64 * fraction).round() as usize;
        samples[index]
    }

    struct Pace {
        median_us: u128,
        p95_us: u128,
    }

    fn measure(frames: usize, mut step: impl FnMut()) -> Pace {
        step();
        let mut samples = Vec::with_capacity(frames);
        for _ in 0..frames {
            let started = Instant::now();
            step();
            samples.push(started.elapsed().as_micros());
        }
        samples.sort_unstable();
        Pace {
            median_us: percentile(&samples, 0.50),
            p95_us: percentile(&samples, 0.95),
        }
    }

    fn paint(width: u32, height: u32) -> Vec<u8> {
        vec![0u8; width as usize * height as usize * 4]
    }

    /// Empacota a ultrawide do teste com o Alex e a redução por largura e altura.
    ///
    /// O orçamento é o de um quadro: 33 ms a 30 fps e 16 ms a 60 fps. Em debug o
    /// teste só confere tamanho, porque o tempo não representa o app.
    #[test]
    fn load_ultrawide_pack_stays_inside_the_frame_budget() {
        let frames = if cfg!(debug_assertions) { 4 } else { 90 };
        let budget_30_us = 33_000;
        let budget_60_us = 16_000;

        let native = output_size(2560, 1080, 0);
        let boxed = output_size(2560, 1080, 1080);
        let down_720 = output_size(2560, 1080, 720);
        assert_eq!(native, (2560, 1080));
        assert_eq!(boxed, (1920, 810));
        assert_eq!(fit_box(2560, 1080, 1920, 1080), boxed);
        assert_eq!(down_720, (1280, 540));
        assert_eq!(output_size(1920, 1080, 1080), (1920, 1080));

        let ultrawide = paint(2560, 1080);
        let full_hd = paint(1920, 1080);
        let mut packed = Vec::new();
        let copy = measure(frames, || {
            let size = pack_live_frame(&ultrawide, 2560, 1080, 2560 * 4, 0, &mut packed).unwrap();
            assert_eq!(size, (2560, 1080));
            std::hint::black_box(packed.len());
        });
        let hd = measure(frames, || {
            let size = pack_live_frame(&full_hd, 1920, 1080, 1920 * 4, 1080, &mut packed).unwrap();
            assert_eq!(size, (1920, 1080));
            std::hint::black_box(packed.len());
        });
        let fitted = measure(frames, || {
            let size = pack_live_frame(&ultrawide, 2560, 1080, 2560 * 4, 1080, &mut packed).unwrap();
            assert_eq!(size, boxed);
            std::hint::black_box(packed.len());
        });
        let scaled_720 = measure(frames, || {
            let size = pack_live_frame(&ultrawide, 2560, 1080, 2560 * 4, 720, &mut packed).unwrap();
            assert_eq!(size, down_720);
            std::hint::black_box(packed.len());
        });

        let ms = |us: u128| us as f64 / 1000.0;
        eprintln!(
            "carga de empacotamento, {frames} quadros, sem WebSocket e sem encoder\n\
             ultrawide 2560x1080 cópia nativa: mediana {copy_med:.2} ms, p95 {copy_p95:.2} ms, pacote {copy_mb:.1} MB\n\
             full hd 1920x1080 cópia: mediana {hd_med:.2} ms, p95 {hd_p95:.2} ms, pacote {hd_mb:.1} MB\n\
             ultrawide em 1080p (1920x810): mediana {fit_med:.2} ms, p95 {fit_p95:.2} ms, pacote {fit_mb:.1} MB\n\
             ultrawide em 720p (1280x540): mediana {low_med:.2} ms, p95 {low_p95:.2} ms, pacote {low_mb:.1} MB\n\
             orçamento: {budget_30:.0} ms a 30 fps, {budget_60:.0} ms a 60 fps",
            copy_med = ms(copy.median_us),
            copy_p95 = ms(copy.p95_us),
            copy_mb = (FRAME_HEADER_LEN + 2560 * 1080 * 4) as f64 / (1024.0 * 1024.0),
            hd_med = ms(hd.median_us),
            hd_p95 = ms(hd.p95_us),
            hd_mb = (FRAME_HEADER_LEN + 1920 * 1080 * 4) as f64 / (1024.0 * 1024.0),
            fit_med = ms(fitted.median_us),
            fit_p95 = ms(fitted.p95_us),
            fit_mb = (FRAME_HEADER_LEN + 1920 * 810 * 4) as f64 / (1024.0 * 1024.0),
            low_med = ms(scaled_720.median_us),
            low_p95 = ms(scaled_720.p95_us),
            low_mb = (FRAME_HEADER_LEN + 1280 * 540 * 4) as f64 / (1024.0 * 1024.0),
            budget_30 = budget_30_us as f64 / 1000.0,
            budget_60 = budget_60_us as f64 / 1000.0,
        );

        if cfg!(debug_assertions) {
            return;
        }
        assert!(
            copy.median_us <= budget_60_us && copy.p95_us <= budget_30_us,
            "a cópia da ultrawide passou do orçamento de quadro"
        );
        assert!(
            hd.median_us <= budget_60_us && hd.p95_us <= budget_30_us,
            "a cópia de 1920x1080 passou do orçamento de quadro"
        );
        assert!(
            fitted.median_us <= budget_60_us && fitted.p95_us <= budget_30_us,
            "reduzir a ultrawide para 1920x810 passou do orçamento de quadro"
        );
        assert!(
            scaled_720.median_us <= budget_60_us && scaled_720.p95_us <= budget_30_us,
            "encaixar a ultrawide em 720p passou do orçamento de quadro"
        );
    }
}
