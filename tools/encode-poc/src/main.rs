//! Captura o monitor, converte para NV12 na GPU e grava H.264 com o FFmpeg LGPL.
//! Na etapa `webrtc`, envia o H.264 pelo str0m para um navegador.

mod audio;
mod clock;
mod convert;
mod encode;
mod encode_mf;
mod encode_nvenc;
mod loopback;
mod opus;
mod rate;
mod schedule;
mod signal;
mod stun;
mod usage;
mod viewers;
mod webrtc;

use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use convert::{Converted, Gpu};
use encode::{Encoder, FrameAction};
use schedule::{
    bitrate_close_enough, help_text, next_boundary, pack_like_app, parse_cli, vbv_bits,
    BoundaryKind, BytesStats, CaptureMode, Cli, RunConfig, Stage, VideoEncoderKind, MEASURE_SECS,
    REPEATED_SMALL_BYTES, TARGET_HEIGHT,
};
use windows::Win32::System::Console::SetConsoleCtrlHandler;
use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    GraphicsCaptureItemType, MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};
use windows_capture::window::Window;

const OUTPUT: &str = "saida.h264";
const FRAME_PERIOD: Duration = Duration::from_nanos(1_000_000_000 / 30);
const CAPTURE_INTERVAL: Duration = Duration::from_micros(31_333);
const FIRST_FRAME_WAIT: Duration = Duration::from_secs(15);

static STOP: AtomicBool = AtomicBool::new(false);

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

struct Session {
    stage: Stage,
    capture_mode: CaptureMode,
    app_counters: AppPathCounters,
    /// Todo quadro que o WGC entregou ao callback, inclusive os descartados por ritmo.
    wgc_arrived: AtomicU64,
    boot: Mutex<Boot>,
    boot_cv: Condvar,
    latest: Mutex<Option<Published>>,
    fatal: Mutex<Option<String>>,
    /// Só na etapa `webrtc`: acorda a thread de encode a cada quadro publicado.
    wake: Option<mpsc::Sender<webrtc::Wake>>,
}

enum Boot {
    Pending,
    /// `None` quando a etapa `captura` roda sem `Gpu` (`--sem-gpu-extra`, `--captura-igual-ao-app`).
    Ready(Option<Arc<Gpu>>),
    Failed(String),
}

#[derive(Clone)]
struct Published {
    seq: u64,
    slot: usize,
    width: u32,
    height: u32,
    capture_ms: f64,
    convert_ms: f64,
    wait_ms: f64,
    color_limited: bool,
    /// `SystemRelativeTime` do quadro no WGC, em unidades de 100 ns do QPC.
    capture_100ns: i64,
    /// Quando o callback recebeu o quadro.
    arrived: Instant,
}

struct Flags {
    session: Arc<Session>,
}

struct CaptureApp {
    session: Arc<Session>,
    gpu: Option<Arc<Gpu>>,
    started: Instant,
    last_arrival: Option<Instant>,
    seq: u64,
    /// Só em `--captura-igual-ao-app`: instante do último quadro aceito.
    last_sent: Option<Instant>,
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

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("[encode-poc] {err}");
            ExitCode::from(1)
        }
    }
}

