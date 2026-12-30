//! Captura WGC e o laço que entrega NV12 ao encode da sala.
//! A gravação em arquivo e os modos de teste ficaram na prova de conceito.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::convert::{Converted, Gpu, SharedCopy};
use super::schedule::{
    AudioSource, VideoEncoderKind,
    bitrate_close_enough, help_text, pack_like_app, parse_cli, vbv_bits, BytesStats, CaptureMode,
    Cli, RunConfig, Stage, MEASURE_SECS,
    REPEATED_SMALL_BYTES, TARGET_HEIGHT,
};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Console::SetConsoleCtrlHandler;
use windows::Win32::UI::WindowsAndMessaging::IsWindow;
use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    GraphicsCaptureItemType, MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};
use windows_capture::window::Window;

const FRAME_PERIOD: Duration = Duration::from_nanos(1_000_000_000 / 30);
/// Intervalo mínimo pedido ao WGC (1 ms): não perde ciclos de v-sync; o teto vem do `FramePacer` quando `target_fps < 60`.
const WGC_MIN_INTERVAL: Duration = Duration::from_millis(1);
pub(crate) const FIRST_FRAME_WAIT: Duration = Duration::from_secs(15);

pub(crate) static STOP: AtomicBool = AtomicBool::new(false);

/// O que o WGC captura: o monitor primário ou uma janela achada pelo título.
#[derive(Clone)]
enum Target {
    Monitor(Monitor),
    Window(Window, String),
}

impl Target {
    fn describe(&self) -> String {
        match self {
            Self::Monitor(_) => "alvo=monitor primario".to_string(),
            Self::Window(_, title) => format!("alvo=janela titulo=\"{title}\""),
        }
    }
}

/// Quadros que o caminho `--captura-igual-ao-app` descartou por ritmo e quantos copiou.
#[derive(Default)]
struct AppPathCounters {
    paced_out: AtomicU64,
    copied: AtomicU64,
}

pub(crate) struct Session {
    stage: Stage,
    capture_mode: CaptureMode,
    app_counters: AppPathCounters,
    /// Todo quadro que o WGC entregou ao callback, inclusive os descartados por ritmo.
    wgc_arrived: AtomicU64,
    boot: Mutex<Boot>,
    boot_cv: Condvar,
    latest: Mutex<Option<Published>>,
    pub(crate) fatal: Mutex<Option<String>>,
    /// Só na etapa `webrtc`: acorda a thread de encode a cada quadro publicado.
    wake: Option<mpsc::Sender<super::webrtc::Wake>>,
    /// Janela ou monitor da sala. Sem isso, a captura fechada encerra a prova de conceito.
    source: Mutex<Option<(String, u32)>>,
    /// Troca de fonte pedida pelo app sem derrubar encode nem espectadores.
    pending_source: Mutex<Option<(String, u32)>>,
    /// Ritmo alvo da captura (WGC); o controlador de FPS atualiza ao vivo.
    pub(crate) target_fps: Arc<AtomicU32>,
    /// Teto de altura do vídeo (720 ou 1080); o app troca ao vivo.
    target_height: AtomicU32,
    /// Canal para trocar a fonte de áudio. Preenchido por `run_session`; `None` no sintético.
    pub(crate) audio_switch: Mutex<Option<mpsc::Sender<super::audio_switch::Command>>>,
}

pub(crate) static ROOM_SESSION: Mutex<Option<Arc<Session>>> = Mutex::new(None);

/// Troca a resolução da transmissão ativa. Vale no próximo quadro capturado: o conversor
/// muda de tamanho e o encode reabre o encoder com IDR, sem derrubar quem assiste.
pub(crate) fn request_target_height(height: u32) -> Result<(), String> {
    let session = ROOM_SESSION
        .lock()
        .expect("room")
        .clone()
        .ok_or_else(|| "Nenhuma transmissão nativa ativa.".to_string())?;
    session.target_height.store(height, Ordering::SeqCst);
    Ok(())
}

/// Espera máxima da troca de áudio. Passado disso a troca de vídeo não acontece.
const AUDIO_SWITCH_WAIT: Duration = Duration::from_secs(8);

/// Fonte de áudio para a janela ou tela escolhida. Sem captura de áudio, fica `Muted`:
/// o áudio segue negociado em silêncio e uma troca depois pode trazer som.
pub(crate) fn audio_source_for(kind: &str, source_id: u32, capture_audio: bool) -> AudioSource {
    if !capture_audio {
        AudioSource::Muted
    } else if kind == "window" {
        AudioSource::Window(source_id)
    } else {
        AudioSource::Monitor
    }
}

/// Troca a janela ou tela capturada enquanto a transmissão nativa está ativa. O áudio troca
/// primeiro: se falhar, o vídeo fica como está e o erro volta.
pub(crate) fn request_source_switch(kind: String, source_id: u32, capture_audio: bool) -> Result<(), String> {
    let session = ROOM_SESSION
        .lock()
        .expect("room")
        .clone()
        .ok_or_else(|| "Nenhuma transmissão nativa ativa.".to_string())?;
    if !source_still_open(&kind, source_id) {
        return Err("A fonte escolhida não está mais disponível.".into());
    }
    // O lock só segura o clone do canal: a espera da thread de áudio não trava a sessão.
    let audio = session.audio_switch.lock().expect("audio_switch").clone();
    if let Some(commands) = audio {
        let (reply, answer) = mpsc::channel();
        let source = audio_source_for(&kind, source_id, capture_audio);
        commands
            .send(super::audio_switch::Command::Switch { source, reply })
            .map_err(|_| "A captura de áudio não está mais ativa.".to_string())?;
        answer
            .recv_timeout(AUDIO_SWITCH_WAIT)
            .map_err(|_| "A captura de áudio não respondeu a tempo.".to_string())??;
    }
    *session.pending_source.lock().expect("pending") = Some((kind, source_id));
    Ok(())
}

