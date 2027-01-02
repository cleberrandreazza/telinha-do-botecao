//! Sessão da transmissão no Linux. Mesmos nomes de `session.rs` do Windows, para `host.rs`
//! e `webrtc.rs` usarem a mesma interface.
//!
//! A thread da sessão cuida da captura (abrir, trocar, perceber que a fonte fechou) e a de
//! encode roda `webrtc::run`, como no Windows. Ao contrário do WGC, a captura do portal não
//! reabre: se a fonte fecha, a transmissão termina e o app é avisado.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::audio_switch;
use super::capture_linux::{self, Capture};
use super::convert::Gpu;
use super::fps_controller::{self, FpsMode};
use super::schedule::{AudioSource, CaptureMode, RunConfig, Stage, VideoEncoderKind};
use super::webrtc::{self, Wake};

pub(crate) const FIRST_FRAME_WAIT: Duration = Duration::from_secs(15);
const AUDIO_SWITCH_WAIT: Duration = Duration::from_secs(8);
const SUPERVISE_EVERY: Duration = Duration::from_millis(100);

pub(crate) static STOP: AtomicBool = AtomicBool::new(false);

pub(crate) static ROOM_SESSION: Mutex<Option<Arc<Session>>> = Mutex::new(None);

/// Quadro publicado para o laço de encode. Mesmos campos do Windows.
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
    /// Relógio de captura, em unidades de 100 ns.
    pub(crate) capture_100ns: i64,
    pub(crate) arrived: Instant,
}

pub(crate) struct Session {
    pub(crate) fatal: Mutex<Option<String>>,
    /// Ritmo alvo da captura; o controlador de FPS atualiza ao vivo.
    pub(crate) target_fps: Arc<AtomicU32>,
    /// Teto de altura do vídeo (720 ou 1080); o app troca ao vivo.
    pub(crate) target_height: AtomicU32,
    /// Canal para trocar a fonte de áudio.
    pub(crate) audio_switch: Mutex<Option<mpsc::Sender<audio_switch::Command>>>,
    latest: Mutex<Option<Published>>,
    wake: Option<mpsc::Sender<Wake>>,
    /// Troca de fonte pedida pelo app, sem derrubar encode nem espectadores.
    pending_source: Mutex<Option<u32>>,
}

impl Session {
    fn new(config: &RunConfig, wake: Option<mpsc::Sender<Wake>>) -> Self {
        Self {
            fatal: Mutex::new(None),
            target_fps: Arc::new(AtomicU32::new(config.fps_mode.initial_fps())),
            target_height: AtomicU32::new(config.target_height),
            audio_switch: Mutex::new(None),
            latest: Mutex::new(None),
            wake,
            pending_source: Mutex::new(None),
        }
    }

    /// Guarda o quadro mais novo e acorda o encode. O número de sequência sai daqui: uma
    /// captura trocada continua a contagem da anterior.
    pub(crate) fn publish(&self, mut frame: Published) {
        {
            let mut latest = self.latest.lock().expect("latest");
            frame.seq = latest.as_ref().map_or(1, |last| last.seq + 1);
            *latest = Some(frame);
        }
        if let Some(wake) = &self.wake {
            let _ = wake.send(Wake::Frame);
        }
    }

    /// A captura não tem volta: o encode termina com este erro.
    pub(crate) fn fail(&self, err: &str) {
        self.fatal.lock().expect("fatal").get_or_insert_with(|| err.to_string());
    }
}

/// Janela ou monitor da sala e as opções do boot, vindas do app.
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

fn active_session() -> Result<Arc<Session>, String> {
    ROOM_SESSION
        .lock()
        .expect("room")
        .clone()
        .ok_or_else(|| "Nenhuma transmissão nativa ativa.".to_string())
}

/// Troca a resolução da transmissão ativa. Vale no próximo quadro capturado.
pub(crate) fn request_target_height(height: u32) -> Result<(), String> {
    active_session()?.target_height.store(height, Ordering::SeqCst);
    Ok(())
}

/// O som é sempre o do PC sem o deste app: o portal não diz de que programa é a janela.
pub(crate) fn audio_source_for(_kind: &str, _source_id: u32, capture_audio: bool) -> AudioSource {
    if capture_audio {
        AudioSource::Monitor
    } else {
        AudioSource::Muted
    }
}

/// Troca a janela ou tela capturada com a transmissão no ar. O áudio troca primeiro: se
/// falhar, o vídeo fica como está e o erro volta.
pub(crate) fn request_source_switch(kind: String, source_id: u32, capture_audio: bool) -> Result<(), String> {
    let session = active_session()?;
    if !capture_linux::still_picked(source_id) {
        return Err("A fonte escolhida não está mais disponível.".into());
    }
    let audio = session.audio_switch.lock().expect("audio_switch").clone();
    if let Some(commands) = audio {
        let (reply, answer) = mpsc::channel();
        commands
            .send(audio_switch::Command::Switch {
                source: audio_source_for(&kind, source_id, capture_audio),
                reply,
            })
            .map_err(|_| "A captura de áudio não está mais ativa.".to_string())?;
        answer
            .recv_timeout(AUDIO_SWITCH_WAIT)
            .map_err(|_| "A captura de áudio não respondeu a tempo.".to_string())??;
    }
    *session.pending_source.lock().expect("pending") = Some(source_id);
    Ok(())
}

