//! Captura de tela no Linux: escolha pelo portal do sistema e quadros pelo PipeWire.
//!
//! No Wayland o app não lista telas nem janelas: quem mostra o seletor é o sistema. `pick`
//! abre esse seletor e guarda a fonte escolhida com um número; `start_native_transmission`
//! e `switch_native_capture` recebem esse número como o `source_id` das outras plataformas.
//! Cada escolha serve para uma captura (a conexão do portal não reabre).

use std::collections::HashMap;
use std::os::fd::OwnedFd;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Instant;

use ashpd::desktop::screencast::{CursorMode, Screencast, SourceType};
use ashpd::desktop::{PersistMode, ResponseError, Session as PortalSession};
use ashpd::WindowIdentifier;
use futures_util::StreamExt;

use super::convert::{Gpu, Pixels, SourceFrame, FOURCC_ARGB, FOURCC_XRGB};
use super::pacer::FramePacer;
use super::pipewire_linux::{self as pw, Connect, Handler, ObjectBuilder, PodView, PwBuffer, Quit, Region, Stream};
use super::session::{Published, Session};

const MEDIA_TYPE: u32 = 1;
const MEDIA_SUBTYPE: u32 = 2;
const MEDIA_VIDEO: u32 = 2;
const SUBTYPE_RAW: u32 = 1;
const VIDEO_FORMAT: u32 = 0x20001;
const VIDEO_MODIFIER: u32 = 0x20002;
const VIDEO_SIZE: u32 = 0x20003;
const VIDEO_MAX_FRAMERATE: u32 = 0x20005;
const FORMAT_BGRX: u32 = 8;
const FORMAT_BGRA: u32 = 12;
const BUFFERS_DATA_TYPE: u32 = 6;
const META_TYPE: u32 = 1;
const META_SIZE: u32 = 2;

/// Carimbo da fonte aceito até esta distância de agora; fora disso vale a chegada.
const MAX_STAMP_AGE_100NS: i64 = 5_000_000;

/// Fonte escolhida no seletor do sistema.
pub(crate) struct Picked {
    pub(crate) kind: &'static str,
    node: u32,
    remote: OwnedFd,
    lease: PortalLease,
}

/// Mantém a permissão do portal. Ao soltar, encerra: o aviso de compartilhamento some.
///
/// Janela fechada e "parar" na barra do sistema só chegam pelo `Closed` da sessão: o PipeWire
/// apenas pausa, como faz com uma tela parada.
struct PortalLease {
    session: Arc<PortalSession<'static, Screencast<'static>>>,
    closed: Arc<AtomicBool>,
    watch: tauri::async_runtime::JoinHandle<()>,
}

impl PortalLease {
    fn new(session: PortalSession<'static, Screencast<'static>>, bus: ashpd::zbus::Connection) -> Self {
        let closed = Arc::new(AtomicBool::new(false));
        // O caminho da sessão só sai da biblioteca por aqui.
        let path = serde_json::to_value(&session).ok().and_then(|path| path.as_str().map(str::to_owned));
        let watch = tauri::async_runtime::spawn({
            let closed = Arc::clone(&closed);
            async move {
                match wait_closed(&bus, path.unwrap_or_default()).await {
                    Ok(()) => closed.store(true, Ordering::SeqCst),
                    Err(err) => eprintln!("[encode-poc] sem aviso de fim do portal: {err}"),
                }
            }
        });
        Self { session: Arc::new(session), closed, watch }
    }
}

/// Espera o `Closed` da sessão. `Session::receive_closed` da biblioteca não serve: espera uma
/// mensagem vazia e descarta calada a do portal, que traz um dicionário.
async fn wait_closed(bus: &ashpd::zbus::Connection, path: String) -> ashpd::zbus::Result<()> {
    let session = ashpd::zbus::Proxy::new(
        bus,
        "org.freedesktop.portal.Desktop",
        path,
        "org.freedesktop.portal.Session",
    )
    .await?;
    match session.receive_signal("Closed").await?.next().await {
        Some(_) => Ok(()),
        None => Err(ashpd::zbus::Error::InputOutput(Arc::new(std::io::ErrorKind::BrokenPipe.into()))),
    }
}