enum Boot {
    Pending,
    /// `None` quando a etapa `captura` roda sem `Gpu` (`--sem-gpu-extra`, `--captura-igual-ao-app`).
    Ready(Option<Arc<Gpu>>),
    Failed(String),
}

#[derive(Clone)]
pub(crate) struct Published {
    pub(crate) seq: u64,
    pub(crate) slot: usize,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) capture_ms: f64,
    pub(crate) convert_ms: f64,
    pub(crate) wait_ms: f64,
    pub(crate) color_limited: bool,
    /// `SystemRelativeTime` do quadro no WGC, em unidades de 100 ns do QPC.
    pub(crate) capture_100ns: i64,
    /// Quando o callback recebeu o quadro.
    pub(crate) arrived: Instant,
}

struct Flags {
    session: Arc<Session>,
}

struct CaptureApp {
    session: Arc<Session>,
    gpu: Option<Arc<Gpu>>,
    /// A sessão WGC foi reaberta: o device novo não é o do encode.
    reopened: bool,
    bridge: SharedCopy,
    logged_import_error: bool,
    started: Instant,
    last_arrival: Option<Instant>,
    pub(crate) seq: u64,
    /// Descarte por ritmo dinâmico (`target_fps`), com prazo fixo por período.
    pacer: super::pacer::FramePacer,
    /// Um buffer só, reaproveitado a cada quadro (o `FramePool` do app).
    packed: Vec<u8>,
}

struct Watch {
    target: i64,
    reconfigure: bool,
    started: Instant,
    bytes: u64,
}

enum Pending {
    Bitrate {
        from_bps: i64,
        to_bps: i64,
        reconfigure: bool,
    },
    Keyframe,
}


pub(crate) fn run() -> Result<(), String> {
    let config = match parse_cli(std::env::args().skip(1)) {
        Ok(Cli::Help) => {
            println!("{}", help_text());
            return Ok(());
        }
        Ok(Cli::Run(config)) => config,
        Err(err) => return Err(err),
    };
    if config.mft_list || config.bitrate_switch_test {
        return Err("os modos de teste ficaram na prova de conceito".into());
    }
    let target = resolve_target(config.window.as_deref())?;
    eprintln!(
        "[encode-poc] etapa={} segundos={} vbv_ms={} saida={} {} captura_modo={}",
        config.stage.name(),
        config.seconds,
        config.vbv_ms,
        match config.stage {
            Stage::Full => "nenhuma",
            Stage::WebRtc => "navegador",
            Stage::Sala => "sala",
            Stage::Capture | Stage::Convert => "nenhuma",
        },
        target.describe(),
        config.capture_mode.name(),
    );
    eprintln!(
        "[encode-poc] wgc cursor=com borda=sem janelas_secundarias=padrao regioes_alteradas=padrao cor=Bgra8 pool=1 intervalo={}us device=hardware+BGRA_SUPPORT",
        WGC_MIN_INTERVAL.as_micros()
    );
    match config.capture_mode {
        CaptureMode::Plain => {}
        CaptureMode::NoExtraGpu => eprintln!(
            "[encode-poc] captura sem Gpu::new: o quadro é solto na hora, sem cópia"
        ),
        CaptureMode::LikeApp => eprintln!(
            "[encode-poc] captura igual ao app: sem Gpu::new, descarte por ritmo dinâmico, frame.buffer() por quadro aceito e cópia a {TARGET_HEIGHT}p para um buffer único",
        ),
    }
    launch(config, target, true, None)
}

pub(crate) struct RoomShare {
    pub kind: String,
    pub source_id: u32,
    pub capture_audio: bool,
    pub room_code: String,
    pub nickname: String,
    pub password: Option<String>,
    pub signal: String,
    pub client_id: String,
    /// `auto`, `30` ou `60`.
    pub fps_mode: String,
    /// Teto de altura do vídeo (720 ou 1080).
    pub target_height: u32,
}

fn room_config_from_share(share: &RoomShare) -> Result<RunConfig, String> {
    let code = share.room_code.trim().to_uppercase();
    if code.is_empty() {
        return Err("A transmissão nativa precisa do código da sala.".into());
    }
    let mut config = RunConfig::default();
    config.stage = Stage::Sala;
    config.seconds_explicit = false;
    config.encoder = VideoEncoderKind::Auto;
    config.capture_mode = CaptureMode::Plain;
    config.audio = Some(audio_source_for(&share.kind, share.source_id, share.capture_audio));
    config.room_code = Some(code);
    config.nickname = share.nickname.clone();
    config.client_id = share.client_id.clone();
    config.app_bridge = true;
    config.password = share.password.clone().filter(|password| !password.is_empty());
    config.signal = if share.signal.trim().is_empty() {
        super::schedule::DEFAULT_SIGNAL.to_string()
    } else {
        share.signal.clone()
    };
    config.fps_mode = super::fps_controller::parse_fps_mode(&share.fps_mode);
    config.target_height = share.target_height;
    Ok(config)
}

