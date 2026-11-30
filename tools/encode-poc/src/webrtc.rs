//! Etapa `webrtc`: o H.264 do encoder vai pelo str0m para um navegador.
//!
//! Além da captura, três frentes: esta thread (encode por quadro novo), a thread do
//! str0m (UDP, eventos, estimativa de banda) e as threads de HTTP (página e
//! offer/answer). Um navegador por vez: uma offer nova substitui o espectador atual.

use std::collections::{HashSet, VecDeque};
use std::fmt;
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use str0m::bwe::{Bitrate, BweKind};
use str0m::change::SdpOffer;
use str0m::config::CryptoProvider;
use str0m::format::Codec;
use str0m::media::{Frequency, KeyframeRequestKind, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::rtp::rtcp::Rtcp;
use str0m::rtp::RawPacket;
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc, RtcConfig};

use crate::convert::Gpu;
use crate::encode::{self, Encoder, FrameAction};
use crate::rate;
use crate::schedule::RunConfig;
use crate::{latest, mbps, mbps_i, print_wait_summary, Session, FIRST_FRAME_WAIT, STOP};

const PAGE: &str = include_str!("webrtc.html");
/// H.264 nível 3.1 com packetization-mode=1, na ordem em que escolhemos.
/// High, Constrained High (WebKit) e Constrained Baseline (WebKit).
const H264_PROFILES: [(u8, u8, u32); 3] = [
    (114, 115, 0x64001f),
    (116, 117, 0x640c1f),
    (118, 119, 0x42e01f),
];
/// Pacotes guardados para reenvio por NACK: uns 2 s a 10 Mbps.
const SEND_BUFFER_VIDEO: usize = 2000;
/// Teto da espera no socket, para atender também os quadros codificados e as offers.
const SOCKET_WAIT_MAX: Duration = Duration::from_millis(2);
const SOCKET_WAIT_MIN: Duration = Duration::from_millis(1);
/// Sem quadro novo nesse tempo, o IDR pedido sai recodificando o último quadro.
const STATIC_KEYFRAME_WAIT: Duration = Duration::from_millis(50);
const OFFER_TIMEOUT: Duration = Duration::from_secs(5);
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(5);
const HTTP_MAX_BYTES: usize = 256 * 1024;
/// Quantos números de sequência pedidos por NACK ficam lembrados.
const NACK_MEMORY: usize = 4096;
/// `PACING_FACTOR` de `pacer/control.rs` no str0m 0.26.0.
const STR0M_PACING_FACTOR: f64 = 1.1;

/// Avisos para a thread de encode.
pub enum Wake {
    /// A captura publicou um quadro.
    Frame,
    Connected,
    Disconnected,
    Keyframe(IdrReason),
    Bitrate(RateRequest),
}

pub struct RateRequest {
    pub bps: i64,
    pub reason: &'static str,
    pub estimate_bps: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdrReason {
    Connection,
    Pli,
    Fir,
    BitrateChange,
    Spontaneous,
}

impl IdrReason {
    const ALL: [Self; 5] = [
        Self::Connection,
        Self::Pli,
        Self::Fir,
        Self::BitrateChange,
        Self::Spontaneous,
    ];

    fn index(self) -> usize {
        self as usize
    }

    fn name(self) -> &'static str {
        match self {
            Self::Connection => "conexao",
            Self::Pli => "pli",
            Self::Fir => "fir",
            Self::BitrateChange => "troca_bitrate",
            Self::Spontaneous => "espontaneo",
        }
    }
}

/// Por que saiu um IDR. O pedido explícito vence; depois, a troca de bitrate, que no
/// `h264_nvenc` do FFmpeg força IDR sozinha.
pub fn classify_idr(
    key: bool,
    requested: Option<IdrReason>,
    bitrate_changed: bool,
) -> Option<IdrReason> {
    if !key {
        return None;
    }
    Some(match requested {
        Some(reason) => reason,
        None if bitrate_changed => IdrReason::BitrateChange,
        None => IdrReason::Spontaneous,
    })
}

/// Converte o instante da captura (100 ns do QPC) no relógio RTP de 90 kHz, contando
/// do primeiro quadro e sem nunca andar para trás.
#[derive(Debug, Default)]
pub struct RtpClock {
    base_100ns: Option<i64>,
    last: Option<u64>,
}

impl RtpClock {
    pub fn ticks(&mut self, capture_100ns: i64) -> u64 {
        let base = *self.base_100ns.get_or_insert(capture_100ns);
        let raw = ticks_90khz(capture_100ns.saturating_sub(base));
        let ticks = match self.last {
            Some(last) if raw <= last => last + 1,
            _ => raw,
        };
        self.last = Some(ticks);
        ticks
    }
}

/// 100 ns para ticks de 90 kHz: 1 tick = 111,1 unidades de 100 ns.
pub fn ticks_90khz(delta_100ns: i64) -> u64 {
    (delta_100ns.max(0) as u64).saturating_mul(9) / 1000
}

/// `(profile_idc, constraint_flags, level_idc)` do primeiro SPS (NAL 7) do Annex B.
pub fn sps_profile_level(annexb: &[u8]) -> Option<(u8, u8, u8)> {
    let nal = first_sps_nal(annexb)?;
    let bytes = annexb.get(nal + 1..nal + 4)?;
    Some((bytes[0], bytes[1], bytes[2]))
}

/// `level_idc` 31 vira "3.1".
pub fn level_name(level_idc: u8) -> String {
    format!("{}.{}", level_idc / 10, level_idc % 10)
}

pub fn h264_profile_name(profile_level_id: u32) -> &'static str {
    match profile_level_id {
        0x64001f => "high",
        0x640c1f => "constrained high",
        0x42e01f => "constrained baseline",
        _ => "desconhecido",
    }
}

/// Codec de vídeo anunciado numa offer. RTX fica de fora: não tem perfil.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OfferedVideoCodec {
    pub pt: u8,
    pub name: String,
    pub profile_level_id: Option<u32>,
    pub packetization_mode: Option<u8>,
}

impl fmt::Display for OfferedVideoCodec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "pt={} {} profile-level-id={} packetization-mode={}",
            self.pt,
            self.name,
            self.profile_level_id
                .map_or_else(|| "-".to_string(), |id| format!("{id:06x}")),
            self.packetization_mode
                .map_or_else(|| "-".to_string(), |mode| mode.to_string()),
        )
    }
}

fn sdp_lines(sdp: &str) -> impl Iterator<Item = &str> {
    sdp.lines().map(|line| line.trim().trim_end_matches('\r'))
}

/// Codecs de vídeo da primeira m-line `video` até a próxima m-line.
pub fn offered_video_codecs(sdp: &str) -> Vec<OfferedVideoCodec> {
    let mut lines = Vec::new();
    let mut in_video = false;
    for line in sdp_lines(sdp) {
        if let Some(rest) = line.strip_prefix("m=") {
            if in_video {
                break;
            }
            in_video = rest.starts_with("video ");
            continue;
        }
        if in_video {
            lines.push(line);
        }
    }
    let mut codecs = Vec::new();
    for line in &lines {
        let Some(rest) = line.strip_prefix("a=rtpmap:") else {
            continue;
        };
        let Some((pt, desc)) = rest.split_once(' ') else {
            continue;
        };
        let Ok(pt) = pt.parse::<u8>() else {
            continue;
        };
        let name = desc.split('/').next().unwrap_or(desc);
        if name.eq_ignore_ascii_case("rtx") || name.eq_ignore_ascii_case("red") {
            continue;
        }
        codecs.push(OfferedVideoCodec {
            pt,
            name: name.to_string(),
            profile_level_id: None,
            packetization_mode: None,
        });
    }
    for line in &lines {
        let Some(rest) = line.strip_prefix("a=fmtp:") else {
            continue;
        };
        let Some((pt, params)) = rest.split_once(|ch: char| ch.is_whitespace()) else {
            continue;
        };
        let Ok(pt) = pt.parse::<u8>() else {
            continue;
        };
        let Some(codec) = codecs.iter_mut().find(|codec| codec.pt == pt) else {
            continue;
        };
        for part in params.split(';') {
            let part = part.trim();
            if let Some(value) = part
                .split_once('=')
                .filter(|(key, _)| key.eq_ignore_ascii_case("profile-level-id"))
                .map(|(_, value)| value.trim())
            {
                codec.profile_level_id = u32::from_str_radix(value, 16).ok();
            } else if let Some(value) = part
                .split_once('=')
                .filter(|(key, _)| key.eq_ignore_ascii_case("packetization-mode"))
                .map(|(_, value)| value.trim())
            {
                codec.packetization_mode = value.parse().ok();
            }
        }
    }
    codecs
}