impl Drop for PortalLease {
    fn drop(&mut self) {
        self.watch.abort();
        let session = Arc::clone(&self.session);
        tauri::async_runtime::spawn(async move {
            let _ = session.close().await;
        });
    }
}

/// Escolhas ainda não usadas. Só a última interessa.
static PICKED: Mutex<Option<HashMap<u32, Picked>>> = Mutex::new(None);
static NEXT_ID: AtomicU32 = AtomicU32::new(1);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedSource {
    id: String,
    /// `monitor` ou `window`, como as outras fontes do app.
    kind: &'static str,
}

/// Abre o seletor de tela do sistema. `None`: a pessoa cancelou.
#[tauri::command]
pub async fn pick_native_source() -> Result<Option<PickedSource>, String> {
    // Sem a placa certa nem vale perguntar: o app usa o modo do navegador, que pergunta sozinho.
    tauri::async_runtime::spawn_blocking(|| Gpu::new().map(drop))
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| format!("modo-compativel: {err}"))?;
    match portal_pick().await {
        Ok(picked) => {
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            let kind = picked.kind;
            *PICKED.lock().unwrap_or_else(|e| e.into_inner()) = Some(HashMap::from([(id, picked)]));
            Ok(Some(PickedSource { id: id.to_string(), kind }))
        }
        Err(ashpd::Error::Response(ResponseError::Cancelled)) => Ok(None),
        Err(err) => Err(format!("modo-compativel: seletor de tela do sistema: {err}")),
    }
}

async fn portal_pick() -> ashpd::Result<Picked> {
    let proxy = Screencast::new().await?;
    let lease = PortalLease::new(proxy.create_session().await?, proxy.connection().clone());
    let session = &*lease.session;
    proxy
        .select_sources(
            session,
            CursorMode::Embedded,
            SourceType::Monitor | SourceType::Window,
            false,
            None,
            PersistMode::DoNot,
        )
        .await?;
    let response = proxy.start(session, None::<&WindowIdentifier>).await?.response()?;
    let stream = response.streams().first().ok_or(ashpd::Error::NoResponse)?;
    let remote = proxy.open_pipe_wire_remote(session).await?;
    Ok(Picked {
        kind: if stream.source_type() == Some(SourceType::Window) { "window" } else { "monitor" },
        node: stream.pipe_wire_node_id(),
        remote,
        lease,
    })
}

pub(crate) fn take_picked(source_id: u32) -> Result<Picked, String> {
    PICKED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
        .and_then(|picked| picked.remove(&source_id))
        .ok_or_else(|| "A fonte escolhida não está mais disponível.".into())
}

pub(crate) fn still_picked(source_id: u32) -> bool {
    PICKED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .is_some_and(|picked| picked.contains_key(&source_id))
}

/// Captura ligada. Ao soltar, para a thread e espera ela sair.
pub(crate) struct Capture {
    quit: Quit,
    thread: Option<JoinHandle<Result<(), String>>>,
    lease: Option<PortalLease>,
}

impl Capture {
    pub(crate) fn start(session: Arc<Session>, gpu: Arc<Gpu>, picked: Picked) -> Result<Self, String> {
        Self::open(session, gpu, picked.node, Some(picked.remote), Some(picked.lease))
    }