/// QA headless: só `webrtc::run_synthetic_host` (H.264 embutido + Opus), sem WGC.
pub(crate) fn run_synthetic_in_room(share: RoomShare) -> Result<(), String> {
    let config = {
        let mut cfg = room_config_from_share(&share)?;
        cfg.fps_mode = super::fps_controller::FpsMode::Fixed30;
        // O sintético sem áudio pedido não negocia o Opus, como antes.
        if !share.capture_audio {
            cfg.audio = None;
        }
        cfg
    };
    eprintln!(
        "[encode-poc] sala sintética QA={} audio={} vídeo=720p30 barras (sem WGC)",
        config.room_code.as_deref().unwrap_or("-"),
        config.audio.map(|audio| audio.name()).unwrap_or("sem"),
    );
    launch_synthetic_only(config, (share.kind, share.source_id))
}

/// Transmissão da sala que o app já abriu, na janela ou tela escolhida no seletor.
pub(crate) fn run_in_room(share: RoomShare) -> Result<(), String> {
    super::host::set_boot_stage("resolvendo a tela escolhida");
    let target = resolve_source(&share.kind, share.source_id)?;
    let config = room_config_from_share(&share)?;
    super::host::set_boot_stage("abrindo a captura");
    eprintln!(
        "[encode-poc] sala={} {} audio={} fps_mode={} resolucao={}p",
        config.room_code.as_deref().unwrap_or("-"),
        target.describe(),
        config.audio.map(|audio| audio.name()).unwrap_or("sem"),
        share.fps_mode,
        share.target_height,
    );
    launch(
        config,
        target,
        false,
        Some((share.kind.clone(), share.source_id)),
    )
}

fn launch_synthetic_only(config: RunConfig, source: (String, u32)) -> Result<(), String> {
    let wake = config.stage.media().then(mpsc::channel::<super::webrtc::Wake>);
    let target_fps = Arc::new(AtomicU32::new(30));
    let session = Arc::new(Session {
        stage: config.stage,
        capture_mode: config.capture_mode,
        app_counters: AppPathCounters::default(),
        wgc_arrived: AtomicU64::new(0),
        boot: Mutex::new(Boot::Pending),
        boot_cv: Condvar::new(),
        latest: Mutex::new(None),
        fatal: Mutex::new(None),
        wake: wake.as_ref().map(|(sender, _)| sender.clone()),
        source: Mutex::new(Some(source.clone())),
        pending_source: Mutex::new(None),
        target_fps,
        target_height: AtomicU32::new(config.target_height),
        audio_switch: Mutex::new(None),
    });
    *ROOM_SESSION.lock().expect("room") = Some(Arc::clone(&session));
    let (wake_tx, wake_rx) =
        wake.ok_or_else(|| "a etapa webrtc precisa do canal de quadros".to_string())?;
    let encoded = super::webrtc::run_synthetic_host(session, &config, wake_tx, wake_rx);
    *ROOM_SESSION.lock().expect("room") = None;
    STOP.store(true, Ordering::SeqCst);
    encoded
}

fn launch(
    config: RunConfig,
    target: Target,
    install_ctrl: bool,
    source: Option<(String, u32)>,
) -> Result<(), String> {
    if install_ctrl {
        unsafe {
            if SetConsoleCtrlHandler(Some(ctrl_handler), true).is_err() {
                eprintln!("[encode-poc] não instalei o handler de Ctrl+C; feche a janela para parar");
            }
        }
    }

    let wake = config.stage.media().then(mpsc::channel::<super::webrtc::Wake>);
    let target_fps = Arc::new(AtomicU32::new(config.fps_mode.initial_fps()));
    let session = Arc::new(Session {
        stage: config.stage,
        capture_mode: config.capture_mode,
        app_counters: AppPathCounters::default(),
        wgc_arrived: AtomicU64::new(0),
        boot: Mutex::new(Boot::Pending),
        boot_cv: Condvar::new(),
        latest: Mutex::new(None),
        fatal: Mutex::new(None),
        wake: wake.as_ref().map(|(sender, _)| sender.clone()),
        source: Mutex::new(source.clone()),
        pending_source: Mutex::new(None),
        target_fps,
        target_height: AtomicU32::new(config.target_height),
        audio_switch: Mutex::new(None),
    });
    let encode_session = Arc::clone(&session);
    let encode_thread = thread::spawn(move || {
        let result = encode_loop(encode_session, config, wake);
        if result.is_err() {
            // O encode morreu: a captura (e o supervisor que a reabre) para junto.
            // Antes ela seguia viva e a sessão nunca terminava.
            STOP.store(true, Ordering::SeqCst);
        }
        result
    });

    super::host::set_boot_stage("abrindo a captura");
    let capture = match start_capture(Arc::clone(&session), target) {
        Ok(control) => control,
        Err(err) => {
            if super::synthetic_host::enabled()
                && source.is_some()
                && super::synthetic_host::recoverable_capture_error(&err)
            {
                eprintln!(
                    "[encode-poc] QA sintético após falha de captura: {err}; tente TELINHA_SYNTHETIC_HOST=1 no host"
                );
            }
            let detail = format!("wgc: {err}");
            fail_boot(&session, detail.clone());
            super::stats::set_pipeline_error(&detail);
            super::signal::emit_stream_error(&detail);
            STOP.store(true, Ordering::SeqCst);
            let _ = encode_thread.join();
            return Err(detail);
        }
    };

    super::host::set_boot_stage("abrindo o encoder e negociando a sala");

    if source.is_some() {
        // A tela cheia fecha o item WGC com a janela ainda viva. Esta thread
        // reabre a mesma fonte; o encode continua no device original.
        *ROOM_SESSION.lock().expect("room") = Some(Arc::clone(&session));
        supervise(Arc::clone(&session), capture);
        *ROOM_SESSION.lock().expect("room") = None;
        STOP.store(true, Ordering::SeqCst);
        return encode_thread
            .join()
            .unwrap_or_else(|_| Err("a thread de encode parou de forma inesperada".into()));
    }

    let encoded = encode_thread
        .join()
        .unwrap_or_else(|_| Err("a thread de encode parou de forma inesperada".into()));
    STOP.store(true, Ordering::SeqCst);
    if let Err(err) = capture.stop() {
        eprintln!("[encode-poc] parar a captura: {err}");
    }
    encoded
}