fn run() -> Result<(), String> {
    let config = match parse_cli(std::env::args().skip(1)) {
        Ok(Cli::Help) => {
            println!("{}", help_text());
            return Ok(());
        }
        Ok(Cli::Run(config)) => config,
        Err(err) => return Err(err),
    };
    if config.mft_list {
        return encode_mf::print_mfts();
    }
    if config.bitrate_switch_test {
        if config.encoder == VideoEncoderKind::Ffmpeg {
            encode::ensure_lgpl()?;
        }
        return encode_mf::run_switch_test(
            config.encoder,
            config.mft_index,
            config.vbv_ms,
            config.mft_mode,
            config.test_content,
        );
    }
    let target = resolve_target(config.window.as_deref())?;
    let license = encode::ensure_lgpl()?;
    eprintln!("[encode-poc] licenca ffmpeg: {license}");
    eprintln!(
        "[encode-poc] etapa={} segundos={} vbv_ms={} saida={} {} captura_modo={}",
        config.stage.name(),
        config.seconds,
        config.vbv_ms,
        match config.stage {
            Stage::Full => OUTPUT,
            Stage::WebRtc => "navegador",
            Stage::Sala => "sala",
            Stage::Capture | Stage::Convert => "nenhuma",
        },
        target.describe(),
        config.capture_mode.name(),
    );
    eprintln!(
        "[encode-poc] wgc cursor=com borda=sem janelas_secundarias=padrao regioes_alteradas=padrao cor=Bgra8 pool=1 intervalo={}us device=hardware+BGRA_SUPPORT",
        CAPTURE_INTERVAL.as_micros()
    );
    match config.capture_mode {
        CaptureMode::Plain => {}
        CaptureMode::NoExtraGpu => eprintln!(
            "[encode-poc] captura sem Gpu::new: o quadro é solto na hora, sem cópia"
        ),
        CaptureMode::LikeApp => eprintln!(
            "[encode-poc] captura igual ao app: sem Gpu::new, descarte por ritmo de {}us, frame.buffer() por quadro aceito e cópia a {TARGET_HEIGHT}p para um buffer único",
            CAPTURE_INTERVAL.as_micros()
        ),
    }
    unsafe {
        if SetConsoleCtrlHandler(Some(ctrl_handler), true).is_err() {
            eprintln!("[encode-poc] não instalei o handler de Ctrl+C; feche a janela para parar");
        }
    }

    let wake = config.stage.media().then(mpsc::channel::<webrtc::Wake>);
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
    });
    let encode_session = Arc::clone(&session);
    let encode_thread = thread::spawn(move || encode_loop(encode_session, config, wake));

    let capture = match start_capture(Arc::clone(&session), target) {
        Ok(control) => control,
        Err(err) => {
            fail_boot(&session, err.clone());
            STOP.store(true, Ordering::SeqCst);
            let _ = encode_thread.join();
            return Err(err);
        }
    };

    let encoded = encode_thread
        .join()
        .unwrap_or_else(|_| Err("a thread de encode parou de forma inesperada".into()));
    STOP.store(true, Ordering::SeqCst);
    if let Err(err) = capture.stop() {
        eprintln!("[encode-poc] parar a captura: {err}");
    }
    encoded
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
        MinimumUpdateIntervalSettings::Custom(CAPTURE_INTERVAL),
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
        let gpu = if uses_gpu {
            match Gpu::new(&ctx.device, &ctx.device_context) {
                Ok(gpu) => Some(Arc::new(gpu)),
                Err(err) => {
                    fail_boot(&session, err.clone());
                    return Err(err);
                }
            }
        } else {
            // O device fica como o windows-capture o criou: sem multithread, sem video device, sem fence.
            None
        };
        {
            let mut boot = session.boot.lock().expect("boot");
            *boot = Boot::Ready(gpu.clone());
        }
        session.boot_cv.notify_all();
        Ok(Self {
            session,
            gpu,
            started: Instant::now(),
            last_arrival: None,
            seq: 0,
            last_sent: None,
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
        if like_app {
            // Como `LiveVideo::too_early`: cedo demais volta na hora, sem tocar na textura.
            if let Some(last) = self.last_sent {
                if now.saturating_duration_since(last) < CAPTURE_INTERVAL {
                    self.session
                        .app_counters
                        .paced_out
                        .fetch_add(1, Ordering::Relaxed);
                    return Ok(());
                }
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
            .unwrap_or_else(|_| clock::qpc_now_100ns());
        if self.seq == 0 && self.session.stage.media() {
            clock::report_scale("video", capture_100ns);
        }
        let converted = if like_app {
            let result = self.copy_like_app(frame);
            if result.is_ok() {
                self.last_sent = Some(now);
            }
            result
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
            match &self.gpu {
                Some(gpu) => gpu.convert(frame),
                None => Err("a etapa pede o Gpu, que não foi criado".to_string()),
            }
        };
        let converted = match converted {
            Ok(converted) => converted,
            Err(err) => {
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
            let _ = wake.send(webrtc::Wake::Frame);
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        STOP.store(true, Ordering::SeqCst);
        Ok(())
    }
}

impl CaptureApp {
    /// O que `LiveVideo::on_frame_arrived` faz com um quadro aceito: `frame.buffer()`
    /// (textura staging nova, `CopyResource`, `Map`), confere o BGRA8, copia para o
    /// buffer único na caixa 16:9 e solta o mapeamento ao sair. O resultado é descartado.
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

fn latest(session: &Session) -> Option<Published> {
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

fn print_wait_summary(gpu: &Gpu) {
    let stats = gpu.wait_stats();
    eprintln!(
        "[encode-poc] resumo espera modo={} esperas={} acima_de_2ms={} max_ms={:.2}",
        stats.mode, stats.total, stats.slow, stats.max_ms
    );
}

fn encode_loop(
    session: Arc<Session>,
    config: RunConfig,
    wake: Option<(mpsc::Sender<webrtc::Wake>, mpsc::Receiver<webrtc::Wake>)>,
) -> Result<(), String> {
    let gpu = wait_gpu(&session)?;
    if config.stage.media() {
        let gpu = gpu.ok_or_else(|| "o encode precisa do Gpu, que não foi criado".to_string())?;
        let (sender, receiver) =
            wake.ok_or_else(|| "a etapa webrtc precisa do canal de quadros".to_string())?;
        return webrtc::run(&session, &gpu, &config, sender, receiver);
    }
    if config.stage != Stage::Full {
        return observe_loop(&session, gpu.as_deref(), config);
    }
    let gpu = gpu.ok_or_else(|| "o encode precisa do Gpu, que não foi criado".to_string())?;
    let mut stats = BytesStats::default();
    let mut encoder: Option<Encoder> = None;
    let mut logged_color = false;
    let mut next_tick = Instant::now();
    let mut recording_started: Option<Instant> = None;
    let mut handled = 0u64;
    let mut last_seq = 0u64;
    let mut frame_index = 0u64;
    let mut watch: Option<Watch> = None;
    let mut pending: Option<Pending> = None;
    let duration = Duration::from_secs(config.seconds);
    let wait_started = Instant::now();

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

        let Some(published) = latest(&session) else {
            continue;
        };

        if encoder.is_none() {
            let opened = Encoder::open(
                &gpu,
                published.width,
                published.height,
                schedule::BITRATE_HIGH,
                config.vbv_ms,
                encode::Output::File(OUTPUT),
                encode::H264EncodeProfile::High,
            )?;
            let vbv = vbv_bits(schedule::BITRATE_HIGH, config.vbv_ms)?;
            eprintln!(
                "[encode-poc] encoder={} rc={} maxrate={}Mbps qp_min={} qp_max={} contexto=0x{:x} tamanho={}x{} vbv_ms={} vbv_bits={} bitrate={}Mbps",
                opened.name(),
                encode::rate_control(opened.name()),
                mbps_i(schedule::BITRATE_HIGH),
                encode::qp_floor(opened.name()).map_or_else(|| "padrao".to_string(), |qp| qp.to_string()),
                encode::qp_ceiling(opened.name()).map_or_else(|| "padrao".to_string(), |qp| qp.to_string()),
                opened.context_ptr(),
                published.width,
                published.height,
                config.vbv_ms,
                vbv,
                mbps_i(schedule::BITRATE_HIGH),
            );
            eprintln!(
                "[encode-poc] vui color_primaries=bt709 color_trc=bt709 colorspace=bt709 color_range=limitada"
            );
            encoder = Some(opened);
            recording_started = Some(Instant::now());
        }
        let encoder = encoder.as_mut().expect("o encoder acabou de abrir");
        if (published.width, published.height) != encoder.size() {
            return Err(format!(
                "o tamanho da captura mudou de {:?} para {}x{}",
                encoder.size(),
                published.width,
                published.height
            ));
        }
        if !logged_color {
            logged_color = true;
            let faixa = if published.color_limited {
                "limitada BT.709"
            } else {
                "sem ID3D11VideoContext1"
            };
            eprintln!("[encode-poc] video processor faixa={faixa}");
        }

        let elapsed = recording_started
            .expect("a gravação começou com o encoder")
            .elapsed();
        let mut action = FrameAction::None;
        let mut bitrate_action = false;
        if let Some((step, kind)) = next_boundary(elapsed, duration, handled) {
            handled = step;
            if let Some(open) = watch.take() {
                print_watch(open);
            }
            match kind {
                BoundaryKind::Bitrate { from_bps, to_bps } => {
                    bitrate_action = true;
                    action = FrameAction::Bitrate {
                        bps: to_bps,
                        vbv_ms: config.vbv_ms,
                    };
                    watch = Some(Watch {
                        target: to_bps,
                        reconfigure: false,
                        started: Instant::now(),
                        bytes: 0,
                    });
                    pending = Some(Pending::Bitrate {
                        from_bps,
                        to_bps,
                        reconfigure: false,
                    });
                }
                BoundaryKind::Keyframe => {
                    action = FrameAction::Keyframe;
                    pending = Some(Pending::Keyframe);
                }
            }
        }

        let encoded = match encoder.encode(&gpu, published.slot, action) {
            Ok(encoded) => encoded,
            Err(err) => {
                if let Some(probe) = pending.take() {
                    print_probe(probe, false, encoder.context_ptr(), config.vbv_ms, false);
                }
                if let Some(open) = watch.take() {
                    print_watch(open);
                }
                return Err(err);
            }
        };
        if let Some(open) = watch.as_mut() {
            open.bytes += encoded.bytes;
            if bitrate_action {
                open.reconfigure = encoded.reconfigure_ok;
            }
        }
        if bitrate_action {
            if let Some(Pending::Bitrate { reconfigure, .. }) = pending.as_mut() {
                *reconfigure = encoded.reconfigure_ok;
            }
        }
        if encoded.had_packet {
            if let Some(probe) = pending.take() {
                print_probe(
                    probe,
                    encoded.key,
                    encoder.context_ptr(),
                    config.vbv_ms,
                    true,
                );
            }
        }
        let fresh = published.seq != last_seq;
        last_seq = published.seq;
        frame_index += 1;
        stats.record(fresh, encoded.key, encoded.bytes);
        let (capture_ms, convert_ms, wait_ms) = if fresh {
            (
                published.capture_ms,
                published.convert_ms,
                published.wait_ms,
            )
        } else {
            (0.0, 0.0, 0.0)
        };
        eprintln!(
            "[encode-poc] quadro={frame_index} {} captura_ms={capture_ms:.2} conversao_ms={convert_ms:.2} espera_ms={wait_ms:.2} encode_ms={:.2} bytes={} key={}",
            if fresh { "novo" } else { "repetido" },
            encoded.encode_ms,
            encoded.bytes,
            sim(encoded.key),
        );
        if let Some(open) = watch.as_ref() {
            if open.started.elapsed().as_secs_f64() >= MEASURE_SECS {
                print_watch(watch.take().expect("a janela acabou de ser lida"));
            }
        }
    }

    if let Some(encoder) = encoder.as_mut() {
        let flushed = encoder.flush()?;
        if let Some(open) = watch.as_mut() {
            open.bytes += flushed.bytes;
        }
        if let Some(probe) = pending.take() {
            print_probe(
                probe,
                flushed.key,
                encoder.context_ptr(),
                config.vbv_ms,
                flushed.had_packet,
            );
        }
    }
    if let Some(open) = watch.take() {
        print_watch(open);
    }
    print_wait_summary(&gpu);
    print_bytes_summary(&stats);
    eprintln!("[encode-poc] arquivo {OUTPUT}");
    Ok(())
}

/// Sem enchimento, o quadro repetido (tela parada) cabe em poucas centenas de bytes.
/// Um CBR que enche o buffer deixaria cada um perto de bitrate/30 (25 KB a 6 Mbps).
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

fn mbps(bps: f64) -> String {
    format!("{:.1}", bps / 1_000_000.0)
}

fn mbps_i(bps: i64) -> String {
    mbps(bps as f64)
}

pub(crate) fn sim(value: bool) -> &'static str {
    if value {
        "sim"
    } else {
        "não"
    }
}

unsafe extern "system" fn ctrl_handler(_ctrl: u32) -> windows::core::BOOL {
    STOP.store(true, Ordering::SeqCst);
    true.into()
}