    fn open(
        session: Arc<Session>,
        gpu: Arc<Gpu>,
        node: u32,
        remote: Option<OwnedFd>,
        lease: Option<PortalLease>,
    ) -> Result<Self, String> {
        let quit = Quit::default();
        let inner = quit.clone();
        let thread = thread::Builder::new()
            .name("native-capture".into())
            .spawn(move || {
                let mut frames = Frames::new(session, gpu);
                let params = frames.offers();
                let result = pw::run_stream(
                    Connect {
                        remote,
                        name: "telinha-captura",
                        properties: "{ media.type = Video media.category = Capture media.role = Screen }",
                        target: node,
                        flags: pw::STREAM_AUTOCONNECT | pw::STREAM_MAP_BUFFERS | pw::STREAM_DONT_RECONNECT,
                        params,
                    },
                    &mut frames,
                    &inner,
                );
                frames.gpu.release_thread();
                match frames.fatal.take() {
                    Some(err) => Err(err),
                    None => result,
                }
            })
            .map_err(|err| format!("thread da captura: {err}"))?;
        Ok(Self { quit, thread: Some(thread), lease })
    }

    /// A captura acabou sozinha? Devolve o motivo uma vez.
    pub(crate) fn finished(&mut self) -> Option<String> {
        if self.lease.as_ref().is_some_and(|lease| lease.closed.load(Ordering::SeqCst)) {
            return Some("o sistema encerrou o compartilhamento".into());
        }
        if !self.thread.as_ref()?.is_finished() {
            return None;
        }
        Some(match self.thread.take()?.join() {
            Ok(Ok(())) => "a captura terminou".into(),
            Ok(Err(err)) => err,
            Err(_) => "a thread da captura travou".into(),
        })
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.quit.quit();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Recebe os quadros do PipeWire e publica os convertidos para o encode.
struct Frames {
    session: Arc<Session>,
    gpu: Arc<Gpu>,
    pacer: FramePacer,
    format: u32,
    modifier: Option<u64>,
    width: u32,
    height: u32,
    last_arrival: Option<Instant>,
    started: Instant,
    /// Falhas seguidas. Um quadro ruim numa troca de tamanho não derruba a live.
    failures: u32,
    fatal: Option<String>,
}

const MAX_FAILURES: u32 = 30;

impl Frames {
    fn new(session: Arc<Session>, gpu: Arc<Gpu>) -> Self {
        Self {
            session,
            gpu,
            pacer: FramePacer::default(),
            format: FORMAT_BGRX,
            modifier: None,
            width: 0,
            height: 0,
            last_arrival: None,
            started: Instant::now(),
            failures: 0,
            fatal: None,
        }
    }

    /// Formatos aceitos, o da placa primeiro. `maxFramerate` 0/0 tira o limitador do GNOME:
    /// com 60/1 ele descarta todo quadro que chega um microssegundo antes de 1/60 s e um
    /// monitor de 60 Hz sai a ~40 FPS. O ritmo é do nosso `FramePacer`.
    fn offers(&self) -> Vec<pw::Pod> {
        let base = || {
            ObjectBuilder::new(pw::OBJECT_FORMAT, pw::PARAM_ENUM_FORMAT)
                .id(MEDIA_TYPE, MEDIA_VIDEO)
                .id(MEDIA_SUBTYPE, SUBTYPE_RAW)
                .id_enum(VIDEO_FORMAT, &[FORMAT_BGRX, FORMAT_BGRA])
        };
        let mut offers = Vec::new();
        if !self.gpu.modifiers().is_empty() {
            offers.push(
                base()
                    .long_enum(VIDEO_MODIFIER, pw::PROP_MANDATORY, self.gpu.modifiers())
                    .fraction(VIDEO_MAX_FRAMERATE, 0, 0)
                    .build(),
            );
        }
        offers.push(base().fraction(VIDEO_MAX_FRAMERATE, 0, 0).build());
        offers
    }

    fn convert(&self, buffer: &PwBuffer) -> Result<Option<super::convert::Converted>, String> {
        let Some(data) = buffer.datas().first() else {
            return Ok(None);
        };
        if data.chunk.is_null() || buffer.header().is_some_and(|h| h.flags & pw::HEADER_CORRUPTED != 0) {
            return Ok(None);
        }
        // SAFETY: `chunk` conferido; vive com o buffer.
        let chunk = unsafe { &*data.chunk };
        if chunk.flags & pw::CHUNK_CORRUPTED != 0 || chunk.stride <= 0 {
            return Ok(None);
        }
        let stride = chunk.stride as u32;
        let pixels = if data.kind == pw::DATA_DMABUF {
            Pixels::Dmabuf {
                fd: data.fd as i32,
                fourcc: if self.format == FORMAT_BGRA { FOURCC_ARGB } else { FOURCC_XRGB },
                modifier: self.modifier.ok_or("DMABUF sem organização de memória")?,
                offset: chunk.offset,
                stride,
            }
        } else {
            if data.data.is_null() || chunk.size == 0 {
                return Ok(None);
            }
            let offset = chunk.offset.min(data.maxsize) as usize;
            let size = (chunk.size as usize).min(data.maxsize as usize - offset);
            // SAFETY: o PipeWire mapeou `maxsize` bytes (MAP_BUFFERS) e o trecho cabe neles.
            let bytes = unsafe { std::slice::from_raw_parts((data.data as *const u8).add(offset), size) };
            Pixels::Memory { bytes, stride }
        };
        let frame = SourceFrame { pixels, width: self.width, height: self.height, crop: buffer.crop() };
        self.gpu.set_target_height(self.session.target_height.load(Ordering::Relaxed));
        let mut preview = super::preview::note_bgra_frame;
        let wanted: Option<&mut dyn FnMut(&[u8], u32, u32, usize)> =
            if super::preview::wants_frame() { Some(&mut preview) } else { None };
        self.gpu.convert(&frame, wanted).map(Some)
    }

    fn accept(&mut self, buffer: &PwBuffer) -> Result<(), String> {
        let now = Instant::now();
        let now_100ns = super::clock::qpc_now_100ns();
        let fps = self.session.target_fps.load(Ordering::Relaxed).max(1);
        if !self.pacer.admit(now, fps) {
            return Ok(());
        }
        let Some(converted) = self.convert(buffer)? else {
            return Ok(());
        };
        let capture_ms = self.last_arrival.unwrap_or(self.started).elapsed().as_secs_f64() * 1000.0;
        self.last_arrival = Some(now);
        // O carimbo do compositor é do mesmo `CLOCK_MONOTONIC` do áudio (ver `clock.rs`).
        let capture_100ns = buffer
            .header()
            .map(|header| header.pts / 100)
            .filter(|stamp| (0..MAX_STAMP_AGE_100NS).contains(&(now_100ns - stamp)))
            .unwrap_or(now_100ns);
        self.session.publish(Published {
            seq: 0,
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
        Ok(())
    }
}

impl Handler for Frames {
    fn format(&mut self, stream: &Stream, format: PodView<'_>) {
        let Some((width, height)) = format.rectangle(VIDEO_SIZE) else {
            return;
        };
        self.width = width;
        self.height = height;
        self.format = format.id(VIDEO_FORMAT).unwrap_or(FORMAT_BGRX);
        self.modifier = format.long(VIDEO_MODIFIER);
        eprintln!(
            "[encode-poc] captura linux {width}x{height} {}",
            match self.modifier {
                Some(modifier) => format!("dmabuf {modifier:#x}"),
                None => "memoria".into(),
            }
        );
        let types = if self.modifier.is_some() {
            1 << pw::DATA_DMABUF
        } else {
            (1 << pw::DATA_MEM_FD) | (1 << pw::DATA_MEM_PTR)
        };
        let meta = |kind: u32, size: usize| {
            ObjectBuilder::new(pw::OBJECT_META, pw::PARAM_META)
                .id(META_TYPE, kind)
                .int(META_SIZE, size as i32)
                .build()
        };
        stream.update_params(&[
            ObjectBuilder::new(pw::OBJECT_BUFFERS, pw::PARAM_BUFFERS)
                .int_flags(BUFFERS_DATA_TYPE, types)
                .build(),
            meta(pw::META_HEADER, size_of::<pw::MetaHeader>()),
            meta(pw::META_VIDEO_CROP, size_of::<Region>()),
        ]);
    }

    fn process(&mut self, stream: &Stream) {
        stream.with_latest(|buffer| match self.accept(buffer) {
            Ok(()) => self.failures = 0,
            Err(err) => {
                self.failures += 1;
                if self.failures == 1 {
                    eprintln!("[encode-poc] quadro da captura ignorado: {err}");
                }
                if self.failures == MAX_FAILURES && self.fatal.is_none() {
                    self.session.fail(&err);
                    self.fatal = Some(err);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_stream::convert::open_encoder;
    use crate::native_stream::encode::FrameAction;
    use crate::native_stream::schedule::{RunConfig, VideoEncoderKind};
    use crate::native_stream::session::{latest, test_session_arc};
    use std::time::Duration;

    /// Mede captura, conversão e encode de verdade. `TELINHA_CAPTURA_NO` é o número do nó de
    /// vídeo do PipeWire; `TELINHA_CAPTURA_H264`, onde gravar o resultado.
    #[test]
    #[ignore = "precisa de uma placa NVIDIA e de uma captura aberta"]
    fn captura_e_comprime_a_60() {
        let node = std::env::var("TELINHA_CAPTURA_NO").expect("nó").parse().expect("número");
        let session = test_session_arc();
        session.target_fps.store(60, Ordering::SeqCst);
        let gpu = Arc::new(Gpu::new().expect("placa"));
        let mut capture = Capture::open(Arc::clone(&session), Arc::clone(&gpu), node, None, None).expect("captura");
        let mut encoder = None;
        let (mut last, mut out, mut convert, mut encode) = (0, Vec::new(), Vec::new(), Vec::new());
        let mut stamps = Vec::new();
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(5) {
            if let Some(reason) = capture.finished() {
                panic!("a captura parou: {reason}");
            }
            let Some(frame) = latest(&session).filter(|frame| frame.seq != last) else {
                thread::sleep(Duration::from_micros(200));
                continue;
            };
            // No meio do caminho a altura cai para 720, como no botão do app.
            if stamps.len() == 200 {
                session.target_height.store(720, Ordering::SeqCst);
            }
            last = frame.seq;
            let size = (frame.width, frame.height);
            if encoder.as_ref().is_some_and(|(_, opened)| *opened != size) {
                encoder = None;
            }
            let (opened, _) = encoder.get_or_insert_with(|| {
                let config = RunConfig::default();
                (open_encoder(VideoEncoderKind::Nvenc, &gpu, size.0, size.1, 8_000_000, &config).expect("encoder"), size)
            });
            let encoded = opened.encode_frame(&gpu, frame.slot, FrameAction::None).expect("quadro");
            out.extend(encoded.data);
            convert.push(frame.convert_ms);
            encode.push(encoded.encode_ms);
            stamps.push(frame.capture_100ns);
        }
        drop(encoder);
        drop(capture);
        if let Ok(path) = std::env::var("TELINHA_CAPTURA_H264") {
            std::fs::write(path, &out).expect("gravar");
        }
        let fps = (stamps.len() - 1) as f64 * 1e7 / (stamps[stamps.len() - 1] - stamps[0]) as f64;
        let top = |values: &mut Vec<f64>| {
            values.sort_by(f64::total_cmp);
            (values[values.len() / 2], values[values.len() * 99 / 100])
        };
        eprintln!(
            "MEDE fps={fps:.1} quadros={} conversao(p50,p99)={:.2?} encode(p50,p99)={:.2?} erro={:?}",
            stamps.len(),
            top(&mut convert),
            top(&mut encode),
            session.fatal.lock().unwrap()
        );
        assert!(stamps.windows(2).all(|pair| pair[1] > pair[0]), "carimbo voltou no tempo");
    }
}