/// Espera a sessão WGC morrer. Se a fonte ainda existe, abre outra. Se a janela
/// sumiu, avisa o app e encerra a transmissão.
fn supervise(
    session: Arc<Session>,
    control: windows_capture::capture::CaptureControl<CaptureApp, String>,
) {
    let mut current = Some(control);
    loop {
        if let Some((kind, source_id)) = session
            .pending_source
            .lock()
            .ok()
            .and_then(|mut pending| pending.take())
        {
            *session.source.lock().expect("source") = Some((kind.clone(), source_id));
            if let Some(control) = current.take() {
                if let Err(err) = control.stop() {
                    eprintln!("[encode-poc] parar a captura (troca): {err}");
                }
            }
            match resolve_source(&kind, source_id)
                .and_then(|target| start_capture(Arc::clone(&session), target))
            {
                Ok(control) => {
                    eprintln!("[encode-poc] captura trocada");
                    current = Some(control);
                }
                Err(err) => eprintln!("[encode-poc] trocar captura: {err}"),
            }
        }

        if STOP.load(Ordering::SeqCst) {
            if let Some(control) = current.take() {
                if let Err(err) = control.stop() {
                    eprintln!("[encode-poc] parar a captura: {err}");
                }
            }
            return;
        }

        let Some((kind, source_id)) = session.source.lock().expect("source").clone() else {
            if let Some(control) = current.take() {
                let _ = control.stop();
            }
            return;
        };

        let finished = current
            .as_ref()
            .map(|control| control.is_finished())
            .unwrap_or(true);
        if !finished {
            thread::sleep(Duration::from_millis(200));
            continue;
        }
        if let Some(control) = current.take() {
            if let Err(err) = control.wait() {
                eprintln!("[encode-poc] espera da captura: {err}");
            }
        }
        if STOP.load(Ordering::SeqCst) {
            return;
        }
        if !source_still_open(&kind, source_id) {
            eprintln!("[encode-poc] a fonte compartilhada fechou; a transmissão para");
            super::signal::emit_share_ended();
            STOP.store(true, Ordering::SeqCst);
            return;
        }
        thread::sleep(Duration::from_millis(400));
        if STOP.load(Ordering::SeqCst) {
            return;
        }
        match resolve_source(&kind, source_id)
            .and_then(|target| start_capture(Arc::clone(&session), target))
        {
            Ok(control) => {
                eprintln!("[encode-poc] captura reaberta");
                current = Some(control);
            }
            Err(err) => {
                eprintln!("[encode-poc] reabrir captura: {err}");
                thread::sleep(Duration::from_secs(2));
            }
        }
    }
}

fn source_still_open(kind: &str, source_id: u32) -> bool {
    if kind == "monitor" {
        return find_monitor(source_id).is_ok();
    }
    unsafe { IsWindow(Some(HWND(handle_from_id(source_id)))).as_bool() }
}

/// Monitor primário, ou a primeira janela visível cujo título contém `fragment`
/// (sem diferenciar maiúsculas). Sem achar, lista as janelas visíveis e devolve erro.
fn resolve_target(fragment: Option<&str>) -> Result<Target, String> {
    let Some(fragment) = fragment else {
        let monitor = Monitor::primary().map_err(|err| format!("monitor primário: {err}"))?;
        return Ok(Target::Monitor(monitor));
    };
    let needle = fragment.trim().to_lowercase();
    let windows = Window::enumerate().map_err(|err| format!("listar janelas: {err}"))?;
    let mut titled: Vec<(Window, String)> = windows
        .into_iter()
        .filter_map(|window| {
            let title = window.title().ok()?;
            (!title.trim().is_empty()).then_some((window, title))
        })
        .collect();
    let matches: Vec<usize> = titled
        .iter()
        .enumerate()
        .filter(|(_, (_, title))| title.to_lowercase().contains(&needle))
        .map(|(index, _)| index)
        .collect();
    let Some(&first) = matches.first() else {
        let mut message = format!("nenhuma janela visível tem \"{fragment}\" no título. Janelas visíveis:");
        for (_, title) in &titled {
            message.push_str(&format!("\n  - {title}"));
        }
        return Err(message);
    };
    if matches.len() > 1 {
        eprintln!(
            "[encode-poc] {} janelas contêm \"{fragment}\"; usando a primeira da lista",
            matches.len()
        );
    }
    let (window, title) = titled.swap_remove(first);
    Ok(Target::Window(window, title))
}