/// `a=mid:` da primeira m-line de vídeo da offer.
pub fn offered_video_mid(sdp: &str) -> Option<String> {
    let mut in_video = false;
    for line in sdp_lines(sdp) {
        if let Some(rest) = line.strip_prefix("m=") {
            if in_video {
                return None;
            }
            in_video = rest.starts_with("video ");
            continue;
        }
        if in_video {
            if let Some(mid) = line.strip_prefix("a=mid:") {
                return Some(mid.trim().to_string());
            }
        }
    }
    None
}

/// Grava a SDP bruta em `offer-<n>.sdp` dentro de `dir`, com o primeiro `n` livre,
/// para não apagar offers de execuções anteriores. Serve de fixture de teste.
pub fn save_offer(dir: &std::path::Path, sdp: &str) -> std::io::Result<std::path::PathBuf> {
    for n in 1u32.. {
        let path = dir.join(format!("offer-{n}.sdp"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                file.write_all(sdp.as_bytes())?;
                return Ok(path);
            }
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    unreachable!("u32 esgotado")
}

fn save_offer_next_to_exe(sdp: &str) {
    let dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf));
    let Some(dir) = dir else {
        eprintln!("[encode-poc] offer não salva: sem pasta do executável");
        return;
    };
    match save_offer(&dir, sdp) {
        Ok(path) => eprintln!("[encode-poc] offer salva em {}", path.display()),
        Err(err) => eprintln!("[encode-poc] offer não salva em {}: {err}", dir.display()),
    }
}

/// `Some(true)` se a m-line de vídeo da answer tem porta diferente de zero.
/// `Some(false)` se foi rejeitada. `None` se a answer não tem vídeo.
pub fn video_mline_accepted(sdp: &str) -> Option<bool> {
    for line in sdp_lines(sdp) {
        let Some(rest) = line.strip_prefix("m=video ") else {
            continue;
        };
        let port = rest.split_whitespace().next().unwrap_or("");
        return Some(!port.is_empty() && port != "0");
    }
    None
}

fn video_mline_name(accepted: Option<bool>) -> &'static str {
    match accepted {
        Some(true) => "aceita",
        Some(false) => "rejeitada",
        None => "ausente",
    }
}

fn incompatible_reason(codecs: &[OfferedVideoCodec]) -> String {
    let offered = if codecs.is_empty() {
        "nenhum codec de vídeo".to_string()
    } else {
        codecs
            .iter()
            .map(|codec| codec.to_string())
            .collect::<Vec<_>>()
            .join(", ")
    };
    format!(
        "nenhum perfil H.264 compatível na offer ({offered}). Aceitos, com packetization-mode=1: 64001f (High), 640c1f (Constrained High), 42e01f (Constrained Baseline)"
    )
}

/// Perfil que escolheríamos na offer, na ordem High, Constrained High, Constrained Baseline.
/// Só entra quem anuncia o `profile-level-id` exato e `packetization-mode=1`.
pub fn choose_offered_h264(codecs: &[OfferedVideoCodec]) -> Option<u32> {
    H264_PROFILES.into_iter().find_map(|(_, _, id)| {
        codecs
            .iter()
            .any(|codec| {
                codec.name.eq_ignore_ascii_case("h264")
                    && codec.profile_level_id == Some(id)
                    && codec.packetization_mode.unwrap_or(0) == 1
            })
            .then_some(id)
    })
}

/// Índice do cabeçalho do primeiro SPS (NAL 7) depois do start code.
fn first_sps_nal(annexb: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i + 3 <= annexb.len() {
        if annexb[i] == 0 && annexb[i + 1] == 0 && annexb[i + 2] == 1 {
            let nal = i + 3;
            if annexb.get(nal).is_some_and(|byte| byte & 0x1f == 7) {
                return Some(nal);
            }
            i = nal;
        } else {
            i += 1;
        }
    }
    None
}

/// Marca `constraint_set4` e `constraint_set5` (byte `0x0c`) no primeiro SPS High.
///
/// O NVENC não tem opção para esses flags. Com `max_b_frames=0` o fluxo já é
/// Constrained High, então o byte pode ser reescrito quando o encoder o deixou
/// em zero. `Some(true)` alterou, `Some(false)` já era `0x0c`, `None` quando o
/// SPS não é High ou já traz outros `constraint_set`.
pub fn mark_constrained_high_sps(annexb: &mut [u8]) -> Option<bool> {
    let nal = first_sps_nal(annexb)?;
    let profile = *annexb.get(nal + 1)?;
    if profile != 100 {
        return None;
    }
    let constraint = annexb.get_mut(nal + 2)?;
    match *constraint {
        0x0c => Some(false),
        0x00 => {
            *constraint = 0x0c;
            Some(true)
        }
        _ => None,
    }
}

/// Números de sequência de uma entrada de NACK genérico (RFC 4585): `pid` e os 16
/// seguintes marcados em `blp`.
pub fn nack_seqs(pid: u16, blp: u16) -> Vec<u16> {
    let mut seqs = vec![pid];
    seqs.extend(
        (0..16u16)
            .filter(|bit| blp & (1 << bit) != 0)
            .map(|bit| pid.wrapping_add(bit + 1)),
    );
    seqs
}

/// Sequência original (OSN) dentro de um pacote RTX (RFC 4588).
pub fn rtx_original_seq(packet: &[u8], header_len: usize) -> Option<u16> {
    packet
        .get(header_len..header_len + 2)
        .map(|osn| u16::from_be_bytes([osn[0], osn[1]]))
}

/// Separa os pacotes RTX em reenvio de NACK e padding. O str0m usa o mesmo PT de RTX
/// para os dois e não expõe o contador de reenvios: um RTX cuja sequência original foi
/// pedida por NACK conta como retransmissão; o resto é padding da sondagem de banda.
#[derive(Debug, Default)]
pub struct NackTracker {
    pending: HashSet<u16>,
    order: VecDeque<u16>,
    pub nacks: u64,
    pub requested: u64,
    pub retransmitted: u64,
    pub padding: u64,
}

impl NackTracker {
    pub fn on_nack(&mut self, seqs: impl IntoIterator<Item = u16>) {
        self.nacks += 1;
        for seq in seqs {
            self.requested += 1;
            if self.pending.insert(seq) {
                self.order.push_back(seq);
                if self.order.len() > NACK_MEMORY {
                    if let Some(old) = self.order.pop_front() {
                        self.pending.remove(&old);
                    }
                }
            }
        }
    }

    pub fn on_rtx(&mut self, original: u16) {
        if self.pending.remove(&original) {
            self.retransmitted += 1;
        } else {
            self.padding += 1;
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Request {
    pub method: String,
    pub path: String,
    pub body: Vec<u8>,
}

/// `Ok(None)`: a requisição ainda não chegou inteira.
pub fn parse_request(data: &[u8]) -> Result<Option<Request>, String> {
    let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") else {
        return if data.len() > HTTP_MAX_BYTES {
            Err("cabeçalho HTTP grande demais".into())
        } else {
            Ok(None)
        };
    };
    let head = std::str::from_utf8(&data[..end]).map_err(|_| "cabeçalho HTTP não é UTF-8")?;
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or("").split_whitespace();
    let method = first.next().ok_or("linha de requisição vazia")?.to_string();
    let target = first.next().ok_or("requisição sem caminho")?;
    let path = target.split('?').next().unwrap_or(target).to_string();
    let mut length = 0usize;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                length = value
                    .trim()
                    .parse()
                    .map_err(|_| "Content-Length inválido")?;
            }
        }
    }
    if length > HTTP_MAX_BYTES {
        return Err("corpo HTTP grande demais".into());
    }
    let body_start = end + 4;
    if data.len() < body_start + length {
        return Ok(None);
    }
    Ok(Some(Request {
        method,
        path,
        body: data[body_start..body_start + length].to_vec(),
    }))
}

struct OfferRequest {
    sdp: String,
    reply: Sender<Result<String, String>>,
}

fn start_http(addr: SocketAddr, offers: Sender<OfferRequest>) -> Result<(), String> {
    let listener = TcpListener::bind(addr).map_err(|err| format!("HTTP em {addr}: {err}"))?;
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else {
                continue;
            };
            let offers = offers.clone();
            thread::spawn(move || serve_http(stream, offers));
        }
    });
    Ok(())
}