fn room_config(share: &RoomShare) -> Result<RunConfig, String> {
    let code = share.room_code.trim().to_uppercase();
    if code.is_empty() {
        return Err("A transmissão nativa precisa do código da sala.".into());
    }
    Ok(RunConfig {
        stage: Stage::Sala,
        seconds_explicit: false,
        encoder: VideoEncoderKind::Auto,
        capture_mode: CaptureMode::Plain,
        audio: Some(audio_source_for(&share.kind, share.source_id, share.capture_audio)),
        room_code: Some(code),
        nickname: share.nickname.clone(),
        client_id: share.client_id.clone(),
        app_bridge: true,
        password: share.password.clone().filter(|password| !password.is_empty()),
        signal: if share.signal.trim().is_empty() {
            super::schedule::DEFAULT_SIGNAL.to_string()
        } else {
            share.signal.clone()
        },
        fps_mode: fps_controller::parse_fps_mode(&share.fps_mode),
        target_height: share.target_height,
        ..RunConfig::default()
    })
}

/// QA sem tela: H.264 embutido e Opus de silêncio.
pub(crate) fn run_synthetic_in_room(share: RoomShare) -> Result<(), String> {
    let mut config = room_config(&share)?;
    config.fps_mode = FpsMode::Fixed30;
    if !share.capture_audio {
        config.audio = None;
    }
    let (wake_tx, wake_rx) = mpsc::channel();
    let session = Arc::new(Session::new(&config, Some(wake_tx.clone())));
    *ROOM_SESSION.lock().expect("room") = Some(Arc::clone(&session));
    let result = webrtc::run_synthetic_host(session, &config, wake_tx, wake_rx);
    *ROOM_SESSION.lock().expect("room") = None;
    STOP.store(true, Ordering::SeqCst);
    result
}

/// Transmissão da sala que o app já abriu, na tela ou janela escolhida no seletor do sistema.
pub(crate) fn run_in_room(share: RoomShare) -> Result<(), String> {
    super::host::set_boot_stage("resolvendo a tela escolhida");
    let config = room_config(&share)?;
    let picked = capture_linux::take_picked(share.source_id)?;
    super::host::set_boot_stage("abrindo a captura");
    eprintln!(
        "[encode-poc] sala={} alvo={} audio={} fps_mode={} resolucao={}p",
        config.room_code.as_deref().unwrap_or("-"),
        picked.kind,
        config.audio.map(|audio| audio.name()).unwrap_or("sem"),
        share.fps_mode,
        share.target_height,
    );
    let gpu = Arc::new(Gpu::new()?);
    let (wake_tx, wake_rx) = mpsc::channel();
    let session = Arc::new(Session::new(&config, Some(wake_tx.clone())));
    let capture = Capture::start(Arc::clone(&session), Arc::clone(&gpu), picked)?;

    super::host::set_boot_stage("abrindo o encoder e negociando a sala");
    let encode = {
        let (session, gpu) = (Arc::clone(&session), Arc::clone(&gpu));
        thread::Builder::new()
            .name("native-encode".into())
            .spawn(move || {
                let result = webrtc::run(session, &gpu, &config, wake_tx, wake_rx);
                // O encode terminou: a captura para junto.
                STOP.store(true, Ordering::SeqCst);
                result
            })
            .map_err(|err| format!("thread do encode: {err}"))?
    };
    *ROOM_SESSION.lock().expect("room") = Some(Arc::clone(&session));
    supervise(&session, &gpu, capture);
    *ROOM_SESSION.lock().expect("room") = None;
    STOP.store(true, Ordering::SeqCst);
    encode
        .join()
        .unwrap_or_else(|_| Err("a thread de encode parou de forma inesperada".into()))
}

/// Cuida da captura até a transmissão parar. A fonte que fecha encerra a live com aviso.
fn supervise(session: &Arc<Session>, gpu: &Arc<Gpu>, capture: Capture) {
    let mut capture = Some(capture);
    while !STOP.load(Ordering::SeqCst) {
        let pending = session.pending_source.lock().expect("pending").take();
        if let Some(source_id) = pending {
            match capture_linux::take_picked(source_id) {
                Ok(picked) => {
                    // A antiga sai antes: as duas usariam o mesmo contexto da placa.
                    drop(capture.take());
                    match Capture::start(Arc::clone(session), Arc::clone(gpu), picked) {
                        Ok(next) => {
                            eprintln!("[encode-poc] captura trocada");
                            capture = Some(next);
                        }
                        Err(err) => return session.fail(&err),
                    }
                }
                Err(err) => eprintln!("[encode-poc] trocar captura: {err}"),
            }
        }
        if let Some(reason) = capture.as_mut().and_then(Capture::finished) {
            if latest(session).is_none() {
                // Nunca entregou quadro: é falha de abertura, o app tenta o modo do navegador.
                session.fail(&reason);
            } else if session.fatal.lock().expect("fatal").is_none() {
                eprintln!("[encode-poc] a fonte compartilhada fechou ({reason}); a transmissão para");
                super::signal::emit_share_ended();
                STOP.store(true, Ordering::SeqCst);
            }
            return;
        }
        thread::sleep(SUPERVISE_EVERY);
    }
}

pub(crate) fn latest(session: &Session) -> Option<Published> {
    session.latest.lock().expect("latest").clone()
}

/// A espera pela placa no Linux sai por quadro em `wait_ms`; não há resumo à parte.
pub(crate) fn print_wait_summary(_gpu: &Gpu) {}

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
    Arc::new(Session::new(&RunConfig::default(), None))
}