/// O `id` é o mesmo que o seletor do app mostra: HWND ou HMONITOR truncado em 32 bits.
fn resolve_source(kind: &str, source_id: u32) -> Result<Target, String> {
    match kind {
        "window" => {
            let window = find_window(source_id)?;
            let title = window.title().unwrap_or_else(|_| "janela".into());
            Ok(Target::Window(window, title))
        }
        "monitor" => Ok(Target::Monitor(find_monitor(source_id)?)),
        other => Err(format!("fonte desconhecida: {other}")),
    }
}

fn handle_id(handle: *mut std::ffi::c_void) -> u32 {
    handle as usize as u32
}

fn handle_from_id(source_id: u32) -> *mut std::ffi::c_void {
    source_id as i32 as isize as *mut std::ffi::c_void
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

fn start_capture(
    session: Arc<Session>,
    target: Target,
) -> Result<windows_capture::capture::CaptureControl<CaptureApp, String>, String> {
    match target {
        Target::Monitor(monitor) => start_item(monitor, session),
        Target::Window(window, _) => start_item(window, session),
    }
}

fn start_item<T>(
    item: T,
    session: Arc<Session>,
) -> Result<windows_capture::capture::CaptureControl<CaptureApp, String>, String>
where
    T: Copy + TryInto<GraphicsCaptureItemType> + Send + 'static,
{
    let flags = Flags { session };
    match start_with(
        item,
        flags.clone_session(),
        MinimumUpdateIntervalSettings::Custom(WGC_MIN_INTERVAL),
    ) {
        Ok(control) => Ok(control),
        Err(err) if interval_refused(&err) => {
            eprintln!("[encode-poc] o Windows recusou o intervalo mínimo ({err}); a captura segue no ritmo do sistema");
            start_with(item, flags, MinimumUpdateIntervalSettings::Default)
        }
        Err(err) => Err(err),
    }
}

fn start_with<T>(
    item: T,
    flags: Flags,
    interval: MinimumUpdateIntervalSettings,
) -> Result<windows_capture::capture::CaptureControl<CaptureApp, String>, String>
where
    T: TryInto<GraphicsCaptureItemType> + Send + 'static,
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
    CaptureApp::start_free_threaded(settings).map_err(|err| err.to_string())
}

impl Flags {
    fn clone_session(&self) -> Self {
        Self {
            session: Arc::clone(&self.session),
        }
    }
}

fn interval_refused(err: &str) -> bool {
    err.to_ascii_lowercase().contains("minimum update interval")
}