fn serve_http(mut stream: TcpStream, offers: Sender<OfferRequest>) {
    let _ = stream.set_read_timeout(Some(HTTP_READ_TIMEOUT));
    let mut data = Vec::new();
    let mut chunk = [0u8; 4096];
    let request = loop {
        match parse_request(&data) {
            Ok(Some(request)) => break request,
            Ok(None) => {}
            Err(err) => {
                respond(&mut stream, 400, "text/plain; charset=utf-8", err.as_bytes());
                return;
            }
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => data.extend_from_slice(&chunk[..n]),
        }
    };
    match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/") | ("GET", "/index.html") => {
            respond(&mut stream, 200, "text/html; charset=utf-8", PAGE.as_bytes());
        }
        ("POST", "/offer") => {
            let result = String::from_utf8(request.body)
                .map_err(|_| "a offer não é UTF-8".to_string())
                .and_then(|sdp| ask_answer(&offers, sdp));
            match result {
                Ok(answer) => respond(&mut stream, 200, "application/sdp", answer.as_bytes()),
                Err(err) => respond(&mut stream, 500, "text/plain; charset=utf-8", err.as_bytes()),
            }
        }
        ("GET", "/favicon.ico") => respond(&mut stream, 204, "text/plain", b""),
        _ => respond(&mut stream, 404, "text/plain; charset=utf-8", b"nao encontrado"),
    }
}

fn ask_answer(offers: &Sender<OfferRequest>, sdp: String) -> Result<String, String> {
    let (reply, answer) = mpsc::channel();
    offers
        .send(OfferRequest { sdp, reply })
        .map_err(|_| "a thread do str0m já terminou".to_string())?;
    answer
        .recv_timeout(OFFER_TIMEOUT)
        .map_err(|_| "o str0m não respondeu a offer".to_string())?
}

fn respond(stream: &mut TcpStream, status: u16, content_type: &str, body: &[u8]) {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "Internal Server Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

/// IP da interface que sai para a internet. Nenhum pacote é enviado: o `connect` de
/// UDP só escolhe a rota.
fn lan_ip() -> Option<IpAddr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(8, 8, 8, 8), 80)).ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

/// Contadores da thread de encode, lidos pela thread do str0m no log por segundo.
#[derive(Default)]
struct Counters {
    frames: AtomicU64,
    bytes: AtomicU64,
    idr: [AtomicU64; 5],
    static_reencodes: AtomicU64,
    target_bps: AtomicI64,
    bitrate_changes: AtomicU64,
    bitrate_drops: AtomicU64,
    /// `profile-level-id` aceito pelo str0m; 0 enquanto não houver.
    negotiated_plid: AtomicU64,
}

struct Unit {
    data: Vec<u8>,
    rtp_ticks: u64,
    wallclock: Instant,
}

struct Peer {
    rtc: Rtc,
    socket: UdpSocket,
    local: SocketAddr,
    mid: Option<Mid>,
    pt: Option<Pt>,
    rtx_pt: Option<Pt>,
    connected_at: Option<Instant>,
    gone: bool,
    buf: Vec<u8>,
}

#[derive(Default, Clone, Copy)]
struct Snapshot {
    frames: u64,
    bytes: u64,
    idr: [u64; 5],
    pli: u64,
    fir: u64,
    nacks: u64,
    requested: u64,
    retransmitted: u64,
    padding: u64,
}

#[derive(Default)]
struct RtcSummary {
    viewers: u64,
    connected: Duration,
    pli: u64,
    fir: u64,
    nacks: u64,
    requested: u64,
    retransmitted: u64,
    padding: u64,
    estimate_min: Option<i64>,
    estimate_max: Option<i64>,
    estimate_sum: f64,
    estimate_count: u64,
}

struct RtcLoop {
    wake: Sender<Wake>,
    counters: Arc<Counters>,
    crypto: Arc<CryptoProvider>,
    nack: NackTracker,
    pli: u64,
    fir: u64,
    estimate_bps: Option<i64>,
    /// `profile-level-id` escolhido nesta offer. Só vai para `counters` se a answer aceitar o vídeo.
    pending_plid: u32,
    applied_bps: i64,
    last_change: Instant,
    summary: RtcSummary,
}

impl RtcLoop {
    fn accept(&mut self, sdp: &str, host: IpAddr, now: Instant) -> Result<(Peer, String, u32), String> {
        let offered = offered_video_codecs(sdp);
        if offered.is_empty() {
            eprintln!("[encode-poc] offer sem codec de vídeo");
        }
        for codec in &offered {
            eprintln!("[encode-poc] offer video {codec}");
        }
        if let Some(id) = choose_offered_h264(&offered) {
            eprintln!(
                "[encode-poc] offer, na ordem de preferência, aponta {id:06x} ({})",
                h264_profile_name(id)
            );
        }
        let offer =
            SdpOffer::from_sdp_string(sdp).map_err(|err| format!("offer inválida: {err}"))?;
        let socket = UdpSocket::bind(SocketAddr::new(host, 0))
            .map_err(|err| format!("UDP em {host}: {err}"))?;
        let local = socket
            .local_addr()
            .map_err(|err| format!("endereço do UDP: {err}"))?;
        let mut config = RtcConfig::new()
            .set_crypto_provider(Arc::clone(&self.crypto))
            .clear_codecs()
            .enable_bwe(Some(Bitrate::bps(rate::START_BPS as u64)))
            .set_bwe_smoothing(false)
            .set_send_buffer_video(SEND_BUFFER_VIDEO)
            .enable_raw_packets(true);
        // `add_h264` com `resend` cria o par RTX e liga nack, pli, fir e transport-cc.
        // A ordem é a preferência: o str0m responde na ordem configurada.
        for (pt, rtx, profile_level_id) in H264_PROFILES {
            config.codec_config().add_h264(
                pt.into(),
                Some(rtx.into()),
                true,
                profile_level_id,
            );
        }
        let rtc = config.build(now);
        let mut peer = Peer {
            rtc,
            socket,
            local,
            mid: None,
            pt: None,
            rtx_pt: None,
            connected_at: None,
            gone: false,
            buf: vec![0; 2000],
        };
        let candidate =
            Candidate::host(local, "udp").map_err(|err| format!("candidato {local}: {err}"))?;
        peer.rtc.add_local_candidate(candidate);
        self.pending_plid = 0;
        self.drain(&mut peer, now)?;
        let answer = peer
            .rtc
            .sdp_api()
            .accept_offer(offer)
            .map_err(|err| format!("accept_offer: {err}"))?;
        self.drain(&mut peer, now)?;
        peer.rtc.bwe().set_bitrate(
            Bitrate::ZERO,
            Bitrate::bps(rate::MAX_BPS as u64),
        );
        self.drain(&mut peer, now)?;
        // O str0m só emite `MediaAdded` depois do handshake DTLS (`ready_for_srtp`).
        // O perfil negociado já está nos payloads da m-line, então lê direto daqui.
        if let Some(mid) = offered_video_mid(sdp) {
            peer.mid = Some(Mid::from(mid.as_str()));
            self.negotiated(&mut peer);
        }
        let answer = answer.to_sdp_string();
        let mline = video_mline_accepted(&answer);
        eprintln!(
            "[encode-poc] answer video m-line={}",
            video_mline_name(mline)
        );
        if peer.pt.is_none() || mline != Some(true) {
            let reason = incompatible_reason(&offered);
            eprintln!("[encode-poc] {reason}");
            return Err(reason);
        }
        Ok((peer, answer, self.pending_plid))
    }

    /// Esvazia o `poll_output` até o próximo `Timeout`, como o str0m exige depois de
    /// cada entrada ou mudança.
    fn drain(&mut self, peer: &mut Peer, now: Instant) -> Result<Instant, String> {
        loop {
            match peer
                .rtc
                .poll_output()
                .map_err(|err| format!("str0m: {err}"))?
            {
                Output::Timeout(at) => return Ok(at),
                Output::Transmit(transmit) => {
                    let _ = peer.socket.send_to(&transmit.contents, transmit.destination);
                }
                Output::Event(event) => self.on_event(peer, event, now),
            }
        }
    }