impl GraphicsCaptureApiHandler for CaptureApp {
    type Flags = Flags;
    type Error = String;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        let session = ctx.flags.session;
        let uses_gpu = session.stage != Stage::Capture || session.capture_mode == CaptureMode::Plain;
        let (gpu, reopened) = if uses_gpu {
            let existing = {
                let boot = session.boot.lock().expect("boot");
                match &*boot {
                    Boot::Ready(Some(gpu)) => Some(Arc::clone(gpu)),
                    _ => None,
                }
            };
            if let Some(gpu) = existing {
                // A captura reaberta cria outro device. O encode continua no primeiro.
                (Some(gpu), true)
            } else {
                let gpu = match Gpu::new(&ctx.device, &ctx.device_context) {
                    Ok(gpu) => Arc::new(gpu),
                    Err(err) => {
                        let detail = format!("gpu: {err}");
                        fail_boot(&session, detail.clone());
                        super::stats::set_pipeline_error(&detail);
                        super::signal::emit_stream_error(&detail);
                        return Err(detail);
                    }
                };
                {
                    let mut boot = session.boot.lock().expect("boot");
                    *boot = Boot::Ready(Some(Arc::clone(&gpu)));
                }
                session.boot_cv.notify_all();
                (Some(gpu), false)
            }
        } else {
            // O device fica como o windows-capture o criou: sem multithread, sem video device, sem fence.
            {
                let mut boot = session.boot.lock().expect("boot");
                if matches!(*boot, Boot::Pending) {
                    *boot = Boot::Ready(None);
                    session.boot_cv.notify_all();
                }
            }
            (None, false)
        };
        Ok(Self {
            session,
            gpu,
            reopened,
            bridge: SharedCopy::default(),
            logged_import_error: false,
            started: Instant::now(),
            last_arrival: None,
            seq: 0,
            pacer: Default::default(),
            packed: Vec::new(),
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        if STOP.load(Ordering::SeqCst) {
            control.stop();
            return Ok(());
        }
        self.session.wgc_arrived.fetch_add(1, Ordering::Relaxed);
        let now = Instant::now();
        let like_app = self.session.capture_mode == CaptureMode::LikeApp;
        let pace = like_app || self.session.stage.media();
        if pace {
            let fps = self.session.target_fps.load(Ordering::Relaxed).max(1);
            if !self.pacer.admit(now, fps) {
                if like_app {
                    self.session
                        .app_counters
                        .paced_out
                        .fetch_add(1, Ordering::Relaxed);
                }
                return Ok(());
            }
        }
        let capture_ms = self
            .last_arrival
            .map(|previous| elapsed_ms(previous.elapsed()))
            .unwrap_or_else(|| elapsed_ms(self.started.elapsed()));
        self.last_arrival = Some(now);
        // Sem `SystemRelativeTime`, o QPC de agora: o RTP do vídeo e o do áudio saem da
        // mesma escala (ver `clock.rs`). Um relógio próprio quebraria o alinhamento.
        let capture_100ns = frame
            .timestamp()
            .map(|span| span.Duration)
            .unwrap_or_else(|_| super::clock::qpc_now_100ns());
        if self.seq == 0 && self.session.stage.media() {
            super::clock::report_scale("video", capture_100ns);
        }
        // Preview JPEG na sala (sem WebRTC): o caminho WGC→encode não passava por
        // `copy_like_app`, então o thumbnail nunca saía com 0 espectadores conectados.
        if !like_app {
            Self::note_capture_preview_from_frame(frame);
        }
        let converted = if like_app {
            self.copy_like_app(frame)
        } else if self.session.stage == Stage::Capture {
            // Só recebe o quadro: nada de cópia, e a textura volta ao pool ao sair daqui.
            Ok(Converted {
                slot: 0,
                width: frame.width(),
                height: frame.height(),
                convert_ms: 0.0,
                wait_ms: 0.0,
                color_limited: false,
            })
        } else {
            let gpu = self.gpu.clone();
            match gpu {
                Some(gpu) => {
                    gpu.set_target_height(self.session.target_height.load(Ordering::Relaxed));
                    self.bridge.accept(frame, &gpu)
                }
                None => Err("a etapa pede o Gpu, que não foi criado".to_string()),
            }
        };
        let converted = match converted {
            Ok(converted) => converted,
            Err(err) => {
                // Um quadro da sessão reaberta não pode derrubar a sala.
                if self.reopened {
                    if !self.logged_import_error {
                        eprintln!("[encode-poc] quadro da captura reaberta ignorado: {err}");
                        self.logged_import_error = true;
                    }
                    return Ok(());
                }
                *self.session.fatal.lock().expect("fatal") = Some(err.clone());
                STOP.store(true, Ordering::SeqCst);
                control.stop();
                return Err(err);
            }
        };
        self.seq += 1;
        *self.session.latest.lock().expect("latest") = Some(Published {
            seq: self.seq,
            slot: converted.slot,
            width: converted.width,
            height: converted.height,
            capture_ms,
            convert_ms: converted.convert_ms,
            wait_ms: converted.wait_ms,
            color_limited: converted.color_limited,
            capture_100ns,
            arrived: now,
        });
        if let Some(wake) = &self.session.wake {
            let _ = wake.send(super::webrtc::Wake::Frame);
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        // Na sala, a tela cheia fecha o item com a janela viva. Quem decide
        // reabrir ou encerrar é `supervise`. Sem fonte (CLI), fechar encerra.
        if self.session.source.lock().expect("source").is_none() || STOP.load(Ordering::SeqCst) {
            STOP.store(true, Ordering::SeqCst);
        }
        Ok(())
    }
}

impl CaptureApp {
    /// O que `LiveVideo::on_frame_arrived` faz com um quadro aceito: `frame.buffer()`
    /// (textura staging nova, `CopyResource`, `Map`), confere o BGRA8, copia para o
    /// buffer único na caixa 16:9 e solta o mapeamento ao sair. O resultado é descartado.
    fn note_capture_preview_from_frame(frame: &mut Frame) {
        // Antes de `frame.buffer()` (leitura da GPU para a CPU): com o cursor a captura
        // entrega centenas de quadros por segundo e cada leitura completa derrubava o FPS.
        if !super::preview::wants_frame() {
            return;
        }
        let Ok(mut buffer) = frame.buffer() else {
            return;
        };
        if buffer.color_format() != ColorFormat::Bgra8 {
            return;
        }
        let width = buffer.width();
        let height = buffer.height();
        let row_pitch = buffer.row_pitch() as usize;
        let raw = buffer.as_raw_buffer();
        super::preview::note_bgra_frame(raw, width, height, row_pitch);
    }

    fn copy_like_app(&mut self, frame: &mut Frame) -> Result<Converted, String> {
        let started = Instant::now();
        let mut buffer = frame
            .buffer()
            .map_err(|err| format!("frame.buffer(): {err}"))?;
        if buffer.color_format() != ColorFormat::Bgra8 {
            return Err("o formato de cor da captura não é BGRA8".into());
        }
        let src_width = buffer.width();
        let src_height = buffer.height();
        let row_pitch = buffer.row_pitch();
        if super::preview::wants_frame() {
            super::preview::note_bgra_frame(
                buffer.as_raw_buffer(),
                src_width,
                src_height,
                row_pitch as usize,
            );
        }
        let (width, height) = pack_like_app(
            buffer.as_raw_buffer(),
            src_width,
            src_height,
            row_pitch,
            TARGET_HEIGHT,
            &mut self.packed,
        )?;
        drop(buffer);
        self.session
            .app_counters
            .copied
            .fetch_add(1, Ordering::Relaxed);
        Ok(Converted {
            slot: 0,
            width,
            height,
            convert_ms: elapsed_ms(started.elapsed()),
            wait_ms: 0.0,
            color_limited: false,
        })
    }
}

pub(crate) fn latest(session: &Session) -> Option<Published> {
    session.latest.lock().expect("latest").clone()
}

/// Etapas `captura` e `conversao`: o mesmo relógio de 30 quadros por segundo e o
/// mesmo log do modo completo, sem encoder e sem arquivo.
fn observe_loop(session: &Session, gpu: Option<&Gpu>, config: RunConfig) -> Result<(), String> {
    let duration = Duration::from_secs(config.seconds);
    let wait_started = Instant::now();
    let mut next_tick = Instant::now();
    let mut recording_started: Option<Instant> = None;
    let mut wgc_at_start = 0u64;
    let mut last_seq = 0u64;
    let mut seen = 0u64;
    let mut sampled = 0u64;
    let mut sums = [0f64; 3];
    let mut arrived = 0u64;
    let convert = config.stage == Stage::Convert;

    loop {
        if STOP.load(Ordering::SeqCst) {
            break;
        }
        if let Some(err) = session.fatal.lock().expect("fatal").clone() {
            return Err(err);
        }
        if let Some(start) = recording_started {
            if start.elapsed() >= duration {
                break;
            }
        } else if wait_started.elapsed() > FIRST_FRAME_WAIT {
            return Err("a captura não entregou um quadro".into());
        }
        sleep_until(next_tick);
        next_tick += FRAME_PERIOD;
        if next_tick < Instant::now() {
            next_tick = Instant::now();
        }
        let Some(published) = latest(session) else {
            continue;
        };
        if recording_started.is_none() {
            recording_started = Some(Instant::now());
            wgc_at_start = session.wgc_arrived.load(Ordering::Relaxed);
            eprintln!(
                "[encode-poc] captura={}x{} etapa={} espera={}",
                published.width,
                published.height,
                config.stage.name(),
                match gpu {
                    Some(gpu) if convert => gpu.wait_mode(),
                    _ => "nenhuma",
                },
            );
        }
        arrived = published.seq;
        let fresh = published.seq != last_seq;
        last_seq = published.seq;
        seen += 1;
        if fresh {
            sampled += 1;
            sums[0] += published.capture_ms;
            sums[1] += published.convert_ms;
            sums[2] += published.wait_ms;
        }
        let tail = if !convert {
            String::new()
        } else if fresh {
            format!(
                " conversao_ms={:.2} espera_ms={:.2}",
                published.convert_ms, published.wait_ms
            )
        } else {
            " conversao_ms=0.00 espera_ms=0.00".to_string()
        };
        let capture_ms = if fresh { published.capture_ms } else { 0.0 };
        eprintln!(
            "[encode-poc] quadro={seen} {} captura_ms={capture_ms:.2}{tail}",
            if fresh { "novo" } else { "repetido" },
        );
    }

    // Quadros que o WGC entregou desde o primeiro quadro medido, divididos pelo tempo decorrido.
    if let Some(start) = recording_started {
        let secs = start.elapsed().as_secs_f64().max(0.001);
        let delivered = session
            .wgc_arrived
            .load(Ordering::Relaxed)
            .saturating_sub(wgc_at_start);
        eprintln!(
            "[encode-poc] resumo wgc quadros_chegaram={delivered} janela={secs:.2}s wgc_fps={:.2}",
            delivered as f64 / secs
        );
    }
    let sampled = sampled.max(1) as f64;
    eprintln!(
        "[encode-poc] resumo etapa={} quadros_capturados={arrived} captura_ms_medio={:.2}{}",
        config.stage.name(),
        sums[0] / sampled,
        if convert {
            format!(
                " conversao_ms_medio={:.2} espera_ms_medio={:.2}",
                sums[1] / sampled,
                sums[2] / sampled
            )
        } else {
            String::new()
        }
    );
    if let (true, Some(gpu)) = (convert, gpu) {
        print_wait_summary(gpu);
    }
    if config.capture_mode == CaptureMode::LikeApp {
        eprintln!(
            "[encode-poc] resumo captura-igual-ao-app descartados_por_ritmo={} copiados_com_buffer={}",
            session.app_counters.paced_out.load(Ordering::Relaxed),
            session.app_counters.copied.load(Ordering::Relaxed),
        );
    }
    Ok(())
}

pub(crate) fn print_wait_summary(gpu: &Gpu) {
    let stats = gpu.wait_stats();
    eprintln!(
        "[encode-poc] resumo espera modo={} esperas={} acima_de_2ms={} max_ms={:.2}",
        stats.mode, stats.total, stats.slow, stats.max_ms
    );
}

fn encode_loop(
    session: Arc<Session>,
    config: RunConfig,
    wake: Option<(mpsc::Sender<super::webrtc::Wake>, mpsc::Receiver<super::webrtc::Wake>)>,
) -> Result<(), String> {
    if super::synthetic_host::enabled() && config.stage.media() {
        let (sender, receiver) =
            wake.ok_or_else(|| "a etapa webrtc precisa do canal de quadros".to_string())?;
        return super::webrtc::run_synthetic_host(session, &config, sender, receiver);
    }
    let gpu = wait_gpu(&session)?;
    super::host::set_boot_stage("abrindo o encoder e negociando a sala");
    if config.stage.media() {
        let gpu = gpu.ok_or_else(|| "o encode precisa do Gpu, que não foi criado".to_string())?;
        let (sender, receiver) =
            wake.ok_or_else(|| "a etapa webrtc precisa do canal de quadros".to_string())?;
        return super::webrtc::run(session, &gpu, &config, sender, receiver);
    }
    if config.stage != Stage::Full {
        return observe_loop(&session, gpu.as_deref(), config);
    }
    let _ = gpu;
    Err("a gravação em arquivo saiu junto com o FFmpeg".into())
}

fn print_bytes_summary(stats: &BytesStats) {
    let fresh = stats
        .fresh_mean()
        .map_or_else(|| "-".to_string(), |mean| format!("{mean:.0}"));
    let (repeated, verdict) = match stats.repeated_mean() {
        Some(mean) => (
            format!("{mean:.0}"),
            if mean < REPEATED_SMALL_BYTES {
                "sim"
            } else {
                "não"
            },
        ),
        None => ("-".to_string(), "sem_amostra"),
    };
    eprintln!(
        "[encode-poc] resumo bytes novo_medio={fresh} repetido_medio={repeated} repetido_max={} repetidos={} novos={} keyframes={} repetido_poucos_bytes={verdict} limite={REPEATED_SMALL_BYTES:.0}",
        stats.repeated_max, stats.repeated_count, stats.fresh_count, stats.keyframes,
    );
}

fn print_probe(probe: Pending, key: bool, context: usize, vbv_ms: u64, had_packet: bool) {
    match probe {
        Pending::Bitrate {
            from_bps,
            to_bps,
            reconfigure,
        } => {
            let vbv = vbv_bits(to_bps, vbv_ms).unwrap_or(0);
            let packet = if had_packet { "" } else { " packet=ausente" };
            eprintln!(
                "[encode-poc] troca {}->{} Mbps vbv_ms={vbv_ms} vbv_bits={vbv} reconfigure={} idr_espontaneo={} contexto=0x{context:x}{packet}",
                mbps_i(from_bps),
                mbps_i(to_bps),
                sim(reconfigure),
                sim(key && had_packet),
            );
        }
        Pending::Keyframe => {
            let packet = if had_packet { "" } else { " packet=ausente" };
            eprintln!(
                "[encode-poc] pedido=keyframe keyframe={} contexto=0x{context:x}{packet}",
                sim(key && had_packet),
            );
        }
    }
}

fn print_watch(watch: Watch) {
    let secs = watch.started.elapsed().as_secs_f64().max(0.001);
    let measured = (watch.bytes as f64) * 8.0 / secs;
    let enough = secs >= MEASURE_SECS - 0.25;
    let worked = watch.reconfigure && enough && bitrate_close_enough(measured, watch.target);
    eprintln!(
        "[encode-poc] troca resultado alvo={}Mbps medido={}Mbps janela={secs:.2}s troca={}",
        mbps_i(watch.target),
        mbps(measured),
        if worked { "funcionou" } else { "falhou" },
    );
}

fn wait_gpu(session: &Session) -> Result<Option<Arc<Gpu>>, String> {
    let mut boot = session.boot.lock().expect("boot");
    let deadline = Instant::now() + FIRST_FRAME_WAIT;
    loop {
        match &*boot {
            Boot::Ready(gpu) => return Ok(gpu.clone()),
            Boot::Failed(err) => return Err(err.clone()),
            Boot::Pending => {
                let now = Instant::now();
                if now >= deadline || STOP.load(Ordering::SeqCst) {
                    return Err("a captura não criou o device".into());
                }
                let (guard, _) = session
                    .boot_cv
                    .wait_timeout(boot, deadline.saturating_duration_since(now))
                    .expect("boot");
                boot = guard;
            }
        }
    }
}

fn fail_boot(session: &Session, err: String) {
    *session.boot.lock().expect("boot") = Boot::Failed(err);
    session.boot_cv.notify_all();
}

fn sleep_until(deadline: Instant) {
    while Instant::now() < deadline {
        if STOP.load(Ordering::SeqCst) {
            return;
        }
        let slice = deadline
            .saturating_duration_since(Instant::now())
            .min(Duration::from_millis(50));
        if slice.is_zero() {
            return;
        }
        thread::sleep(slice);
    }
}

fn elapsed_ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

pub(crate) fn mbps(bps: f64) -> String {
    format!("{:.1}", bps / 1_000_000.0)
}

pub(crate) fn mbps_i(bps: i64) -> String {
    mbps(bps as f64)
}

pub(crate) fn sim(value: bool) -> &'static str {
    if value {
        "sim"
    } else {
        "não"
    }
}

#[cfg(test)]
pub(crate) fn test_session_arc() -> Arc<Session> {
    Arc::new(Session {
        stage: Stage::Sala,
        capture_mode: CaptureMode::Plain,
        app_counters: AppPathCounters::default(),
        wgc_arrived: AtomicU64::new(0),
        boot: Mutex::new(Boot::Pending),
        boot_cv: Condvar::new(),
        latest: Mutex::new(None),
        fatal: Mutex::new(None),
        wake: None,
        source: Mutex::new(None),
        pending_source: Mutex::new(None),
        target_fps: Arc::new(AtomicU32::new(30)),
        target_height: AtomicU32::new(TARGET_HEIGHT),
        audio_switch: Mutex::new(None),
    })
}

unsafe extern "system" fn ctrl_handler(_ctrl: u32) -> windows::core::BOOL {
    STOP.store(true, Ordering::SeqCst);
    true.into()
}

#[cfg(test)]
mod audio_source_tests {
    use super::*;

    #[test]
    fn sem_captura_de_audio_a_fonte_fica_muda() {
        assert_eq!(audio_source_for("window", 7, false), AudioSource::Muted);
        assert_eq!(audio_source_for("monitor", 7, false), AudioSource::Muted);
    }

    #[test]
    fn janela_com_audio_captura_so_o_processo_dela() {
        assert_eq!(audio_source_for("window", 7, true), AudioSource::Window(7));
    }

    #[test]
    fn tela_com_audio_usa_o_monitor() {
        assert_eq!(audio_source_for("monitor", 7, true), AudioSource::Monitor);
    }
}