    fn on_event(&mut self, peer: &mut Peer, event: Event, now: Instant) {
        match event {
            Event::MediaAdded(added) if added.kind == MediaKind::Video => {
                // Já negociado em `accept`; o evento só chega depois do DTLS.
                if peer.pt.is_none() {
                    peer.mid = Some(added.mid);
                    self.negotiated(peer);
                }
            }
            Event::Connected => {
                peer.connected_at = Some(now);
                self.summary.viewers += 1;
                self.applied_bps = rate::START_BPS;
                self.last_change = now;
                self.estimate_bps = None;
                eprintln!(
                    "[encode-poc] espectador conectado candidato={} bitrate={}Mbps",
                    peer.local,
                    mbps_i(rate::START_BPS)
                );
                let _ = self.wake.send(Wake::Connected);
            }
            Event::IceConnectionStateChange(IceConnectionState::Disconnected) | Event::Closed => {
                peer.gone = true;
            }
            Event::KeyframeRequest(request) => {
                let reason = match request.kind {
                    KeyframeRequestKind::Pli => {
                        self.pli += 1;
                        IdrReason::Pli
                    }
                    KeyframeRequestKind::Fir => {
                        self.fir += 1;
                        IdrReason::Fir
                    }
                };
                let _ = self.wake.send(Wake::Keyframe(reason));
            }
            Event::EgressBitrateEstimate(BweKind::Twcc { estimate, .. }) => {
                self.estimate_bps = Some(estimate.as_u64() as i64);
                self.govern(peer, now);
            }
            Event::RawPacket(raw) => match *raw {
                RawPacket::RtcpRx(Rtcp::Nack(nack)) => {
                    self.nack
                        .on_nack(nack.reports.iter().flat_map(|e| nack_seqs(e.pid, e.blp)));
                }
                RawPacket::RtpTx(header, packet) if Some(header.payload_type) == peer.rtx_pt => {
                    if let Some(original) = rtx_original_seq(&packet, header.header_len) {
                        self.nack.on_rtx(original);
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }

    fn negotiated(&mut self, peer: &mut Peer) {
        let Some(mid) = peer.mid else {
            return;
        };
        let Some(writer) = peer.rtc.writer(mid) else {
            eprintln!("[encode-poc] mid {mid} sem writer: a mídia não é de envio");
            return;
        };
        let available: Vec<_> = writer.payload_params().copied().collect();
        let Some(params) = H264_PROFILES.iter().find_map(|(_, _, profile_level_id)| {
            available.iter().find(|params| {
                params.spec().codec == Codec::H264
                    && params.spec().format.profile_level_id == Some(*profile_level_id)
            })
        }) else {
            self.pending_plid = 0;
            let listed: Vec<String> = available
                .iter()
                .map(|params| {
                    format!(
                        "pt={} {:?} profile-level-id={}",
                        *params.pt(),
                        params.spec().codec,
                        params
                            .spec()
                            .format
                            .profile_level_id
                            .map_or_else(|| "-".to_string(), |id| format!("{id:06x}"))
                    )
                })
                .collect();
            eprintln!(
                "[encode-poc] str0m não deixou nenhum H.264 aceito para mid={mid}: [{}]",
                listed.join(", ")
            );
            return;
        };
        peer.pt = Some(params.pt());
        peer.rtx_pt = params.resend();
        let plid = params.spec().format.profile_level_id.unwrap_or(0);
        self.pending_plid = plid;
        eprintln!(
            "[encode-poc] perfil escolhido {plid:06x} ({})",
            h264_profile_name(plid)
        );
        eprintln!(
            "[encode-poc] negociado mid={mid} pt={} profile-level-id={plid:06x} (perfil 0x{:02x} nivel {}) rtx_pt={} nack={} pli={} fir={} transport-cc={} pacer=leaky_bucket fator={STR0M_PACING_FACTOR}",
            *params.pt(),
            (plid >> 16) & 0xff,
            level_name((plid & 0xff) as u8),
            params.resend().map_or_else(|| "nenhum".to_string(), |pt| (*pt).to_string()),
            crate::sim(params.fb_nack()),
            crate::sim(params.fb_pli()),
            crate::sim(params.fb_fir()),
            crate::sim(params.fb_transport_cc()),
        );
        if params.resend().is_none() || !params.fb_nack() {
            eprintln!("[encode-poc] aviso: sem RTX ou sem NACK, perda de pacote vira PLI e IDR");
        }
    }

    /// Aplica a histerese de `rate::decide` à estimativa mais recente.
    fn govern(&mut self, peer: &Peer, now: Instant) {
        if peer.connected_at.is_none() {
            return;
        }
        let Some(estimate) = self.estimate_bps else {
            return;
        };
        let Some(change) = rate::decide(self.applied_bps, estimate, now - self.last_change) else {
            return;
        };
        self.applied_bps = change.bps();
        self.last_change = now;
        let _ = self.wake.send(Wake::Bitrate(RateRequest {
            bps: change.bps(),
            reason: change.name(),
            estimate_bps: Some(estimate),
        }));
    }

    fn write(&mut self, peer: &mut Peer, unit: Unit, now: Instant) -> Result<(), String> {
        if peer.connected_at.is_none() {
            return Ok(());
        }
        let (Some(mid), Some(pt)) = (peer.mid, peer.pt) else {
            return Ok(());
        };
        let Some(writer) = peer.rtc.writer(mid) else {
            return Ok(());
        };
        writer
            .write(
                pt,
                unit.wallclock,
                MediaTime::new(unit.rtp_ticks, Frequency::NINETY_KHZ),
                unit.data,
            )
            .map_err(|err| format!("writer.write: {err}"))?;
        self.drain(peer, now)?;
        Ok(())
    }

    /// Espera no socket até o próximo timeout do str0m (no máximo 2 ms) e entrega o que
    /// chegar. Devolve o novo timeout.
    fn step(&mut self, peer: &mut Peer, timeout: Instant) -> Result<Instant, String> {
        let now = Instant::now();
        if now >= timeout {
            peer.rtc
                .handle_input(Input::Timeout(now))
                .map_err(|err| format!("str0m timeout: {err}"))?;
            return self.drain(peer, now);
        }
        let wait = (timeout - now).clamp(SOCKET_WAIT_MIN, SOCKET_WAIT_MAX);
        let _ = peer.socket.set_read_timeout(Some(wait));
        match peer.socket.recv_from(&mut peer.buf) {
            Ok((n, source)) => {
                let now = Instant::now();
                let contents = peer.buf[..n]
                    .try_into()
                    .map_err(|err| format!("datagrama: {err:?}"))?;
                peer.rtc
                    .handle_input(Input::Receive(
                        now,
                        Receive {
                            proto: Protocol::Udp,
                            source,
                            destination: peer.local,
                            contents,
                        },
                    ))
                    .map_err(|err| format!("str0m receive: {err}"))?;
                self.drain(peer, now)
            }
            Err(err) if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                Ok(timeout)
            }
            // O Windows devolve ConnectionReset quando um ICMP de porta fechada volta.
            Err(err) if err.kind() == ErrorKind::ConnectionReset => Ok(timeout),
            Err(err) => Err(format!("UDP: {err}")),
        }
    }

    fn close(&mut self, mut peer: Peer, now: Instant, why: &str) {
        let connected = peer
            .connected_at
            .map(|at| now.saturating_duration_since(at))
            .unwrap_or_default();
        self.summary.connected += connected;
        if peer.connected_at.is_some() {
            let _ = self.wake.send(Wake::Disconnected);
        }
        peer.rtc.disconnect();
        eprintln!(
            "[encode-poc] espectador saiu motivo={why} conectado_s={:.1}",
            connected.as_secs_f64()
        );
    }

    fn snapshot(&self) -> Snapshot {
        let counters = &self.counters;
        Snapshot {
            frames: counters.frames.load(Ordering::SeqCst),
            bytes: counters.bytes.load(Ordering::SeqCst),
            idr: std::array::from_fn(|i| counters.idr[i].load(Ordering::SeqCst)),
            pli: self.pli,
            fir: self.fir,
            nacks: self.nack.nacks,
            requested: self.nack.requested,
            retransmitted: self.nack.retransmitted,
            padding: self.nack.padding,
        }
    }

    fn log_second(&mut self, second: u64, connected: bool, previous: &Snapshot) -> Snapshot {
        let now = self.snapshot();
        if let Some(estimate) = self.estimate_bps.filter(|_| connected) {
            let summary = &mut self.summary;
            summary.estimate_min = Some(summary.estimate_min.map_or(estimate, |m| m.min(estimate)));
            summary.estimate_max = Some(summary.estimate_max.map_or(estimate, |m| m.max(estimate)));
            summary.estimate_sum += estimate as f64;
            summary.estimate_count += 1;
        }
        let idr: Vec<u64> = (0..5).map(|i| now.idr[i] - previous.idr[i]).collect();
        let idr_total: u64 = idr.iter().sum();
        let motivos: Vec<String> = IdrReason::ALL
            .iter()
            .filter(|reason| idr[reason.index()] > 0)
            .map(|reason| format!("{}:{}", reason.name(), idr[reason.index()]))
            .collect();
        let bytes = now.bytes - previous.bytes;
        eprintln!(
            "[encode-poc] webrtc seg={second} espectador={} quadros={} bytes={bytes} codificado={}Mbps alvo={}Mbps estimativa={} idr={idr_total} idr_motivos={} pli={} fir={} nack={} nack_pedidos={} retransmitidos={} padding_rtx={}",
            crate::sim(connected),
            now.frames - previous.frames,
            mbps(bytes as f64 * 8.0),
            mbps_i(self.counters.target_bps.load(Ordering::SeqCst)),
            self.estimate_bps
                .map_or_else(|| "-".to_string(), |bps| format!("{}Mbps", mbps_i(bps))),
            if motivos.is_empty() { "-".to_string() } else { motivos.join(",") },
            now.pli - previous.pli,
            now.fir - previous.fir,
            now.nacks - previous.nacks,
            now.requested - previous.requested,
            now.retransmitted - previous.retransmitted,
            now.padding - previous.padding,
        );
        now
    }

    fn finish(mut self) -> RtcSummary {
        self.summary.pli = self.pli;
        self.summary.fir = self.fir;
        self.summary.nacks = self.nack.nacks;
        self.summary.requested = self.nack.requested;
        self.summary.retransmitted = self.nack.retransmitted;
        self.summary.padding = self.nack.padding;
        self.summary
    }
}

fn rtc_loop(
    mut state: RtcLoop,
    offers: Receiver<OfferRequest>,
    units: Receiver<Unit>,
    host: IpAddr,
    done: Arc<AtomicBool>,
) -> RtcSummary {
    let mut peer: Option<Peer> = None;
    let mut timeout = Instant::now();
    let mut next_log = Instant::now() + Duration::from_secs(1);
    let mut second = 0u64;
    let mut previous = state.snapshot();
    let mut viewer_seen = false;

    while !done.load(Ordering::SeqCst) && !STOP.load(Ordering::SeqCst) {
        let now = Instant::now();
        while let Ok(request) = offers.try_recv() {
            save_offer_next_to_exe(&request.sdp);
            match state.accept(&request.sdp, host, now) {
                Ok((accepted, answer, plid)) => {
                    if let Some(old) = peer.take() {
                        state.close(old, now, "substituido");
                    }
                    state
                        .counters
                        .negotiated_plid
                        .store(u64::from(plid), Ordering::SeqCst);
                    eprintln!("[encode-poc] offer aceita candidato={}", accepted.local);
                    timeout = now;
                    peer = Some(accepted);
                    let _ = request.reply.send(Ok(answer));
                }
                Err(err) => {
                    eprintln!("[encode-poc] offer recusada: {err}");
                    let _ = request.reply.send(Err(err));
                }
            }
        }

        let mut failure = None;
        if let Some(current) = peer.as_mut() {
            while let Ok(unit) = units.try_recv() {
                if let Err(err) = state.write(current, unit, Instant::now()) {
                    failure = Some(err);
                    break;
                }
            }
            if failure.is_none() {
                match state.step(current, timeout) {
                    Ok(next) => timeout = next,
                    Err(err) => failure = Some(err),
                }
            }
        } else {
            while units.try_recv().is_ok() {}
            thread::sleep(SOCKET_WAIT_MAX);
        }
        if let Some(err) = failure {
            eprintln!("[encode-poc] str0m: {err}");
            if let Some(current) = peer.as_mut() {
                current.gone = true;
            }
        }
        if peer.as_ref().is_some_and(|current| current.gone || !current.rtc.is_alive()) {
            if let Some(old) = peer.take() {
                state.close(old, Instant::now(), "desconectou");
            }
        }

        let now = Instant::now();
        if now >= next_log {
            next_log += Duration::from_secs(1);
            if next_log < now {
                next_log = now + Duration::from_secs(1);
            }
            second += 1;
            let connected = peer.as_ref().is_some_and(|current| current.connected_at.is_some());
            if let Some(current) = peer.as_ref() {
                state.govern(current, now);
            }
            viewer_seen |= connected;
            if viewer_seen {
                previous = state.log_second(second, connected, &previous);
            }
        }
    }
    if let Some(old) = peer.take() {
        state.close(old, Instant::now(), "fim");
    }
    state.finish()
}

pub fn run(
    session: &Session,
    gpu: &Arc<Gpu>,
    config: &RunConfig,
    wake_tx: Sender<Wake>,
    wake_rx: Receiver<Wake>,
) -> Result<(), String> {
    let lan = lan_ip();
    let host = lan.unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    let (offer_tx, offer_rx) = mpsc::channel();
    start_http(
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), config.port),
        offer_tx.clone(),
    )?;
    eprintln!("[encode-poc] abra no navegador: http://127.0.0.1:{}/", config.port);
    if let Some(ip) = lan {
        match start_http(SocketAddr::new(ip, config.port), offer_tx) {
            Ok(()) => eprintln!("[encode-poc] na rede local: http://{ip}:{}/", config.port),
            Err(err) => eprintln!("[encode-poc] sem HTTP na rede local: {err}"),
        }
    }
    eprintln!(
        "[encode-poc] candidato UDP em {host}; um navegador por vez; bitrate {}-{} Mbps, início {} Mbps",
        mbps_i(rate::MIN_BPS),
        mbps_i(rate::MAX_BPS),
        mbps_i(rate::START_BPS)
    );

    let counters = Arc::new(Counters::default());
    counters.target_bps.store(rate::START_BPS, Ordering::SeqCst);
    let (unit_tx, unit_rx) = mpsc::channel();
    let done = Arc::new(AtomicBool::new(false));
    let state = RtcLoop {
        wake: wake_tx,
        counters: Arc::clone(&counters),
        crypto: Arc::new(str0m::crypto::from_feature_flags()),
        nack: NackTracker::default(),
        pli: 0,
        fir: 0,
        estimate_bps: None,
        pending_plid: 0,
        applied_bps: rate::START_BPS,
        last_change: Instant::now(),
        summary: RtcSummary::default(),
    };
    let rtc_done = Arc::clone(&done);
    let rtc_thread = thread::spawn(move || rtc_loop(state, offer_rx, unit_rx, host, rtc_done));

    let result = encode_frames(session, gpu, config, &wake_rx, &unit_tx, &counters);
    done.store(true, Ordering::SeqCst);
    drop(unit_tx);
    let summary = rtc_thread
        .join()
        .map_err(|_| "a thread do str0m parou de forma inesperada".to_string())?;
    print_summary(&counters, &summary);
    print_wait_summary(gpu);
    result
}

/// Codifica cada quadro novo da captura enquanto houver espectador. Sem quadro novo,
/// não há encode; o IDR pedido com a tela parada recodifica o último quadro.
fn encode_frames(
    session: &Session,
    gpu: &Gpu,
    config: &RunConfig,
    wake: &Receiver<Wake>,
    units: &Sender<Unit>,
    counters: &Counters,
) -> Result<(), String> {
    let wait_started = Instant::now();
    let duration = Duration::from_secs(config.seconds);
    let mut encoder: Option<Encoder> = None;
    let mut clock = RtpClock::default();
    let mut viewer = false;
    let mut first_viewer: Option<Instant> = None;
    let mut pending_key: Option<IdrReason> = None;
    let mut key_since: Option<Instant> = None;
    let mut pending_rate: Option<RateRequest> = None;
    let mut applied = rate::START_BPS;
    let mut last_seq = 0u64;
    let mut log_sps = false;

    loop {
        if STOP.load(Ordering::SeqCst) {
            break;
        }
        if let Some(err) = session.fatal.lock().expect("fatal").clone() {
            return Err(err);
        }
        if config.seconds_explicit && first_viewer.is_some_and(|at| at.elapsed() >= duration) {
            break;
        }
        let wait = if pending_key.is_some() {
            Duration::from_millis(10)
        } else {
            Duration::from_millis(100)
        };
        let mut wakes = Vec::new();
        match wake.recv_timeout(wait) {
            Ok(item) => wakes.push(item),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        wakes.extend(wake.try_iter());
        for item in wakes {
            match item {
                Wake::Frame => {}
                Wake::Connected => {
                    viewer = true;
                    first_viewer.get_or_insert_with(Instant::now);
                    pending_key = Some(IdrReason::Connection);
                    key_since = None;
                    pending_rate = (applied != rate::START_BPS).then_some(RateRequest {
                        bps: rate::START_BPS,
                        reason: "conexao",
                        estimate_bps: None,
                    });
                    log_sps = true;
                }
                Wake::Disconnected => {
                    viewer = false;
                    pending_key = None;
                    key_since = None;
                    pending_rate = None;
                }
                Wake::Keyframe(reason) => {
                    if viewer {
                        pending_key.get_or_insert(reason);
                    }
                }
                Wake::Bitrate(request) => {
                    if viewer {
                        pending_rate = Some(request);
                    }
                }
            }
        }

        let Some(published) = latest(session) else {
            if wait_started.elapsed() > FIRST_FRAME_WAIT {
                return Err("a captura não entregou um quadro".into());
            }
            continue;
        };
        let plid = counters.negotiated_plid.load(Ordering::SeqCst) as u32;
        let wanted = encode::H264EncodeProfile::for_negotiated(plid);
        let reopen = encoder
            .as_ref()
            .is_some_and(|current| plid != 0 && current.profile() != wanted);
        if encoder.is_none() || reopen {
            if reopen {
                eprintln!(
                    "[encode-poc] reabrindo encoder profile={} (profile-level-id={plid:06x})",
                    wanted.nvenc_name()
                );
                drop(encoder.take());
            }
            let opened = Encoder::open(
                gpu,
                published.width,
                published.height,
                rate::START_BPS,
                config.vbv_ms,
                encode::Output::Memory,
                wanted,
            )?;
            eprintln!(
                "[encode-poc] encoder={} profile={} rc={} bitrate={}Mbps vbv_ms={} tamanho={}x{} gop=infinito keyframe=sob_demanda",
                opened.name(),
                opened.profile().nvenc_name(),
                encode::rate_control(opened.name()),
                mbps_i(rate::START_BPS),
                config.vbv_ms,
                published.width,
                published.height,
            );
            encoder = Some(opened);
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

        let fresh = published.seq != last_seq;
        if !viewer {
            last_seq = published.seq;
            continue;
        }
        let reuse = !fresh
            && pending_key.is_some()
            && key_since
                .get_or_insert_with(Instant::now)
                .elapsed()
                >= STATIC_KEYFRAME_WAIT;
        if !fresh && !reuse {
            continue;
        }

        let rate_request = pending_rate.take();
        let requested = pending_key.take();
        key_since = None;
        let action = match (&rate_request, requested) {
            (Some(request), Some(_)) => FrameAction::BitrateKeyframe {
                bps: request.bps,
                vbv_ms: config.vbv_ms,
            },
            (Some(request), None) => FrameAction::Bitrate {
                bps: request.bps,
                vbv_ms: config.vbv_ms,
            },
            (None, Some(_)) => FrameAction::Keyframe,
            (None, None) => FrameAction::None,
        };
        let (capture_100ns, wallclock) = if fresh {
            (published.capture_100ns, published.arrived)
        } else {
            let held = published.arrived.elapsed().as_nanos() / 100;
            (
                published.capture_100ns.saturating_add(held as i64),
                Instant::now(),
            )
        };
        let rtp_ticks = clock.ticks(capture_100ns);
        let mut encoded = encoder.encode(gpu, published.slot, action)?;
        last_seq = published.seq;
        if plid == 0x640c1f {
            let log_constraints = encoded.key && log_sps;
            log_sps_constraints(encoder.name(), &mut encoded.data, log_constraints);
        }

        if let Some(request) = &rate_request {
            eprintln!(
                "[encode-poc] bitrate {}->{} Mbps motivo={} estimativa={} reconfigure={} idr={}",
                mbps_i(applied),
                mbps_i(request.bps),
                request.reason,
                request
                    .estimate_bps
                    .map_or_else(|| "-".to_string(), |bps| format!("{}Mbps", mbps_i(bps))),
                crate::sim(encoded.reconfigure_ok),
                crate::sim(encoded.key),
            );
            applied = request.bps;
            counters.target_bps.store(applied, Ordering::SeqCst);
            counters.bitrate_changes.fetch_add(1, Ordering::SeqCst);
            if request.reason == "queda" {
                counters.bitrate_drops.fetch_add(1, Ordering::SeqCst);
            }
        }
        if let Some(reason) = classify_idr(encoded.key, requested, rate_request.is_some()) {
            counters.idr[reason.index()].fetch_add(1, Ordering::SeqCst);
        }
        if let Some(reason) = requested.filter(|_| !encoded.key) {
            eprintln!("[encode-poc] aviso: pedido de IDR ({}) saiu sem IDR", reason.name());
        }
        if reuse {
            counters.static_reencodes.fetch_add(1, Ordering::SeqCst);
        }
        counters.frames.fetch_add(1, Ordering::SeqCst);
        counters.bytes.fetch_add(encoded.bytes, Ordering::SeqCst);
        if encoded.key && log_sps {
            log_sps = false;
            log_profile(counters, &encoded.data);
        }
        if !encoded.data.is_empty() {
            let _ = units.send(Unit {
                data: encoded.data,
                rtp_ticks,
                wallclock,
            });
        }
    }
    Ok(())
}

fn log_sps_constraints(encoder_name: &str, annexb: &mut [u8], log: bool) {
    if encoder_name != "h264_nvenc" {
        if log {
            eprintln!(
                "[encode-poc] constraint_set do Constrained High não marcados: encoder={encoder_name}"
            );
        }
        return;
    }
    match mark_constrained_high_sps(annexb) {
        Some(true) if log => {
            eprintln!("[encode-poc] SPS: constraint_set4 e constraint_set5 marcados (0x0c)")
        }
        Some(false) if log => eprintln!("[encode-poc] SPS já anunciava Constrained High"),
        None if log && sps_profile_level(annexb).is_some() => {
            eprintln!("[encode-poc] NVENC não permitiu marcar constraint_set no SPS")
        }
        _ => {}
    }
}

fn log_profile(counters: &Counters, annexb: &[u8]) {
    let plid = counters.negotiated_plid.load(Ordering::SeqCst) as u32;
    let negotiated = if plid == 0 {
        "nenhum".to_string()
    } else {
        format!(
            "{plid:06x} (perfil 0x{:02x} nivel {})",
            (plid >> 16) & 0xff,
            level_name((plid & 0xff) as u8)
        )
    };
    let sps = sps_profile_level(annexb).map_or_else(
        || "sem SPS no IDR".to_string(),
        |(profile, constraint, level)| {
            format!(
                "profile_idc={profile} constraint=0x{constraint:02x} level_idc={level} (nivel {})",
                level_name(level)
            )
        },
    );
    eprintln!("[encode-poc] conexao profile-level-id={negotiated} sps {sps}");
}

fn print_summary(counters: &Counters, summary: &RtcSummary) {
    let bytes = counters.bytes.load(Ordering::SeqCst);
    let connected = summary.connected.as_secs_f64();
    let average = if connected > 0.0 {
        format!("{}Mbps", mbps(bytes as f64 * 8.0 / connected))
    } else {
        "-".to_string()
    };
    let idr: Vec<String> = IdrReason::ALL
        .iter()
        .map(|reason| {
            format!(
                "idr_{}={}",
                reason.name(),
                counters.idr[reason.index()].load(Ordering::SeqCst)
            )
        })
        .collect();
    let idr_total: u64 = counters.idr.iter().map(|n| n.load(Ordering::SeqCst)).sum();
    let estimate = |value: Option<i64>| value.map_or_else(|| "-".to_string(), |bps| format!("{}Mbps", mbps_i(bps)));
    let estimate_average = (summary.estimate_count > 0)
        .then(|| (summary.estimate_sum / summary.estimate_count as f64) as i64);
    eprintln!(
        "[encode-poc] resumo webrtc espectadores={} conectado_s={connected:.1} quadros={} bytes={bytes} codificado_medio={average} trocas_bitrate={} quedas={} idr={idr_total} {} reenvio_tela_parada={} pli={} fir={} nack={} nack_pedidos={} retransmitidos={} padding_rtx={} estimativa_min={} estimativa_media={} estimativa_max={}",
        summary.viewers,
        counters.frames.load(Ordering::SeqCst),
        counters.bitrate_changes.load(Ordering::SeqCst),
        counters.bitrate_drops.load(Ordering::SeqCst),
        idr.join(" "),
        counters.static_reencodes.load(Ordering::SeqCst),
        summary.pli,
        summary.fir,
        summary.nacks,
        summary.requested,
        summary.retransmitted,
        summary.padding,
        estimate(summary.estimate_min),
        estimate(estimate_average),
        estimate(summary.estimate_max),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

    fn test_loop() -> RtcLoop {
        let (wake, _) = mpsc::channel();
        RtcLoop {
            wake,
            counters: Arc::new(Counters::default()),
            crypto: Arc::new(str0m::crypto::from_feature_flags()),
            nack: NackTracker::default(),
            pli: 0,
            fir: 0,
            estimate_bps: None,
            pending_plid: 0,
            applied_bps: rate::START_BPS,
            last_change: Instant::now(),
            summary: RtcSummary::default(),
        }
    }

    /// Offer recvonly de um navegador, com as linhas de vídeo dadas depois do cabeçalho.
    fn offer_with_video(m_line: &str, video_lines: &str) -> String {
        format!(
            "v=0\r\n\
o=- 4611731400430051336 2 IN IP4 127.0.0.1\r\n\
s=-\r\n\
t=0 0\r\n\
a=group:BUNDLE 0\r\n\
a=extmap-allow-mixed\r\n\
a=msid-semantic: WMS\r\n\
m=video 9 UDP/TLS/RTP/SAVPF {m_line}\r\n\
c=IN IP4 0.0.0.0\r\n\
a=rtcp:9 IN IP4 0.0.0.0\r\n\
a=ice-ufrag:Zq9d\r\n\
a=ice-pwd:0123456789abcdef01234567\r\n\
a=ice-options:trickle\r\n\
a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF\r\n\
a=setup:actpass\r\n\
a=mid:0\r\n\
a=recvonly\r\n\
a=rtcp-mux\r\n\
a=rtcp-rsize\r\n\
{video_lines}"
        )
    }

    /// Linhas de vídeo de um iPhone (WebKit), montadas a partir do log da offer recusada.
    fn iphone_offer() -> String {
        offer_with_video(
            "96 97 98 99 100 101 102 103 35 36 104 105 108 109 114 115 118 37",
            "\
a=rtpmap:96 H264/90000\r\n\
a=rtcp-fb:96 nack\r\n\
a=rtcp-fb:96 nack pli\r\n\
a=rtcp-fb:96 ccm fir\r\n\
a=rtcp-fb:96 transport-cc\r\n\
a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f\r\n\
a=rtpmap:97 rtx/90000\r\n\
a=fmtp:97 apt=96\r\n\
a=rtpmap:98 H264/90000\r\n\
a=rtcp-fb:98 nack\r\n\
a=rtcp-fb:98 nack pli\r\n\
a=rtcp-fb:98 ccm fir\r\n\
a=rtcp-fb:98 transport-cc\r\n\
a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f\r\n\
a=rtpmap:99 rtx/90000\r\n\
a=fmtp:99 apt=98\r\n\
a=rtpmap:100 H264/90000\r\n\
a=fmtp:100 level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=640c1f\r\n\
a=rtpmap:101 rtx/90000\r\n\
a=fmtp:101 apt=100\r\n\
a=rtpmap:102 H264/90000\r\n\
a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f\r\n\
a=rtpmap:103 rtx/90000\r\n\
a=fmtp:103 apt=102\r\n\
a=rtpmap:35 H265/90000\r\n\
a=rtpmap:36 rtx/90000\r\n\
a=fmtp:36 apt=35\r\n\
a=rtpmap:104 VP8/90000\r\n\
a=rtpmap:105 rtx/90000\r\n\
a=fmtp:105 apt=104\r\n\
a=rtpmap:108 VP9/90000\r\n\
a=rtpmap:109 rtx/90000\r\n\
a=fmtp:109 apt=108\r\n\
a=rtpmap:114 VP9/90000\r\n\
a=fmtp:114 profile-id=2\r\n\
a=rtpmap:115 rtx/90000\r\n\
a=fmtp:115 apt=114\r\n\
a=rtpmap:118 ulpfec/90000\r\n\
a=rtpmap:37 flexfec-03/90000\r\n\
a=fmtp:37 repair-window=10000000\r\n",
        )
    }

    /// Offer do Chrome desktop: H.264 High 64001f e Constrained Baseline 42e01f.
    fn chrome_offer() -> String {
        offer_with_video(
            "96 97 102 103 104 105 106 107 108 109",
            "\
a=rtpmap:96 VP8/90000\r\n\
a=rtpmap:97 rtx/90000\r\n\
a=fmtp:97 apt=96\r\n\
a=rtpmap:102 H264/90000\r\n\
a=rtcp-fb:102 nack\r\n\
a=rtcp-fb:102 nack pli\r\n\
a=rtcp-fb:102 transport-cc\r\n\
a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f\r\n\
a=rtpmap:103 rtx/90000\r\n\
a=fmtp:103 apt=102\r\n\
a=rtpmap:104 H264/90000\r\n\
a=rtcp-fb:104 nack\r\n\
a=rtcp-fb:104 nack pli\r\n\
a=rtcp-fb:104 transport-cc\r\n\
a=fmtp:104 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f\r\n\
a=rtpmap:105 rtx/90000\r\n\
a=fmtp:105 apt=104\r\n\
a=rtpmap:106 H264/90000\r\n\
a=rtcp-fb:106 nack\r\n\
a=rtcp-fb:106 nack pli\r\n\
a=rtcp-fb:106 transport-cc\r\n\
a=fmtp:106 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f\r\n\
a=rtpmap:107 rtx/90000\r\n\
a=fmtp:107 apt=106\r\n\
a=rtpmap:108 H264/90000\r\n\
a=rtcp-fb:108 nack\r\n\
a=rtcp-fb:108 nack pli\r\n\
a=rtcp-fb:108 transport-cc\r\n\
a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=64001f\r\n\
a=rtpmap:109 rtx/90000\r\n\
a=fmtp:109 apt=108\r\n",
        )
    }

    /// Offer só com Constrained Baseline.
    fn baseline_only_offer() -> String {
        offer_with_video(
            "98 99",
            "\
a=rtpmap:98 H264/90000\r\n\
a=rtcp-fb:98 nack\r\n\
a=rtcp-fb:98 nack pli\r\n\
a=rtcp-fb:98 transport-cc\r\n\
a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f\r\n\
a=rtpmap:99 rtx/90000\r\n\
a=fmtp:99 apt=98\r\n",
        )
    }

    #[test]
    fn iphone_offer_with_640c1f_and_42e01f_is_accepted() {
        let mut state = test_loop();
        let result = state.accept(&iphone_offer(), LOOPBACK, Instant::now());
        let (peer, answer, plid) = result.unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(plid, 0x640c1f, "answer:\n{answer}");
        assert_eq!(peer.pt.map(|pt| *pt), Some(96));
        assert_eq!(video_mline_accepted(&answer), Some(true));
    }

    #[test]
    fn chrome_offer_with_64001f_picks_high() {
        let mut state = test_loop();
        let (peer, answer, plid) = state
            .accept(&chrome_offer(), LOOPBACK, Instant::now())
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(plid, 0x64001f, "answer:\n{answer}");
        assert_eq!(peer.pt.map(|pt| *pt), Some(106));
        assert_eq!(video_mline_accepted(&answer), Some(true));
    }

    #[test]
    fn offer_with_only_42e01f_picks_constrained_baseline() {
        let mut state = test_loop();
        let (peer, answer, plid) = state
            .accept(&baseline_only_offer(), LOOPBACK, Instant::now())
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(plid, 0x42e01f, "answer:\n{answer}");
        assert_eq!(peer.pt.map(|pt| *pt), Some(98));
        assert_eq!(encode::H264EncodeProfile::for_negotiated(plid), encode::H264EncodeProfile::Baseline);
    }

    #[test]
    fn negotiation_does_not_wait_for_the_media_added_event() {
        // O str0m só emite `MediaAdded` depois do DTLS; `accept` precisa decidir antes.
        let mut state = test_loop();
        let (peer, _, plid) = state
            .accept(&iphone_offer(), LOOPBACK, Instant::now())
            .expect("iPhone aceito");
        assert_eq!(peer.mid.map(|mid| mid.to_string()), Some("0".to_string()));
        assert_eq!(peer.rtx_pt.map(|pt| *pt), Some(97));
        assert_eq!(state.pending_plid, plid);
        assert_eq!(
            encode::H264EncodeProfile::for_negotiated(plid),
            encode::H264EncodeProfile::High,
            "Constrained High abre o NVENC em High"
        );
    }

    #[test]
    fn offered_video_mid_comes_from_the_video_mline() {
        assert_eq!(offered_video_mid(&iphone_offer()).as_deref(), Some("0"));
        let sdp = "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:audio\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\n";
        assert_eq!(offered_video_mid(sdp).as_deref(), Some("1"));
        assert_eq!(offered_video_mid("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n"), None);
    }

    #[test]
    fn raw_offers_are_saved_with_the_next_free_number() {
        let dir = std::env::temp_dir().join(format!("encode-poc-offers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let first = save_offer(&dir, "v=0\r\nprimeira\r\n").unwrap();
        let second = save_offer(&dir, "v=0\r\nsegunda\r\n").unwrap();
        assert_eq!(first.file_name().unwrap(), "offer-1.sdp");
        assert_eq!(second.file_name().unwrap(), "offer-2.sdp");
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "v=0\r\nprimeira\r\n");
        assert_eq!(std::fs::read_to_string(&second).unwrap(), "v=0\r\nsegunda\r\n");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn offer_without_a_supported_h264_profile_is_refused_with_the_reason() {
        let sdp = offer_with_video(
            "104 108",
            "\
a=rtpmap:104 VP8/90000\r\n\
a=rtpmap:108 VP9/90000\r\n",
        );
        let mut state = test_loop();
        let err = state
            .accept(&sdp, LOOPBACK, Instant::now())
            .err()
            .expect("sem H.264 não pode ser aceita");
        assert!(err.contains("nenhum perfil H.264 compatível"), "{err}");
        assert!(err.contains("VP8"), "{err}");
    }

    #[test]
    fn rtp_ticks_follow_the_capture_clock_at_90khz() {
        assert_eq!(ticks_90khz(0), 0);
        assert_eq!(ticks_90khz(10_000_000), 90_000);
        assert_eq!(ticks_90khz(333_333), 2_999);
        assert_eq!(ticks_90khz(-5), 0);
    }

    #[test]
    fn rtp_clock_starts_at_zero_and_never_goes_back() {
        let mut clock = RtpClock::default();
        assert_eq!(clock.ticks(50_000_000), 0);
        assert_eq!(clock.ticks(50_333_333), 2_999);
        assert_eq!(clock.ticks(50_333_333), 3_000);
        assert_eq!(clock.ticks(50_000_000), 3_001);
        assert_eq!(clock.ticks(60_000_000), 90_000);
    }

    #[test]
    fn http_parser_waits_for_the_whole_body() {
        let head = b"POST /offer?x=1 HTTP/1.1\r\nHost: a\r\ncontent-length: 5\r\n\r\n";
        assert_eq!(parse_request(&head[..10]), Ok(None));
        assert_eq!(parse_request(head), Ok(None));
        let mut full = head.to_vec();
        full.extend_from_slice(b"v=0\r\n");
        assert_eq!(
            parse_request(&full),
            Ok(Some(Request {
                method: "POST".into(),
                path: "/offer".into(),
                body: b"v=0\r\n".to_vec(),
            }))
        );
    }

    #[test]
    fn http_parser_reads_get_and_refuses_bad_lengths() {
        let get = parse_request(b"GET / HTTP/1.1\r\n\r\n").unwrap().unwrap();
        assert_eq!((get.method.as_str(), get.path.as_str()), ("GET", "/"));
        assert!(get.body.is_empty());
        assert!(parse_request(b"POST /offer HTTP/1.1\r\nContent-Length: x\r\n\r\n").is_err());
        let huge = format!("POST /offer HTTP/1.1\r\nContent-Length: {}\r\n\r\n", HTTP_MAX_BYTES + 1);
        assert!(parse_request(huge.as_bytes()).is_err());
        assert!(parse_request(&vec![b'a'; HTTP_MAX_BYTES + 1]).is_err());
    }

    #[test]
    fn idr_reason_prefers_the_request_then_the_bitrate_change() {
        assert_eq!(classify_idr(false, Some(IdrReason::Pli), true), None);
        assert_eq!(classify_idr(true, Some(IdrReason::Fir), true), Some(IdrReason::Fir));
        assert_eq!(classify_idr(true, None, true), Some(IdrReason::BitrateChange));
        assert_eq!(classify_idr(true, None, false), Some(IdrReason::Spontaneous));
        assert_eq!(
            classify_idr(true, Some(IdrReason::Connection), false),
            Some(IdrReason::Connection)
        );
    }

    #[test]
    fn sps_profile_and_level_come_from_the_first_sps() {
        let annexb = [
            0, 0, 0, 1, 0x09, 0xf0, // AUD
            0, 0, 0, 1, 0x67, 100, 0x00, 42, 0xac, // SPS High 4.2
            0, 0, 1, 0x68, 0xee, // PPS
        ];
        assert_eq!(sps_profile_level(&annexb), Some((100, 0x00, 42)));
        assert_eq!(level_name(42), "4.2");
        assert_eq!(level_name(31), "3.1");
        assert_eq!(sps_profile_level(&[0, 0, 1, 0x65, 0x88]), None);
        assert_eq!(sps_profile_level(&[0, 0, 1, 0x67, 100]), None);
    }

    #[test]
    fn constrained_high_sps_is_marked_only_when_the_constraint_byte_is_free() {
        let mut high = [0, 0, 0, 1, 0x67, 100, 0x00, 31, 0xac];
        assert_eq!(mark_constrained_high_sps(&mut high), Some(true));
        assert_eq!(sps_profile_level(&high), Some((100, 0x0c, 31)));
        assert_eq!(mark_constrained_high_sps(&mut high), Some(false));

        let mut busy = [0, 0, 1, 0x67, 100, 0x10, 31];
        assert_eq!(mark_constrained_high_sps(&mut busy), None);
        assert_eq!(busy[5], 0x10);

        let mut baseline = [0, 0, 1, 0x67, 66, 0x00, 31];
        assert_eq!(mark_constrained_high_sps(&mut baseline), None);
        assert_eq!(sps_profile_level(&baseline), Some((66, 0x00, 31)));
    }

    #[test]
    fn offer_video_codecs_keep_payload_type_profile_and_packetization() {
        let sdp = "\
v=0\r\n\
m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n\
a=rtpmap:111 opus/48000/2\r\n\
m=video 9 UDP/TLS/RTP/SAVPF 96 97 102 103\r\n\
a=rtpmap:96 H264/90000\r\n\
a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f\r\n\
a=rtpmap:97 rtx/90000\r\n\
a=fmtp:97 apt=96\r\n\
a=rtpmap:102 H264/90000\r\n\
a=fmtp:102 profile-level-id=42e01f;packetization-mode=1\r\n\
a=rtpmap:103 VP8/90000\r\n\
m=video 0 UDP/TLS/RTP/SAVPF 120\r\n\
a=rtpmap:120 H264/90000\r\n\
a=fmtp:120 profile-level-id=64001f;packetization-mode=1\r\n";
        let codecs = offered_video_codecs(sdp);
        assert_eq!(
            codecs,
            vec![
                OfferedVideoCodec {
                    pt: 96,
                    name: "H264".into(),
                    profile_level_id: Some(0x640c1f),
                    packetization_mode: Some(1),
                },
                OfferedVideoCodec {
                    pt: 102,
                    name: "H264".into(),
                    profile_level_id: Some(0x42e01f),
                    packetization_mode: Some(1),
                },
                OfferedVideoCodec {
                    pt: 103,
                    name: "VP8".into(),
                    profile_level_id: None,
                    packetization_mode: None,
                },
            ]
        );
        assert_eq!(choose_offered_h264(&codecs), Some(0x640c1f));
        let mut with_high = codecs.clone();
        with_high.insert(
            0,
            OfferedVideoCodec {
                pt: 40,
                name: "H264".into(),
                profile_level_id: Some(0x64001f),
                packetization_mode: Some(1),
            },
        );
        assert_eq!(choose_offered_h264(&with_high), Some(0x64001f));
        let baseline_only = [OfferedVideoCodec {
            pt: 102,
            name: "H264".into(),
            profile_level_id: Some(0x42e01f),
            packetization_mode: Some(1),
        }];
        assert_eq!(choose_offered_h264(&baseline_only), Some(0x42e01f));
        let mode_zero = [OfferedVideoCodec {
            pt: 96,
            name: "H264".into(),
            profile_level_id: Some(0x64001f),
            packetization_mode: Some(0),
        }];
        assert_eq!(choose_offered_h264(&mode_zero), None);
        assert!(incompatible_reason(&codecs).contains("640c1f"));
        assert_eq!(video_mline_accepted(sdp), Some(true));
        assert_eq!(
            video_mline_accepted("m=video 0 UDP/TLS/RTP/SAVPF 96\r\n"),
            Some(false)
        );
        assert_eq!(video_mline_accepted("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"), None);
        assert_eq!(h264_profile_name(0x42e01f), "constrained baseline");
    }

    #[test]
    fn nack_entries_expand_pid_and_bitmask() {
        assert_eq!(nack_seqs(10, 0), vec![10]);
        assert_eq!(nack_seqs(10, 0b101), vec![10, 11, 13]);
        assert_eq!(nack_seqs(65_535, 1), vec![65_535, 0]);
        assert_eq!(nack_seqs(0, 0x8000).last(), Some(&16));
    }

    #[test]
    fn rtx_counts_as_resend_only_when_nacked() {
        let mut tracker = NackTracker::default();
        tracker.on_nack(nack_seqs(100, 0b1));
        tracker.on_rtx(100);
        tracker.on_rtx(100);
        tracker.on_rtx(101);
        tracker.on_rtx(7);
        assert_eq!(
            (tracker.nacks, tracker.requested, tracker.retransmitted, tracker.padding),
            (1, 2, 2, 2)
        );
        let packet = [0x80, 0x73, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0x01, 0x02, 0xff];
        assert_eq!(rtx_original_seq(&packet, 12), Some(0x0102));
        assert_eq!(rtx_original_seq(&packet[..13], 12), None);
    }
}
