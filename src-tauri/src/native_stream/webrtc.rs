//! Etapa `webrtc`: o H.264 do encoder vai pelo str0m para até 4 navegadores.
//!
//! Além da captura, três frentes: esta thread (encode por quadro novo), a thread do
//! str0m (UDP, eventos, estimativa de banda) e as threads de HTTP (página e
//! offer/answer). Um encode de vídeo e um de áudio para todos: cada espectador tem o seu
//! `Rtc` (ICE, DTLS, SRTP e sequência RTP próprios), e o mesmo quadro H.264 e o mesmo
//! pacote Opus vão para cada um. Uma offer nova acrescenta um espectador; quem sai não
//! mexe nos outros. O bitrate segue o espectador mais fraco e os pedidos de IDR são
//! juntados (`viewers.rs`).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::io::{ErrorKind, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use str0m::bwe::{Bitrate, BweKind};
use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::config::CryptoProvider;
use str0m::format::{Codec, FormatParams};
use str0m::media::{Direction, Frequency, KeyframeRequestKind, MediaKind, MediaTime, Mid, Pt};
use str0m::net::{Protocol, Receive};
use str0m::rtp::rtcp::Rtcp;
use str0m::rtp::RawPacket;
use str0m::{Candidate, CandidateKind, Event, IceConnectionState, Input, Output, Rtc, RtcConfig};

use crate::native_stream::audio::{self, AudioCounters, AudioUnit};
use crate::native_stream::clock::{self, MediaClock};
use crate::native_stream::convert::Gpu;
use crate::native_stream::encode::{FrameAction, LiveEncode};
use crate::native_stream::fps_controller::{self, FpsController, FpsMetrics, FpsMode};
use crate::native_stream::rate;
use crate::native_stream::srflx_keeper::{Reply as SrflxReply, SrflxKeeper};
use crate::native_stream::schedule::{RunConfig, Stage, VideoEncoderKind};
use crate::native_stream::signal::{self, FromRtc, ToRtc};
use crate::native_stream::usage::{CpuMeter, LoopPulse};
use crate::native_stream::viewers::{
    self, IdrGate, IdrReason, RateGovernor, ViewerEstimate, ViewerId, MAX_VIEWERS,
};
use crate::native_stream::host_slots::{HostSlots, EMERGENCY_LIMIT};
use crate::native_stream::still_sharpen::StillSharpen;
use crate::native_stream::{latest, mbps, mbps_i, print_wait_summary, Session, FIRST_FRAME_WAIT, STOP};

/// Payload type local do Opus (o mesmo que o Chrome e o WebKit usam). Quando a offer vem
/// com outro, o str0m responde com o da offer.
const OPUS_PT: u8 = 111;
/// Teto médio de recepção anunciado no `fmtp` do Opus (docs/audio.md). É preferência, não
/// garantia de bitrate: o bitrate real do POC é o do encoder (192 kbps por padrão, `--audio-kbps`).
const OPUS_MAX_AVERAGE_BITRATE: u32 = 192_000;
/// H.264 nível 4.2 com packetization-mode=1: Constrained Baseline e Baseline.
/// O encode é um só (NVENC Baseline, sem B-frames); cada espectador recebe o pt e o
/// `profile-level-id` que negociou (42e02a ou 42002a; offers antigas em 3.1 ainda entram).
const H264_PROFILES: [(u8, u8, u32); 2] = [(118, 119, 0x42e02a), (120, 121, 0x42002a)];
/// Offers que ainda anunciam nível 3.1 mapeiam para o perfil canônico 4.2.
const H264_OFFER_PLID_ALIASES: &[(u32, u32)] = &[(0x42e01f, 0x42e02a), (0x42001f, 0x42002a)];
/// Pacotes guardados para reenvio por NACK: uns 2 s a 10 Mbps.
const SEND_BUFFER_VIDEO: usize = 2000;
/// Teto da espera no socket, para atender também os quadros codificados e as offers.
const SOCKET_WAIT_MAX: Duration = Duration::from_millis(2);
/// O str0m pede o pacote seguinte 1 µs depois. Abaixo de 1 ms o `recv` do Windows
/// arredonda para cima e o laço volta a soltar um pacote por milissegundo.
const DRAIN_SPIN_BELOW: Duration = Duration::from_millis(1);
const DRAIN_SPIN_LIMIT: u32 = 96;
/// Datagramas UDP lidos de uma vez, para a chegada deles não segurar o envio do vídeo.
const UDP_RECV_BURST: usize = 256;
const RATE_SAMPLE_GAP: Duration = Duration::from_millis(50);
const RATE_MIN_SPAN: Duration = Duration::from_millis(200);
/// Sem quadro novo nesse tempo, o IDR pedido sai recodificando o último quadro.
const STATIC_KEYFRAME_WAIT: Duration = Duration::from_millis(50);
/// Com a tela parada o último quadro vai de novo neste ritmo. Sem quadro nenhum, quem recebe por
/// relay não distingue a tela parada de um pai que caiu, e pedia quadro-chave a cada 2 s.
const STILL_REFRESH: Duration = Duration::from_millis(250);
const OFFER_TIMEOUT: Duration = Duration::from_secs(5);
/// Offer do host sem answer nesse tempo foi perdida no caminho (ex.: chegou ao
/// nó relay antes do `relay-plan`); o host desiste dela e reoferece.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(6);
/// Reenvia offer ao nó relay pai quando a negociação passa de 5 s (até 3 vezes).
const RELAY_NEGOTIATION_RETRY: Duration = Duration::from_secs(5);
const RELAY_NEGOTIATION_RETRY_MAX: u32 = 3;
/// Mantém o espectador direto no host até o relay entregar vídeo ou estourar este limite.
const RELAY_MIGRATION_TIMEOUT: Duration = Duration::from_secs(45);
/// Espectador aceito que não conecta nesse tempo sai e libera a vaga.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(5);
const HTTP_MAX_BYTES: usize = 256 * 1024;
/// Quantos números de sequência pedidos por NACK ficam lembrados.
const NACK_MEMORY: usize = 4096;
/// `PACING_FACTOR` de `pacer/control.rs` no str0m 0.26.0.
const STR0M_PACING_FACTOR: f64 = 1.1;

/// `timeBeginPeriod(1)` enquanto a thread do str0m existe. Sem isso o Windows
/// acorda o `recv` na granularidade de ~15 ms e o pacer não esvazia.
#[cfg(windows)]
pub(crate) struct TimerPeriod;

#[cfg(windows)]
impl TimerPeriod {
    pub(crate) fn begin() -> Self {
        let status = unsafe { windows::Win32::Media::timeBeginPeriod(1) };
        if status != 0 {
            eprintln!("[encode-poc] timeBeginPeriod(1) recusou ({status})");
        }
        Self
    }
}

#[cfg(windows)]
impl Drop for TimerPeriod {
    fn drop(&mut self) {
        unsafe {
            windows::Win32::Media::timeEndPeriod(1);
        }
    }
}

/// No Linux o `recv` do str0m já acorda no prazo do `poll`; não há granularidade a trocar.
#[cfg(not(windows))]
pub(crate) struct TimerPeriod;

#[cfg(not(windows))]
impl TimerPeriod {
    pub(crate) fn begin() -> Self {
        Self
    }
}

/// Avisos para a thread de encode.
pub enum Wake {
    /// A captura publicou um quadro.
    Frame,
    /// Espectadores conectados agora. Zero para o encode.
    Viewers(usize),
    Keyframe(IdrReason),
    /// O próximo quadro do encoder sintético volta ao access unit 0 (IDR + SPS/PPS).
    ForceIdr,
    Bitrate(RateRequest),
}

pub struct RateRequest {
    pub bps: i64,
    pub reason: &'static str,
    pub estimate_bps: Option<i64>,
    /// Espectador de menor estimativa, que deu o limite.
    pub limiting: Option<ViewerId>,
}

/// Converte o instante da captura (100 ns do QPC) no relógio RTP de 90 kHz, contando
/// do primeiro quadro e sem nunca andar para trás.
#[derive(Debug, Default)]
pub struct RtpClock {
    base_100ns: Option<i64>,
    last: Option<u64>,
}

impl RtpClock {
    /// Conta a partir de uma origem externa (a do `MediaClock`, comum ao áudio), em vez do
    /// primeiro quadro.
    pub fn from_origin(origin_100ns: i64) -> Self {
        Self {
            base_100ns: Some(origin_100ns),
            last: None,
        }
    }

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
    clock::ticks_at(clock::VIDEO_RATE, delta_100ns)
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
        0x42002a | 0x42001f => "baseline",
        0x42e02a | 0x42e01f => "constrained baseline",
        0x64001f => "high",
        0x640c1f => "constrained high",
        _ => "desconhecido",
    }
}

fn offered_h264_plid_matches(profile_level_id: u32, canonical: u32) -> bool {
    profile_level_id == canonical
        || H264_OFFER_PLID_ALIASES
            .iter()
            .any(|(legacy, mapped)| *mapped == canonical && *legacy == profile_level_id)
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

/// `a=mid:` da primeira m-line do tipo `kind` ("video" ou "audio") da offer.
fn offered_mid(sdp: &str, kind: &str) -> Option<String> {
    let prefix = format!("{kind} ");
    let mut inside = false;
    for line in sdp_lines(sdp) {
        if let Some(rest) = line.strip_prefix("m=") {
            if inside {
                return None;
            }
            inside = rest.starts_with(&prefix);
            continue;
        }
        if inside {
            if let Some(mid) = line.strip_prefix("a=mid:") {
                return Some(mid.trim().to_string());
            }
        }
    }
    None
}

/// `a=mid:` da primeira m-line de vídeo da offer.
pub fn offered_video_mid(sdp: &str) -> Option<String> {
    offered_mid(sdp, "video")
}

/// `a=mid:` da primeira m-line de áudio da offer.
pub fn offered_audio_mid(sdp: &str) -> Option<String> {
    offered_mid(sdp, "audio")
}

/// Codec de áudio anunciado numa offer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OfferedAudioCodec {
    pub pt: u8,
    pub name: String,
    pub clock_rate: u32,
    pub channels: u8,
    pub fmtp: Option<String>,
}

impl OfferedAudioCodec {
    pub fn is_opus_stereo_48k(&self) -> bool {
        self.name.eq_ignore_ascii_case("opus") && self.clock_rate == 48_000 && self.channels == 2
    }
}

impl fmt::Display for OfferedAudioCodec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "pt={} {}/{}/{} fmtp={}",
            self.pt,
            self.name,
            self.clock_rate,
            self.channels,
            self.fmtp.as_deref().unwrap_or("-"),
        )
    }
}

/// Codecs de áudio da primeira m-line `audio`, na ordem da offer.
pub fn offered_audio_codecs(sdp: &str) -> Vec<OfferedAudioCodec> {
    let mut lines = Vec::new();
    let mut inside = false;
    for line in sdp_lines(sdp) {
        if let Some(rest) = line.strip_prefix("m=") {
            if inside {
                break;
            }
            inside = rest.starts_with("audio ");
            continue;
        }
        if inside {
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
        let mut parts = desc.split('/');
        let name = parts.next().unwrap_or("").to_string();
        let clock_rate = parts.next().and_then(|rate| rate.parse().ok()).unwrap_or(0);
        let channels = parts.next().and_then(|n| n.parse().ok()).unwrap_or(1);
        codecs.push(OfferedAudioCodec {
            pt,
            name,
            clock_rate,
            channels,
            fmtp: None,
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
        if let Some(codec) = codecs.iter_mut().find(|codec| codec.pt == pt) {
            codec.fmtp = Some(params.trim().to_string());
        }
    }
    codecs
}

/// Parâmetros que a answer do Opus precisa trazer (docs/audio.md, "Como o som chega ao
/// espectador"). O str0m 0.26 escreve `stereo`, `usedtx` e `useinbandfec`, mas não tem
/// `maxaveragebitrate`; por isso a linha `a=fmtp` do Opus passa por aqui.
fn opus_fmtp_required() -> [(&'static str, String); 4] {
    [
        ("stereo", "1".to_string()),
        ("maxaveragebitrate", OPUS_MAX_AVERAGE_BITRATE.to_string()),
        ("usedtx", "0".to_string()),
        ("useinbandfec", "1".to_string()),
    ]
}

/// Troca ou acrescenta os parâmetros obrigatórios, preservando os demais na ordem.
fn merge_opus_fmtp(existing: &str) -> String {
    let required = opus_fmtp_required();
    let mut parts: Vec<(String, Option<String>)> = existing
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(|part| match part.split_once('=') {
            Some((key, value)) => (key.trim().to_string(), Some(value.trim().to_string())),
            None => (part.to_string(), None),
        })
        .collect();
    for (key, value) in &required {
        match parts
            .iter_mut()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
        {
            Some(entry) => *entry = ((*key).to_string(), Some(value.clone())),
            None => parts.push(((*key).to_string(), Some(value.clone()))),
        }
    }
    parts
        .into_iter()
        .map(|(key, value)| match value {
            Some(value) => format!("{key}={value}"),
            None => key,
        })
        .collect::<Vec<_>>()
        .join(";")
}

/// Garante `stereo=1;maxaveragebitrate=192000;usedtx=0;useinbandfec=1` no `a=fmtp` do
/// `opus/48000/2` da m-line de áudio da answer. Sem Opus na answer, devolve o texto igual.
pub fn opus_answer_fmtp(sdp: &str) -> String {
    let lines: Vec<&str> = sdp
        .lines()
        .map(|line| line.trim_end_matches('\r'))
        .collect();
    let mut inside = false;
    let mut opus_pt: Option<String> = None;
    for line in &lines {
        if let Some(rest) = line.strip_prefix("m=") {
            inside = rest.starts_with("audio ");
            continue;
        }
        if !inside || opus_pt.is_some() {
            continue;
        }
        if let Some((pt, desc)) = line
            .strip_prefix("a=rtpmap:")
            .and_then(|r| r.split_once(' '))
        {
            if desc.to_ascii_lowercase().starts_with("opus/48000/2") {
                opus_pt = Some(pt.to_string());
            }
        }
    }
    let Some(pt) = opus_pt else {
        return sdp.to_string();
    };
    let rtpmap = format!("a=rtpmap:{pt} ");
    let fmtp = format!("a=fmtp:{pt} ");
    let mut out: Vec<String> = Vec::with_capacity(lines.len() + 1);
    let mut inside = false;
    let has_fmtp = {
        let mut audio = false;
        lines.iter().any(|line| {
            if let Some(rest) = line.strip_prefix("m=") {
                audio = rest.starts_with("audio ");
                return false;
            }
            audio && line.starts_with(&fmtp)
        })
    };
    for line in &lines {
        if let Some(rest) = line.strip_prefix("m=") {
            inside = rest.starts_with("audio ");
            out.push((*line).to_string());
            continue;
        }
        if inside && line.starts_with(&fmtp) {
            out.push(format!("{fmtp}{}", merge_opus_fmtp(&line[fmtp.len()..])));
            continue;
        }
        out.push((*line).to_string());
        if inside && !has_fmtp && line.starts_with(&rtpmap) {
            out.push(format!("{fmtp}{}", merge_opus_fmtp("")));
        }
    }
    let mut text = out.join("\r\n");
    text.push_str("\r\n");
    text
}

/// Linha `a=fmtp` do `pt` na m-line de áudio. Serve para o log e para os testes.
pub fn audio_fmtp(sdp: &str, pt: u8) -> Option<String> {
    let prefix = format!("a=fmtp:{pt} ");
    let mut inside = false;
    for line in sdp_lines(sdp) {
        if let Some(rest) = line.strip_prefix("m=") {
            inside = rest.starts_with("audio ");
            continue;
        }
        if inside {
            if let Some(params) = line.strip_prefix(&prefix) {
                return Some(params.trim().to_string());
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

/// `Some(true)` se a primeira m-line do tipo `kind` da answer tem porta diferente de zero.
/// `Some(false)` se foi rejeitada. `None` se a answer não tem esse tipo.
fn mline_accepted(sdp: &str, kind: &str) -> Option<bool> {
    let prefix = format!("m={kind} ");
    for line in sdp_lines(sdp) {
        let Some(rest) = line.strip_prefix(&prefix) else {
            continue;
        };
        let port = rest.split_whitespace().next().unwrap_or("");
        return Some(!port.is_empty() && port != "0");
    }
    None
}

/// `Some(true)` se a m-line de vídeo da answer tem porta diferente de zero.
/// `Some(false)` se foi rejeitada. `None` se a answer não tem vídeo.
pub fn video_mline_accepted(sdp: &str) -> Option<bool> {
    mline_accepted(sdp, "video")
}

/// O mesmo para a m-line de áudio.
pub fn audio_mline_accepted(sdp: &str) -> Option<bool> {
    mline_accepted(sdp, "audio")
}

fn video_mline_name(accepted: Option<bool>) -> &'static str {
    match accepted {
        Some(true) => "aceita",
        Some(false) => "rejeitada",
        None => "ausente",
    }
}

/// Por que a offer foi recusada, para a página.
fn refusal_reason(codecs: &[OfferedVideoCodec]) -> String {
    incompatible_reason(codecs)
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
        "nenhum perfil H.264 compatível na offer ({offered}). Aceitos, com packetization-mode=1: 42e02a (Constrained Baseline), 42002a (Baseline); offers em 3.1 (42e01f/42001f) também"
    )
}

/// Perfil que escolheríamos na offer: Constrained Baseline, depois Baseline.
/// Só entra quem anuncia o `profile-level-id` exato e `packetization-mode=1`.
pub fn choose_offered_h264(codecs: &[OfferedVideoCodec]) -> Option<u32> {
    H264_PROFILES.into_iter().find_map(|(_, _, id)| {
        codecs
            .iter()
            .any(|codec| {
                codec.name.eq_ignore_ascii_case("h264")
                    && codec
                        .profile_level_id
                        .is_some_and(|plid| offered_h264_plid_matches(plid, id))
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
    /// Cabeçalho `X-Viewer-Id`: identifica o espectador (a aba) entre offers.
    pub viewer_id: Option<String>,
}

/// ID do espectador: até 64 caracteres entre letras, números, `-` e `_`.
pub fn valid_viewer_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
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
    let mut viewer_id = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("x-viewer-id") {
                let value = value.trim();
                if !valid_viewer_id(value) {
                    return Err("X-Viewer-Id inválido".into());
                }
                viewer_id = Some(value.to_string());
            }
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
        viewer_id,
    }))
}

struct OfferRequest {
    sdp: String,
    /// Mesmo ID, mesmo espectador: a offer nova substitui a conexão antiga.
    viewer_id: Option<String>,
    reply: Sender<Result<String, String>>,
}

/// Contadores da thread de encode, lidos pela thread do str0m no log por segundo.
#[derive(Default)]
struct Counters {
    frames: AtomicU64,
    bytes: AtomicU64,
    static_reencodes: AtomicU64,
    target_bps: AtomicI64,
    bitrate_changes: AtomicU64,
    bitrate_drops: AtomicU64,
    /// Bytes de NAL tipo 12 tirados antes do envio.
    filler_removed: AtomicU64,
    /// Soma de microssegundos de encode no último segundo (para o controlador de FPS).
    encode_us_sum: AtomicU64,
    encode_frame_samples: AtomicU64,
    /// Conexões de vídeo que o host mantém abertas agora.
    uploads: AtomicU64,
}

/// Um quadro H.264 codificado, o mesmo para todos os espectadores.
struct Unit {
    data: Vec<u8>,
    rtp_ticks: u64,
    wallclock: Instant,
    /// IDR. O espectador novo só começa a receber vídeo num destes.
    key: bool,
    /// Saiu numa troca de bitrate (o NVENC solta IDR sozinho nela).
    bitrate_changed: bool,
}

/// Entre encode e str0m: no máximo 6 quadros (100 ms a 60 FPS).
const VIDEO_UNIT_QUEUE_DEPTH: usize = 6;

/// Cada quadro P depende do anterior e o RTP numera só o que sai daqui: descartar um do
/// meio não aparece como perda, e o navegador decodifica por cima da referência errada
/// (pedaços do quadro antigo na tela). Por isso a fila sai em ordem e, ao encher, nada
/// mais entra até o próximo IDR.
#[derive(Default)]
struct VideoUnitQueue {
    inner: Mutex<VideoUnits>,
    dropped: AtomicU64,
}

#[derive(Default)]
struct VideoUnits {
    queue: VecDeque<Unit>,
    /// Um quadro foi descartado: os próximos não têm referência até um IDR.
    broken: bool,
}

impl VideoUnitQueue {
    fn push(&self, unit: Unit) {
        let mut units = self.inner.lock().expect("video_units");
        if unit.key {
            // O IDR não depende de nada: numa fila cheia, o que está atrás dele é só atraso.
            if units.queue.len() >= VIDEO_UNIT_QUEUE_DEPTH {
                self.dropped.fetch_add(units.queue.len() as u64, Ordering::Relaxed);
                units.queue.clear();
            }
            units.broken = false;
        } else if units.broken || units.queue.len() >= VIDEO_UNIT_QUEUE_DEPTH {
            units.broken = true;
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return;
        }
        units.queue.push_back(unit);
    }

    /// Falta um IDR e a fila já saiu: hora de pedir. Antes disso ele entraria na mesma fila presa.
    fn needs_key(&self) -> bool {
        let units = self.inner.lock().expect("video_units");
        units.broken && units.queue.is_empty()
    }

    /// Tudo o que esperava, em ordem.
    fn take_all(&self) -> VecDeque<Unit> {
        std::mem::take(&mut self.inner.lock().expect("video_units").queue)
    }

    /// Sem espectadores. Quem entrar depois espera um IDR de qualquer jeito.
    fn drain_all(&self) {
        *self.inner.lock().expect("video_units") = VideoUnits::default();
    }
}

/// Chave das conexões da prévia de quem transmite. Não são peers da sala.
pub const LOCAL_PREVIEW_PREFIX: &str = "local-preview-";

fn is_local_preview(key: Option<&str>) -> bool {
    key.is_some_and(|key| key.starts_with(LOCAL_PREVIEW_PREFIX))
}

/// Quantos espectadores de verdade ocupam vaga: a prévia local fica de fora.
fn room_viewers(viewers: &[Viewer]) -> usize {
    viewers.iter().filter(|viewer| !viewer.local_preview).count()
}

/// Datagrama que o socket não aceitou de primeira; reenvia antes do próximo `poll_output`.
struct PendingDatagram {
    viewer: ViewerId,
    dest: SocketAddr,
    bytes: Vec<u8>,
}

enum UdpSend {
    Sent,
    WouldBlock,
    Dead,
}

enum TransmitError {
    Blocked,
    Dead,
}

/// Contadores de um espectador. Os de NACK e RTX ficam no `NackTracker` dele.
#[derive(Default, Clone, Copy)]
struct ViewerStats {
    /// Bytes RTP que o str0m enviou a ele (vídeo, RTX e áudio, com cabeçalho).
    sent_bytes: u64,
    audio_packets: u64,
    audio_bytes: u64,
    pli: u64,
    fir: u64,
    nacks: u64,
    requested: u64,
    retransmitted: u64,
    padding: u64,
    idr_requests: u64,
    /// Keyframes que atenderam um pedido dele.
    idr_served: u64,
    /// Bytes de mídia aceitos pelo `writer.write` (vídeo e áudio, sem RTP).
    written_bytes: u64,
    /// Bytes que saíram em `send_to` para ele.
    socket_bytes: u64,
    /// Datagramas que saíram pelo socket.
    packets: u64,
}

struct BytePoint {
    at: Instant,
    socket: u64,
    written: u64,
}

/// Estatística por segundo de um valor que pode faltar (estimativa, perda).
#[derive(Default, Clone, Copy)]
struct Track {
    min: Option<f64>,
    max: Option<f64>,
    sum: f64,
    count: u64,
}

impl Track {
    fn add(&mut self, value: f64) {
        self.min = Some(self.min.map_or(value, |min| min.min(value)));
        self.max = Some(self.max.map_or(value, |max| max.max(value)));
        self.sum += value;
        self.count += 1;
    }

    fn mean(&self) -> Option<f64> {
        (self.count > 0).then(|| self.sum / self.count as f64)
    }
}

/// Um navegador assistindo: o seu `Rtc` (ICE, DTLS, SRTP e sequência RTP próprios) e os
/// números dele.
struct Viewer {
    id: ViewerId,
    /// ID que a página mandou em `X-Viewer-Id`.
    key: Option<String>,
    /// Prévia de quem transmite. Recebe os mesmos quadros, mas não conta como espectador
    /// nem decide o bitrate enquanto houver alguém assistindo.
    local_preview: bool,
    transmission_id: Option<String>,
    link_id: Option<String>,
    rtc: Rtc,
    mid: Option<Mid>,
    pt: Option<Pt>,
    rtx_pt: Option<Pt>,
    /// `profile-level-id` que ele negociou (42e02a ou 42002a). Os bytes são os mesmos.
    plid: u32,
    /// `a=mid` e payload type do Opus. `None` sem `--audio` ou sem Opus na offer.
    audio_mid: Option<Mid>,
    audio_pt: Option<Pt>,
    created_at: Instant,
    connected_at: Option<Instant>,
    /// Conectado e ainda sem keyframe: o vídeo espera o próximo IDR.
    awaiting_key: bool,
    /// Se o primeiro IDR se perder no str0m, um novo é pedido neste instante (~500 ms).
    connect_idr_retry: Option<Instant>,
    /// Descarte da fila: nenhum vídeo sai até um IDR com SPS e PPS.
    waiting_idr: bool,
    qa_stuck_done: bool,
    /// Fila presa: os quadros novos esperam desde aqui, até o que já está na fila sair.
    draining_since: Option<Instant>,
    /// Quadros de vídeo não enviados nessa espera.
    held_frames: u64,
    /// Entrou com a sala já ocupada. Nos primeiros 3 s fica fora do mínimo e da largada.
    late_join: bool,
    /// A regra de largada já rodou para ele, ou não se aplica.
    largada_done: bool,
    /// Offer que este programa criou, até a answer do site chegar.
    pending_offer: Option<SdpPendingOffer>,
    /// Candidatos do site que chegaram antes da answer.
    early_ice: Vec<String>,
    /// Endereço remoto e o tipo anunciado (host, srflx, relay).
    remote_ice: Vec<(SocketAddr, &'static str)>,
    /// Tipo do candidato local e remoto do par selecionado. Sem endereço.
    ice_local: Option<&'static str>,
    ice_remote: Option<&'static str>,
    /// Protocolo do par selecionado (`udp` ou `tcp`). `None` até o par existir.
    ice_protocol: Option<String>,
    /// O par escolhido já foi escrito no log.
    ice_logged: bool,
    /// Keyframes pedidos porque o espectador conectou e não recebeu imagem.
    picture_repairs: u8,
    /// ICE `disconnected` ainda pode voltar. Só fecha depois da espera.
    disconnect_since: Option<Instant>,
    /// Motivo da saída, quando ele deve ser fechado.
    gone: Option<String>,
    timeout: Instant,
    estimate_bps: Option<i64>,
    loss: Option<f32>,
    rtt: Option<Duration>,
    nack: NackTracker,
    stats: ViewerStats,
    /// Amostras da janela de 2 s (socket e bytes entregues).
    samples: VecDeque<BytePoint>,
    /// Maior fila estimada desde que conectou, para o teste sem rede.
    peak_queue_ms: u64,
    /// Contadores na linha anterior do log.
    logged: ViewerStats,
    estimates: Track,
    losses: Track,
}

impl Viewer {
    fn name(&self) -> String {
        format!("v{}", self.id)
    }

    fn counters(&self) -> ViewerStats {
        ViewerStats {
            nacks: self.nack.nacks,
            requested: self.nack.requested,
            retransmitted: self.nack.retransmitted,
            padding: self.nack.padding,
            ..self.stats
        }
    }

    fn note(&mut self, now: Instant) {
        let due = self.samples.back().is_none_or(|point| {
            now.saturating_duration_since(point.at) >= RATE_SAMPLE_GAP
        });
        if due {
            self.samples.push_back(BytePoint {
                at: now,
                socket: self.stats.socket_bytes,
                written: self.stats.written_bytes,
            });
        }
        let cutoff = now.checked_sub(rate::SEND_WINDOW).unwrap_or(now);
        while self.samples.len() >= 2 && self.samples[1].at <= cutoff {
            self.samples.pop_front();
        }
        if let Some(ms) = self.queue_ms(now) {
            self.peak_queue_ms = self.peak_queue_ms.max(ms);
        }
    }

    fn rate_since(&self, now: Instant, then: u64, current: u64) -> Option<i64> {
        let first = self.samples.front()?;
        let dt = now.saturating_duration_since(first.at);
        if dt < RATE_MIN_SPAN {
            return None;
        }
        let bytes = current.saturating_sub(then);
        let millis = dt.as_millis().max(1) as u128;
        Some((bytes as u128 * 8 * 1000 / millis) as i64)
    }

    fn sent_bps(&self, now: Instant) -> Option<i64> {
        let then = self.samples.front()?.socket;
        self.rate_since(now, then, self.stats.socket_bytes)
    }

    fn written_rate(&self, now: Instant) -> Option<i64> {
        let then = self.samples.front()?.written;
        self.rate_since(now, then, self.stats.written_bytes)
    }

    fn queue_ms(&self, now: Instant) -> Option<u64> {
        let sent = self.sent_bps(now)?;
        let backlog = self
            .stats
            .written_bytes
            .saturating_sub(self.stats.socket_bytes);
        rate::queue_delay_ms(backlog, sent)
    }

    fn stuck(&self, now: Instant) -> bool {
        match (self.queue_ms(now), self.written_rate(now), self.sent_bps(now)) {
            (Some(ms), Some(written), Some(sent)) => rate::queue_is_stuck(ms, written, sent),
            _ => false,
        }
    }

    fn note_held(&mut self) {
        self.held_frames = self.held_frames.saturating_add(1);
    }

    fn forget_backlog(&mut self, now: Instant) {
        self.stats.written_bytes = self.stats.socket_bytes;
        self.samples.clear();
        self.samples.push_back(BytePoint {
            at: now,
            socket: self.stats.socket_bytes,
            written: self.stats.written_bytes,
        });
    }
}

/// Ligação do áudio com a thread do str0m. Sem `--audio`, `enabled` é falso e nada mais
/// é usado.
#[derive(Clone, Default)]
struct AudioLink {
    enabled: bool,
    /// Banda que o áudio tira do vídeo: bitrate do Opus mais a folga dos cabeçalhos.
    reserve_bps: i64,
    counters: Arc<AudioCounters>,
    /// Ligado enquanto há espectador conectado com áudio negociado.
    active: Arc<AtomicBool>,
}

/// O que só a thread do str0m enxerga do áudio: pacotes que o str0m de fato enviou (soma
/// dos espectadores) e o atraso entre a captura e o `write`, uma vez por pacote Opus.
#[derive(Default, Clone, Copy)]
struct AudioRtcStats {
    packets: u64,
    rtp_bytes: u64,
    writes: u64,
    delay_sum_us: u64,
    /// Maior atraso do segundo corrente; zera a cada linha do log.
    delay_max_second_us: u64,
    delay_max_total_us: u64,
}

#[derive(Default, Clone, Copy)]
struct Snapshot {
    /// Bytes RTP de todos os espectadores (vídeo, RTX, padding e áudio).
    sent_bytes: u64,
    frames: u64,
    bytes: u64,
    idr: [u64; IdrReason::COUNT],
    idr_requests: u64,
    audio_frames: u64,
    audio_dropped: u64,
    audio_no_source: u64,
    audio_gap: u64,
    audio_resyncs: u64,
    audio_steps: u64,
    audio_spikes: u64,
    audio_packets: u64,
    audio_rtp_bytes: u64,
    audio_writes: u64,
    audio_delay_sum_us: u64,
    filler_removed: u64,
}

/// Um espectador que saiu, para o resumo.
struct ViewerSummary {
    id: ViewerId,
    plid: u32,
    audio: bool,
    connected: Duration,
    stats: ViewerStats,
    estimates: Track,
    losses: Track,
    why: String,
}

#[derive(Default)]
struct RtcSummary {
    /// Espectadores que chegaram a conectar.
    viewers: u64,
    max_simultaneous: usize,
    /// Tempo com pelo menos um espectador conectado.
    watched: Duration,
    idr: [u64; IdrReason::COUNT],
    idr_requests: u64,
    audio: AudioRtcStats,
    closed: Vec<ViewerSummary>,
    /// Bytes RTP enviados a todos os espectadores.
    sent_bytes: u64,
    /// CPU do processo desde a primeira conexão: % de um núcleo, % da máquina, núcleos.
    cpu: Option<(f64, f64, usize)>,
    /// Trocas de bitrate da adaptação (sem contar o recomeço da sala vazia).
    rate_changes: u64,
}

struct RtcLoop {
    /// Candidatos `*.local` já traduzidos em outra thread (ver `resolve_mdns_candidate`).
    mdns_tx: Sender<(ViewerId, String)>,
    mdns_rx: Receiver<(ViewerId, String)>,
    wake: Sender<Wake>,
    counters: Arc<Counters>,
    audio: AudioLink,
    audio_rtc: AudioRtcStats,
    crypto: Arc<CryptoProvider>,
    /// Um socket UDP para todos: cada datagrama vai para o `Rtc` que o aceita.
    socket: UdpSocket,
    local: SocketAddr,
    /// Cada IPv4 anunciado como candidato host, na mesma porta do socket.
    hosts: Vec<SocketAddr>,
    /// Endereço público descoberto por STUN neste mesmo socket. Só a etapa sala.
    srflx: Option<SocketAddr>,
    /// Renova o srflx enquanto a live espera espectador. `None` nos testes (sem internet).
    srflx_keeper: Option<SrflxKeeper>,
    /// Alocação TURN no mesmo socket. O candidato relay cobre quem bloqueia UDP.
    turn: Option<super::turn::Allocation>,
    /// Offer e candidatos locais, para o WebSocket da sala.
    trickle: Option<Sender<FromRtc>>,
    buf: Vec<u8>,
    next_id: ViewerId,
    /// Espectadores da sala conectados, sem a prévia local.
    connected: usize,
    /// Prévias locais conectadas.
    previews: usize,
    governor: RateGovernor,
    /// Menor taxa de socket já medida, e de quem. A largada de quem entra usa isto.
    loop_send: Option<(ViewerId, i64)>,
    gate: IdrGate,
    idr: [u64; IdrReason::COUNT],
    watched_since: Option<Instant>,
    /// Soma de `RtpTx` de todos os espectadores, inclusive dos que já saíram.
    sent_total: u64,
    /// Vezes que o laço acordou desde a linha anterior do log.
    wakes: u64,
    /// Começa na primeira conexão.
    cpu: Option<CpuMeter>,
    summary: RtcSummary,
    pending_udp: VecDeque<PendingDatagram>,
    fps: FpsController,
    session: Arc<Session>,
    allowed_direct: Option<HashSet<String>>,
    /// Fila dos envios diretos. `None` sem árvore de relay: vale o limite de `MAX_VIEWERS`.
    slots: Option<HostSlots>,
    /// Espectador que vai para trás do relay, mas ainda recebe direto (make-before-break).
    pending_relay_disconnects: HashMap<String, PendingRelayDisconnect>,
    /// Pai no plano atual de cada peer atrás de relay.
    relay_parents: HashMap<String, String>,
    /// Tentativas de reoffer para peers da perna relay em negociando.
    relay_negotiation_retries: HashMap<String, u32>,
}

#[derive(Debug, Clone)]
struct PendingRelayDisconnect {
    relay_parent: String,
    since: Instant,
}

impl RtcLoop {
    fn new(
        wake: Sender<Wake>,
        counters: Arc<Counters>,
        audio: AudioLink,
        socket: UdpSocket,
        srflx: Option<SocketAddr>,
        trickle: Option<Sender<FromRtc>>,
        fixed_bitrate_bps: Option<i64>,
        rise_interval: Duration,
        fps_mode: FpsMode,
        session: Arc<Session>,
    ) -> Result<Self, String> {
        let bound = socket
            .local_addr()
            .map_err(|err| format!("endereço do UDP: {err}"))?;
        socket
            .set_nonblocking(true)
            .map_err(|err| format!("modo do UDP: {err}"))?;
        let hosts = announced_hosts(bound);
        let local = hosts[0];
        let (mdns_tx, mdns_rx) = std::sync::mpsc::channel();
        Ok(Self {
            mdns_tx,
            mdns_rx,
            wake,
            counters,
            audio,
            audio_rtc: AudioRtcStats::default(),
            crypto: Arc::new(str0m::crypto::from_feature_flags()),
            socket,
            local,
            hosts,
            srflx,
            srflx_keeper: None,
            turn: None,
            trickle,
            buf: vec![0; 2000],
            next_id: 0,
            connected: 0,
            previews: 0,
            governor: {
                let mut governor = RateGovernor::new(Instant::now(), fixed_bitrate_bps);
                governor.set_rise_interval(rise_interval);
                governor
            },
            loop_send: None,
            gate: IdrGate::default(),
            idr: [0; IdrReason::COUNT],
            watched_since: None,
            sent_total: 0,
            wakes: 0,
            cpu: None,
            summary: RtcSummary::default(),
            pending_udp: VecDeque::new(),
            fps: FpsController::new(fps_mode),
            session,
            allowed_direct: None,
            slots: None,
            pending_relay_disconnects: HashMap::new(),
            relay_parents: HashMap::new(),
            relay_negotiation_retries: HashMap::new(),
        })
    }

    /// Quem precisa de vídeo codificado: espectadores e prévia local.
    fn receiving(&self) -> usize {
        self.connected + self.previews
    }

    /// A prévia só participa da política de bitrate quando ninguém está assistindo.
    fn drives_rate(&self, viewer: &Viewer) -> bool {
        !viewer.local_preview || self.connected == 0
    }

    fn restart_rate(&mut self, now: Instant) {
        self.loop_send = None;
        if self.governor.restart(now).is_some() {
            let _ = self.wake.send(Wake::Bitrate(RateRequest {
                bps: self.governor.applied_bps(),
                reason: "conexao",
                estimate_bps: None,
                limiting: None,
            }));
        }
    }

    /// Sessões que o host aceita. Com árvore quem segura o normal é a fila; aqui sobra o
    /// espaço da emergência mais os dois troncos trocando de conexão.
    fn session_cap(&self) -> usize {
        if self.slots.is_some() { EMERGENCY_LIMIT + 2 } else { MAX_VIEWERS }
    }

    fn peer_allowed_direct(&self, peer: &str) -> bool {
        if self.pending_relay_disconnects.contains_key(peer) {
            return true;
        }
        match self.allowed_direct.as_ref() {
            None => true,
            Some(allow) => allow.contains(peer),
        }
    }

    fn reoriginate_peer(
        &mut self,
        viewers: &mut Vec<Viewer>,
        peer: &str,
        now: Instant,
        why: &str,
    ) -> Result<(), String> {
        // Só a offer sem resposta é refeita: a sessão que já está na tela continua.
        let unanswered = viewers
            .iter()
            .rposition(|viewer| viewer.key.as_deref() == Some(peer) && viewer.connected_at.is_none());
        if let Some(index) = unanswered.or_else(|| viewer_index_for_peer(viewers, peer)) {
            let old = viewers.remove(index);
            self.close(old, now, why);
        }
        self.originate_session(viewers, peer, now, None, None, true)
    }

    /// Monta o `Rtc` de um espectador novo para a offer. `room` é quantos já estão na
    /// sala, contando os que ainda negociam.
    fn accept(
        &mut self,
        sdp: &str,
        key: Option<&str>,
        now: Instant,
        room: usize,
    ) -> Result<(Viewer, String), String> {
        let local_preview = is_local_preview(key);
        if !local_preview && room >= self.session_cap() {
            return Err(format!(
                "sala cheia: {} espectadores já estão assistindo (o máximo desta etapa)",
                self.session_cap()
            ));
        }
        let id = self.next_id + 1;
        let offered = offered_video_codecs(sdp);
        if offered.is_empty() {
            eprintln!("[encode-poc] v{id} offer sem codec de vídeo");
        }
        for codec in &offered {
            eprintln!("[encode-poc] v{id} offer video {codec}");
        }
        if let Some(plid) = choose_offered_h264(&offered) {
            eprintln!(
                "[encode-poc] v{id} offer, na ordem de preferência, aponta {plid:06x} ({})",
                h264_profile_name(plid)
            );
        }
        let offered_audio = offered_audio_codecs(sdp);
        for codec in &offered_audio {
            eprintln!("[encode-poc] v{id} offer audio {codec}");
        }
        if self.audio.enabled
            && !offered_audio
                .iter()
                .any(OfferedAudioCodec::is_opus_stereo_48k)
        {
            eprintln!(
                "[encode-poc] aviso: --audio sistema, mas a offer de v{id} não traz opus/48000/2; ele segue só com vídeo"
            );
        }
        let offer =
            SdpOffer::from_sdp_string(sdp).map_err(|err| format!("offer inválida: {err}"))?;
        let reserve = self.audio_reserve_configured();
        let rtc = self.build_rtc(now);
        let mut viewer = Viewer {
            id,
            key: key.map(str::to_string),
            local_preview,
            transmission_id: None,
            link_id: None,
            rtc,
            mid: None,
            pt: None,
            rtx_pt: None,
            plid: 0,
            audio_mid: None,
            audio_pt: None,
            created_at: now,
            connected_at: None,
            awaiting_key: true,
            connect_idr_retry: None,
            waiting_idr: false,
            qa_stuck_done: false,
            draining_since: None,
            held_frames: 0,
            late_join: false,
            largada_done: false,
            pending_offer: None,
            early_ice: Vec::new(),
            remote_ice: Vec::new(),
            ice_local: None,
            ice_remote: None,
            ice_protocol: None,
            ice_logged: false,
            picture_repairs: 0,
            disconnect_since: None,
            gone: None,
            timeout: now,
            estimate_bps: None,
            loss: None,
            rtt: None,
            nack: NackTracker::default(),
            stats: ViewerStats::default(),
            samples: VecDeque::new(),
            peak_queue_ms: 0,
            logged: ViewerStats::default(),
            estimates: Track::default(),
            losses: Track::default(),
        };
        let candidate = Candidate::host(self.local, "udp")
            .map_err(|err| format!("candidato {}: {err}", self.local))?;
        viewer.rtc.add_local_candidate(candidate);
        self.drain(&mut viewer, now)?;
        let answer = viewer
            .rtc
            .sdp_api()
            .accept_offer(offer)
            .map_err(|err| format!("accept_offer: {err}"))?;
        self.drain(&mut viewer, now)?;
        viewer.rtc.bwe().set_bitrate(
            Bitrate::ZERO,
            Bitrate::bps((rate::MAX_BPS + reserve) as u64),
        );
        viewer.timeout = self.drain(&mut viewer, now)?;
        // O str0m só emite `MediaAdded` depois do handshake DTLS (`ready_for_srtp`).
        // O perfil negociado já está nos payloads da m-line, então lê direto daqui.
        if let Some(mid) = offered_video_mid(sdp) {
            viewer.mid = Some(Mid::from(mid.as_str()));
            negotiated(&mut viewer);
        }
        if self.audio.enabled {
            if let Some(mid) = offered_audio_mid(sdp) {
                viewer.audio_mid = Some(Mid::from(mid.as_str()));
                negotiated_audio(&mut viewer);
            }
        }
        let mut answer = answer.to_sdp_string();
        if viewer.audio_pt.is_some() {
            answer = opus_answer_fmtp(&answer);
        }
        let mline = video_mline_accepted(&answer);
        eprintln!(
            "[encode-poc] v{id} answer video m-line={}",
            video_mline_name(mline)
        );
        if self.audio.enabled || !offered_audio.is_empty() {
            let accepted = audio_mline_accepted(&answer);
            eprintln!(
                "[encode-poc] v{id} answer audio m-line={}",
                video_mline_name(accepted)
            );
            if let Some(pt) = viewer.audio_pt {
                eprintln!(
                    "[encode-poc] v{id} audio negociado mid={} pt={} opus/48000/2 fmtp={}",
                    viewer
                        .audio_mid
                        .map_or_else(|| "-".to_string(), |mid| mid.to_string()),
                    *pt,
                    audio_fmtp(&answer, *pt).as_deref().unwrap_or("-"),
                );
            }
        }
        if viewer.pt.is_none() || mline != Some(true) {
            let reason = refusal_reason(&offered);
            eprintln!("[encode-poc] v{id} {reason}");
            return Err(reason);
        }
        self.next_id = id;
        Ok((viewer, answer))
    }

    /// Sala vazia: 4 Mbps. Com gente assistindo, a estimativa inicial não passa
    /// da taxa que o laço já está enviando.
    fn build_rtc(&self, now: Instant) -> Rtc {
        let reserve = self.audio_reserve_configured();
        let start_bps = if self.connected == 0 {
            rate::START_BPS
        } else {
            match self.loop_send {
                Some((_, send)) => self.governor.applied_bps().min(rate::clamp_target(send)),
                None => self.governor.applied_bps(),
            }
        };
        let mut config = RtcConfig::new()
            .set_crypto_provider(Arc::clone(&self.crypto))
            .clear_codecs()
            .enable_bwe(Some(Bitrate::bps((start_bps + reserve) as u64)))
            .set_bwe_smoothing(false)
            .set_send_buffer_video(SEND_BUFFER_VIDEO)
            .set_stats_interval(Some(Duration::from_secs(1)))
            .enable_raw_packets(true);
        // Opus 48 kHz estéreo (docs/audio.md). O `enable_opus` do str0m fixaria só
        // `minptime=10;useinbandfec=1`. Sem `--audio`, nenhum codec de áudio entra e a
        // m-line de áudio da página sai recusada.
        if self.audio.enabled {
            config.codec_config().add_config(
                OPUS_PT.into(),
                None,
                Codec::Opus,
                Frequency::FORTY_EIGHT_KHZ,
                Some(2),
                opus_format(),
            );
        }
        // `add_h264` com `resend` cria o par RTX e liga nack, pli, fir e transport-cc.
        // A ordem é a preferência: o str0m responde na ordem configurada.
        for (pt, rtx, profile_level_id) in H264_PROFILES {
            config
                .codec_config()
                .add_h264(pt.into(), Some(rtx.into()), true, profile_level_id);
        }
        config.build(now)
    }

    /// Quem transmite cria a offer. O site, no papel de espectador, responde.
    fn originate(
        &mut self,
        viewers: &mut Vec<Viewer>,
        peer: &str,
        now: Instant,
    ) -> Result<(), String> {
        let existing_identity = viewers
            .iter()
            .find(|viewer| viewer.gone.is_none() && viewer.key.as_deref() == Some(peer))
            .map(|viewer| (viewer.transmission_id.clone(), viewer.link_id.clone()));
        let (transmission_id, link_id) = existing_identity.unwrap_or((None, None));
        self.originate_with_identity(viewers, peer, now, transmission_id, link_id)
    }

    fn originate_with_identity(
        &mut self,
        viewers: &mut Vec<Viewer>,
        peer: &str,
        now: Instant,
        transmission_id: Option<String>,
        link_id: Option<String>,
    ) -> Result<(), String> {
        self.originate_session(viewers, peer, now, transmission_id, link_id, false)
    }

    /// `beside`: a sessão que o peer já tem continua aberta ao lado da nova.
    fn originate_session(
        &mut self,
        viewers: &mut Vec<Viewer>,
        peer: &str,
        now: Instant,
        transmission_id: Option<String>,
        link_id: Option<String>,
        beside: bool,
    ) -> Result<(), String> {
        let old = viewers
            .iter()
            .position(|viewer| viewer.gone.is_none() && viewer.key.as_deref() == Some(peer));
        let room = room_viewers(viewers) - usize::from(old.is_some());
        if room >= self.session_cap() {
            return Err(format!(
                "sala cheia: {} espectadores já estão assistindo (o máximo desta etapa)",
                self.session_cap()
            ));
        }
        let id = self.next_id + 1;
        let rtc = self.build_rtc(now);
        let mut viewer = Viewer {
            id,
            key: Some(peer.to_string()),
            local_preview: false,
            transmission_id,
            link_id,
            rtc,
            mid: None,
            pt: None,
            rtx_pt: None,
            plid: 0,
            audio_mid: None,
            audio_pt: None,
            created_at: now,
            connected_at: None,
            awaiting_key: true,
            connect_idr_retry: None,
            waiting_idr: false,
            qa_stuck_done: false,
            draining_since: None,
            held_frames: 0,
            late_join: false,
            largada_done: false,
            pending_offer: None,
            early_ice: Vec::new(),
            remote_ice: Vec::new(),
            ice_local: None,
            ice_remote: None,
            ice_protocol: None,
            ice_logged: false,
            picture_repairs: 0,
            disconnect_since: None,
            gone: None,
            timeout: now,
            estimate_bps: None,
            loss: None,
            rtt: None,
            nack: NackTracker::default(),
            stats: ViewerStats::default(),
            samples: VecDeque::new(),
            peak_queue_ms: 0,
            logged: ViewerStats::default(),
            estimates: Track::default(),
            losses: Track::default(),
        };
        let mut changes = viewer.rtc.sdp_api();
        // sendrecv, não sendonly: o Chrome desktop monta o MediaStream a partir do
        // msid mesmo com sendonly, e o site coloca esse stream no <video>. O WebKit
        // (Safari e o Chrome do iPhone) recebe o RTP, não pede IDR, e mesmo assim
        // entrega event.streams vazio — a tela fica sem imagem. O transmissor do
        // site também oferece sendrecv; quem só assiste responde recvonly.
        let video = changes.add_media(
            MediaKind::Video,
            Direction::SendRecv,
            Some("telinha".into()),
            Some("video".into()),
            None,
        );
        let audio = self.audio.enabled.then(|| {
            changes.add_media(
                MediaKind::Audio,
                Direction::SendRecv,
                Some("telinha".into()),
                Some("audio".into()),
                None,
            )
        });
        let (offer, pending) = changes
            .apply()
            .ok_or_else(|| "o str0m não gerou a offer".to_string())?;
        viewer.mid = Some(video);
        viewer.audio_mid = audio;
        viewer.pending_offer = Some(pending);
        self.drain(&mut viewer, now)?;
        let reserve = self.audio_reserve_configured();
        viewer.rtc.bwe().set_bitrate(
            Bitrate::ZERO,
            Bitrate::bps((rate::MAX_BPS + reserve) as u64),
        );
        viewer.timeout = self.drain(&mut viewer, now)?;
        let sdp = offer.to_sdp_string();
        let mid = video_mline_mid(&sdp).unwrap_or_else(|| video.to_string());
        let candidates = self.local_candidate_lines(&mut viewer)?;
        viewer.timeout = self.drain(&mut viewer, now)?;
        self.next_id = id;
        let sinal = crate::native_stream::sinal_trace::next();
        crate::native_stream::sinal_trace::log("host", sinal, &format!("offer originada peer={peer}"));
        eprintln!(
            "[encode-poc] offer para {peer} espectador={} na_sala={} mid={mid}",
            viewer.name(),
            room + 1
        );
        if let Some(trickle) = &self.trickle {
            let _ = trickle.send(FromRtc::Offer {
                peer: peer.to_string(),
                sdp,
                transmission_id: viewer.transmission_id.clone(),
                link_id: viewer.link_id.clone(),
            });
            for candidate in candidates {
                let _ = trickle.send(FromRtc::Ice {
                    peer: peer.to_string(),
                    mid: mid.clone(),
                    candidate,
                    link_id: viewer.link_id.clone(),
                });
            }
        }
        if let Some(index) = old.filter(|_| !beside) {
            let replaced = viewers.remove(index);
            eprintln!(
                "[encode-poc] espectador {} substituído por {} (mesmo peer)",
                replaced.name(),
                viewer.name()
            );
            self.close(replaced, now, "substituido");
        }
        viewers.push(viewer);
        Ok(())
    }

    fn local_candidate_lines(
        &self,
        viewer: &mut Viewer,
    ) -> Result<Vec<String>, String> {
        let mut lines = Vec::new();
        for addr in &self.hosts {
            let host = Candidate::host(*addr, "udp")
                .map_err(|err| format!("candidato: {err}"))?;
            if let Some(line) = viewer.rtc.add_local_candidate(host).map(Candidate::to_sdp_string) {
                lines.push(line);
            }
        }
        if let Some(addr) = self.srflx {
            if usable_srflx(addr, &self.hosts) {
                if let Some(line) = self.srflx_candidate_line(viewer, addr)? {
                    lines.push(line);
                }
            } else {
                eprintln!("[encode-poc] srflx ignorado");
            }
        }
        if let Some(addr) = self.turn.as_ref().map(super::turn::Allocation::relayed) {
            match Candidate::relayed(addr, self.local, "udp") {
                Ok(candidate) => {
                    if let Some(line) = viewer
                        .rtc
                        .add_local_candidate(candidate)
                        .map(Candidate::to_sdp_string)
                    {
                        lines.push(line);
                    }
                }
                Err(err) => eprintln!("[encode-poc] candidato relay: {err}"),
            }
        }
        Ok(order_ice(lines))
    }

    /// Candidato srflx com a base local de `local_candidate_lines`.
    fn srflx_candidate_line(&self, viewer: &mut Viewer, addr: SocketAddr) -> Result<Option<String>, String> {
        let candidate = Candidate::server_reflexive(addr, self.local, "udp")
            .map_err(|err| format!("candidato srflx: {err}"))?;
        Ok(viewer.rtc.add_local_candidate(candidate).map(Candidate::to_sdp_string))
    }

    /// O keeper achou outro endereço público: quem ainda não conectou recebe o candidato
    /// novo pela trickle, com o mid da offer. Quem já conectou segue como está.
    fn renew_srflx(&mut self, viewers: &mut [Viewer], addr: SocketAddr, now: Instant) {
        if !usable_srflx(addr, &self.hosts) {
            return;
        }
        self.srflx = Some(addr);
        crate::native_stream::stats::set_srflx_ready();
        eprintln!("[encode-poc] endereço público renovado");
        for viewer in viewers.iter_mut() {
            if viewer.connected_at.is_some() || viewer.gone.is_some() || viewer.local_preview {
                continue;
            }
            let (Some(peer), Some(mid)) = (viewer.key.clone(), viewer.mid) else {
                continue;
            };
            let line = match self.srflx_candidate_line(viewer, addr) {
                Ok(Some(line)) => line,
                Ok(None) => continue,
                Err(err) => {
                    eprintln!("[encode-poc] {err}");
                    continue;
                }
            };
            if let Some(trickle) = &self.trickle {
                let _ = trickle.send(FromRtc::Ice {
                    peer,
                    mid: mid.to_string(),
                    candidate: line,
                    link_id: viewer.link_id.clone(),
                });
            }
            match self.drain(viewer, now) {
                Ok(at) => viewer.timeout = at,
                Err(err) => viewer.gone = Some(err),
            }
        }
    }

    fn accept_remote_answer(&mut self, viewers: &mut [Viewer], peer: &str, sdp: &str, sinal: u64) {
        let Some(viewer) = newest_session(viewers, peer) else {
            eprintln!("[encode-poc] answer de {peer} sem offer");
            return;
        };
        // Resposta de uma offer já substituída: aplicá-la matava a sessão nova.
        if viewer.mid.is_some_and(|mid| !answer_has_mid(sdp, &mid.to_string())) {
            eprintln!("[encode-poc] answer de {peer} vencida; a offer atual continua");
            return;
        }
        let Some(pending) = viewer.pending_offer.take() else {
            eprintln!("[encode-poc] answer de {peer} sem offer pendente");
            return;
        };
        let answer = match SdpAnswer::from_sdp_string(sdp) {
            Ok(answer) => answer,
            Err(err) => {
                eprintln!("[encode-poc] answer de {peer} inválida: {err}");
                return;
            }
        };
        if let Err(err) = viewer.rtc.sdp_api().accept_answer(pending, answer) {
            eprintln!("[encode-poc] answer de {peer} recusada: {err}");
            viewer.gone = Some(format!("answer: {err}"));
            return;
        }
        viewer.created_at = Instant::now();
        let now = Instant::now();
        if let Err(err) = self.drain(viewer, now) {
            viewer.gone = Some(err);
            return;
        }
        negotiated(viewer);
        if self.audio.enabled {
            negotiated_audio(viewer);
        }
        crate::native_stream::sinal_trace::log("host", sinal, &format!("answer aplicada peer={peer}"));
        let early = std::mem::take(&mut viewer.early_ice);
        for line in &early {
            push_remote_ice(viewer, line, &self.mdns_tx);
        }
        eprintln!(
            "[encode-poc] {} answer de {peer} perfil={:06x}",
            viewer.name(),
            viewer.plid
        );
    }

    fn add_remote_ice(&mut self, viewers: &mut [Viewer], peer: &str, line: &str) {
        let Some(viewer) = newest_session(viewers, peer) else {
            eprintln!("[encode-poc] candidato de {peer} antes da offer");
            return;
        };
        if viewer.pending_offer.is_some() {
            viewer.early_ice.push(line.to_string());
            return;
        }
        push_remote_ice(viewer, line, &self.mdns_tx);
    }

    /// Candidatos cujo nome `.local` acabou de ser traduzido.
    fn take_resolved_ice(&mut self, viewers: &mut [Viewer]) {
        while let Ok((id, line)) = self.mdns_rx.try_recv() {
            if let Some(viewer) = viewers.iter_mut().find(|viewer| viewer.id == id && viewer.gone.is_none()) {
                push_remote_ice(viewer, &line, &self.mdns_tx);
            }
        }
    }

    /// Esvazia o `poll_output` até o próximo `Timeout`, como o str0m exige depois de
    /// cada entrada ou mudança.
    fn drain(&mut self, viewer: &mut Viewer, now: Instant) -> Result<Instant, String> {
        loop {
            let output = match viewer.rtc.poll_output() {
                Ok(output) => output,
                Err(err) => {
                    viewer.gone = Some(format!("str0m: {err}"));
                    return Ok(now + SOCKET_WAIT_MAX);
                }
            };
            match output {
                Output::Timeout(at) => return Ok(at),
                Output::Transmit(transmit) => match self.send_transmit(viewer, &transmit, now) {
                    Ok(()) => {}
                    Err(TransmitError::Blocked) => {
                        self.pending_udp.push_back(PendingDatagram {
                            viewer: viewer.id,
                            dest: transmit.destination,
                            bytes: transmit.contents.to_vec(),
                        });
                        return Ok(now);
                    }
                    Err(TransmitError::Dead) => {
                        viewer.gone.get_or_insert_with(|| "udp transmit".into());
                        return Ok(now + SOCKET_WAIT_MAX);
                    }
                },
                Output::Event(event) => self.on_event(viewer, event, now),
            }
        }
    }

    fn on_event(&mut self, viewer: &mut Viewer, event: Event, now: Instant) {
        match event {
            Event::MediaAdded(added) if added.kind == MediaKind::Video => {
                // Já negociado em `accept`; o evento só chega depois do DTLS.
                if viewer.pt.is_none() {
                    viewer.mid = Some(added.mid);
                    negotiated(viewer);
                }
            }
            Event::MediaAdded(added) if added.kind == MediaKind::Audio => {
                if self.audio.enabled && viewer.audio_pt.is_none() {
                    viewer.audio_mid = Some(added.mid);
                    negotiated_audio(viewer);
                }
            }
            Event::Connected => {
                viewer.connected_at = Some(now);
                viewer.awaiting_key = true;
                viewer.connect_idr_retry = Some(now + super::viewers::IDR_RETRY);
                if viewer.local_preview {
                    self.previews += 1;
                    viewer.largada_done = true;
                    let _ = self.wake.send(Wake::Viewers(self.receiving()));
                    if self.receiving() == 1 {
                        self.restart_rate(now);
                    }
                    self.gate.request(viewer.id, IdrReason::Connection);
                    viewer.stats.idr_requests += 1;
                    eprintln!("[encode-poc] prévia local {} conectada", viewer.name());
                    return;
                }
                self.summary.viewers += 1;
                self.connected += 1;
                self.summary.max_simultaneous = self.summary.max_simultaneous.max(self.connected);
                // A thread de encode sabe primeiro que há espectador, depois o bitrate e o IDR.
                let _ = self.wake.send(Wake::Viewers(self.receiving()));
                if self.connected == 1 {
                    self.watched_since = Some(now);
                    if self.cpu.is_none() {
                        self.cpu = CpuMeter::start(now);
                    }
                    viewer.largada_done = true;
                    self.restart_rate(now);
                } else {
                    viewer.late_join = true;
                }
                self.gate.request(viewer.id, IdrReason::Connection);
                viewer.stats.idr_requests += 1;
                eprintln!(
                    "[encode-poc] espectador {} conectado perfil={:06x} audio={} espectadores={} alvo={}Mbps",
                    viewer.name(),
                    viewer.plid,
                    crate::native_stream::sim(viewer.audio_pt.is_some()),
                    self.connected,
                    mbps_i(self.governor.applied_bps())
                );
            }
            Event::IceConnectionStateChange(IceConnectionState::Disconnected) => {
                if viewer.disconnect_since.is_none() {
                    viewer.disconnect_since = Some(now);
                    eprintln!(
                        "[encode-poc] {} ice caiu; espera {}s antes de reoferecer",
                        viewer.name(),
                        DISCONNECT_GRACE.as_secs()
                    );
                }
            }
            Event::IceConnectionStateChange(IceConnectionState::Connected)
            | Event::IceConnectionStateChange(IceConnectionState::Completed) => {
                viewer.disconnect_since = None;
            }
            Event::Closed => {
                viewer.gone.get_or_insert_with(|| "desconectou".to_string());
            }
            Event::KeyframeRequest(request) => {
                let reason = match request.kind {
                    KeyframeRequestKind::Pli => {
                        viewer.stats.pli += 1;
                        IdrReason::Pli
                    }
                    KeyframeRequestKind::Fir => {
                        viewer.stats.fir += 1;
                        IdrReason::Fir
                    }
                };
                if viewer.connected_at.is_some() {
                    viewer.stats.idr_requests += 1;
                    self.gate.request(viewer.id, reason);
                    eprintln!(
                        "[encode-poc] {} {} pede force_idr no encoder",
                        viewer.name(),
                        match reason {
                            IdrReason::Pli => "pli",
                            IdrReason::Fir => "fir",
                            _ => "idr",
                        }
                    );
                }
            }
            Event::EgressBitrateEstimate(BweKind::Twcc { estimate, .. }) => {
                viewer.estimate_bps = Some(estimate.as_u64() as i64);
            }
            Event::PeerStats(stats) => {
                viewer.loss = stats.egress_loss_fraction;
                viewer.rtt = stats.rtt;
                if let Some(pair) = stats.selected_candidate_pair {
                    viewer.ice_local = Some(local_ice_kind(
                        pair.local.addr,
                        self.local,
                        self.srflx,
                        self.turn.as_ref().map(super::turn::Allocation::relayed),
                        &self.hosts,
                    ));
                    viewer.ice_remote = Some(remote_ice_kind(pair.remote.addr, &viewer.remote_ice));
                    viewer.ice_protocol = Some(ice_protocol_name(&pair.protocol));
                    if !viewer.ice_logged {
                        viewer.ice_logged = true;
                        eprintln!(
                            "[encode-poc] {} par ICE local={} remote={}",
                            viewer.name(),
                            viewer.ice_local.unwrap_or("n/d"),
                            viewer.ice_remote.unwrap_or("n/d")
                        );
                    }
                }
            }
            Event::RawPacket(raw) => match *raw {
                RawPacket::RtcpRx(Rtcp::Nack(nack)) => {
                    viewer
                        .nack
                        .on_nack(nack.reports.iter().flat_map(|e| nack_seqs(e.pid, e.blp)));
                }
                RawPacket::RtpTx(header, packet) => {
                    let bytes = packet.len() as u64;
                    viewer.stats.sent_bytes += bytes;
                    // A prévia não sai da máquina: não é upload.
                    if !viewer.local_preview {
                        self.sent_total += bytes;
                    }
                    if viewer.audio_pt.is_some() && Some(header.payload_type) == viewer.audio_pt {
                        viewer.stats.audio_packets += 1;
                        viewer.stats.audio_bytes += bytes;
                        self.audio_rtc.packets += 1;
                        self.audio_rtc.rtp_bytes += bytes;
                    } else if Some(header.payload_type) == viewer.rtx_pt {
                        if let Some(original) = rtx_original_seq(&packet, header.header_len) {
                            viewer.nack.on_rtx(original);
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }

    /// Reserva de banda do áudio quando `--audio` está ligado. O str0m estima a conexão
    /// inteira; o vídeo fica com o que sobra. Usada ao configurar o BWE, antes de saber
    /// se a offer traz Opus.
    fn audio_reserve_configured(&self) -> i64 {
        if self.audio.enabled {
            self.audio.reserve_bps
        } else {
            0
        }
    }

    /// Reserva em vigor: só enquanto o áudio realmente está negociado com o espectador.
    fn audio_reserve(&self, viewer: &Viewer) -> i64 {
        if viewer.audio_pt.is_some() {
            self.audio.reserve_bps
        } else {
            0
        }
    }

    /// Menor taxa de socket de quem já está na política. É o que o laço está enviando.
    fn remember_send(&mut self, estimates: &[ViewerEstimate]) {
        let slowest = estimates
            .iter()
            .filter(|viewer| viewer.in_policy)
            .filter_map(|viewer| {
                let sent = viewer.sent_bps.filter(|bps| *bps > 0)?;
                Some((viewer.id, sent))
            })
            .min_by_key(|(id, sent)| (*sent, *id));
        if let Some(slowest) = slowest {
            self.loop_send = Some(slowest);
        }
    }

    /// Quem entrou na política agora: a largada usa a taxa de quem já estava,
    /// não a amostra curta dele. Uma vez só.
    fn admit_arrivals(
        &mut self,
        viewers: &mut [Viewer],
        estimates: &[ViewerEstimate],
        now: Instant,
    ) -> Option<viewers::RateDecision> {
        let mut decision = None;
        for viewer in viewers.iter_mut() {
            if viewer.largada_done || viewer.gone.is_some() {
                continue;
            }
            let Some(mine) = estimates.iter().find(|item| item.id == viewer.id) else {
                continue;
            };
            if !mine.in_policy {
                continue;
            }
            viewer.largada_done = true;
            let others = estimates
                .iter()
                .any(|item| item.in_policy && item.id != viewer.id);
            if !others {
                continue;
            }
            let send = estimates
                .iter()
                .filter(|item| item.in_policy && item.id != viewer.id)
                .filter_map(|item| {
                    item.sent_bps
                        .filter(|bps| *bps > 0)
                        .map(|bps| (item.id, bps))
                })
                .min_by_key(|(id, bps)| (*bps, *id));
            let Some((limit, bps)) = send else {
                viewer.largada_done = false;
                continue;
            };
            let applied = self.governor.applied_bps();
            if bps * 100 >= applied * 70 {
                continue;
            }
            if let Some(next) = self.governor.join_sending(bps, now, limit) {
                decision = Some(next);
            }
        }
        decision
    }

    /// O alvo do encoder pela política de vários espectadores (EMA, subida lenta, queda
    /// por razão/perda/RTT). Com `--bitrate-fixo`, não troca.
    fn govern(&mut self, viewers: &mut [Viewer], now: Instant) {
        for viewer in viewers.iter_mut() {
            viewer.note(now);
        }
        let estimates: Vec<ViewerEstimate> = viewers
            .iter()
            .filter(|viewer| viewer.connected_at.is_some() && viewer.gone.is_none())
            .filter(|viewer| self.drives_rate(viewer))
            .map(|viewer| {
                let connected_for = viewer
                    .connected_at
                    .map(|at| now.saturating_duration_since(at))
                    .unwrap_or_default();
                ViewerEstimate {
                    id: viewer.id,
                    estimate_bps: viewer.estimate_bps,
                    audio_reserve_bps: self.audio_reserve(viewer),
                    loss: viewer.loss,
                    rtt: viewer.rtt,
                    sent_bps: viewer.sent_bps(now),
                    written_bps: viewer.written_rate(now),
                    queue_ms: viewer.queue_ms(now),
                    in_policy: viewers::in_rate_policy(viewer.late_join, connected_for, viewer.loss),
                }
            })
            .collect();
        let largada = self.admit_arrivals(viewers, &estimates, now);
        self.remember_send(&estimates);
        let decision = self.governor.update(&estimates, now).or(largada);
        let Some(decision) = decision else {
            return;
        };
        let _ = self.wake.send(Wake::Bitrate(RateRequest {
            bps: decision.bps,
            reason: decision.reason,
            estimate_bps: Some(decision.estimate_bps),
            limiting: Some(decision.limiting),
        }));
    }

    /// IDR de conexão perdido no str0m (DTLS ainda fechando): novo pedido após `IDR_RETRY`.
    fn retry_connect_idr(&mut self, viewer: &mut Viewer, now: Instant) {
        if viewer.connected_at.is_none() || viewer.gone.is_some() || !viewer.awaiting_key {
            viewer.connect_idr_retry = None;
            return;
        }
        if viewer
            .connect_idr_retry
            .is_some_and(|at| now >= at)
        {
            viewer.connect_idr_retry = None;
            viewer.stats.idr_requests += 1;
            self.gate.request_immediate(viewer.id, IdrReason::Connection);
            eprintln!(
                "[encode-poc] {} retentativa IDR após conexão (DTLS/SRTP)",
                viewer.name()
            );
        }
    }

    /// Conectado e sem keyframe, ou sem mídia negociada: pede IDR e, se continuar,
    /// fecha só esse espectador.
    fn watch_picture(&mut self, viewer: &mut Viewer, now: Instant) {
        let Some(connected_at) = viewer.connected_at else {
            return;
        };
        if viewer.gone.is_some() {
            return;
        }
        let action = picture_action(PictureWatch {
            connected_for: now.saturating_duration_since(connected_at),
            awaiting_key: viewer.awaiting_key,
            has_media: viewer.pt.is_some(),
            repairs: viewer.picture_repairs,
        });
        match action {
            PictureAction::Wait => {}
            PictureAction::Keyframe => {
                viewer.picture_repairs = 1;
                viewer.stats.idr_requests += 1;
                self.gate.request_immediate(viewer.id, IdrReason::Connection);
                eprintln!(
                    "[encode-poc] {} conectado sem imagem; novo keyframe",
                    viewer.name()
                );
            }
            PictureAction::Drop => {
                viewer.picture_repairs = 2;
                viewer.gone = Some("sem imagem".to_string());
                eprintln!(
                    "[encode-poc] {} derrubado: conectado sem apresentar",
                    viewer.name()
                );
            }
        }
    }

    /// Pede ao encoder o IDR que a junção liberar.
    fn request_keyframe(&mut self, now: Instant) {
        if self.receiving() == 0 {
            return;
        }
        if let Some(reason) = self.gate.poll(now) {
            let _ = self.wake.send(Wake::Keyframe(reason));
            let _ = self.wake.send(Wake::ForceIdr);
        }
    }

    /// O mesmo quadro H.264 para todos os conectados. Quem espera IDR não recebe
    /// nenhum vídeo até um acesso com SPS, PPS e IDR — e esse acesso é o do encode
    /// único, então vai para todo mundo. O erro de um espectador fecha só ele.
    fn write(&mut self, viewers: &mut [Viewer], unit: Unit, now: Instant) {
        let opens = opens_decoder(&unit.data);
        if opens {
            self.gate.on_keyframe_encoded(now);
        } else if unit.key {
            eprintln!("[encode-poc] idr sem sps/pps: quem espera IDR continua sem vídeo");
        }
        let mut delivered = Vec::new();
        for viewer in viewers.iter_mut() {
            if viewer.connected_at.is_none() || viewer.gone.is_some() {
                continue;
            }
            if !opens && self.relieve_if_stuck(viewer, now) {
                viewer.note_held();
                continue;
            }
            if (viewer.awaiting_key || viewer.waiting_idr) && !opens {
                if viewer.waiting_idr {
                    viewer.note_held();
                }
                continue;
            }
            let (Some(mid), Some(pt)) = (viewer.mid, viewer.pt) else {
                continue;
            };
            let Some(writer) = viewer.rtc.writer(mid) else {
                continue;
            };
            let written = writer.write(
                pt,
                unit.wallclock,
                MediaTime::new(unit.rtp_ticks, Frequency::NINETY_KHZ),
                unit.data.clone(),
            );
            if let Err(err) = written {
                viewer.gone = Some(format!("erro_writer: {err}"));
                continue;
            }
            viewer.stats.written_bytes += unit.data.len() as u64;
            match self.drain(viewer, now) {
                Ok(at) => viewer.timeout = at,
                Err(err) => {
                    viewer.gone = Some(err);
                    continue;
                }
            }
            let resumed = opens && viewer.waiting_idr;
            if resumed {
                eprintln!(
                    "[encode-poc] {} esperando_idr sai retidos={}",
                    viewer.name(),
                    viewer.held_frames
                );
                viewer.waiting_idr = false;
                viewer.draining_since = None;
                viewer.held_frames = 0;
            }
            if opens {
                if viewer.awaiting_key || resumed {
                    viewer.forget_backlog(now);
                }
                viewer.connect_idr_retry = None;
                delivered.push(viewer.id);
                viewer.awaiting_key = false;
            } else {
                let _ = self.relieve_if_stuck(viewer, now);
            }
        }
        if opens && !delivered.is_empty() {
            let served = self.gate.on_keyframe_delivered(&delivered);
            let reason = viewers::keyframe_reason(served.reason, unit.bitrate_changed);
            self.idr[reason.index()] += 1;
            for (id, _) in served.viewers {
                if let Some(viewer) = viewers.iter_mut().find(|viewer| viewer.id == id) {
                    viewer.stats.idr_served += 1;
                }
            }
        } else if opens && delivered.is_empty() {
            eprintln!(
                "[encode-poc] idr codificado sem entrega str0m; pedidos seguem abertos"
            );
        }
    }

    /// O mesmo pacote Opus de 20 ms para todos os conectados com áudio. O `wallclock` é o
    /// instante da captura (mesma origem do vídeo), por isso o Sender Report do áudio e o
    /// do vídeo se alinham.
    fn write_audio(&mut self, viewers: &mut [Viewer], unit: AudioUnit, now: Instant) {
        let mut written_once = false;
        for viewer in viewers.iter_mut() {
            if viewer.connected_at.is_none() || viewer.gone.is_some() {
                continue;
            }
            let (Some(mid), Some(pt)) = (viewer.audio_mid, viewer.audio_pt) else {
                continue;
            };
            let Some(writer) = viewer.rtc.writer(mid) else {
                continue;
            };
            let written = writer.write(
                pt,
                unit.wallclock,
                MediaTime::new(unit.rtp_ticks, Frequency::FORTY_EIGHT_KHZ),
                unit.data.clone(),
            );
            if let Err(err) = written {
                viewer.gone = Some(format!("erro_writer_audio: {err}"));
                continue;
            }
            viewer.stats.written_bytes += unit.data.len() as u64;
            written_once = true;
            match self.drain(viewer, now) {
                Ok(at) => viewer.timeout = at,
                Err(err) => viewer.gone = Some(err),
            }
        }
        if written_once {
            let delay_us = now.saturating_duration_since(unit.wallclock).as_micros() as u64;
            let stats = &mut self.audio_rtc;
            stats.writes += 1;
            stats.delay_sum_us += delay_us;
            stats.delay_max_second_us = stats.delay_max_second_us.max(delay_us);
            stats.delay_max_total_us = stats.delay_max_total_us.max(delay_us);
        }
    }

    /// Fila acima de 300 ms e o encoder ainda entregando mais do que sai: desce o alvo,
    /// para de escrever vídeo para esse espectador e o deixa em `esperando_idr` até a fila
    /// sair (`resume_after_drain` pede o IDR). O que já está na fila é entregue: o
    /// `reset_stream_tx` do str0m a descartava trocando o SSRC, e o navegador não segue um
    /// SSRC novo no meio da live — a imagem congelava para sempre, só com o áudio andando.
    fn relieve_if_stuck(&mut self, viewer: &mut Viewer, now: Instant) -> bool {
        if viewer.waiting_idr || viewer.gone.is_some() {
            return false;
        }
        if viewer.late_join {
            if let Some(connected_at) = viewer.connected_at {
                if now.saturating_duration_since(connected_at) < super::viewers::JOIN_GRACE {
                    return false;
                }
            }
        }
        viewer.note(now);
        if !viewer.stuck(now) && !qa_queue_stuck(viewer, now) {
            return false;
        }
        let sent = viewer.sent_bps(now).unwrap_or(0);
        let queue_ms = viewer.queue_ms(now).unwrap_or(0);
        let before = self.governor.applied_bps();
        let ceiling = if self.drives_rate(viewer) {
            self.governor
                .engage_ceiling(rate::send_ceiling(sent), now, viewer.id, sent, "fila")
        } else {
            None
        };
        if let Some(decision) = ceiling {
            let _ = self.wake.send(Wake::Bitrate(RateRequest {
                bps: decision.bps,
                reason: decision.reason,
                estimate_bps: Some(decision.estimate_bps),
                limiting: Some(decision.limiting),
            }));
        }
        viewer.waiting_idr = true;
        viewer.draining_since = Some(now);
        viewer.held_frames = 0;
        eprintln!(
            "[encode-poc] {} fila={queue_ms}ms segura vídeo alvo {}->{}Mbps esperando_idr entra",
            viewer.name(),
            mbps_i(before),
            mbps_i(self.governor.applied_bps())
        );
        true
    }

    /// A fila presa saiu (ou passou o prazo): pede o quadro completo que retoma a imagem.
    fn resume_after_drain(&mut self, viewer: &mut Viewer, now: Instant) {
        let Some(since) = viewer.draining_since else {
            return;
        };
        let queued = viewer.mid.and_then(|mid| {
            let mut api = viewer.rtc.direct_api();
            let info = api.stream_tx_by_mid(mid, None)?.queue_info()?;
            (info.created_at() > since).then(|| info.byte_size())
        });
        let drained = queued.is_some_and(|bytes| bytes <= DRAINED_BYTES);
        if !drained && now.saturating_duration_since(since) < DRAIN_LIMIT {
            return;
        }
        viewer.draining_since = None;
        viewer.stats.idr_requests += 1;
        self.gate.request_immediate(viewer.id, IdrReason::Fila);
        eprintln!(
            "[encode-poc] {} fila saiu em {}ms; pede quadro completo",
            viewer.name(),
            now.saturating_duration_since(since).as_millis()
        );
    }

    /// Manda um datagrama. Se a origem é o relay, encapsula no TURN.
    fn send_transmit(
        &mut self,
        viewer: &mut Viewer,
        transmit: &str0m::net::Transmit,
        now: Instant,
    ) -> Result<(), TransmitError> {
        let relay = self.turn.as_ref().map(|turn| (turn.server(), turn.relayed()));
        if let Some((server, relayed)) = relay {
            if transmit.source == relayed {
                let packets = self
                    .turn
                    .as_mut()
                    .expect("relay")
                    .forward(transmit.destination, &transmit.contents, now);
                for packet in &packets {
                    match self.write_udp(viewer, packet, server) {
                        UdpSend::Sent => {}
                        UdpSend::WouldBlock => return Err(TransmitError::Blocked),
                        UdpSend::Dead => return Err(TransmitError::Dead),
                    }
                }
                viewer.stats.packets += 1;
                return Ok(());
            }
        }
        match self.write_udp(viewer, &transmit.contents, transmit.destination) {
            UdpSend::Sent => {
                viewer.stats.packets += 1;
                Ok(())
            }
            UdpSend::WouldBlock => Err(TransmitError::Blocked),
            UdpSend::Dead => Err(TransmitError::Dead),
        }
    }

    fn write_udp(&self, viewer: &mut Viewer, bytes: &[u8], dest: SocketAddr) -> UdpSend {
        match self.socket.send_to(bytes, dest) {
            Ok(n) => {
                viewer.stats.socket_bytes += n as u64;
                UdpSend::Sent
            }
            Err(err) if err.kind() == ErrorKind::WouldBlock => UdpSend::WouldBlock,
            // Um candidato sem rota (VPN, outra placa) vale como pacote perdido: o ICE segue
            // com os outros, e se nenhum servir a sessão cai pelo prazo dela.
            Err(err)
                if matches!(
                    err.kind(),
                    ErrorKind::NetworkUnreachable | ErrorKind::HostUnreachable | ErrorKind::ConnectionReset
                ) =>
            {
                UdpSend::Sent
            }
            // No Linux o mesmo caso chega com outros nomes: origem que não alcança o destino
            // (EINVAL), firewall (EPERM), placa que caiu (ENETDOWN, EADDRNOTAVAIL).
            #[cfg(target_os = "linux")]
            Err(err)
                if matches!(
                    err.kind(),
                    ErrorKind::InvalidInput
                        | ErrorKind::PermissionDenied
                        | ErrorKind::NetworkDown
                        | ErrorKind::AddrNotAvailable
                        | ErrorKind::ConnectionRefused
                ) =>
            {
                UdpSend::Sent
            }
            Err(err) => {
                viewer.gone.get_or_insert_with(|| format!("udp: {err}"));
                UdpSend::Dead
            }
        }
    }

    /// Reenvia datagramas que ficaram na fila quando o socket devolveu WouldBlock.
    fn flush_pending_udp(&mut self, viewers: &mut [Viewer]) {
        while let Some(pending) = self.pending_udp.front() {
            let Some(viewer) = viewers
                .iter_mut()
                .find(|viewer| viewer.id == pending.viewer && viewer.gone.is_none())
            else {
                self.pending_udp.pop_front();
                continue;
            };
            match self.write_udp(viewer, &pending.bytes, pending.dest) {
                UdpSend::Sent => {
                    viewer.stats.packets += 1;
                    self.pending_udp.pop_front();
                }
                UdpSend::WouldBlock => break,
                UdpSend::Dead => {
                    self.pending_udp.pop_front();
                }
            }
        }
    }

    fn maintain_turn(&mut self) {
        let Some(server) = self.turn.as_ref().map(super::turn::Allocation::server) else {
            return;
        };
        let packets = self
            .turn
            .as_mut()
            .expect("relay")
            .maintenance(Instant::now());
        for packet in &packets {
            if let Err(err) = self.socket.send_to(packet, server) {
                if err.kind() != ErrorKind::WouldBlock {
                    eprintln!("[encode-poc] TURN: {err}");
                }
            }
        }
    }

    /// Entrega um datagrama ao espectador que o aceita. Pacote vindo do TURN
    /// vira a mídia do par, com destino no endereço alocado.
    fn ingest(&mut self, viewers: &mut [Viewer], now: Instant, source: SocketAddr, bytes: &[u8]) {
        // Resposta do STUN de renovação vem antes do TURN e do caminho de mídia.
        let reply = match self.srflx_keeper.as_mut() {
            Some(keeper) => keeper.on_datagram(source, bytes, now),
            None => SrflxReply::NotMine,
        };
        match reply {
            SrflxReply::Same => return,
            SrflxReply::Changed(addr) => {
                self.renew_srflx(viewers, addr, now);
                return;
            }
            SrflxReply::NotMine => {}
        }
        let turn_server = self.turn.as_ref().map(super::turn::Allocation::server);
        if turn_server == Some(source) {
            let relayed = self
                .turn
                .as_ref()
                .map(super::turn::Allocation::relayed)
                .expect("relay");
            match self.turn.as_mut().expect("relay").ingest(bytes, now) {
                super::turn::Ingest::Data { peer, payload } => {
                    let _ = self.deliver(viewers, now, peer, relayed, &payload);
                }
                super::turn::Ingest::Reply(packet) => {
                    if let Err(err) = self.socket.send_to(&packet, source) {
                        if err.kind() != ErrorKind::WouldBlock {
                            eprintln!("[encode-poc] TURN: {err}");
                        }
                    }
                }
                super::turn::Ingest::Ignore => {}
            }
            return;
        }
        let destinations = self.hosts.clone();
        for destination in destinations {
            if self.deliver(viewers, now, source, destination, bytes) {
                return;
            }
        }
    }

    fn deliver(
        &mut self,
        viewers: &mut [Viewer],
        now: Instant,
        source: SocketAddr,
        destination: SocketAddr,
        bytes: &[u8],
    ) -> bool {
        let Ok(contents) = bytes.try_into() else {
            return false;
        };
        let input = Input::Receive(
            now,
            Receive {
                proto: Protocol::Udp,
                source,
                destination,
                contents,
            },
        );
        if let Some(viewer) = viewers
            .iter_mut()
            .find(|viewer| viewer.gone.is_none() && viewer.rtc.accepts(&input))
        {
            match viewer.rtc.handle_input(input) {
                Ok(()) => match self.drain(viewer, now) {
                    Ok(at) => viewer.timeout = at,
                    Err(err) => viewer.gone = Some(err),
                },
                Err(err) => viewer.gone = Some(format!("str0m receive: {err}")),
            }
            return true;
        }
        false
    }

    /// O próximo timeout está vencido, ou é o tic de 1 µs que o pacer pede entre
    /// pacotes da mesma rajada. Esperar isso no `recv` vira 1 ms no Windows.
    fn burst_due(timeout: Instant, now: Instant) -> bool {
        timeout.saturating_duration_since(now) < DRAIN_SPIN_BELOW
    }

    /// Um despertar: esvazia a rajada do pacer (um pacote a cada 1 µs de relógio do
    /// str0m, sem dormir) e só então espera o próximo timeout de verdade.
    fn step(&mut self, viewers: &mut [Viewer]) {
        self.wakes += 1;
        self.flush_pending_udp(viewers);
        self.maintain_turn();
        if let Some(keeper) = self.srflx_keeper.as_mut() {
            keeper.poll(&self.socket, Instant::now());
        }
        let now = Instant::now();
        for viewer in viewers.iter_mut() {
            self.retry_connect_idr(viewer, now);
            self.watch_picture(viewer, now);
            self.resume_after_drain(viewer, now);
            if let Some(since) = viewer.disconnect_since {
                if now.saturating_duration_since(since) >= DISCONNECT_GRACE {
                    viewer.gone.get_or_insert_with(|| "desconectou".to_string());
                }
            }
        }
        let mut spins = 0u32;
        loop {
            let now = Instant::now();
            let mut progressed = false;
            for viewer in viewers.iter_mut() {
                if viewer.gone.is_some() || !Self::burst_due(viewer.timeout, now) {
                    continue;
                }
                let packets = viewer.stats.packets;
                let scheduled = viewer.timeout;
                // O instante marcado faz o relógio do str0m andar 1 µs, mesmo que o
                // relógio da parede ainda não tenha chegado lá.
                let tick = scheduled.max(now);
                if let Err(err) = viewer.rtc.handle_input(Input::Timeout(tick)) {
                    viewer.gone = Some(format!("str0m timeout: {err}"));
                    continue;
                }
                match self.drain(viewer, tick) {
                    Ok(at) => {
                        if viewer.stats.packets > packets
                            || at.saturating_duration_since(scheduled) >= DRAIN_SPIN_BELOW
                        {
                            progressed = true;
                        }
                        viewer.timeout = at;
                    }
                    Err(err) => viewer.gone = Some(err),
                }
            }
            spins += 1;
            let now = Instant::now();
            let due = viewers
                .iter()
                .any(|viewer| viewer.gone.is_none() && Self::burst_due(viewer.timeout, now));
            if !due || !progressed || spins >= DRAIN_SPIN_LIMIT {
                break;
            }
        }
        for viewer in viewers.iter_mut() {
            let _ = self.relieve_if_stuck(viewer, Instant::now());
        }
        let now = Instant::now();
        let next = viewers
            .iter()
            .filter(|viewer| viewer.gone.is_none())
            .map(|viewer| viewer.timeout)
            .min()
            .unwrap_or(now + SOCKET_WAIT_MAX);
        let wait = next
            .saturating_duration_since(Instant::now())
            .min(SOCKET_WAIT_MAX);
        if !self.receive_ready(viewers) && !wait.is_zero() {
            // Espera fora do socket: no Windows Server um `recv` de 2 ms leva ~13 ms.
            thread::sleep(wait);
            self.receive_ready(viewers);
        }
    }

    /// Lê o que já chegou, sem esperar por mais. Diz se havia algo.
    fn receive_ready(&mut self, viewers: &mut [Viewer]) -> bool {
        let mut buf = std::mem::take(&mut self.buf);
        let mut received = false;
        for _ in 0..UDP_RECV_BURST {
            match self.socket.recv_from(&mut buf) {
                Ok((n, source)) => {
                    received = true;
                    self.ingest(viewers, Instant::now(), source, &buf[..n]);
                }
                Err(err) if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => break,
                // O Windows devolve ConnectionReset quando um ICMP de porta fechada volta.
                Err(err) if err.kind() == ErrorKind::ConnectionReset => {}
                Err(err) => {
                    eprintln!("[encode-poc] UDP: {err}");
                    break;
                }
            }
        }
        self.buf = buf;
        received
    }

    /// Fecha um espectador. Os outros não mudam: só a contagem, o áudio e a junção de
    /// IDRs deixam de contar com ele.
    fn close(&mut self, mut viewer: Viewer, now: Instant, why: &str) {
        let connected = viewer
            .connected_at
            .map(|at| now.saturating_duration_since(at))
            .unwrap_or_default();
        self.gate.remove(viewer.id);
        self.governor.remove_viewer(viewer.id);
        if viewer.connected_at.is_some() {
            if viewer.local_preview {
                self.previews -= 1;
            } else {
                self.connected -= 1;
            }
            let _ = self.wake.send(Wake::Viewers(self.receiving()));
            if self.connected == 0 {
                if let Some(since) = self.watched_since.take() {
                    self.summary.watched += now.saturating_duration_since(since);
                }
                self.loop_send = None;
            }
            if self.receiving() == 0 {
                self.gate.clear();
            }
        }
        viewer.rtc.disconnect();
        if viewer.local_preview {
            eprintln!("[encode-poc] prévia local {} saiu motivo={why}", viewer.name());
            return;
        }
        eprintln!(
            "[encode-poc] espectador {} saiu motivo={why} conectado_s={:.1} espectadores={}",
            viewer.name(),
            connected.as_secs_f64(),
            self.connected
        );
        self.summary.closed.push(ViewerSummary {
            id: viewer.id,
            plid: viewer.plid,
            audio: viewer.audio_pt.is_some(),
            connected,
            stats: viewer.counters(),
            estimates: viewer.estimates,
            losses: viewer.losses,
            why: why.to_string(),
        });
    }

    fn snapshot(&self) -> Snapshot {
        let counters = &self.counters;
        Snapshot {
            sent_bytes: self.sent_total,
            frames: counters.frames.load(Ordering::SeqCst),
            bytes: counters.bytes.load(Ordering::SeqCst),
            idr: self.idr,
            idr_requests: self.gate.requests,
            audio_frames: self.audio.counters.opus_frames.load(Ordering::SeqCst),
            audio_dropped: self.audio.counters.queue_dropped.load(Ordering::SeqCst),
            audio_no_source: self.audio.counters.silence_no_source.load(Ordering::SeqCst),
            audio_gap: self.audio.counters.gap.load(Ordering::SeqCst),
            audio_resyncs: self.audio.counters.resyncs.load(Ordering::SeqCst),
            audio_steps: self.audio.counters.steps.load(Ordering::SeqCst),
            audio_spikes: self.audio.counters.spikes.load(Ordering::SeqCst),
            audio_packets: self.audio_rtc.packets,
            audio_rtp_bytes: self.audio_rtc.rtp_bytes,
            audio_writes: self.audio_rtc.writes,
            audio_delay_sum_us: self.audio_rtc.delay_sum_us,
            filler_removed: counters.filler_removed.load(Ordering::SeqCst),
        }
    }

    /// Foto para o `telinha-stats`. Intervalo curto ou longo deixa a taxa vazia.
    fn publish_stats(&self, viewers: &[Viewer], previous: &Snapshot, dt: Duration) {
        let now = self.snapshot();
        let audio = self.audio.enabled.then(|| {
            let writes = now.audio_writes.saturating_sub(previous.audio_writes);
            crate::native_stream::stats::AudioReport {
                opus_frames: now.audio_frames,
                opus_bytes: self.audio.counters.opus_bytes.load(Ordering::SeqCst),
                packets: now.audio_packets,
                rtp_bytes: now.audio_rtp_bytes,
                dropped_samples: now.audio_dropped,
                silence_no_source: now.audio_no_source,
                gap: now.audio_gap,
                delay_ms: (writes > 0).then(|| {
                    (now.audio_delay_sum_us.saturating_sub(previous.audio_delay_sum_us)) as f64
                        / writes as f64
                        / 1000.0
                }),
            }
        });
        crate::native_stream::stats::set_peer_paths(
            viewers
                .iter()
                .filter_map(|viewer| {
                    Some(crate::native_stream::stats::PeerPath {
                        peer_id: viewer.key.clone()?,
                        rtt_ms: viewer.rtt.map(|rtt| rtt.as_secs_f64() * 1000.0),
                        loss: viewer.loss.map(f64::from),
                    })
                })
                .collect(),
        );
        let viewer_rows = viewers
            .iter()
            .filter(|viewer| !viewer.local_preview)
            .map(|viewer| {
                let now_at = Instant::now();
                crate::native_stream::stats::ViewerReport {
                    viewer: viewer.id,
                    transmission_id: viewer.transmission_id.clone(),
                    link_id: viewer.link_id.clone(),
                    queue_ms: viewer.queue_ms(now_at),
                    rtt_ms: viewer.rtt.map(|rtt| rtt.as_secs_f64() * 1000.0),
                    loss: viewer.loss.map(f64::from),
                    ice: match (viewer.ice_local, viewer.ice_remote, viewer.ice_protocol.as_deref()) {
                        (Some(local), Some(remote), Some(protocol)) => {
                            Some(crate::native_stream::stats::IceReport {
                                local_candidate_type: local.to_string(),
                                remote_candidate_type: remote.to_string(),
                                protocol: protocol.to_string(),
                                local_relayed: local == "relay",
                                remote_relayed: remote == "relay",
                                route: crate::native_stream::stats::ice_route(local, remote),
                            })
                        }
                        _ => None,
                    },
                }
            })
            .collect();
        crate::native_stream::stats::publish(
            dt,
            now.bytes.saturating_sub(previous.bytes),
            now.frames.saturating_sub(previous.frames),
            self.counters.target_bps.load(Ordering::SeqCst),
            crate::native_stream::stats::idr_report(&now.idr),
            viewer_rows,
            audio,
        );
    }

    /// Uma linha geral, uma por espectador e, com `--audio`, a do áudio.
    fn log_second(&mut self, second: u64, viewers: &mut [Viewer], previous: &Snapshot) -> Snapshot {
        let now = self.snapshot();
        let idr: Vec<u64> = (0..IdrReason::COUNT)
            .map(|i| now.idr[i] - previous.idr[i])
            .collect();
        let idr_total: u64 = idr.iter().sum();
        let motivos: Vec<String> = IdrReason::ALL
            .iter()
            .filter(|reason| idr[reason.index()] > 0)
            .map(|reason| format!("{}:{}", reason.name(), idr[reason.index()]))
            .collect();
        let bytes = now.bytes - previous.bytes;
        let upload = mbps((now.sent_bytes - previous.sent_bytes) as f64 * 8.0);
        let cpu = self
            .cpu
            .as_mut()
            .and_then(|meter| meter.lap(Instant::now()))
            .map_or_else(
                || "cpu_nucleo=- cpu_maquina=-".to_string(),
                |(core, machine)| format!("cpu_nucleo={core:.1}% cpu_maquina={machine:.1}%"),
            );
        let trocas_por_min = self.governor.changes_per_minute(Instant::now());
        let wakes = self.wakes;
        self.wakes = 0;
        eprintln!(
            "[encode-poc] webrtc seg={second} espectadores={} quadros={} bytes={bytes} codificado={}Mbps upload={upload}Mbps {cpu} alvo={}Mbps limitante={} trocas_por_min={trocas_por_min:.2} idr={idr_total} idr_motivos={} idr_pedidos={} filler_removido_bytes={} acordou={wakes}",
            self.connected,
            now.frames - previous.frames,
            mbps(bytes as f64 * 8.0),
            mbps_i(self.counters.target_bps.load(Ordering::SeqCst)),
            self.governor
                .limiting()
                .filter(|_| self.connected > 0)
                .map_or_else(|| "-".to_string(), |id| format!("v{id}")),
            if motivos.is_empty() { "-".to_string() } else { motivos.join(",") },
            now.idr_requests - previous.idr_requests,
            now.filler_removed - previous.filler_removed,
        );
        for viewer in viewers.iter_mut() {
            let current = viewer.counters();
            let before = viewer.logged;
            let connected = viewer.connected_at.is_some();
            if connected {
                if let Some(estimate) = viewer.estimate_bps {
                    viewer.estimates.add(estimate as f64);
                }
                if let Some(loss) = viewer.loss {
                    viewer.losses.add(f64::from(loss));
                }
            }
            let entregue = current.written_bytes - before.written_bytes;
            let socket = current.socket_bytes - before.socket_bytes;
            let backlog = current.written_bytes.saturating_sub(current.socket_bytes);
            let fila_ms = if socket > 0 {
                (backlog * 1000 / socket).to_string()
            } else {
                "-".to_string()
            };
            let pacotes = current.packets - before.packets;
            let por_despertar = if wakes == 0 {
                0.0
            } else {
                pacotes as f64 / wakes as f64
            };
            eprintln!(
                "[encode-poc] webrtc seg={second} espectador={} estado={} perfil={:06x} estimativa={} enviado={}Mbps entregue={}Mbps socket={}Mbps fila_ms={fila_ms} acordou={wakes} pacotes={pacotes} por_despertar={por_despertar:.1} nack={} nack_pedidos={} retransmitidos={} padding_rtx={} pli={} fir={} perda={} rtt={} idr_pedidos={} idr_atendidos={}",
                viewer.name(),
                if viewer.waiting_idr {
                    "esperando_idr"
                } else if connected {
                    "conectado"
                } else {
                    "negociando"
                },
                viewer.plid,
                viewer
                    .estimate_bps
                    .map_or_else(|| "-".to_string(), |bps| format!("{}Mbps", mbps_i(bps))),
                mbps((current.sent_bytes - before.sent_bytes) as f64 * 8.0),
                mbps(entregue as f64 * 8.0),
                mbps(socket as f64 * 8.0),
                current.nacks - before.nacks,
                current.requested - before.requested,
                current.retransmitted - before.retransmitted,
                current.padding - before.padding,
                current.pli - before.pli,
                current.fir - before.fir,
                viewer
                    .loss
                    .map_or_else(|| "-".to_string(), |loss| format!("{:.1}%", loss * 100.0)),
                viewer
                    .rtt
                    .map_or_else(|| "-".to_string(), |rtt| format!("{:.0}ms", rtt.as_secs_f64() * 1000.0)),
                current.idr_requests - before.idr_requests,
                current.idr_served - before.idr_served,
            );
            viewer.logged = current;
        }
        if self.audio.enabled {
            let packets = now.audio_packets - previous.audio_packets;
            let rtp_bytes = now.audio_rtp_bytes - previous.audio_rtp_bytes;
            let writes = now.audio_writes - previous.audio_writes;
            let delay_mean_ms = if writes == 0 {
                "-".to_string()
            } else {
                format!(
                    "{:.1}",
                    (now.audio_delay_sum_us - previous.audio_delay_sum_us) as f64
                        / writes as f64
                        / 1000.0
                )
            };
            let delay_max_ms = if writes == 0 {
                "-".to_string()
            } else {
                format!("{:.1}", self.audio_rtc.delay_max_second_us as f64 / 1000.0)
            };
            eprintln!(
                "[encode-poc] audio seg={second} pacotes={packets} kbps={:.0} quadros_opus={} amostras_descartadas={} silencio_sem_fonte={} lacuna={} resync={} saltos={} picos={} deriva_ppm={} atraso_ms_medio={delay_mean_ms} atraso_ms_max={delay_max_ms}",
                rtp_bytes as f64 * 8.0 / 1000.0,
                now.audio_frames - previous.audio_frames,
                now.audio_dropped - previous.audio_dropped,
                now.audio_no_source - previous.audio_no_source,
                now.audio_gap - previous.audio_gap,
                now.audio_resyncs - previous.audio_resyncs,
                now.audio_steps - previous.audio_steps,
                now.audio_spikes - previous.audio_spikes,
                self.audio.counters.drift_ppm.load(Ordering::Relaxed),
            );
            self.audio_rtc.delay_max_second_us = 0;
        }
        now
    }

    fn finish(mut self) -> RtcSummary {
        if let Some(since) = self.watched_since.take() {
            self.summary.watched += Instant::now().saturating_duration_since(since);
        }
        self.summary.audio = self.audio_rtc;
        self.summary.idr = self.idr;
        self.summary.idr_requests = self.gate.requests;
        self.summary.sent_bytes = self.sent_total;
        self.summary.cpu = self.cpu.and_then(|meter| meter.total(Instant::now()));
        self.summary.rate_changes = self.governor.changes();
        self.summary
    }
}

/// QA: `TELINHA_QA_QUEUE_STUCK_S=n` finge a fila presa de cada espectador uma vez, n segundos
/// depois de ele conectar. Sem upload ruim de verdade, o descarte nunca rodava em teste.
fn qa_queue_stuck(viewer: &mut Viewer, now: Instant) -> bool {
    static AFTER: std::sync::LazyLock<Option<Duration>> = std::sync::LazyLock::new(|| {
        let secs = std::env::var("TELINHA_QA_QUEUE_STUCK_S").ok()?.trim().parse().ok()?;
        Some(Duration::from_secs(secs))
    });
    let (Some(after), Some(connected_at)) = (*AFTER, viewer.connected_at) else {
        return false;
    };
    if viewer.qa_stuck_done || now.saturating_duration_since(connected_at) < after {
        return false;
    }
    viewer.qa_stuck_done = true;
    true
}

fn negotiated(viewer: &mut Viewer) {
    let Some(mid) = viewer.mid else {
        return;
    };
    let name = viewer.name();
    let Some(writer) = viewer.rtc.writer(mid) else {
        eprintln!("[encode-poc] {name} mid {mid} sem writer: a mídia não é de envio");
        return;
    };
    let available: Vec<_> = writer.payload_params().copied().collect();
    let Some(params) = H264_PROFILES.iter().find_map(|(_, _, profile_level_id)| {
        available.iter().find(|params| {
            params.spec().codec == Codec::H264
                && params.spec().format.profile_level_id == Some(*profile_level_id)
        })
    }) else {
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
            "[encode-poc] {name} str0m não deixou nenhum H.264 aceito para mid={mid}: [{}]",
            listed.join(", ")
        );
        return;
    };
    viewer.pt = Some(params.pt());
    viewer.rtx_pt = params.resend();
    let plid = params.spec().format.profile_level_id.unwrap_or(0);
    viewer.plid = plid;
    eprintln!(
        "[encode-poc] {name} negociado mid={mid} pt={} profile-level-id={plid:06x} ({}) rtx_pt={} nack={} pli={} fir={} transport-cc={} pacer=leaky_bucket fator={STR0M_PACING_FACTOR}",
        *params.pt(),
        h264_profile_name(plid),
        params.resend().map_or_else(|| "nenhum".to_string(), |pt| (*pt).to_string()),
        crate::native_stream::sim(params.fb_nack()),
        crate::native_stream::sim(params.fb_pli()),
        crate::native_stream::sim(params.fb_fir()),
        crate::native_stream::sim(params.fb_transport_cc()),
    );
    if params.resend().is_none() || !params.fb_nack() {
        eprintln!("[encode-poc] aviso: {name} sem RTX ou sem NACK, perda de pacote vira PLI e IDR");
    }
}

/// Procura o Opus entre os payloads aceitos pelo str0m na m-line de áudio.
fn negotiated_audio(viewer: &mut Viewer) {
    let Some(mid) = viewer.audio_mid else {
        return;
    };
    let name = viewer.name();
    let Some(writer) = viewer.rtc.writer(mid) else {
        eprintln!("[encode-poc] {name} mid {mid} (áudio) sem writer: a mídia não é de envio");
        return;
    };
    let opus = writer
        .payload_params()
        .find(|params| params.spec().codec == Codec::Opus)
        .map(|params| params.pt());
    match opus {
        Some(pt) => viewer.audio_pt = Some(pt),
        None => eprintln!(
            "[encode-poc] aviso: o str0m não aceitou Opus de {name} em mid={mid}; segue só com vídeo"
        ),
    }
}

fn ice_kind_name(kind: CandidateKind) -> &'static str {
    match kind {
        CandidateKind::Host => "host",
        CandidateKind::ServerReflexive => "srflx",
        CandidateKind::Relayed => "relay",
        CandidateKind::PeerReflexive => "prflx",
    }
}

const PICTURE_REPAIR: Duration = Duration::from_secs(5);
const PICTURE_DROP: Duration = Duration::from_secs(12);
/// Fila de vídeo considerada vazia: até dois pacotes.
const DRAINED_BYTES: usize = 2_400;
/// Prazo para a fila presa sair antes de pedir o quadro completo mesmo assim.
const DRAIN_LIMIT: Duration = Duration::from_secs(2);
const DISCONNECT_GRACE: Duration = Duration::from_secs(8);
const REOFFER_LIMIT: u32 = 6;

struct PendingReoffer {
    peer: String,
    attempts: u32,
    at: Instant,
}

/// Queda de rede, timeout ou imagem que não voltou. Quem saiu da sala não entra aqui.
fn recoverable_disconnect(why: &str) -> bool {
    // `sem_conexao` costuma ser timeout de 15 s na primeira negociação; deixa
    // o navegador reoferecer em vez do str0m mandar outra offer por cima.
    // `sem_answer`: a offer do host se perdeu; ninguém do outro lado vai reoferecer.
    matches!(why, "desconectou" | "sem imagem" | "sem_answer")
        || why.starts_with("udp:")
        || why.starts_with("str0m")
}

/// A primeira oferta nova sai na hora: os 8 s de `DISCONNECT_GRACE` já passaram.
/// Depois espera 8 s, 16 s e 32 s. Acima de seis, para.
fn next_reoffer(attempts: u32, now: Instant) -> Option<(u32, Instant)> {
    if attempts >= REOFFER_LIMIT {
        return None;
    }
    let next = attempts + 1;
    let wait = match next {
        1 => Duration::ZERO,
        2 => DISCONNECT_GRACE,
        3 => DISCONNECT_GRACE * 2,
        _ => DISCONNECT_GRACE * 4,
    };
    Some((next, now + wait))
}

#[derive(Debug)]
enum CaptureSizePlan {
    Keep,
    Open,
    Recreate { from_w: u32, from_h: u32, to_w: u32, to_h: u32 },
}

fn capture_size_plan(current: Option<(u32, u32)>, next: (u32, u32)) -> CaptureSizePlan {
    match current {
        None => CaptureSizePlan::Open,
        Some(size) if size == next => CaptureSizePlan::Keep,
        Some((from_w, from_h)) => CaptureSizePlan::Recreate {
            from_w,
            from_h,
            to_w: next.0,
            to_h: next.1,
        },
    }
}

struct PictureWatch {
    connected_for: Duration,
    awaiting_key: bool,
    has_media: bool,
    repairs: u8,
}

enum PictureAction {
    Wait,
    Keyframe,
    Drop,
}

fn picture_action(watch: PictureWatch) -> PictureAction {
    let stuck = watch.awaiting_key || !watch.has_media;
    if !stuck {
        return PictureAction::Wait;
    }
    if watch.connected_for >= PICTURE_DROP && watch.repairs >= 1 {
        PictureAction::Drop
    } else if watch.connected_for >= PICTURE_REPAIR && watch.repairs == 0 {
        PictureAction::Keyframe
    } else {
        PictureAction::Wait
    }
}

fn usable_srflx(addr: SocketAddr, hosts: &[SocketAddr]) -> bool {
    addr.port() != 0
        && !hosts.contains(&addr)
        && !addr.ip().is_loopback()
        && !addr.ip().is_unspecified()
}

fn dedupe_ice(lines: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    lines
        .into_iter()
        .filter(|line| !line.is_empty() && seen.insert(line.clone()))
        .collect()
}

fn ice_kind_token(line: &str) -> &str {
    line.split_whitespace()
        .skip_while(|part| *part != "typ")
        .nth(1)
        .unwrap_or("")
}

/// Host, depois srflx, depois relay. Dentro de cada tipo, a ordem de chegada fica.
fn order_ice(lines: Vec<String>) -> Vec<String> {
    let mut host = Vec::new();
    let mut srflx = Vec::new();
    let mut relay = Vec::new();
    let mut other = Vec::new();
    for line in dedupe_ice(lines) {
        match ice_kind_token(&line) {
            "host" => host.push(line),
            "srflx" => srflx.push(line),
            "relay" => relay.push(line),
            _ => other.push(line),
        }
    }
    host.extend(srflx);
    host.extend(relay);
    host.extend(other);
    host
}

fn video_mline_mid(sdp: &str) -> Option<String> {
    let mut video = false;
    for line in sdp.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("m=") {
            video = rest.starts_with("video");
            continue;
        }
        if video {
            if let Some(mid) = line.strip_prefix("a=mid:") {
                return Some(mid.trim().to_string());
            }
        }
    }
    None
}

fn ice_protocol_name(protocol: &impl fmt::Debug) -> String {
    let name = format!("{protocol:?}").to_ascii_lowercase();
    if name.contains("tcp") {
        "tcp".to_string()
    } else {
        "udp".to_string()
    }
}

fn local_ice_kind(
    addr: SocketAddr,
    host: SocketAddr,
    srflx: Option<SocketAddr>,
    relay: Option<SocketAddr>,
    hosts: &[SocketAddr],
) -> &'static str {
    if relay == Some(addr) {
        "relay"
    } else if addr == host || hosts.contains(&addr) {
        "host"
    } else if srflx == Some(addr) {
        "srflx"
    } else {
        "prflx"
    }
}

fn remote_ice_kind(addr: SocketAddr, known: &[(SocketAddr, &'static str)]) -> &'static str {
    known
        .iter()
        .find(|(candidate, _)| *candidate == addr)
        .map(|(_, kind)| *kind)
        .unwrap_or("prflx")
}

fn is_mdns_candidate(line: &str) -> bool {
    line.split_whitespace().nth(4).is_some_and(|host| host.ends_with(".local"))
}

/// Traduzir `*.local` espera a rede: de outra casa o nome não existe, e a espera leva 1 a
/// 2 s. No laço do str0m isso parava a live de todos sempre que alguém entrava.
fn resolve_mdns_candidate(viewer: ViewerId, line: String, resolved: Sender<(ViewerId, String)>) {
    let spawned = thread::Builder::new().name("mdns-ice".into()).spawn(move || {
        let literal = literal_mdns_candidate(&line);
        // Sem tradução o candidato não serve: o ICE segue pelos outros.
        if !is_mdns_candidate(&literal) {
            let _ = resolved.send((viewer, literal));
        }
    });
    if let Err(err) = spawned {
        eprintln!("[encode-poc] thread do candidato .local: {err}");
    }
}

/// O Brave e o celular anunciam o host como `*.local`. O str0m só aceita IP.
fn literal_mdns_candidate(line: &str) -> String {
    let mut parts: Vec<String> = line.split_whitespace().map(str::to_string).collect();
    if parts.len() < 6 || !parts[4].ends_with(".local") {
        return line.to_string();
    }
    let Ok(port) = parts[5].parse::<u16>() else {
        return line.to_string();
    };
    let Some(ip) = (parts[4].as_str(), port)
        .to_socket_addrs()
        .ok()
        .and_then(|mut addrs| addrs.next())
        .map(|addr| addr.ip())
    else {
        return line.to_string();
    };
    parts[4] = ip.to_string();
    parts.join(" ")
}

fn prefer_lan(ips: impl IntoIterator<Item = Ipv4Addr>) -> Vec<Ipv4Addr> {
    let mut private = Vec::new();
    let mut other = Vec::new();
    for ip in ips {
        let [a, b, _, _] = ip.octets();
        let link_local = a == 169 && b == 254;
        if ip.is_loopback() || ip.is_unspecified() || link_local {
            continue;
        }
        let lan = a == 10 || (a == 172 && (16..32).contains(&b)) || (a == 192 && b == 168);
        if lan {
            private.push(ip);
        } else {
            other.push(ip);
        }
    }
    private.extend(other);
    private
}

pub fn announced_udp_hosts(bound: SocketAddr) -> Vec<SocketAddr> {
    announced_hosts(bound)
}

fn announced_hosts(bound: SocketAddr) -> Vec<SocketAddr> {
    if !bound.ip().is_unspecified() {
        return vec![bound];
    }
    let port = bound.port();
    let localhost = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    let mut hosts = vec![localhost];
    for ip in prefer_lan(interface_ipv4s()) {
        let addr = SocketAddr::new(IpAddr::V4(ip), port);
        if addr != localhost {
            hosts.push(addr);
        }
    }
    hosts
}

/// IPv4 das interfaces ativas, no Linux, pelo `getifaddrs`.
#[cfg(not(windows))]
fn interface_ipv4s() -> Vec<Ipv4Addr> {
    let mut ips = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: `getifaddrs` preenche `head` com uma lista que é liberada por `freeifaddrs`
    // no fim desta função; nenhum ponteiro da lista é usado depois disso.
    if unsafe { libc::getifaddrs(&mut head) } != 0 {
        return ips;
    }
    let mut cursor = head;
    while !cursor.is_null() {
        // SAFETY: cada nó da lista é válido até `freeifaddrs`.
        let entry = unsafe { &*cursor };
        let up = entry.ifa_flags & (libc::IFF_UP as u32) != 0;
        if up && !entry.ifa_addr.is_null() {
            // SAFETY: `sa_family` está em todo `sockaddr`, então a leitura é válida.
            let family = unsafe { (*entry.ifa_addr).sa_family } as libc::c_int;
            if family == libc::AF_INET {
                // SAFETY: a família é AF_INET, então o endereço é um `sockaddr_in`.
                let v4 = unsafe { &*(entry.ifa_addr as *const libc::sockaddr_in) };
                ips.push(Ipv4Addr::from(u32::from_be(v4.sin_addr.s_addr)));
            }
        }
        cursor = entry.ifa_next;
    }
    // SAFETY: `head` veio de `getifaddrs` e não é mais usado.
    unsafe { libc::freeifaddrs(head) };
    ips
}

#[cfg(windows)]
fn interface_ipv4s() -> Vec<Ipv4Addr> {
    use windows::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
        IP_ADAPTER_ADDRESSES_LH,
    };
    use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};

    let mut size = 16 * 1024u32;
    let mut buffer = vec![0u8; size as usize];
    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let result = unsafe {
        GetAdaptersAddresses(
            AF_INET.0 as u32,
            flags,
            None,
            Some(buffer.as_mut_ptr().cast()),
            &mut size,
        )
    };
    if result != 0 {
        return Vec::new();
    }
    let mut ips = Vec::new();
    let mut adapter = buffer.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
    while !adapter.is_null() {
        let current = unsafe { &*adapter };
        if current.OperStatus == IfOperStatusUp {
            let mut unicast = current.FirstUnicastAddress;
            while !unicast.is_null() {
                let address = unsafe { &*unicast };
                let sockaddr = address.Address.lpSockaddr;
                if !sockaddr.is_null()
                    && address.Address.iSockaddrLength as usize >= std::mem::size_of::<SOCKADDR_IN>()
                    && unsafe { (*sockaddr).sa_family } == AF_INET
                {
                    let v4 = unsafe { &*(sockaddr as *const SOCKADDR_IN) };
                    let bytes = unsafe { v4.sin_addr.S_un.S_un_b };
                    ips.push(Ipv4Addr::new(bytes.s_b1, bytes.s_b2, bytes.s_b3, bytes.s_b4));
                }
                unicast = address.Next;
            }
        }
        adapter = current.Next;
    }
    ips
}

#[cfg(windows)]
fn allow_inbound_udp() {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let name = "Telinha do Botecao";
    let program = format!("program={}", exe.display());
    let rule = format!("name={name}");
    let run = |args: &[&str]| {
        Command::new("netsh")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    };
    // A regra antiga só sai depois de a nova entrar. Sem administrador o `add`
    // falha; apagar antes deixava o UDP de entrada fechado para todo mundo.
    match run(&[
        "advfirewall",
        "firewall",
        "add",
        "rule",
        &rule,
        "dir=in",
        "action=allow",
        "protocol=UDP",
        &program,
        "profile=any",
        "enable=yes",
    ]) {
        Ok(output) if output.status.success() => {
            eprintln!("[encode-poc] firewall liberou o UDP deste app para a rede local");
        }
        Ok(output) => {
            let text = format!(
                "{} {}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            match firewall_add_result(false, &text) {
                FirewallAdd::Kept => {
                    eprintln!("[encode-poc] firewall já tinha a regra de UDP; ela permanece");
                }
                FirewallAdd::Refused => eprintln!(
                    "[encode-poc] o firewall não liberou o UDP ({}); a regra anterior, se existia, permanece",
                    text.trim()
                ),
                FirewallAdd::Added => {}
            }
        }
        Err(err) => eprintln!("[encode-poc] firewall: {err}"),
    }
}

/// No Linux não há regra de firewall para o app: o tráfego UDP segue como está.
#[cfg(not(windows))]
fn allow_inbound_udp() {}

enum FirewallAdd {
    Added,
    Kept,
    Refused,
}

fn firewall_add_result(success: bool, text: &str) -> FirewallAdd {
    if success {
        return FirewallAdd::Added;
    }
    let lower = text.to_ascii_lowercase();
    if lower.contains("already exists")
        || lower.contains("já existe")
        || lower.contains("ja existe")
    {
        FirewallAdd::Kept
    } else {
        FirewallAdd::Refused
    }
}

fn push_remote_ice(viewer: &mut Viewer, line: &str, resolved: &Sender<(ViewerId, String)>) {
    if is_mdns_candidate(line) {
        resolve_mdns_candidate(viewer.id, line.to_string(), resolved.clone());
        return;
    }
    let candidate = match Candidate::from_sdp_string(line) {
        Ok(candidate) => candidate,
        Err(err) => {
            eprintln!(
                "[encode-poc] {} candidato recusado: {err}",
                viewer.name()
            );
            return;
        }
    };
    viewer
        .remote_ice
        .push((candidate.addr(), ice_kind_name(candidate.kind())));
    viewer.rtc.add_remote_candidate(candidate);
}

/// Quem vira retransmissor tem por instantes duas sessões: a da tela e a do nó relay. Answer
/// e ICE são sempre da última offer.
fn newest_session<'a>(viewers: &'a mut [Viewer], peer: &str) -> Option<&'a mut Viewer> {
    viewers
        .iter_mut()
        .filter(|viewer| viewer.gone.is_none() && viewer.key.as_deref() == Some(peer))
        .max_by_key(|viewer| viewer.id)
}

/// Com árvore: quem já tem uma sessão conectada há mais de 3 s e pede de novo ficou sem vídeo.
/// A sessão nova abre ao lado, e a antiga sai quando o ICE dela cair.
const RENEW_AFTER: Duration = Duration::from_secs(3);

fn wants_renewal(viewers: &[Viewer], peer: &str, now: Instant) -> bool {
    let mut sessions = viewers
        .iter()
        .filter(|viewer| viewer.gone.is_none() && viewer.key.as_deref() == Some(peer));
    sessions
        .next()
        .and_then(|viewer| viewer.connected_at)
        .is_some_and(|at| now.saturating_duration_since(at) >= RENEW_AFTER)
        && sessions.next().is_none()
}

/// Fica só a sessão conectada mais nova do peer.
fn close_replaced_sessions(state: &mut RtcLoop, viewers: &mut Vec<Viewer>, peer: &str, now: Instant) {
    let live = |viewer: &Viewer| {
        viewer.key.as_deref() == Some(peer) && viewer.gone.is_none() && viewer.connected_at.is_some()
    };
    let Some(newest) = viewers.iter().filter(|viewer| live(viewer)).map(|viewer| viewer.id).max() else {
        return;
    };
    while let Some(index) = viewers.iter().position(|viewer| live(viewer) && viewer.id != newest) {
        let old = viewers.remove(index);
        state.close(old, now, "relay-tree-ready");
    }
}

/// Abre os envios que cabem agora.
fn open_waiting(state: &mut RtcLoop, viewers: &mut Vec<Viewer>, now: Instant) {
    loop {
        let open = || viewers.iter().filter(|viewer| !viewer.local_preview && viewer.gone.is_none());
        let active = open().count();
        let people = open().map(|viewer| viewer.key.as_deref()).collect::<HashSet<_>>().len();
        let Some(next) = state.slots.as_mut().and_then(|slots| slots.next(active, people, now)) else {
            return;
        };
        let left = state.slots.as_ref().map_or(0, HostSlots::waiting);
        eprintln!("[encode-poc] slot para {} ativos={} na_fila={left}", next.peer, active + 1);
        if let Err(err) = state.originate_with_identity(viewers, &next.peer, now, next.transmission_id, next.link_id) {
            eprintln!("[encode-poc] offer recusada para {}: {err}", next.peer);
        }
    }
}

/// O espectador que o plano pôs como retransmissor pediu a live de novo: é o nó relay dele
/// pedindo a própria conexão. A da tela continua até ele fechá-la, para não haver corte.
fn wants_node_session(viewers: &[Viewer], relay_parents: &HashMap<String, String>, peer: &str) -> bool {
    let mut sessions = viewers
        .iter()
        .filter(|viewer| viewer.gone.is_none() && viewer.key.as_deref() == Some(peer));
    relay_parents.values().any(|parent| parent == peer)
        && sessions.next().is_some_and(|viewer| viewer.connected_at.is_some())
        && sessions.next().is_none()
}

fn viewer_index_for_peer(viewers: &[Viewer], peer: &str) -> Option<usize> {
    viewers
        .iter()
        .position(|viewer| viewer.key.as_deref() == Some(peer))
}

/// Fecha e remove a sessão de um espectador identificado pelo `peer_id` da sala.
fn remove_viewer_for_peer(
    state: &mut RtcLoop,
    viewers: &mut Vec<Viewer>,
    peer: &str,
    now: Instant,
    why: &str,
    reoffer_attempts: &mut HashMap<String, u32>,
    reoffers: &mut Vec<PendingReoffer>,
    may_reoffer: bool,
) {
    reoffers.retain(|item| item.peer != peer);
    reoffer_attempts.remove(peer);
    let Some(index) = viewer_index_for_peer(viewers, peer) else {
        return;
    };
    let viewer = viewers.remove(index);
    while let Some(index) = viewer_index_for_peer(viewers, peer) {
        let extra = viewers.remove(index);
        state.close(extra, now, why);
    }
    if why.starts_with("relay-tree") || why.starts_with("relay-") {
        eprintln!("[encode-poc] troca de rota peer={peer} motivo={why}");
    }
    state.close(viewer, now, why);
    if !may_reoffer || !recoverable_disconnect(why) {
        return;
    }
    let attempts = reoffer_attempts.get(peer).copied().unwrap_or(0);
    match next_reoffer(attempts, now) {
        Some((next, at)) => {
            reoffer_attempts.insert(peer.to_string(), next);
            eprintln!(
                "[encode-poc] reoffer para {peer} tentativa={next} em {}s",
                at.saturating_duration_since(now).as_secs()
            );
            reoffers.push(PendingReoffer {
                peer: peer.to_string(),
                attempts: next,
                at,
            });
        }
        None => eprintln!(
            "[encode-poc] {peer} ficou sem reconexão depois de {REOFFER_LIMIT} ofertas"
        ),
    }
}

fn answer_has_mid(sdp: &str, mid: &str) -> bool {
    sdp.lines().any(|line| line.trim().strip_prefix("a=mid:") == Some(mid))
}

/// Marca o direto como provisório até o relay entregar. `false` se o plano não dá pai ao peer.
fn open_direct_until_relay_delivers(
    pending: &mut HashMap<String, PendingRelayDisconnect>,
    relay_parents: &HashMap<String, String>,
    peer: &str,
    now: Instant,
) -> bool {
    let Some(parent) = relay_parents.get(peer) else {
        return false;
    };
    pending.insert(
        peer.to_string(),
        PendingRelayDisconnect { relay_parent: parent.clone(), since: now },
    );
    true
}

/// O plano novo devolveu o peer ao direto (ou desmontou a árvore): o corte que o plano
/// anterior deixou pendente não vale mais. Sem isso, o host derrubava o único envio.
fn cancel_stale_disconnects(
    pending: &mut HashMap<String, PendingRelayDisconnect>,
    allowed_direct: Option<&HashSet<String>>,
) {
    pending.retain(|peer, _| {
        let keep = allowed_direct.is_some_and(|allowed| !allowed.contains(peer));
        if !keep {
            eprintln!("[encode-poc] troca de rota peer={peer} motivo=relay-tree cancelada: plano novo é direto");
        }
        keep
    });
}

/// Espectador com troca de rota pendente fechou o direto: a migração para o relay terminou.
fn relay_switch_completed_by_viewer(
    pending: &mut HashMap<String, PendingRelayDisconnect>,
    peer: &str,
) -> bool {
    pending.remove(peer).is_some()
}

fn purge_failed_viewers(
    state: &mut RtcLoop,
    viewers: &mut Vec<Viewer>,
    now: Instant,
    reoffer_attempts: &mut HashMap<String, u32>,
    reoffers: &mut Vec<PendingReoffer>,
) {
    while let Some(index) = viewers
        .iter()
        .position(|viewer| viewer.gone.is_some() || !viewer.rtc.is_alive())
    {
        let viewer = viewers.remove(index);
        let why = viewer
            .gone
            .clone()
            .unwrap_or_else(|| "desconectou".to_string());
        // A prévia reconecta pela própria janela; a sala não sabe quem ela é.
        let peer = viewer.key.clone().filter(|_| !viewer.local_preview);
        state.close(viewer, now, &why);
        // O espectador só larga o direto depois que o relay entrega quadros
        // (troca sem corte): com a troca pendente, fechar o direto conclui a
        // migração. Reofertar aqui abriria um direto concorrente com o relay.
        if let Some(peer) = peer.as_deref() {
            if relay_switch_completed_by_viewer(&mut state.pending_relay_disconnects, peer) {
                eprintln!("[encode-poc] troca de rota peer={peer} motivo=relay-tree-ready origem=espectador");
                continue;
            }
        }
        let Some(peer) = peer.filter(|_| recoverable_disconnect(&why)) else {
            continue;
        };
        // O nó relay do mesmo espectador já tem a sessão dele: esta era a conexão antiga da tela.
        if viewers.iter().any(|other| {
            other.gone.is_none() && !other.local_preview && other.key.as_deref() == Some(peer.as_str())
        }) {
            continue;
        }
        let attempts = reoffer_attempts.get(&peer).copied().unwrap_or(0);
        match next_reoffer(attempts, now) {
            Some((next, at)) => {
                reoffer_attempts.insert(peer.clone(), next);
                eprintln!(
                    "[encode-poc] reoffer para {peer} tentativa={next} em {}s",
                    at.saturating_duration_since(now).as_secs()
                );
                reoffers.push(PendingReoffer {
                    peer,
                    attempts: next,
                    at,
                });
            }
            None => eprintln!(
                "[encode-poc] {peer} ficou sem reconexão depois de {REOFFER_LIMIT} ofertas"
            ),
        }
    }
}

/// Aceita uma offer. Com `key` igual ao de um espectador que já está na sala, a offer
/// substitui a conexão dele (não ocupa outra vaga); a antiga só sai depois de a nova ser
/// aceita, para uma offer recusada não derrubar quem já assiste.
fn admit(
    state: &mut RtcLoop,
    viewers: &mut Vec<Viewer>,
    sdp: &str,
    key: Option<&str>,
    now: Instant,
) -> Result<String, String> {
    let old = key.and_then(|peer| {
        viewers
            .iter()
            .position(|viewer| viewer.gone.is_none() && viewer.key.as_deref() == Some(peer))
    });
    let replaces_room_viewer = old.is_some_and(|index| !viewers[index].local_preview);
    let room = room_viewers(viewers) - usize::from(replaces_room_viewer);
    let (viewer, answer) = state.accept(sdp, key, now, room)?;
    eprintln!(
        "[encode-poc] offer aceita espectador={} id={} candidato={} na_sala={}",
        viewer.name(),
        key.unwrap_or("-"),
        state.local,
        room + 1
    );
    if let Some(index) = old {
        let replaced = viewers.remove(index);
        eprintln!(
            "[encode-poc] espectador {} substituído por {} (mesmo id)",
            replaced.name(),
            viewer.name()
        );
        state.close(replaced, now, "substituido");
    }
    viewers.push(viewer);
    Ok(answer)
}

fn rtc_loop(
    mut state: RtcLoop,
    offers: Receiver<OfferRequest>,
    signal: Receiver<ToRtc>,
    units: Arc<VideoUnitQueue>,
    audio_units: Option<Receiver<AudioUnit>>,
    done: Arc<AtomicBool>,
) -> RtcSummary {
    let _timer = TimerPeriod::begin();
    let mut viewers: Vec<Viewer> = Vec::new();
    let mut reoffers: Vec<PendingReoffer> = Vec::new();
    let mut reoffer_attempts: HashMap<String, u32> = HashMap::new();
    let mut next_log = Instant::now() + Duration::from_secs(1);
    let mut last_stats = Instant::now();
    let mut second = 0u64;
    let mut previous = state.snapshot();
    let mut viewer_seen = false;

    let mut pulse = LoopPulse::start();
    while !done.load(Ordering::SeqCst) && !STOP.load(Ordering::SeqCst) {
        pulse.beat();
        let now = Instant::now();
        while let Ok(request) = offers.try_recv() {
            match admit(
                &mut state,
                &mut viewers,
                &request.sdp,
                request.viewer_id.as_deref(),
                now,
            ) {
                Ok(answer) => {
                    if let Some(peer) = request.viewer_id.as_deref() {
                        reoffer_attempts.remove(peer);
                        reoffers.retain(|item| item.peer != peer);
                    }
                    let _ = request.reply.send(Ok(answer));
                }
                Err(err) => {
                    eprintln!("[encode-poc] offer recusada: {err}");
                    let _ = request.reply.send(Err(err));
                }
            }
        }
        while let Ok(message) = signal.try_recv() {
            match message {
                ToRtc::Watch { peer, transmission_id, link_id } => {
                    let has_session = viewers
                        .iter()
                        .any(|viewer| viewer.gone.is_none() && viewer.key.as_deref() == Some(peer.as_str()));
                    if state.slots.is_some() && !has_session {
                        // Quem o plano pôs atrás de um relay recebe daqui só até ele entregar.
                        let orphan = open_direct_until_relay_delivers(
                            &mut state.pending_relay_disconnects,
                            &state.relay_parents,
                            &peer,
                            now,
                        );
                        let trunk = state.allowed_direct.as_ref().is_some_and(|allow| allow.contains(&peer));
                        reoffers.retain(|item| item.peer != peer);
                        reoffer_attempts.remove(&peer);
                        if let Some(slots) = state.slots.as_mut() {
                            slots.request(&peer, trunk, now, transmission_id, link_id);
                            if orphan || trunk {
                                slots.hurry(&peer, now);
                            }
                        }
                        continue;
                    }
                    if state.slots.is_none() && !state.peer_allowed_direct(&peer) {
                        // Quem pede está sem imagem: abre o direto já com o corte pendente. O
                        // espectador o larga quando o relay entregar; se o elo falhar, não
                        // houve tela preta no meio.
                        if !open_direct_until_relay_delivers(
                            &mut state.pending_relay_disconnects,
                            &state.relay_parents,
                            &peer,
                            now,
                        ) {
                            eprintln!("[encode-poc] {peer} fora do plano; o host não abre conexão direta");
                            continue;
                        }
                        eprintln!("[encode-poc] {peer} atrás de relay; direto até o relay entregar");
                    }
                    if wants_node_session(&viewers, &state.relay_parents, &peer)
                        || (state.slots.is_some() && wants_renewal(&viewers, &peer, now))
                    {
                        eprintln!("[encode-poc] {peer} pediu outra conexão; a nova abre ao lado da atual");
                        if let Err(err) = state.originate_session(&mut viewers, &peer, now, transmission_id, link_id, true) {
                            eprintln!("[encode-poc] offer recusada para {peer}: {err}");
                        }
                        continue;
                    }
                    let existing = viewers
                        .iter()
                        .find(|viewer| viewer.gone.is_none() && viewer.key.as_deref() == Some(peer.as_str()));
                    let offer_stale = existing.is_some_and(|viewer| {
                        viewer.pending_offer.is_some()
                            && now.saturating_duration_since(viewer.created_at) >= OFFER_TIMEOUT
                    });
                    if let Some(viewer) = existing {
                        if viewer.pending_offer.is_some() && !offer_stale {
                            eprintln!(
                                "[encode-poc] {peer} espera answer da offer atual; sem reoffer"
                            );
                        } else if !viewer.pending_offer.is_some() {
                            eprintln!("[encode-poc] {peer} já tem sessão; a offer atual continua");
                        }
                    }
                    if existing.is_none() || offer_stale {
                        reoffers.retain(|item| item.peer != peer);
                        reoffer_attempts.remove(&peer);
                        if let Err(err) = state.originate_with_identity(&mut viewers, &peer, now, transmission_id, link_id) {
                            eprintln!("[encode-poc] offer recusada para {peer}: {err}");
                        }
                    }
                }
                ToRtc::Answer {
                    peer,
                    sdp,
                    sinal,
                } => {
                    crate::native_stream::sinal_trace::log(
                        "host",
                        sinal,
                        &format!("answer recebida peer={peer}"),
                    );
                    state.accept_remote_answer(&mut viewers, &peer, &sdp, sinal);
                    reoffer_attempts.remove(&peer);
                    reoffers.retain(|item| item.peer != peer);
                    state.relay_negotiation_retries.remove(&peer);
                }
                ToRtc::Ice { peer, candidate } => {
                    state.add_remote_ice(&mut viewers, &peer, &candidate)
                }
                ToRtc::Left { peer } => {
                    if let Some(slots) = state.slots.as_mut() {
                        slots.remove(&peer);
                    }
                    remove_viewer_for_peer(
                        &mut state,
                        &mut viewers,
                        &peer,
                        now,
                        "saiu",
                        &mut reoffer_attempts,
                        &mut reoffers,
                        false,
                    );
                }
                ToRtc::UpdateRelayTree {
                    allowed_direct_peers,
                    pending_disconnects,
                } => {
                    // Só quem transmite com a árvore ligada manda planos.
                    state.slots.get_or_insert_with(HostSlots::default);
                    state.allowed_direct =
                        allowed_direct_peers.map(|peers| peers.into_iter().collect());
                    cancel_stale_disconnects(&mut state.pending_relay_disconnects, state.allowed_direct.as_ref());
                    state.relay_parents = pending_disconnects.iter().cloned().collect();
                    for (peer, relay_parent) in pending_disconnects {
                        if viewer_index_for_peer(&viewers, &peer).is_none() {
                            continue;
                        }
                        state
                            .pending_relay_disconnects
                            .entry(peer.clone())
                            .or_insert_with(|| {
                                eprintln!(
                                    "[encode-poc] troca de rota peer={peer} motivo=relay-tree pendente pai={relay_parent}"
                                );
                                PendingRelayDisconnect {
                                    relay_parent,
                                    since: now,
                                }
                            });
                    }
                }
                ToRtc::RelayPathReady { peer } => {
                    if let Some(slots) = state.slots.as_mut() {
                        slots.remove(&peer);
                    }
                    if state.slots.is_some() && !state.relay_parents.contains_key(&peer) {
                        // Tronco: o nó dele já alimenta a tela e a conexão de antes sobra.
                        close_replaced_sessions(&mut state, &mut viewers, &peer, now);
                    } else if state.pending_relay_disconnects.remove(&peer).is_some() {
                        remove_viewer_for_peer(
                            &mut state,
                            &mut viewers,
                            &peer,
                            now,
                            "relay-tree-ready",
                            &mut reoffer_attempts,
                            &mut reoffers,
                            false,
                        );
                    }
                }
                ToRtc::LocalPreview { key, sdp, reply } => {
                    let answer = admit(&mut state, &mut viewers, &sdp, Some(&key), now);
                    if let Err(err) = &answer {
                        eprintln!("[encode-poc] prévia local recusada: {err}");
                    }
                    let _ = reply.send(answer);
                }
                ToRtc::RelayKeyframeRequest { peer } => {
                    if let Some(viewer) = viewers
                        .iter()
                        .find(|viewer| viewer.key.as_deref() == Some(peer.as_str()))
                    {
                        state.gate.request_immediate(viewer.id, IdrReason::Pli);
                    }
                }
            }
        }

        open_waiting(&mut state, &mut viewers, now);
        state.counters.uploads.store(
            viewers.iter().filter(|viewer| !viewer.local_preview && viewer.gone.is_none()).count() as u64,
            Ordering::Relaxed,
        );

        if viewers.is_empty() {
            units.drain_all();
            if let Some(audio_rx) = audio_units.as_ref() {
                while audio_rx.try_recv().is_ok() {}
            }
            thread::sleep(SOCKET_WAIT_MAX);
        } else {
            for unit in units.take_all() {
                state.write(&mut viewers, unit, Instant::now());
            }
            // O áudio vai antes do passo do socket e depois do vídeo; é leve (50 pacotes
            // por segundo por espectador) e não passa por pacer.
            if let Some(audio_rx) = audio_units.as_ref() {
                while let Ok(unit) = audio_rx.try_recv() {
                    state.write_audio(&mut viewers, unit, Instant::now());
                }
            }
            state.take_resolved_ice(&mut viewers);
            state.step(&mut viewers);
        }

        let now = Instant::now();
        for viewer in viewers.iter_mut() {
            if viewer.connected_at.is_some() || viewer.gone.is_some() {
                continue;
            }
            let age = now.saturating_duration_since(viewer.created_at);
            if viewer.pending_offer.is_some() {
                if viewer.key.is_some() && age >= ANSWER_TIMEOUT {
                    viewer.gone = Some("sem_answer".to_string());
                }
            } else if age >= CONNECT_TIMEOUT {
                viewer.gone = Some("sem_conexao".to_string());
            }
        }
        if state.allowed_direct.is_some() {
            let timed_out: Vec<String> = state
                .pending_relay_disconnects
                .iter()
                .filter(|(_, pending)| {
                    now.saturating_duration_since(pending.since) >= RELAY_MIGRATION_TIMEOUT
                })
                .map(|(peer, _)| peer.clone())
                .collect();
            for peer in timed_out {
                state.pending_relay_disconnects.remove(&peer);
                eprintln!(
                    "[encode-poc] troca de rota peer={peer} motivo=relay-tree-timeout mantém-direto"
                );
            }
        }
        if state.allowed_direct.is_some() {
            let mut retry_peers: Vec<(String, u32)> = Vec::new();
            for viewer in viewers.iter() {
                let Some(peer) = viewer.key.as_deref() else {
                    continue;
                };
                if viewer.connected_at.is_some() || viewer.gone.is_some() {
                    continue;
                }
                if viewer.pending_offer.is_none() {
                    continue;
                }
                let Some(allow) = state.allowed_direct.as_ref() else {
                    continue;
                };
                if !allow.contains(peer) {
                    continue;
                }
                let attempts = state.relay_negotiation_retries.get(peer).copied().unwrap_or(0);
                if attempts >= RELAY_NEGOTIATION_RETRY_MAX {
                    continue;
                }
                let due = viewer.created_at + RELAY_NEGOTIATION_RETRY * (attempts + 1);
                if now >= due {
                    retry_peers.push((peer.to_string(), attempts + 1));
                }
            }
            for (peer, attempt) in retry_peers {
                state.relay_negotiation_retries.insert(peer.clone(), attempt);
                eprintln!("[encode-poc] relay reoffer para {peer} tentativa={attempt}");
                if let Err(err) = state.reoriginate_peer(&mut viewers, &peer, now, "relay-reoffer") {
                    eprintln!("[encode-poc] relay reoffer recusada para {peer}: {err}");
                }
            }
        }
        purge_failed_viewers(
            &mut state,
            &mut viewers,
            now,
            &mut reoffer_attempts,
            &mut reoffers,
        );
        let due = std::mem::take(&mut reoffers);
        for item in due {
            if item.at > now {
                reoffers.push(item);
                continue;
            }
            if viewers.iter().any(|viewer| {
                viewer.gone.is_none() && viewer.key.as_deref() == Some(item.peer.as_str())
            }) {
                reoffer_attempts.remove(&item.peer);
                continue;
            }
            if state
                .allowed_direct
                .as_ref()
                .is_some_and(|allow| !allow.contains(&item.peer))
            {
                reoffer_attempts.remove(&item.peer);
                continue;
            }
            eprintln!(
                "[encode-poc] reoffer para {} tentativa={} (sala continua)",
                item.peer, item.attempts
            );
            if let Some(slots) = state.slots.as_mut() {
                slots.request(&item.peer, false, now, None, None);
                continue;
            }
            if let Err(err) = state.originate(&mut viewers, &item.peer, now) {
                eprintln!("[encode-poc] reoffer recusada para {}: {err}", item.peer);
            }
        }
        state.audio.active.store(
            viewers
                .iter()
                .any(|viewer| viewer.connected_at.is_some() && viewer.audio_pt.is_some()),
            Ordering::SeqCst,
        );
        state.govern(&mut viewers, now);
        state.request_keyframe(now);

        if now >= next_log {
            next_log += Duration::from_secs(1);
            if next_log < now {
                next_log = now + Duration::from_secs(1);
            }
            second += 1;
            let stats_now = Instant::now();
            let dt = stats_now.saturating_duration_since(last_stats);
            last_stats = stats_now;
            state.publish_stats(&viewers, &previous, dt);
            let snap = state.snapshot();
            let frame_delta = snap.frames.saturating_sub(previous.frames);
            let delivered_fps = frame_delta as f64 / dt.as_secs_f64().max(0.001);
            let samples = state.counters.encode_frame_samples.swap(0, Ordering::SeqCst);
            let encode_us = state.counters.encode_us_sum.swap(0, Ordering::SeqCst);
            let avg_encode_ms = if samples > 0 {
                encode_us as f64 / samples as f64 / 1000.0
            } else {
                0.0
            };
            let mut max_queue_ms = 0u64;
            let mut max_loss = 0f32;
            for viewer in viewers.iter() {
                if viewer.connected_at.is_none()
                    || viewer.gone.is_some()
                    || !state.drives_rate(viewer)
                {
                    continue;
                }
                if let Some(queue_ms) = viewer.queue_ms(now) {
                    max_queue_ms = max_queue_ms.max(queue_ms);
                }
                if let Some(loss) = viewer.loss {
                    max_loss = max_loss.max(loss);
                }
            }
            let applied_bps = state.counters.target_bps.load(Ordering::SeqCst);
            if let Some(new_fps) = state.fps.evaluate(
                now,
                FpsMetrics {
                    connected_viewers: state.receiving(),
                    delivered_fps,
                    avg_encode_ms,
                    max_queue_ms,
                    max_loss,
                    applied_bps,
                },
            ) {
                let old = state
                    .session
                    .target_fps
                    .swap(new_fps, Ordering::SeqCst);
                eprintln!("[encode-poc] fps_auto {old}->{new_fps}");
            }
            viewer_seen |= state.connected > 0;
            if viewer_seen {
                previous = state.log_second(second, &mut viewers, &previous);
            } else {
                previous = state.snapshot();
            }
        }
    }
    let now = Instant::now();
    for viewer in viewers.drain(..) {
        state.close(viewer, now, "fim");
    }
    state.finish()
}

static BOOT: Mutex<Option<Sender<Result<(), String>>>> = Mutex::new(None);

/// O app espera este aviso para saber se a sala aceitou a transmissão.
pub(crate) fn arm_boot(tx: Sender<Result<(), String>>) {
    *BOOT.lock().expect("boot") = Some(tx);
}

pub(crate) fn report_boot(result: Result<(), String>) {
    if let Some(tx) = BOOT.lock().expect("boot").take() {
        let _ = tx.send(result);
    }
}

fn nickname_or_default(nickname: &str) -> &str {
    let nickname = nickname.trim();
    if nickname.is_empty() { "Telinha" } else { nickname }
}

pub fn run_synthetic_host(
    session: Arc<Session>,
    config: &RunConfig,
    wake_tx: Sender<Wake>,
    wake_rx: Receiver<Wake>,
) -> Result<(), String> {
    let result = run_synthetic_session(session, config, wake_tx, wake_rx);
    if let Err(err) = &result {
        crate::native_stream::stats::set_pipeline_error(err);
        crate::native_stream::signal::emit_stream_error(err);
        report_boot(Err(err.clone()));
    }
    result
}

pub fn run(
    session: Arc<Session>,
    gpu: &Arc<Gpu>,
    config: &RunConfig,
    wake_tx: Sender<Wake>,
    wake_rx: Receiver<Wake>,
) -> Result<(), String> {
    let result = run_session(session, gpu, config, wake_tx, wake_rx);
    if let Err(err) = &result {
        crate::native_stream::stats::set_pipeline_error(err);
        crate::native_stream::signal::emit_stream_error(err);
        report_boot(Err(err.clone()));
    }
    result
}

fn run_synthetic_session(
    session: Arc<Session>,
    config: &RunConfig,
    wake_tx: Sender<Wake>,
    wake_rx: Receiver<Wake>,
) -> Result<(), String> {
    eprintln!("[encode-poc] transmissão sintética QA (H.264 embutido, 30 fps)");
    let media = MediaClock::start();
    let (audio_tx, audio_rx) = mpsc::channel();
    let audio_bps = i64::from(config.audio_kbps) * 1000;
    let audio_reserve_bps = rate::audio_reserve(audio_bps);
    let audio_handle = match config.audio {
        Some(_) => {
            let handle = audio::start_synthetic_silence(media, audio_tx, audio_bps)?;
            eprintln!(
                "[encode-poc] audio QA: {}; vídeo desconta {} kbps do alvo",
                handle.description,
                audio_reserve_bps / 1000
            );
            Some(handle)
        }
        None => None,
    };
    let audio_link = match &audio_handle {
        Some(handle) => AudioLink {
            enabled: true,
            reserve_bps: audio_reserve_bps,
            counters: Arc::clone(&handle.counters),
            active: Arc::clone(&handle.active),
        },
        None => AudioLink::default(),
    };
    let audio_rx = audio_handle.as_ref().map(|_| audio_rx);

    let socket = UdpSocket::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0))
        .map_err(|err| format!("UDP: {err}"))?;
    allow_inbound_udp();
    let (offer_tx, offer_rx) = mpsc::channel();
    let (signal_tx, signal_rx) = mpsc::channel();
    let (trickle_tx, trickle_rx) = mpsc::channel();
    if config.stage != Stage::Sala {
        return Err("transmissão sintética só vale na etapa sala".into());
    }
    drop(offer_tx);
    let (srflx, turn, trickle) = {
        let (srflx, srflx_error) = match crate::native_stream::stun::discover(&socket) {
            Ok(addr) => {
                eprintln!("[encode-poc] STUN stun.l.google.com:19302 -> srflx");
                (Some(addr), None)
            }
            Err(err) => {
                eprintln!("[encode-poc] srflx ausente: {err}");
                (None, Some(err))
            }
        };
        let turn_endpoint = super::turn::endpoint();
        let (turn, turn_error) = match super::turn::allocate(&socket) {
            Ok(allocation) => {
                eprintln!("[encode-poc] TURN ativo");
                (Some(allocation), None)
            }
            Err(err) => {
                eprintln!("[encode-poc] turn: unavailable ({err})");
                (None, Some(err))
            }
        };
        crate::native_stream::stats::set_path(
            srflx.is_some(),
            srflx_error,
            turn_endpoint.configured,
            turn.is_some(),
            turn_error,
        );
        if config.app_bridge {
            signal::serve_app(signal_tx, trickle_rx)?;
        } else if let Some(code) = config.room_code.as_deref() {
            signal::serve_room(
                &config.signal,
                code,
                nickname_or_default(&config.nickname),
                config.password.as_deref(),
                Some(config.client_id.as_str()).filter(|id| !id.is_empty()),
                signal_tx,
                trickle_rx,
            )?;
        } else {
            return Err("transmissão sintética precisa da sala".into());
        }
        (srflx, turn, Some(trickle_tx))
    };

    let counters = Arc::new(Counters::default());
    let start_bps = config.fixed_bitrate_bps.unwrap_or(rate::START_BPS);
    counters.target_bps.store(start_bps, Ordering::SeqCst);
    let video_units = Arc::new(VideoUnitQueue::default());
    let done = Arc::new(AtomicBool::new(false));
    eprintln!(
        "[encode-poc] encoder escolhido=synthetic-qa motivo=TELINHA_SYNTHETIC_HOST"
    );
    let rise_interval = rate::RISE_INTERVAL_MF;
    let session_rtc = Arc::clone(&session);
    let mut state = RtcLoop::new(
        wake_tx,
        Arc::clone(&counters),
        audio_link,
        socket,
        srflx,
        trickle,
        config.fixed_bitrate_bps,
        rise_interval,
        config.fps_mode,
        session_rtc,
    )?;
    session.target_fps.store(30, Ordering::SeqCst);
    state.turn = turn;
    if state.trickle.is_some() {
        state.srflx_keeper = Some(SrflxKeeper::start(Instant::now(), state.srflx));
    }
    eprintln!(
        "[encode-poc] candidato UDP na porta {} (endereço omitido); vídeo sintético 1280x720 @ 30 fps (SMPTE)",
        state.local.port()
    );
    let rtc_done = Arc::clone(&done);
    let units_rx = Arc::clone(&video_units);
    let rtc_thread =
        thread::spawn(move || rtc_loop(state, offer_rx, signal_rx, units_rx, audio_rx, rtc_done));

    let result = synthetic_encode_frames(&wake_rx, &video_units, &counters);
    done.store(true, Ordering::SeqCst);
    let summary = rtc_thread
        .join()
        .map_err(|_| "a thread do str0m parou de forma inesperada".to_string())?;
    let audio_totals = audio_handle.map(|handle| {
        let counters = Arc::clone(&handle.counters);
        handle.finish();
        counters
    });
    print_summary(&counters, &summary);
    if let Some(totals) = audio_totals {
        print_audio_summary(&totals, &summary.audio);
    }
    result
}

fn synthetic_encode_frames(
    wake: &Receiver<Wake>,
    units: &VideoUnitQueue,
    counters: &Counters,
) -> Result<(), String> {
    // QA em runner fraco: `TELINHA_SYNTHETIC_FPS` (5 a 30) reduz a cadência do vídeo sintético.
    let fps: u64 = std::env::var("TELINHA_SYNTHETIC_FPS")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map(|value| value.clamp(5, 30))
        .unwrap_or(30);
    let frame_ticks: u64 = 90_000 / fps;
    // `TELINHA_SYNTHETIC_STILL_AFTER_S`: a partir daí imita a tela parada, em que o encoder só
    // manda quadro a cada `STILL_REFRESH` ou quando alguém pede um IDR.
    let still_after = std::env::var("TELINHA_SYNTHETIC_STILL_AFTER_S")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map(Duration::from_secs);
    let mut moving_since: Option<Instant> = None;
    let mut asked_key = false;
    let mut last_sent = Instant::now();
    let access_units = crate::native_stream::synthetic_host::video_access_units();
    if access_units.is_empty() {
        return Err("fluxo H.264 sintético vazio".into());
    }
    crate::native_stream::stats::set_encoder("synthetic-qa");
    report_boot(Ok(()));
    let frame_period = Duration::from_nanos(1_000_000_000 / fps);
    let mut viewer = false;
    let mut index = 0usize;
    let mut rtp_ticks = 0u64;
    let mut next_frame = Instant::now();
    let mut parameter_sets = ParameterSets::default();
    loop {
        if STOP.load(Ordering::SeqCst) {
            break;
        }
        let wait = Duration::from_millis(10);
        match wake.recv_timeout(wait) {
            Ok(item) => match item {
                Wake::Viewers(count) => viewer = count > 0,
                Wake::ForceIdr | Wake::Keyframe(_) => (index, asked_key) = (0, true),
                _ => {}
            },
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        for item in wake.try_iter() {
            match item {
                Wake::Viewers(count) => viewer = count > 0,
                Wake::ForceIdr | Wake::Keyframe(_) => (index, asked_key) = (0, true),
                _ => {}
            }
        }
        if !viewer {
            next_frame = Instant::now();
            thread::sleep(Duration::from_millis(5));
            continue;
        }
        if Instant::now() < next_frame {
            continue;
        }
        next_frame += frame_period;
        let still = still_after.is_some_and(|after| moving_since.get_or_insert_with(Instant::now).elapsed() >= after);
        if still && !std::mem::take(&mut asked_key) && last_sent.elapsed() < STILL_REFRESH {
            rtp_ticks = rtp_ticks.saturating_add(frame_ticks);
            continue;
        }
        last_sent = Instant::now();
        let (data, key) = &access_units[index % access_units.len()];
        index += 1;
        let mut payload = data.clone();
        parameter_sets.observe(&payload);
        if *key {
            let _ = supply_idr_parameter_sets(&mut payload, &parameter_sets);
        }
        let unit = Unit {
            data: payload,
            rtp_ticks,
            wallclock: Instant::now(),
            key: *key,
            bitrate_changed: false,
        };
        rtp_ticks = rtp_ticks.saturating_add(frame_ticks);
        units.push(unit);
        counters.frames.fetch_add(1, Ordering::Relaxed);
        counters.bytes.fetch_add(data.len() as u64, Ordering::Relaxed);
    }
    Ok(())
}

fn run_session(
    session: Arc<Session>,
    gpu: &Arc<Gpu>,
    config: &RunConfig,
    wake_tx: Sender<Wake>,
    wake_rx: Receiver<Wake>,
) -> Result<(), String> {
    // Uma âncora só para o RTP de áudio (48 kHz) e o de vídeo (90 kHz): ver `clock.rs`.
    let media = MediaClock::start();
    // O áudio sobe antes do HTTP: sem libopus ou sem dispositivo de saída, falha aqui,
    // sem deixar a página aberta para uma transmissão sem som.
    let (audio_tx, audio_rx) = mpsc::channel();
    let audio_bps = i64::from(config.audio_kbps) * 1000;
    let audio_reserve_bps = rate::audio_reserve(audio_bps);
    let audio_handle = match config.audio {
        Some(source) => {
            let handle = audio::start_source(media, audio_tx, audio_bps, source)?;
            eprintln!(
                "[encode-poc] audio {}: {}; vídeo desconta {} kbps do alvo",
                source.name(),
                handle.description,
                audio_reserve_bps / 1000
            );
            Some(handle)
        }
        None => None,
    };
    *session.audio_switch.lock().expect("audio_switch") =
        audio_handle.as_ref().and_then(|handle| handle.switch_commands());
    let audio_link = match &audio_handle {
        Some(handle) => AudioLink {
            enabled: true,
            reserve_bps: audio_reserve_bps,
            counters: Arc::clone(&handle.counters),
            active: Arc::clone(&handle.active),
        },
        None => AudioLink::default(),
    };
    let audio_rx = audio_handle.as_ref().map(|_| audio_rx);

    crate::native_stream::host::set_boot_stage("descobrindo a rota de rede (STUN/TURN)");
    let socket = UdpSocket::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0))
        .map_err(|err| format!("UDP: {err}"))?;
    allow_inbound_udp();
    let (offer_tx, offer_rx) = mpsc::channel();
    let (signal_tx, signal_rx) = mpsc::channel();
    let (trickle_tx, trickle_rx) = mpsc::channel();
    let (srflx, turn, trickle) = if config.stage == Stage::Sala {
        drop(offer_tx);
        let (srflx, srflx_error) = match crate::native_stream::stun::discover(&socket) {
            Ok(addr) => {
                eprintln!("[encode-poc] STUN stun.l.google.com:19302 -> srflx");
                (Some(addr), None)
            }
            Err(err) => {
                eprintln!("[encode-poc] srflx ausente: {err}");
                (None, Some(err))
            }
        };
        let turn_endpoint = super::turn::endpoint();
        let (turn, turn_error) = match super::turn::allocate(&socket) {
            Ok(allocation) => {
                eprintln!("[encode-poc] TURN ativo");
                (Some(allocation), None)
            }
            Err(err) => {
                eprintln!("[encode-poc] turn: unavailable ({err})");
                (None, Some(err))
            }
        };
        crate::native_stream::stats::set_path(
            srflx.is_some(),
            srflx_error,
            turn_endpoint.configured,
            turn.is_some(),
            turn_error,
        );
        crate::native_stream::host::set_boot_stage("preparando a sinalização");
        if config.app_bridge {
            signal::serve_app(signal_tx, trickle_rx)?;
        } else if let Some(code) = config.room_code.as_deref() {
            signal::serve_room(
                &config.signal,
                code,
                nickname_or_default(&config.nickname),
                config.password.as_deref(),
                Some(config.client_id.as_str()).filter(|id| !id.is_empty()),
                signal_tx,
                trickle_rx,
            )?;
        } else {
            signal::serve(&config.signal, signal_tx, trickle_rx)?;
        }
        (srflx, turn, Some(trickle_tx))
    } else {
        drop(signal_tx);
        drop(trickle_rx);
        drop(trickle_tx);
        drop(offer_tx);
        return Err(
            "a página HTTP de teste ficou na prova de conceito; a transmissão nativa entra pela sala"
                .into(),
        );
    };

    let counters = Arc::new(Counters::default());
    let start_bps = config.fixed_bitrate_bps.unwrap_or(rate::START_BPS);
    counters.target_bps.store(start_bps, Ordering::SeqCst);
    let video_units = Arc::new(VideoUnitQueue::default());
    let done = Arc::new(AtomicBool::new(false));
    crate::native_stream::host::set_boot_stage("escolhendo o encoder");
    let (encoder_kind, encoder_reason) = choose_encoder(config.encoder, gpu)?;
    eprintln!(
        "[encode-poc] encoder escolhido={} motivo={encoder_reason}",
        encoder_kind.name()
    );
    let rise_interval = if encoder_kind.short_rise() {
        rate::RISE_INTERVAL_MF
    } else {
        rate::RISE_INTERVAL
    };
    let session_rtc = Arc::clone(&session);
    let mut state = RtcLoop::new(
        wake_tx,
        Arc::clone(&counters),
        audio_link,
        socket,
        srflx,
        trickle,
        config.fixed_bitrate_bps,
        rise_interval,
        config.fps_mode,
        session_rtc,
    )?;
    if matches!(config.fps_mode, FpsMode::Fixed60) {
        session.target_fps.store(fps_controller::FPS_STEPS[3], Ordering::SeqCst);
    }
    state.turn = turn;
    if state.trickle.is_some() {
        state.srflx_keeper = Some(SrflxKeeper::start(Instant::now(), state.srflx));
    }
    match config.fixed_bitrate_bps {
        Some(fixed) => eprintln!(
            "[encode-poc] candidato UDP na porta {} (endereço omitido); até {MAX_VIEWERS} espectadores com um encode de vídeo e um de áudio; bitrate fixo {} Mbps (adaptação desligada)",
            state.local.port(),
            mbps_i(fixed)
        ),
        None => eprintln!(
            "[encode-poc] candidato UDP na porta {} (endereço omitido); até {MAX_VIEWERS} espectadores com um encode de vídeo e um de áudio; bitrate {}-{} Mbps, início {} Mbps, subida a cada {} s",
            state.local.port(),
            mbps_i(rate::MIN_BPS),
            mbps_i(rate::MAX_BPS),
            mbps_i(rate::START_BPS),
            rise_interval.as_secs()
        ),
    }
    let rtc_done = Arc::clone(&done);
    let units_rx = Arc::clone(&video_units);
    let rtc_thread =
        thread::spawn(move || rtc_loop(state, offer_rx, signal_rx, units_rx, audio_rx, rtc_done));

    let result = encode_frames(
        &session,
        gpu,
        config,
        encoder_kind,
        &wake_rx,
        &video_units,
        &counters,
        audio_handle.as_ref().map(|_| media),
    );
    done.store(true, Ordering::SeqCst);
    let joined = rtc_thread
        .join()
        .map_err(|_| "a thread do str0m parou de forma inesperada".to_string());
    // Sem troca de áudio depois do fim da live.
    *session.audio_switch.lock().expect("audio_switch") = None;
    // Depois do join: a thread do str0m é quem ainda lê a fila de áudio.
    let audio_totals = audio_handle.map(|handle| {
        let counters = Arc::clone(&handle.counters);
        handle.finish();
        counters
    });
    let summary = joined?;
    print_summary(&counters, &summary);
    if let Some(totals) = audio_totals {
        print_audio_summary(&totals, &summary.audio);
    }
    print_wait_summary(gpu);
    result
}

/// Escolhe o encoder pelo adaptador D3D11 (Windows) ou pelo resolvedor do Linux.
#[cfg(windows)]
fn choose_encoder(kind: VideoEncoderKind, gpu: &Gpu) -> Result<(VideoEncoderKind, String), String> {
    chosen_encoder(kind, gpu.device())
}

#[cfg(not(windows))]
fn choose_encoder(kind: VideoEncoderKind, _gpu: &Gpu) -> Result<(VideoEncoderKind, String), String> {
    crate::native_stream::convert::resolve_encoder(kind)
}

/// Codifica cada quadro novo da captura enquanto houver espectador. Sem quadro novo,
/// não há encode; o IDR pedido com a tela parada recodifica o último quadro. Um encode só
/// para todos os espectadores: Baseline / Constrained Baseline (42e02a, 42002a), sem
/// B-frames; SPS/PPS repetidos antes de cada IDR para OpenH264.
#[cfg(windows)]
fn chosen_encoder(
    kind: VideoEncoderKind,
    device: &windows::Win32::Graphics::Direct3D11::ID3D11Device,
) -> Result<(VideoEncoderKind, String), String> {
    if kind != VideoEncoderKind::Auto {
        return Ok((kind, "pedido explicito".into()));
    }
    let adapter = crate::native_stream::encode_mf::device_adapter_name(device)?;
    let dll_error = if crate::native_stream::schedule::adapter_is_nvidia(&adapter) {
        crate::native_stream::encode_nvenc::probe_dll().err()
    } else {
        None
    };
    Ok(crate::native_stream::schedule::choose_auto_encoder(
        &adapter,
        dll_error.as_deref(),
    ))
}

/// NVENC direto na NVIDIA quando a DLL abre; Media Foundation no mesmo adaptador
/// para o resto. Se o primeiro não abre, tenta o outro. Sem os dois, o app volta
/// ao pipeline atual.
fn open_hardware_encoder(
    kind: VideoEncoderKind,
    gpu: &Gpu,
    width: u32,
    height: u32,
    bitrate: i64,
    config: &RunConfig,
) -> Result<Box<dyn LiveEncode>, String> {
    let order = match kind {
        VideoEncoderKind::Nvenc => [VideoEncoderKind::Nvenc, VideoEncoderKind::Mf],
        VideoEncoderKind::Mf => [VideoEncoderKind::Mf, VideoEncoderKind::Nvenc],
        VideoEncoderKind::Ffmpeg => {
            return Err("o FFmpeg ficou de fora da transmissão nativa".into());
        }
        VideoEncoderKind::Auto => return Err("encoder auto não foi resolvido".into()),
    };
    let mut errors = Vec::new();
    for kind in order {
        match open_one_encoder(kind, gpu, width, height, bitrate, config) {
            Ok(encoder) => {
                if !errors.is_empty() {
                    eprintln!(
                        "[encode-poc] encoder {} no lugar do anterior ({})",
                        encoder.encoder_name(),
                        errors.join("; ")
                    );
                }
                return Ok(encoder);
            }
            Err(err) => {
                eprintln!("[encode-poc] encoder {} não abriu: {err}", kind.name());
                errors.push(format!("{}: {err}", kind.name()));
            }
        }
    }
    let detail = errors.join("; ");
    let message = format!("modo-compativel: {detail}");
    crate::native_stream::stats::set_pipeline_error(&message);
    crate::native_stream::signal::emit_stream_error(&message);
    Err(message)
}

#[cfg(windows)]
fn open_one_encoder(
    kind: VideoEncoderKind,
    gpu: &Gpu,
    width: u32,
    height: u32,
    bitrate: i64,
    config: &RunConfig,
) -> Result<Box<dyn LiveEncode>, String> {
    let (width, height) = crate::native_stream::encode::encode_even_dims(width, height);
    match kind {
        VideoEncoderKind::Mf => Ok(Box::new(crate::native_stream::encode_mf::MfEncoder::open(
            gpu.device(),
            width,
            height,
            bitrate,
            config.vbv_ms,
            config.mft_index,
            None,
            true,
        )?)),
        VideoEncoderKind::Nvenc => Ok(Box::new(crate::native_stream::encode_nvenc::NvencEncoder::open(
            gpu.device(),
            width,
            height,
            bitrate,
            config.vbv_ms,
        )?)),
        VideoEncoderKind::Ffmpeg => Err("o FFmpeg ficou de fora da transmissão nativa".into()),
        VideoEncoderKind::Auto => Err("encoder auto não foi resolvido".into()),
    }
}

#[cfg(not(windows))]
fn open_one_encoder(
    kind: VideoEncoderKind,
    gpu: &Gpu,
    width: u32,
    height: u32,
    bitrate: i64,
    config: &RunConfig,
) -> Result<Box<dyn LiveEncode>, String> {
    let (width, height) = crate::native_stream::encode::encode_even_dims(width, height);
    crate::native_stream::convert::open_encoder(kind, gpu, width, height, bitrate, config)
}

fn encode_frames(
    session: &Session,
    gpu: &Gpu,
    config: &RunConfig,
    encoder_kind: VideoEncoderKind,
    wake: &Receiver<Wake>,
    units: &VideoUnitQueue,
    counters: &Counters,
    media: Option<MediaClock>,
) -> Result<(), String> {
    let wait_started = Instant::now();
    let duration = Duration::from_secs(config.seconds);
    let mut encoder: Option<Box<dyn LiveEncode>> = None;
    // Com áudio, o RTP do vídeo conta da mesma origem do áudio; sem áudio, do primeiro quadro.
    let mut clock = match media {
        Some(media) => RtpClock::from_origin(media.origin_100ns()),
        None => RtpClock::default(),
    };
    let mut viewer = false;
    let mut first_viewer: Option<Instant> = None;
    let mut pending_key: Option<IdrReason> = None;
    let mut key_since: Option<Instant> = None;
    let mut pending_rate: Option<RateRequest> = None;
    let start_bps = config.fixed_bitrate_bps.unwrap_or(rate::START_BPS);
    let mut applied = start_bps;
    let mut last_seq = 0u64;
    let mut log_sps = false;
    let mut sets = ParameterSets::default();
    let mut encoder_ready = false;
    // Falha do encoder no meio da live: reabre (ou troca NVENC <-> MF) em vez de derrubar.
    let mut open_kind = encoder_kind;
    let mut recovery = crate::native_stream::encoder_recovery::EncoderRecovery::new();
    let mut sharpen = StillSharpen::new(Instant::now());
    let mut can_sharpen = true;
    let mut last_encode = Instant::now();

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
                Wake::Viewers(count) => {
                    if count > 0 && !viewer {
                        first_viewer.get_or_insert_with(Instant::now);
                        log_sps = true;
                    }
                    viewer = count > 0;
                    if !viewer {
                        pending_key = None;
                        key_since = None;
                        pending_rate = None;
                    }
                }
                Wake::Keyframe(reason) => {
                    if viewer {
                        pending_key.get_or_insert(reason);
                    }
                }
                Wake::ForceIdr => {
                    if viewer {
                        pending_key.get_or_insert(IdrReason::Pli);
                    }
                }
                Wake::Bitrate(request) => {
                    if viewer {
                        pending_rate = Some(request);
                    }
                }
            }
        }

        if viewer && units.needs_key() {
            pending_key.get_or_insert(IdrReason::Fila);
        }

        let Some(published) = latest(session) else {
            if wait_started.elapsed() > FIRST_FRAME_WAIT {
                return Err("a captura não entregou um quadro".into());
            }
            continue;
        };
        let published_size = (published.width, published.height);
        if let CaptureSizePlan::Recreate { from_w, from_h, to_w, to_h } = capture_size_plan(
            encoder.as_ref().map(|opened| opened.frame_size()),
            published_size,
        ) {
            eprintln!(
                "[encode-poc] tamanho {from_w}x{from_h} -> {to_w}x{to_h}; encoder reaberto, sps/pps+idr para todos"
            );
            encoder = None;
            sets = ParameterSets::default();
            pending_key = Some(IdrReason::Connection);
        }
        if encoder.is_none() {
            crate::native_stream::host::set_boot_stage("abrindo o encoder de vídeo");
            let opened = match open_hardware_encoder(
                open_kind,
                gpu,
                published.width,
                published.height,
                // Trocar de tamanho no meio da live mantém o bitrate que o governor já aplicou.
                applied,
                config,
            ) {
                Ok(opened) => opened,
                Err(err) => {
                    if !encoder_ready {
                        crate::native_stream::stats::set_pipeline_error(&err);
                        crate::native_stream::signal::emit_stream_error(&err);
                        report_boot(Err(err.clone()));
                        return Err(err);
                    }
                    eprintln!("[encode-poc] encoder não reabriu em {}x{}: {err}", published.width, published.height);
                    continue;
                }
            };
            eprintln!(
                "[encode-poc] encoder={} profile={} rc={} bitrate={}Mbps vbv_ms={} tamanho={}x{} gop={} keyframe=2s+sob_demanda subida_s={}{}",
                opened.encoder_name(),
                opened.profile_name(),
                opened.rate_label(),
                mbps_i(applied),
                config.vbv_ms,
                published.width,
                published.height,
                crate::native_stream::encode::H264_GOP_FRAMES,
                if encoder_kind.short_rise() { 3 } else { 10 },
                if config.fixed_bitrate_bps.is_some() {
                    " adaptacao=nao"
                } else {
                    ""
                },
            );
            crate::native_stream::stats::set_encoder(opened.encoder_name());
            encoder = Some(opened);
            sharpen = StillSharpen::new(Instant::now());
            can_sharpen = true;
            if !encoder_ready {
                encoder_ready = true;
                crate::native_stream::host::set_boot_stage("pronto");
                report_boot(Ok(()));
            }
        }
        let active = encoder.as_mut().expect("o encoder acabou de abrir");

        let fresh = published.seq != last_seq;
        if !viewer {
            last_seq = published.seq;
            continue;
        }
        let reuse = !fresh
            && pending_key.is_some()
            && key_since.get_or_insert_with(Instant::now).elapsed() >= STATIC_KEYFRAME_WAIT;
        // Num pedido de IDR ou troca de bitrate o quadro já sai diferente: o degrau espera.
        let sharper = if can_sharpen && pending_key.is_none() && pending_rate.is_none() {
            sharpen.due(Instant::now())
        } else {
            None
        };
        let refresh = last_encode.elapsed() >= STILL_REFRESH;
        if !fresh && !reuse && sharper.is_none() && !refresh {
            continue;
        }
        if sharper.is_some() {
            can_sharpen = active.cap_qp(sharper).unwrap_or_else(|err| {
                eprintln!("[encode-poc] nitidez da tela parada desligada: {err}");
                false
            });
            if !can_sharpen && !fresh && !refresh {
                continue;
            }
        }
        let sharpened = sharper.is_some() && can_sharpen;

        last_encode = Instant::now();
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
        let (capture_100ns, arrived) = if fresh {
            (published.capture_100ns, published.arrived)
        } else {
            let held = published.arrived.elapsed().as_nanos() / 100;
            (
                published.capture_100ns.saturating_add(held as i64),
                Instant::now(),
            )
        };
        // Com áudio, o wallclock do Sender Report é o instante da captura, pela mesma
        // âncora do áudio. Sem áudio, o comportamento de antes (chegada do quadro).
        let wallclock = match media {
            Some(media) => media.instant(capture_100ns),
            None => arrived,
        };
        let rtp_ticks = clock.ticks(capture_100ns);
        let mut encoded = match active.encode_frame(gpu, published.slot, action) {
            Ok(encoded) => encoded,
            Err(err) => {
                use crate::native_stream::encoder_recovery::{kind_from_name, RecoveryStep};
                let failed = kind_from_name(active.encoder_name()).unwrap_or(open_kind);
                match recovery.on_failure(failed, Instant::now()) {
                    RecoveryStep::Reopen(next) => {
                        eprintln!(
                            "[encode-poc] encoder {} falhou no meio da transmissão ({err}); reabrindo com {}",
                            failed.name(),
                            next.name()
                        );
                        open_kind = next;
                        encoder = None;
                        sets = ParameterSets::default();
                        // O próximo quadro sai do encoder novo: IDR com sps/pps para quem assiste.
                        if viewer {
                            pending_key = Some(IdrReason::Connection);
                        }
                        // O pedido de bitrate se perdeu com o encoder antigo; o novo abre no inicial.
                        applied = start_bps;
                        counters.target_bps.store(applied, Ordering::SeqCst);
                        continue;
                    }
                    RecoveryStep::GiveUp => {
                        // modo-compativel: o app passa a usar a captura do navegador (VP9),
                        // como já faz quando o encoder não abre no começo.
                        return Err(format!(
                            "modo-compativel: o encoder de vídeo da placa falhou várias vezes seguidas ({err}). Outro programa pode estar usando o encoder (OBS, Discord, gravação do jogo)"
                        ));
                    }
                }
            }
        };
        let encoder = active;
        if sharpened {
            if let Err(err) = encoder.cap_qp(None) {
                eprintln!("[encode-poc] teto de qp não voltou ao normal: {err}");
                can_sharpen = false;
            }
        }
        sharpen.observe(Instant::now(), encoded.bytes, encoded.key, sharpened, applied);
        counters
            .encode_us_sum
            .fetch_add((encoded.encode_ms * 1000.0) as u64, Ordering::Relaxed);
        counters.encode_frame_samples.fetch_add(1, Ordering::Relaxed);
        last_seq = published.seq;
        let log_constraints = encoded.key && log_sps;
        log_sps_constraints(encoder.encoder_name(), &mut encoded.data, log_constraints);

        if let Some(request) = &rate_request {
            eprintln!(
                "[encode-poc] bitrate {}->{} Mbps motivo={} limitante={} estimativa={} reconfigure={} idr={}",
                mbps_i(applied),
                mbps_i(request.bps),
                request.reason,
                request.limiting.map_or_else(|| "-".to_string(), |id| format!("v{id}")),
                request
                    .estimate_bps
                    .map_or_else(|| "-".to_string(), |bps| format!("{}Mbps", mbps_i(bps))),
                crate::native_stream::sim(encoded.reconfigure_ok),
                crate::native_stream::sim(encoded.key),
            );
            applied = request.bps;
            counters.target_bps.store(applied, Ordering::SeqCst);
            counters.bitrate_changes.fetch_add(1, Ordering::SeqCst);
            if matches!(request.reason, "queda" | "perda" | "rtt" | "envio" | "fila") {
                counters.bitrate_drops.fetch_add(1, Ordering::SeqCst);
            }
        }
        if let Some(reason) = requested.filter(|_| !encoded.key) {
            eprintln!(
                "[encode-poc] aviso: pedido de IDR ({}) saiu sem IDR",
                reason.name()
            );
        }
        if reuse {
            counters.static_reencodes.fetch_add(1, Ordering::SeqCst);
        }
        let (mut data, removed) = strip_filler_nals(&encoded.data);
        if removed > 0 {
            counters.filler_removed.fetch_add(removed, Ordering::SeqCst);
        }
        sets.observe(&data);
        match supply_idr_parameter_sets(&mut data, &sets) {
            IdrParameters::Inserted => eprintln!("[encode-poc] idr sps/pps inseridos"),
            IdrParameters::Missing => {
                eprintln!("[encode-poc] idr sem sps/pps: não há cópia guardada")
            }
            IdrParameters::Present | IdrParameters::NotIdr => {}
        }
        counters.frames.fetch_add(1, Ordering::SeqCst);
        counters.bytes.fetch_add(data.len() as u64, Ordering::SeqCst);
        let key = annexb_has_idr(&data);
        if encoded.key && log_sps {
            log_sps = false;
            log_profile(&data);
        }
        if !data.is_empty() {
            units.push(Unit {
                data,
                rtp_ticks,
                wallclock,
                key,
                bitrate_changed: rate_request.is_some(),
            });
        }
    }
    Ok(())
}

/// Marca Constrained High no Annex B de qualquer encoder, se o byte de constraint estiver
/// livre. O iPhone (640c1f) recebe o mesmo fluxo com FFmpeg e com Media Foundation.
fn log_sps_constraints(encoder_name: &str, annexb: &mut [u8], log: bool) {
    match mark_constrained_high_sps(annexb) {
        Some(true) if log => {
            eprintln!("[encode-poc] SPS: constraint_set4 e constraint_set5 marcados (0x0c) encoder={encoder_name}")
        }
        Some(false) if log => eprintln!("[encode-poc] SPS já anunciava Constrained High"),
        None if log && sps_profile_level(annexb).is_some() => {
            eprintln!("[encode-poc] SPS sem marca Constrained High: encoder={encoder_name} (byte de constraint ocupado ou perfil diferente de High)")
        }
        _ => {}
    }
}

/// Tira os NAL tipo 12 (filler) do Annex B. O par é o fluxo que sobra e os bytes
/// removidos, start code incluído. Sem start code, o buffer volta inteiro.
pub fn strip_filler_nals(data: &[u8]) -> (Vec<u8>, u64) {
    let nals = annexb_nals(data);
    if nals.is_empty() {
        return (data.to_vec(), 0);
    }
    let mut kept = Vec::with_capacity(data.len());
    let mut removed = 0u64;
    let prefix = nals[0].start;
    if prefix > 0 {
        kept.extend_from_slice(&data[..prefix]);
    }
    for nal in nals {
        let kind = data.get(nal.header).map(|byte| byte & 0x1f);
        if kind == Some(12) {
            removed += (nal.end - nal.start) as u64;
        } else {
            kept.extend_from_slice(&data[nal.start..nal.end]);
        }
    }
    (kept, removed)
}

/// Bytes de NAL tipo 12, com o start code.
pub fn filler_nal_bytes(data: &[u8]) -> u64 {
    strip_filler_nals(data).1
}

struct AnnexNal {
    start: usize,
    header: usize,
    end: usize,
}

fn annexb_nals(data: &[u8]) -> Vec<AnnexNal> {
    let mut marks = Vec::new();
    let mut i = 0;
    while i + 3 <= data.len() {
        let start_len = if i + 4 <= data.len()
            && data[i] == 0
            && data[i + 1] == 0
            && data[i + 2] == 0
            && data[i + 3] == 1
        {
            4
        } else if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 {
            3
        } else {
            i += 1;
            continue;
        };
        marks.push((i, i + start_len));
        i += start_len;
    }
    marks
        .iter()
        .enumerate()
        .map(|(index, &(start, header))| AnnexNal {
            start,
            header,
            end: marks
                .get(index + 1)
                .map(|item| item.0)
                .unwrap_or(data.len()),
        })
        .collect()
}

/// O Annex B tem um NAL do tipo pedido (5 IDR, 7 SPS, 8 PPS).
pub fn annexb_has_nal_type(data: &[u8], kind: u8) -> bool {
    annexb_nals(data)
        .iter()
        .any(|nal| data.get(nal.header).is_some_and(|byte| byte & 0x1f == kind))
}

/// O Annex B tem um NAL IDR (tipo 5).
pub fn annexb_has_idr(data: &[u8]) -> bool {
    annexb_has_nal_type(data, 5)
}

/// IDR com SPS e PPS: é o que reabre o decoder depois de um SSRC novo.
fn opens_decoder(data: &[u8]) -> bool {
    annexb_has_idr(data) && annexb_has_nal_type(data, 7) && annexb_has_nal_type(data, 8)
}

/// SPS e PPS guardados para repetir antes de um IDR que não os traga.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParameterSets {
    pub sps: Vec<u8>,
    pub pps: Vec<u8>,
}

impl ParameterSets {
    pub fn is_complete(&self) -> bool {
        !self.sps.is_empty() && !self.pps.is_empty()
    }

    /// Fica com o último SPS (tipo 7) e o último PPS (tipo 8), start code incluído.
    pub fn observe(&mut self, annexb: &[u8]) {
        for nal in annexb_nals(annexb) {
            let kind = annexb.get(nal.header).map(|byte| byte & 0x1f);
            let bytes = annexb[nal.start..nal.end].to_vec();
            match kind {
                Some(7) => self.sps = bytes,
                Some(8) => self.pps = bytes,
                _ => {}
            }
        }
    }
}

/// O que `supply_idr_parameter_sets` fez com o acesso.
#[derive(Debug, PartialEq, Eq)]
pub enum IdrParameters {
    NotIdr,
    Present,
    Inserted,
    Missing,
}

/// Coloca o SPS e o PPS guardados imediatamente antes do primeiro IDR. O OpenH264
/// (Brave) exige SPS/PPS repetidos antes de cada IDR, mesmo quando o NVENC já
/// envia `repeat_sps_pps`.
pub fn supply_idr_parameter_sets(annexb: &mut Vec<u8>, sets: &ParameterSets) -> IdrParameters {
    if !annexb_has_idr(annexb) {
        return IdrParameters::NotIdr;
    }
    if !sets.is_complete() {
        return if annexb_has_nal_type(annexb, 7) && annexb_has_nal_type(annexb, 8) {
            IdrParameters::Present
        } else {
            IdrParameters::Missing
        };
    }
    let Some(idr_at) = annexb_nals(annexb).into_iter().find_map(|nal| {
        annexb
            .get(nal.header)
            .is_some_and(|byte| byte & 0x1f == 5)
            .then_some(nal.start)
    }) else {
        return IdrParameters::NotIdr;
    };
    let had_sets = annexb_has_nal_type(annexb, 7) && annexb_has_nal_type(annexb, 8);
    let mut prefix = sets.sps.clone();
    prefix.extend_from_slice(&sets.pps);
    annexb.splice(idr_at..idr_at, prefix);
    if had_sets {
        IdrParameters::Present
    } else {
        IdrParameters::Inserted
    }
}

fn log_profile(annexb: &[u8]) {
    let sps = sps_profile_level(annexb).map_or_else(
        || "sem SPS no IDR".to_string(),
        |(profile, constraint, level)| {
            format!(
                "profile_idc={profile} constraint=0x{constraint:02x} level_idc={level} (nivel {})",
                level_name(level)
            )
        },
    );
    eprintln!("[encode-poc] primeiro IDR da sala: sps {sps}");
}

fn print_summary(counters: &Counters, summary: &RtcSummary) {
    let bytes = counters.bytes.load(Ordering::SeqCst);
    let watched = summary.watched.as_secs_f64();
    let average = if watched > 0.0 {
        format!("{}Mbps", mbps(bytes as f64 * 8.0 / watched))
    } else {
        "-".to_string()
    };
    let idr: Vec<String> = IdrReason::ALL
        .iter()
        .map(|reason| format!("idr_{}={}", reason.name(), summary.idr[reason.index()]))
        .collect();
    let idr_total: u64 = summary.idr.iter().sum();
    let upload = if watched > 0.0 {
        format!("{}Mbps", mbps(summary.sent_bytes as f64 * 8.0 / watched))
    } else {
        "-".to_string()
    };
    let cpu = summary.cpu.map_or_else(
        || "cpu_nucleo=- cpu_maquina=- nucleos=-".to_string(),
        |(core, machine, cores)| {
            format!("cpu_nucleo={core:.1}% cpu_maquina={machine:.1}% nucleos={cores}")
        },
    );
    let changes = summary.rate_changes;
    let trocas_por_min = if watched > 0.0 {
        changes as f64 / (watched / 60.0)
    } else {
        0.0
    };
    eprintln!(
        "[encode-poc] resumo webrtc espectadores={} simultaneos_max={} assistido_s={watched:.1} quadros={} bytes={bytes} codificado_medio={average} upload_bytes={} upload_medio={upload} {cpu} trocas_bitrate={changes} trocas_por_min={trocas_por_min:.2} quedas={} idr={idr_total} {} idr_pedidos={} reenvio_tela_parada={} filler_removido_bytes={}",
        summary.viewers,
        summary.max_simultaneous,
        counters.frames.load(Ordering::SeqCst),
        summary.sent_bytes,
        counters.bitrate_drops.load(Ordering::SeqCst),
        idr.join(" "),
        summary.idr_requests,
        counters.static_reencodes.load(Ordering::SeqCst),
        counters.filler_removed.load(Ordering::SeqCst),
    );
    let mbps_or_dash = |value: Option<f64>| {
        value.map_or_else(
            || "-".to_string(),
            |bps| format!("{}Mbps", mbps_i(bps as i64)),
        )
    };
    for viewer in &summary.closed {
        let connected = viewer.connected.as_secs_f64();
        let sent = if connected > 0.0 {
            format!(
                "{}Mbps",
                mbps(viewer.stats.sent_bytes as f64 * 8.0 / connected)
            )
        } else {
            "-".to_string()
        };
        eprintln!(
            "[encode-poc] resumo espectador=v{} perfil={:06x} audio={} conectado_s={connected:.1} enviado_bytes={} enviado_medio={sent} estimativa_min={} estimativa_media={} estimativa_max={} nack={} nack_pedidos={} retransmitidos={} padding_rtx={} pli={} fir={} idr_pedidos={} idr_atendidos={} perda_media={} saida={}",
            viewer.id,
            viewer.plid,
            crate::native_stream::sim(viewer.audio),
            viewer.stats.sent_bytes,
            mbps_or_dash(viewer.estimates.min),
            mbps_or_dash(viewer.estimates.mean()),
            mbps_or_dash(viewer.estimates.max),
            viewer.stats.nacks,
            viewer.stats.requested,
            viewer.stats.retransmitted,
            viewer.stats.padding,
            viewer.stats.pli,
            viewer.stats.fir,
            viewer.stats.idr_requests,
            viewer.stats.idr_served,
            viewer
                .losses
                .mean()
                .map_or_else(|| "-".to_string(), |loss| format!("{:.1}%", loss * 100.0)),
            viewer.why,
        );
    }
}

fn print_audio_summary(counters: &AudioCounters, rtc: &AudioRtcStats) {
    let mean_ms = if rtc.writes == 0 {
        "-".to_string()
    } else {
        format!(
            "{:.1}",
            rtc.delay_sum_us as f64 / rtc.writes as f64 / 1000.0
        )
    };
    eprintln!(
        "[encode-poc] resumo audio quadros_opus={} bytes_opus={} pacotes_enviados={} bytes_rtp={} amostras_descartadas={} silencio_sem_fonte={} lacuna={} resync={} saltos={} picos={} deriva_ppm={} bloco_amostras={}-{} atraso_ms_medio={mean_ms} atraso_ms_max={:.1}",
        counters.opus_frames.load(Ordering::SeqCst),
        counters.opus_bytes.load(Ordering::SeqCst),
        rtc.packets,
        rtc.rtp_bytes,
        counters.queue_dropped.load(Ordering::SeqCst),
        counters.silence_no_source.load(Ordering::SeqCst),
        counters.gap.load(Ordering::SeqCst),
        counters.resyncs.load(Ordering::SeqCst),
        counters.steps.load(Ordering::SeqCst),
        counters.spikes.load(Ordering::SeqCst),
        counters.drift_ppm.load(Ordering::SeqCst),
        counters.block_min.load(Ordering::SeqCst),
        counters.block_max.load(Ordering::SeqCst),
        rtc.delay_max_total_us as f64 / 1000.0,
    );
}

/// Parâmetros do Opus que o str0m escreve na answer. `maxaveragebitrate` fica por conta
/// de `opus_answer_fmtp`, porque o `FormatParams` do str0m 0.26 não tem esse campo.
fn opus_format() -> FormatParams {
    FormatParams {
        min_p_time: Some(10),
        stereo: Some(true),
        use_inband_fec: Some(true),
        use_dtx: Some(false),
        ..Default::default()
    }
}

#[cfg(test)]
#[path = "tree_sim.rs"]
mod tree_sim;

#[cfg(test)]
#[path = "nat_sim.rs"]
mod nat_sim;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn size_change_reopens_encoder_instead_of_ending() {
        assert!(matches!(capture_size_plan(None, (1280, 720)), CaptureSizePlan::Open));
        assert!(matches!(
            capture_size_plan(Some((1920, 1080)), (1920, 1080)),
            CaptureSizePlan::Keep
        ));
        match capture_size_plan(Some((1280, 720)), (1920, 1080)) {
            CaptureSizePlan::Recreate { from_w, from_h, to_w, to_h } => {
                assert_eq!((from_w, from_h, to_w, to_h), (1280, 720, 1920, 1080));
            }
            other => panic!("tamanho novo não reabre: {other:?}"),
        }
    }

    #[test]
    fn answer_de_offer_substituida_e_reconhecida_pelo_mid() {
        let sdp = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 118\r\na=mid:0ZE\r\n";
        assert!(answer_has_mid(sdp, "0ZE"));
        assert!(!answer_has_mid(sdp, "KIO"));
    }

    #[test]
    fn quem_entra_atras_de_relay_recebe_o_direto_ate_o_relay_entregar() {
        let mut pending = HashMap::new();
        let parents = HashMap::from([("p6".to_string(), "p7".to_string())]);
        assert!(open_direct_until_relay_delivers(&mut pending, &parents, "p6", Instant::now()));
        assert_eq!(pending["p6"].relay_parent, "p7");
        assert!(!open_direct_until_relay_delivers(&mut pending, &parents, "p9", Instant::now()));
        assert!(!pending.contains_key("p9"));
    }

    #[test]
    fn plano_novo_que_devolve_o_peer_ao_direto_cancela_o_corte_pendente() {
        let entry = |parent: &str| PendingRelayDisconnect { relay_parent: parent.to_string(), since: Instant::now() };
        let mut pending = HashMap::from([("p27".to_string(), entry("p28")), ("p30".to_string(), entry("p28"))]);
        let allowed = HashSet::from(["p27".to_string()]);
        cancel_stale_disconnects(&mut pending, Some(&allowed));
        assert!(!pending.contains_key("p27"));
        assert!(pending.contains_key("p30"));
        cancel_stale_disconnects(&mut pending, None);
        assert!(pending.is_empty());
    }

    #[test]
    fn espectador_que_fecha_o_direto_com_troca_pendente_conclui_a_migracao() {
        let mut pending = HashMap::new();
        pending.insert(
            "p7".to_string(),
            PendingRelayDisconnect { relay_parent: "p9".to_string(), since: Instant::now() },
        );
        assert!(relay_switch_completed_by_viewer(&mut pending, "p7"));
        assert!(pending.is_empty());
        assert!(!relay_switch_completed_by_viewer(&mut pending, "p7"));
    }

    #[test]
    fn viewer_reoffer_uses_grace_then_backs_off() {
        let now = Instant::now();
        let (first, at) = next_reoffer(0, now).expect("primeira");
        assert_eq!(first, 1);
        assert_eq!(at, now);
        let (second, at) = next_reoffer(1, now).expect("segunda");
        assert_eq!(second, 2);
        assert_eq!(at.duration_since(now), DISCONNECT_GRACE);
        let (third, at) = next_reoffer(2, now).expect("terceira");
        assert_eq!(at.duration_since(now), DISCONNECT_GRACE * 2);
        assert_eq!(third, 3);
        let (_, at) = next_reoffer(3, now).expect("quarta");
        assert_eq!(at.duration_since(now), DISCONNECT_GRACE * 4);
        assert!(next_reoffer(REOFFER_LIMIT, now).is_none());
        assert!(recoverable_disconnect("desconectou"));
        assert!(!recoverable_disconnect("sem_conexao"));
        assert!(recoverable_disconnect("sem_answer"));
        assert!(!recoverable_disconnect("saiu"));
    }

    #[test]
    fn idr_without_sets_gets_sps_pps_for_every_viewer() {
        let sps = vec![0, 0, 0, 1, 0x67, 0x64, 0x00, 0x1f];
        let pps = vec![0, 0, 0, 1, 0x68, 0xee, 0x3c, 0x80];
        let mut sets = ParameterSets::default();
        sets.observe(&sps);
        sets.observe(&pps);
        let mut idr = vec![0, 0, 0, 1, 0x65, 0x88];
        assert_eq!(supply_idr_parameter_sets(&mut idr, &sets), IdrParameters::Inserted);
        assert!(opens_decoder(&idr));
        assert!(annexb_has_nal_type(&idr, 7));
        assert!(annexb_has_nal_type(&idr, 8));
        assert!(annexb_has_idr(&idr));
    }

    #[test]
    fn ice_lines_keep_order_and_drop_duplicates() {
        let lines = order_ice(vec![
            "a=candidate:2 1 UDP 1 203.0.113.5 9 typ srflx".into(),
            "a=candidate:1 1 UDP 9 192.0.2.1 9 typ host".into(),
            "a=candidate:2 1 UDP 1 203.0.113.5 9 typ srflx".into(),
            "a=candidate:3 1 UDP 1 198.51.100.8 9 typ relay".into(),
        ]);
        assert_eq!(
            lines,
            vec![
                "a=candidate:1 1 UDP 9 192.0.2.1 9 typ host",
                "a=candidate:2 1 UDP 1 203.0.113.5 9 typ srflx",
                "a=candidate:3 1 UDP 1 198.51.100.8 9 typ relay",
            ]
        );
        assert_eq!(video_mline_mid("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\n"), Some("1".into()));
    }

    #[test]
    fn annex_b_idr_is_nal_type_five() {
        let sps = [0u8, 0, 0, 1, 0x67, 0x64, 0x00, 0x1f];
        assert!(!annexb_has_idr(&sps));
        let mut with_idr = sps.to_vec();
        with_idr.extend_from_slice(&[0, 0, 0, 1, 0x65, 0x88]);
        assert!(annexb_has_idr(&with_idr));
    }

    #[test]
    fn filler_nals_are_removed_and_the_rest_stays() {
        let data = [
            0, 0, 0, 1, 0x67, 0x64, 0, 0, 0, 1, 0x0c, 0xff, 0xff, 0x80, 0, 0, 1, 0x01, 0xab,
        ];
        let (kept, removed) = strip_filler_nals(&data);
        assert_eq!(removed, 8);
        assert_eq!(kept, vec![0, 0, 0, 1, 0x67, 0x64, 0, 0, 1, 0x01, 0xab]);
        assert_eq!(filler_nal_bytes(&data), 8);
        let (same, zero) = strip_filler_nals(&kept);
        assert_eq!(zero, 0);
        assert_eq!(same, kept);
        let plain = [1u8, 2, 3];
        assert_eq!(strip_filler_nals(&plain), (plain.to_vec(), 0));
    }

    const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

    fn test_loop() -> RtcLoop {
        test_loop_audio(false)
    }

    fn test_loop_audio(audio: bool) -> RtcLoop {
        let (wake, _) = mpsc::channel();
        test_loop_with(wake, audio)
    }

    fn test_loop_with(wake: Sender<Wake>, audio: bool) -> RtcLoop {
        let socket = UdpSocket::bind(SocketAddr::new(LOOPBACK, 0)).expect("UDP local");
        let audio = AudioLink {
            enabled: audio,
            reserve_bps: rate::audio_reserve(192_000),
            ..AudioLink::default()
        };
        RtcLoop::new(
            wake,
            Arc::new(Counters::default()),
            audio,
            socket,
            None,
            None,
            None,
            rate::RISE_INTERVAL,
            FpsMode::Auto,
            crate::native_stream::session::test_session_arc(),
        )
        .expect("RtcLoop")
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
        let result = state.accept(&iphone_offer(), None, Instant::now(), 0);
        let (peer, answer) = result.unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(peer.plid, 0x42e02a, "answer:\n{answer}");
        assert_eq!(peer.pt.map(|pt| *pt), Some(98));
        assert_eq!(video_mline_accepted(&answer), Some(true));
    }

    #[test]
    fn chrome_offer_with_64001f_picks_high() {
        let mut state = test_loop();
        let (peer, answer) = state
            .accept(&chrome_offer(), None, Instant::now(), 0)
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(peer.plid, 0x42e02a, "answer:\n{answer}");
        assert_eq!(peer.pt.map(|pt| *pt), Some(104));
        assert_eq!(video_mline_accepted(&answer), Some(true));
    }

    #[test]
    fn an_offer_with_only_42e01f_is_accepted() {
        let mut state = test_loop();
        let (peer, answer) = state
            .accept(&baseline_only_offer(), None, Instant::now(), 0)
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(peer.plid, 0x42e02a, "answer:\n{answer}");
        assert_eq!(peer.pt.map(|pt| *pt), Some(98));
        assert_eq!(video_mline_accepted(&answer), Some(true));
        let (peer, _) = state
            .accept(&iphone_offer(), None, Instant::now(), 1)
            .expect("iPhone aceito");
        assert_eq!(peer.id, 2);
    }

    #[test]
    fn a_fifth_viewer_is_refused_while_four_are_in_the_room() {
        let mut state = test_loop();
        let err = state
            .accept(&iphone_offer(), None, Instant::now(), MAX_VIEWERS)
            .err()
            .expect("sala cheia");
        assert!(err.contains("sala cheia"), "{err}");
        assert!(state
            .accept(&iphone_offer(), None, Instant::now(), MAX_VIEWERS - 1)
            .is_ok());
    }

    #[test]
    fn negotiation_does_not_wait_for_the_media_added_event() {
        // O str0m só emite `MediaAdded` depois do DTLS; `accept` precisa decidir antes.
        let mut state = test_loop();
        let (peer, _) = state
            .accept(&iphone_offer(), None, Instant::now(), 0)
            .expect("iPhone aceito");
        assert_eq!(peer.mid.map(|mid| mid.to_string()), Some("0".to_string()));
        assert_eq!(peer.rtx_pt.map(|pt| *pt), Some(99));
        assert_eq!(peer.plid, 0x42e02a);
    }

    #[test]
    fn offered_video_mid_comes_from_the_video_mline() {
        assert_eq!(offered_video_mid(&iphone_offer()).as_deref(), Some("0"));
        let sdp = "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:audio\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\n";
        assert_eq!(offered_video_mid(sdp).as_deref(), Some("1"));
        assert_eq!(
            offered_video_mid("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n"),
            None
        );
    }

    // ---- fixtures reais do iPhone: só vídeo e vídeo com áudio -------------------------

    fn crlf(text: &str) -> String {
        let mut text = text.replace("\r\n", "\n").replace('\n', "\r\n");
        if !text.ends_with("\r\n") {
            text.push_str("\r\n");
        }
        text
    }

    /// Offer real do iPhone, capturada pelo próprio POC (`offer-2.sdp`). Só tem vídeo.
    fn fixture_iphone() -> String {
        crlf(include_str!("fixtures/offer-iphone.sdp"))
    }

    /// Offer real do iPhone com `addTransceiver('video')` e `addTransceiver('audio')`
    /// recvonly (`offer-3.sdp`): BUNDLE 0 1, Opus pt 111 com `minptime=10;useinbandfec=1`,
    /// RED pt 63, G.722, PCMU, PCMA, CN e telephone-event.
    fn fixture_iphone_audio() -> String {
        crlf(include_str!("fixtures/offer-iphone-audio.sdp"))
    }

    fn fmtp_params(fmtp: &str) -> std::collections::BTreeMap<String, String> {
        fmtp.split(';')
            .filter_map(|part| part.split_once('='))
            .map(|(key, value)| (key.trim().to_string(), value.trim().to_string()))
            .collect()
    }

    #[test]
    fn the_real_iphone_fixture_negotiates_h264_high_and_no_audio() {
        let sdp = fixture_iphone();
        assert!(offered_audio_codecs(&sdp).is_empty());
        let mut state = test_loop();
        let (peer, answer) = state
            .accept(&sdp, None, Instant::now(), 0)
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(peer.plid, 0x42e02a, "answer:\n{answer}");
        assert_eq!(peer.pt.map(|pt| *pt), Some(98));
        assert_eq!(peer.rtx_pt.map(|pt| *pt), Some(99));
        assert_eq!(video_mline_accepted(&answer), Some(true));
        assert_eq!(audio_mline_accepted(&answer), None, "answer:\n{answer}");
        assert!(peer.audio_pt.is_none());
    }

    #[test]
    fn the_real_iphone_fixture_with_audio_enabled_still_runs_video_only() {
        // `--audio sistema` com uma offer sem áudio: avisa e transmite só vídeo.
        let mut state = test_loop_audio(true);
        let (peer, answer) = state
            .accept(&fixture_iphone(), None, Instant::now(), 0)
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(peer.plid, 0x42e02a, "answer:\n{answer}");
        assert_eq!(video_mline_accepted(&answer), Some(true));
        assert!(peer.audio_pt.is_none() && peer.audio_mid.is_none());
        // O bitrate inicial do vídeo não muda, mas o BWE ganha a reserva.
        assert_eq!(state.audio_reserve(&peer), 0);
    }

    #[test]
    fn offered_audio_codecs_read_opus_and_its_fmtp() {
        let sdp = fixture_iphone_audio();
        let codecs = offered_audio_codecs(&sdp);
        let opus = codecs
            .iter()
            .find(|codec| codec.is_opus_stereo_48k())
            .expect("opus");
        assert_eq!(opus.pt, 111);
        assert_eq!(opus.fmtp.as_deref(), Some("minptime=10;useinbandfec=1"));
        assert_eq!(
            codecs
                .iter()
                .find(|c| c.name == "G722")
                .map(|c| c.clock_rate),
            Some(8000)
        );
        // O que o WebKit manda além do Opus: RED sobre o próprio Opus, G.722, PCM e eventos.
        let red = codecs.iter().find(|c| c.name == "red").expect("red");
        assert_eq!((red.pt, red.clock_rate, red.channels), (63, 48_000, 2));
        assert_eq!(red.fmtp.as_deref(), Some("111/111"));
        assert_eq!(
            codecs.iter().map(|c| c.pt).collect::<Vec<_>>(),
            vec![111, 63, 9, 0, 8, 13, 110, 126]
        );
        assert_eq!(offered_audio_mid(&sdp).as_deref(), Some("1"));
        assert_eq!(offered_video_mid(&sdp).as_deref(), Some("0"));
    }

    #[test]
    fn h264_and_opus_are_negotiated_together_on_the_real_iphone_offer() {
        let sdp = fixture_iphone_audio();
        let mut state = test_loop_audio(true);
        let (peer, answer) = state
            .accept(&sdp, None, Instant::now(), 0)
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));

        // Vídeo intacto.
        assert_eq!(peer.plid, 0x42e02a, "answer:\n{answer}");
        assert_eq!(peer.pt.map(|pt| *pt), Some(98));
        assert_eq!(peer.rtx_pt.map(|pt| *pt), Some(99));
        assert_eq!(peer.mid.map(|mid| mid.to_string()), Some("0".to_string()));
        assert_eq!(video_mline_accepted(&answer), Some(true));

        // Áudio: m-line aceita, mid 1, Opus no payload type da offer.
        assert_eq!(
            audio_mline_accepted(&answer),
            Some(true),
            "answer:\n{answer}"
        );
        assert_eq!(
            peer.audio_mid.map(|mid| mid.to_string()),
            Some("1".to_string())
        );
        assert_eq!(peer.audio_pt.map(|pt| *pt), Some(111), "answer:\n{answer}");
        assert!(
            answer.contains("a=rtpmap:111 opus/48000/2"),
            "answer:\n{answer}"
        );

        // Os quatro parâmetros de docs/audio.md.
        let fmtp =
            audio_fmtp(&answer, 111).unwrap_or_else(|| panic!("sem fmtp do Opus:\n{answer}"));
        let params = fmtp_params(&fmtp);
        assert_eq!(
            params.get("stereo").map(String::as_str),
            Some("1"),
            "{fmtp}"
        );
        assert_eq!(
            params.get("maxaveragebitrate").map(String::as_str),
            Some("192000"),
            "{fmtp}"
        );
        assert_eq!(
            params.get("usedtx").map(String::as_str),
            Some("0"),
            "{fmtp}"
        );
        assert_eq!(
            params.get("useinbandfec").map(String::as_str),
            Some("1"),
            "{fmtp}"
        );
        assert_eq!(
            params.get("minptime").map(String::as_str),
            Some("10"),
            "{fmtp}"
        );

        // Só Opus: nada de G.722, PCMU ou PCMA na answer.
        let codecs = offered_audio_codecs(&answer);
        assert!(
            codecs
                .iter()
                .all(|codec| codec.name.eq_ignore_ascii_case("opus")),
            "{codecs:?}"
        );
        // O RED (pt 63) da offer não entra: o POC envia Opus puro.
        assert!(codecs.iter().all(|codec| codec.pt != 63), "{codecs:?}");
        // O áudio está descontado do vídeo.
        assert_eq!(state.audio_reserve(&peer), rate::audio_reserve(192_000));
    }

    #[test]
    fn opus_follows_the_payload_type_of_the_offer() {
        let sdp = fixture_iphone_audio()
            .replace("SAVPF 111 63", "SAVPF 120 63")
            .replace("a=rtpmap:111 ", "a=rtpmap:120 ")
            .replace("a=rtcp-fb:111 ", "a=rtcp-fb:120 ")
            .replace("a=fmtp:111 ", "a=fmtp:120 ")
            .replace("a=fmtp:63 111/111", "a=fmtp:63 120/120");
        assert!(!sdp.contains("rtpmap:111"), "o pt 111 devia ter sumido");
        let mut state = test_loop_audio(true);
        let (peer, answer) = state
            .accept(&sdp, None, Instant::now(), 0)
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(peer.audio_pt.map(|pt| *pt), Some(120), "answer:\n{answer}");
        assert!(audio_fmtp(&answer, 120).is_some(), "answer:\n{answer}");
    }

    #[test]
    fn audio_in_the_offer_is_refused_when_audio_is_off() {
        let sdp = fixture_iphone_audio();
        let mut state = test_loop();
        let (peer, answer) = state
            .accept(&sdp, None, Instant::now(), 0)
            .unwrap_or_else(|err| panic!("offer recusada: {err}"));
        assert_eq!(peer.plid, 0x42e02a);
        assert_eq!(video_mline_accepted(&answer), Some(true));
        assert_ne!(
            audio_mline_accepted(&answer),
            Some(true),
            "answer:\n{answer}"
        );
        assert!(peer.audio_pt.is_none() && peer.audio_mid.is_none());
        assert_eq!(state.audio_reserve(&peer), 0);
    }

    #[test]
    fn opus_answer_fmtp_merges_with_what_str0m_wrote() {
        let answer = "v=0\r\n\
m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n\
a=rtpmap:111 opus/48000/2\r\n\
a=fmtp:111 minptime=10;useinbandfec=1;stereo=0;usedtx=1\r\n\
m=video 9 UDP/TLS/RTP/SAVPF 96\r\n\
a=rtpmap:96 H264/90000\r\n\
a=fmtp:96 packetization-mode=1;profile-level-id=640c1f\r\n";
        let fixed = opus_answer_fmtp(answer);
        let params = fmtp_params(&audio_fmtp(&fixed, 111).unwrap());
        assert_eq!(params.get("minptime").map(String::as_str), Some("10"));
        assert_eq!(params.get("stereo").map(String::as_str), Some("1"));
        assert_eq!(params.get("usedtx").map(String::as_str), Some("0"));
        assert_eq!(params.get("useinbandfec").map(String::as_str), Some("1"));
        assert_eq!(
            params.get("maxaveragebitrate").map(String::as_str),
            Some("192000")
        );
        // O vídeo não é tocado.
        assert!(fixed.contains("a=fmtp:96 packetization-mode=1;profile-level-id=640c1f\r\n"));
        // Idempotente.
        assert_eq!(opus_answer_fmtp(&fixed), fixed);
    }

    #[test]
    fn opus_answer_fmtp_inserts_a_line_when_the_answer_has_none() {
        let answer = "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:1\r\na=rtpmap:111 opus/48000/2\r\na=sendonly\r\n";
        let fixed = opus_answer_fmtp(answer);
        let lines: Vec<&str> = fixed.lines().collect();
        let rtpmap = lines
            .iter()
            .position(|line| line.starts_with("a=rtpmap:111"))
            .unwrap();
        assert!(lines[rtpmap + 1].starts_with("a=fmtp:111 "), "{fixed}");
        let params = fmtp_params(&audio_fmtp(&fixed, 111).unwrap());
        assert_eq!(params.len(), 4);
        assert!(fixed.ends_with("a=sendonly\r\n"));
    }

    #[test]
    fn opus_answer_fmtp_leaves_an_answer_without_opus_alone() {
        let answer =
            "m=audio 0 UDP/TLS/RTP/SAVPF 0\r\na=mid:1\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n";
        assert_eq!(opus_answer_fmtp(answer), answer);
    }

    #[test]
    fn audio_rtp_and_wallclock_come_from_the_same_origin_as_the_video() {
        // O mesmo QPC de captura dá ticks de 48 kHz e de 90 kHz que descrevem o mesmo
        // instante, e o wallclock (Sender Report) é o mesmo nas duas trilhas.
        let anchor = Instant::now();
        let media = MediaClock::from_parts(1_000_000_000, anchor);
        let capture = 1_000_000_000 + 25_000_000; // 2,5 s depois da origem

        let video_ticks = RtpClock::from_origin(media.origin_100ns()).ticks(capture);
        let audio_ticks = media.rtp_ticks(clock::AUDIO_RATE, capture);
        assert_eq!(video_ticks, 225_000);
        assert_eq!(audio_ticks, 120_000);
        assert_eq!(
            video_ticks * clock::AUDIO_RATE / clock::VIDEO_RATE,
            audio_ticks
        );

        let now = anchor + Duration::from_secs(5);
        let video_wall = media.instant_at(capture, now);
        let audio_wall = media.instant_at(capture, now);
        assert_eq!(video_wall, audio_wall);
        assert_eq!(video_wall, anchor + Duration::from_millis(2500));
    }

    #[test]
    fn audio_timestamps_are_converted_from_100ns_to_48khz() {
        let media = MediaClock::from_parts(500, Instant::now());
        assert_eq!(media.rtp_ticks(clock::AUDIO_RATE, 500), 0);
        // 20 ms = 960 ticks; 1 s = 48.000.
        assert_eq!(media.rtp_ticks(clock::AUDIO_RATE, 500 + 200_000), 960);
        assert_eq!(media.rtp_ticks(clock::AUDIO_RATE, 500 + 10_000_000), 48_000);
        // Antes da origem não anda para trás.
        assert_eq!(media.rtp_ticks(clock::AUDIO_RATE, 0), 0);
    }

    #[test]
    fn rtp_clock_from_origin_counts_from_the_shared_origin() {
        let mut clock = RtpClock::from_origin(10_000_000);
        assert_eq!(clock.ticks(10_000_000), 0);
        assert_eq!(clock.ticks(20_000_000), 90_000);
        // Sem passar para trás nem repetir.
        assert_eq!(clock.ticks(20_000_000), 90_001);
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
        assert_eq!(
            std::fs::read_to_string(&first).unwrap(),
            "v=0\r\nprimeira\r\n"
        );
        assert_eq!(
            std::fs::read_to_string(&second).unwrap(),
            "v=0\r\nsegunda\r\n"
        );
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
            .accept(&sdp, None, Instant::now(), 0)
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
                viewer_id: None,
            }))
        );
    }

    #[test]
    fn the_viewer_id_header_is_read_and_validated() {
        let ok = parse_request(
            b"POST /offer HTTP/1.1\r\nx-viewer-id: ab-12_Z\r\nContent-Length: 0\r\n\r\n",
        )
        .unwrap()
        .unwrap();
        assert_eq!(ok.viewer_id.as_deref(), Some("ab-12_Z"));
        for bad in ["", "a b", "a/b", &"x".repeat(65)] {
            let request = format!("POST /offer HTTP/1.1\r\nX-Viewer-Id: {bad}\r\n\r\n");
            assert!(parse_request(request.as_bytes()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn an_offer_with_the_same_id_replaces_the_old_connection() {
        let mut state = test_loop();
        let mut viewers = Vec::new();
        let now = Instant::now();
        admit(
            &mut state,
            &mut viewers,
            &iphone_offer(),
            Some("aba-1"),
            now,
        )
        .expect("primeira");
        admit(
            &mut state,
            &mut viewers,
            &chrome_offer(),
            Some("aba-2"),
            now,
        )
        .expect("outra aba");
        assert_eq!(viewers.len(), 2);
        let first = viewers[0].id;
        // Mesmo id: continua com 2 na sala, o v1 sai e o novo entra.
        admit(
            &mut state,
            &mut viewers,
            &iphone_offer(),
            Some("aba-1"),
            now,
        )
        .expect("reconexão");
        assert_eq!(viewers.len(), 2);
        assert!(viewers.iter().all(|viewer| viewer.id != first));
        assert_eq!(
            viewers
                .iter()
                .filter(|v| v.key.as_deref() == Some("aba-1"))
                .count(),
            1
        );
        assert_eq!(
            viewers[0].key.as_deref(),
            Some("aba-2"),
            "a outra aba não mexeu"
        );
        let closed = &state.summary.closed;
        assert_eq!(
            (closed.len(), closed[0].id, closed[0].why.as_str()),
            (1, first, "substituido")
        );
    }

    #[test]
    fn a_replacement_works_with_a_full_room_and_a_new_id_does_not() {
        let mut state = test_loop();
        let mut viewers = Vec::new();
        let now = Instant::now();
        for n in 0..MAX_VIEWERS {
            admit(
                &mut state,
                &mut viewers,
                &iphone_offer(),
                Some(&format!("aba-{n}")),
                now,
            )
            .expect("entra");
        }
        let err = admit(&mut state, &mut viewers, &iphone_offer(), Some("nova"), now).unwrap_err();
        assert!(err.contains("sala cheia"), "{err}");
        assert_eq!(viewers.len(), MAX_VIEWERS);
        admit(
            &mut state,
            &mut viewers,
            &iphone_offer(),
            Some("aba-2"),
            now,
        )
        .expect("substitui");
        assert_eq!(viewers.len(), MAX_VIEWERS);
        // Sem id, cada offer é um espectador novo.
        assert!(admit(&mut state, &mut viewers, &iphone_offer(), None, now).is_err());
    }

    #[test]
    fn the_local_preview_does_not_take_a_seat_in_the_room() {
        let mut state = test_loop();
        let mut viewers = Vec::new();
        let now = Instant::now();
        let preview = format!("{LOCAL_PREVIEW_PREFIX}a");
        admit(&mut state, &mut viewers, &chrome_offer(), Some(&preview), now).expect("prévia");
        for n in 0..MAX_VIEWERS {
            let key = format!("aba-{n}");
            admit(&mut state, &mut viewers, &iphone_offer(), Some(&key), now).expect("vaga livre");
        }
        assert!(admit(&mut state, &mut viewers, &iphone_offer(), Some("nova"), now).is_err());
        let other = format!("{LOCAL_PREVIEW_PREFIX}b");
        admit(&mut state, &mut viewers, &chrome_offer(), Some(&other), now)
            .expect("prévia abre com a sala cheia");
        assert_eq!(room_viewers(&viewers), MAX_VIEWERS);
    }

    #[test]
    fn a_dropped_local_preview_is_not_reoffered_to_the_room() {
        let mut state = test_loop();
        let mut viewers = Vec::new();
        let now = Instant::now();
        let preview = format!("{LOCAL_PREVIEW_PREFIX}a");
        for key in [preview.as_str(), "aba-1"] {
            admit(&mut state, &mut viewers, &chrome_offer(), Some(key), now).expect("entra");
        }
        for viewer in viewers.iter_mut() {
            viewer.gone = Some("desconectou".into());
        }
        let mut attempts = HashMap::new();
        let mut reoffers = Vec::new();
        purge_failed_viewers(&mut state, &mut viewers, now, &mut attempts, &mut reoffers);
        assert!(viewers.is_empty());
        let peers: Vec<_> = reoffers.iter().map(|item| item.peer.as_str()).collect();
        assert_eq!(peers, ["aba-1"]);
    }

    #[test]
    fn a_refused_replacement_keeps_the_old_connection() {
        let mut state = test_loop();
        let mut viewers = Vec::new();
        let now = Instant::now();
        admit(
            &mut state,
            &mut viewers,
            &iphone_offer(),
            Some("aba-1"),
            now,
        )
        .expect("entra");
        let kept = viewers[0].id;
        let err = admit(
            &mut state,
            &mut viewers,
            &offer_with_video(
                "104 108",
                "a=rtpmap:104 VP8/90000\r\na=rtpmap:108 VP9/90000\r\n",
            ),
            Some("aba-1"),
            now,
        )
        .unwrap_err();
        assert!(err.contains("nenhum perfil H.264 compatível"), "{err}");
        assert_eq!((viewers.len(), viewers[0].id), (1, kept));
        assert!(state.summary.closed.is_empty());
    }

    #[test]
    fn http_parser_reads_get_and_refuses_bad_lengths() {
        let get = parse_request(b"GET / HTTP/1.1\r\n\r\n").unwrap().unwrap();
        assert_eq!((get.method.as_str(), get.path.as_str()), ("GET", "/"));
        assert!(get.body.is_empty());
        assert!(parse_request(b"POST /offer HTTP/1.1\r\nContent-Length: x\r\n\r\n").is_err());
        let huge = format!(
            "POST /offer HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
            HTTP_MAX_BYTES + 1
        );
        assert!(parse_request(huge.as_bytes()).is_err());
        assert!(parse_request(&vec![b'a'; HTTP_MAX_BYTES + 1]).is_err());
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
    fn an_idr_without_parameter_sets_receives_the_saved_pair() {
        let sps = vec![0, 0, 0, 1, 0x67, 100, 0x00, 31];
        let pps = vec![0, 0, 1, 0x68, 0xce, 0x38];
        let mut sets = ParameterSets::default();
        sets.observe(&sps);
        sets.observe(&pps);
        assert!(sets.is_complete());

        let mut newer = sps.clone();
        newer[7] = 40;
        sets.observe(&newer);
        assert_eq!(sets.sps[7], 40, "o último SPS é o que fica");

        let mut idr = vec![0, 0, 0, 1, 0x65, 0x88];
        assert_eq!(
            supply_idr_parameter_sets(&mut idr, &sets),
            IdrParameters::Inserted
        );
        assert!(annexb_has_nal_type(&idr, 7));
        assert!(annexb_has_nal_type(&idr, 8));
        assert!(annexb_has_idr(&idr));
        assert_eq!(sps_profile_level(&idr), Some((100, 0x00, 40)));
        assert_eq!(sets.sps[6], 0x00, "a cópia guardada continua sem a marca");
        assert!(idr.ends_with(&[0x65, 0x88]));

        let mut complete = idr.clone();
        let len_before = complete.len();
        assert_eq!(
            supply_idr_parameter_sets(&mut complete, &sets),
            IdrParameters::Present
        );
        assert!(complete.len() > len_before, "repõe SPS/PPS antes do IDR");

        let mut slice = vec![0, 0, 0, 1, 0x61, 0x88];
        assert_eq!(
            supply_idr_parameter_sets(&mut slice, &sets),
            IdrParameters::NotIdr
        );
        assert_eq!(slice, vec![0, 0, 0, 1, 0x61, 0x88]);

        let mut bare = vec![0, 0, 0, 1, 0x65, 0x88];
        assert_eq!(
            supply_idr_parameter_sets(&mut bare, &ParameterSets::default()),
            IdrParameters::Missing
        );
        assert_eq!(bare, vec![0, 0, 0, 1, 0x65, 0x88]);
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
        assert_eq!(choose_offered_h264(&codecs), Some(0x42e02a));
        let mut with_baseline = codecs.clone();
        with_baseline.insert(
            0,
            OfferedVideoCodec {
                pt: 40,
                name: "H264".into(),
                profile_level_id: Some(0x42001f),
                packetization_mode: Some(1),
            },
        );
        assert_eq!(choose_offered_h264(&with_baseline), Some(0x42e02a));
        let baseline_only = [OfferedVideoCodec {
            pt: 102,
            name: "H264".into(),
            profile_level_id: Some(0x42e01f),
            packetization_mode: Some(1),
        }];
        assert_eq!(choose_offered_h264(&baseline_only), Some(0x42e02a));
        let mode_zero = [OfferedVideoCodec {
            pt: 96,
            name: "H264".into(),
            profile_level_id: Some(0x42001f),
            packetization_mode: Some(0),
        }];
        assert_eq!(choose_offered_h264(&mode_zero), None);
        assert!(incompatible_reason(&codecs).contains("42e02a"));
        assert_eq!(video_mline_accepted(sdp), Some(true));
        assert_eq!(
            video_mline_accepted("m=video 0 UDP/TLS/RTP/SAVPF 96\r\n"),
            Some(false)
        );
        assert_eq!(
            video_mline_accepted("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"),
            None
        );
        assert_eq!(h264_profile_name(0x42e01f), "constrained baseline");
        assert_eq!(h264_profile_name(0x42e02a), "constrained baseline");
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
            (
                tracker.nacks,
                tracker.requested,
                tracker.retransmitted,
                tracker.padding
            ),
            (1, 2, 2, 2)
        );
        let packet = [0x80, 0x73, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0x01, 0x02, 0xff];
        assert_eq!(rtx_original_seq(&packet, 12), Some(0x0102));
        assert_eq!(rtx_original_seq(&packet[..13], 12), None);
    }

    /// Navegador de mentira: um `Rtc` do str0m que só aceita um perfil H.264, no seu
    /// próprio socket UDP local.
    struct Browser {
        rtc: Rtc,
        socket: UdpSocket,
        local: SocketAddr,
        timeout: Instant,
        connected: bool,
        /// (pt, quadro) de cada `MediaData` de vídeo recebido.
        frames: Vec<(u8, Vec<u8>)>,
    }

    impl Browser {
        /// Monta o navegador e a offer recvonly dele.
        fn offer(pt: u8, plid: u32) -> (Self, String, str0m::change::SdpPendingOffer) {
            let socket = UdpSocket::bind(SocketAddr::new(LOOPBACK, 0)).expect("UDP do navegador");
            socket
                .set_read_timeout(Some(Duration::from_millis(1)))
                .expect("timeout do UDP");
            let local = socket.local_addr().expect("endereço do navegador");
            let mut config = RtcConfig::new().clear_codecs();
            config
                .codec_config()
                .add_h264(pt.into(), Some((pt + 1).into()), true, plid);
            let mut rtc = config.build(Instant::now());
            rtc.add_local_candidate(Candidate::host(local, "udp").expect("candidato"));
            let mut api = rtc.sdp_api();
            api.add_media(
                MediaKind::Video,
                str0m::media::Direction::RecvOnly,
                None,
                None,
                None,
            );
            let (offer, pending) = api.apply().expect("offer");
            let browser = Self {
                rtc,
                socket,
                local,
                timeout: Instant::now(),
                connected: false,
                frames: Vec::new(),
            };
            (browser, offer.to_sdp_string(), pending)
        }

        fn answer(&mut self, pending: str0m::change::SdpPendingOffer, answer: &str) {
            let answer = str0m::change::SdpAnswer::from_sdp_string(answer).expect("answer");
            self.rtc
                .sdp_api()
                .accept_answer(pending, answer)
                .expect("accept_answer");
        }

        fn pump(&mut self) {
            self.poll_until_timeout();
            let mut buf = vec![0; 2000];
            // O primeiro pacote espera até 1 ms para o laço ceder. Os que já estão no
            // socket saem na hora: um por vez faz o GCC ver fila no loopback.
            let mut pending = false;
            if let Ok((n, source)) = self.socket.recv_from(&mut buf) {
                self.ingest(&buf[..n], source);
                pending = true;
            }
            if pending {
                let _ = self.socket.set_read_timeout(Some(Duration::ZERO));
                loop {
                    match self.socket.recv_from(&mut buf) {
                        Ok((n, source)) => self.ingest(&buf[..n], source),
                        Err(err)
                            if matches!(
                                err.kind(),
                                ErrorKind::WouldBlock | ErrorKind::TimedOut
                            ) =>
                        {
                            break;
                        }
                        Err(_) => break,
                    }
                }
                let _ = self
                    .socket
                    .set_read_timeout(Some(Duration::from_millis(1)));
            }
            let now = Instant::now();
            if self.timeout <= now {
                self.rtc
                    .handle_input(Input::Timeout(now))
                    .expect("timeout do navegador");
            }
            self.poll_until_timeout();
        }

        fn poll_until_timeout(&mut self) {
            loop {
                match self.rtc.poll_output().expect("poll_output do navegador") {
                    Output::Timeout(at) => {
                        self.timeout = at;
                        break;
                    }
                    Output::Transmit(transmit) => {
                        let _ = self
                            .socket
                            .send_to(&transmit.contents, transmit.destination);
                    }
                    Output::Event(Event::Connected) => self.connected = true,
                    Output::Event(Event::MediaData(data)) => {
                        self.frames.push((*data.pt, data.data.to_vec()));
                    }
                    Output::Event(_) => {}
                }
            }
        }

        fn ingest(&mut self, bytes: &[u8], source: SocketAddr) {
            let now = Instant::now();
            let Ok(contents) = bytes.try_into() else {
                return;
            };
            let input = Input::Receive(
                now,
                Receive {
                    proto: Protocol::Udp,
                    source,
                    destination: self.local,
                    contents,
                },
            );
            self.rtc.handle_input(input).expect("receive do navegador");
        }
    }

    /// Roda a sala e os navegadores até `done` ou 10 s.
    fn pump_until(
        state: &mut RtcLoop,
        viewers: &mut [Viewer],
        browsers: &mut [&mut Browser],
        done: impl Fn(&[&mut Browser]) -> bool,
    ) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !done(browsers) {
            assert!(Instant::now() < deadline, "tempo esgotado na sala de teste");
            for browser in browsers.iter_mut() {
                browser.pump();
            }
            state.step(viewers);
        }
    }

    /// IDR de mentira em Annex B: SPS Constrained High 3.1, PPS e uma fatia IDR.
    fn fake_key_unit(rtp_ticks: u64) -> Unit {
        let mut data = vec![0, 0, 0, 1, 0x67, 0x64, 0x0c, 0x1f, 0xac, 0xd9, 0x40];
        data.extend_from_slice(&[0, 0, 0, 1, 0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);
        data.extend_from_slice(&[0, 0, 0, 1, 0x65, 0x88, 0x84]);
        data.extend((0..3000u32).map(|i| (i % 251) as u8 | 1));
        Unit {
            data,
            rtp_ticks,
            wallclock: Instant::now(),
            key: true,
            bitrate_changed: false,
        }
    }

    /// Um fluxo Baseline para quem negociou 42e01f e quem negociou 42001f, na ordem
    /// dada. Os bytes são os mesmos; cada um
    /// recebe no pt que negociou. Depois o primeiro sai e o segundo continua recebendo.
    fn two_profiles_share_one_stream(first: (u8, u32), second: (u8, u32)) {
        let (wake, wakes) = mpsc::channel();
        let mut state = test_loop_with(wake, false);
        let mut viewers = Vec::new();
        let mut browsers = Vec::new();
        for (pt, plid) in [first, second] {
            let (mut browser, offer, pending) = Browser::offer(pt, plid);
            let (viewer, answer) = state
                .accept(&offer, None, Instant::now(), viewers.len())
                .unwrap_or_else(|err| panic!("{plid:06x} recusado: {err}"));
            assert_eq!(viewer.plid, plid, "answer:\n{answer}");
            assert_eq!(
                viewer.pt.map(|pt| *pt),
                Some(pt),
                "cada um no pt que negociou"
            );
            browser.answer(pending, &answer);
            viewers.push(viewer);
            browsers.push(browser);
        }
        let [a, b] = &mut browsers[..] else {
            unreachable!()
        };
        pump_until(&mut state, &mut viewers, &mut [&mut *a, &mut *b], |b| {
            b.iter().all(|b| b.connected)
        });
        assert!(viewers.iter().all(|viewer| viewer.connected_at.is_some()));
        assert_eq!(state.connected, 2);

        let unit = fake_key_unit(90_000);
        let sent = unit.data.clone();
        state.write(&mut viewers, unit, Instant::now());
        pump_until(&mut state, &mut viewers, &mut [&mut *a, &mut *b], |b| {
            b.iter().all(|b| !b.frames.is_empty())
        });
        assert_eq!(a.frames[0], (first.0, sent.clone()));
        assert_eq!(b.frames[0], (second.0, sent.clone()));
        assert_eq!(
            state.idr[IdrReason::Connection.index()],
            1,
            "um IDR para os dois"
        );
        assert!(viewers.iter().all(|viewer| viewer.stats.idr_served == 1));

        let gone = viewers.remove(0);
        state.close(gone, Instant::now(), "teste");
        assert_eq!(state.connected, 1);
        let unit = fake_key_unit(93_000);
        state.write(&mut viewers, unit, Instant::now());
        pump_until(&mut state, &mut viewers, &mut [&mut *a, &mut *b], |b| {
            b[1].frames.len() >= 2
        });
        assert_eq!(b.frames[1], (second.0, sent));
        assert_eq!(a.frames.len(), 1, "quem saiu não recebe mais");

        let counts: Vec<usize> = wakes
            .try_iter()
            .filter_map(|wake| match wake {
                Wake::Viewers(count) => Some(count),
                _ => None,
            })
            .collect();
        assert_eq!(counts, vec![1, 2, 1]);
    }

    /// A prévia recebe os mesmos bytes do espectador, sem contar como um e sem mandar no
    /// bitrate enquanto ele estiver lá.
    #[test]
    fn the_local_preview_gets_the_same_bytes_without_counting_as_a_viewer() {
        let (wake, wakes) = mpsc::channel();
        let mut state = test_loop_with(wake, false);
        let mut viewers = Vec::new();
        let mut browsers = Vec::new();
        let preview = format!("{LOCAL_PREVIEW_PREFIX}a");
        for key in [preview.as_str(), "espectador"] {
            let (mut browser, offer, pending) = Browser::offer(118, 0x42e02a);
            let answer = admit(&mut state, &mut viewers, &offer, Some(key), Instant::now())
                .expect("aceita");
            browser.answer(pending, &answer);
            browsers.push(browser);
            let index = browsers.len() - 1;
            let mut refs: Vec<&mut Browser> = browsers.iter_mut().collect();
            pump_until(&mut state, &mut viewers, &mut refs, |b| b[index].connected);
            if index == 0 {
                assert_eq!((state.connected, state.previews), (0, 1));
                assert!(state.drives_rate(&viewers[0]), "sozinha, ela conduz o bitrate");
            }
        }
        assert_eq!((state.connected, state.previews), (1, 1));
        assert!(!state.drives_rate(&viewers[0]));
        assert!(state.drives_rate(&viewers[1]));

        let unit = fake_key_unit(90_000);
        let sent = unit.data.clone();
        state.write(&mut viewers, unit, Instant::now());
        let mut refs: Vec<&mut Browser> = browsers.iter_mut().collect();
        pump_until(&mut state, &mut viewers, &mut refs, |b| {
            b.iter().all(|b| !b.frames.is_empty())
        });
        assert_eq!(browsers[0].frames[0].1, sent);
        assert_eq!(browsers[1].frames[0].1, sent);

        // O espectador sai e a prévia segue pedindo vídeo ao encoder.
        let gone = viewers.remove(1);
        state.close(gone, Instant::now(), "teste");
        assert_eq!((state.connected, state.receiving()), (0, 1));
        let gone = viewers.remove(0);
        state.close(gone, Instant::now(), "teste");
        assert_eq!(state.receiving(), 0);
        assert_eq!(state.summary.closed.len(), 1, "a prévia não entra no resumo");
        let counts: Vec<usize> = wakes
            .try_iter()
            .filter_map(|wake| match wake {
                Wake::Viewers(count) => Some(count),
                _ => None,
            })
            .collect();
        assert_eq!(counts, vec![1, 2, 1, 0]);
    }

    #[test]
    fn chrome_then_iphone_receive_the_same_stream() {
        two_profiles_share_one_stream((118, 0x42e02a), (120, 0x42002a));
    }

    #[test]
    fn iphone_then_chrome_receive_the_same_stream() {
        two_profiles_share_one_stream((120, 0x42002a), (118, 0x42e02a));
    }

    /// Quadro de `bytes` no total. O primeiro (e qualquer pedido de fila) é IDR.
    fn paced_unit(rtp_ticks: u64, bytes: usize, key: bool) -> Unit {
        let mut data = Vec::with_capacity(bytes);
        if key {
            data.extend_from_slice(&[0, 0, 0, 1, 0x67, 0x64, 0x0c, 0x1f, 0xac, 0xd9, 0x40]);
            data.extend_from_slice(&[0, 0, 0, 1, 0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);
            data.extend_from_slice(&[0, 0, 0, 1, 0x65, 0x88, 0x84]);
        } else {
            data.extend_from_slice(&[0, 0, 0, 1, 0x41, 0x88, 0x84]);
        }
        if data.len() < bytes {
            data.resize(bytes, 0x5a);
        }
        Unit {
            data,
            rtp_ticks,
            wallclock: Instant::now(),
            key,
            bitrate_changed: false,
        }
    }

    /// Três espectadores no laço real, encoder falso a 12 Mbps, sem rede além do loopback.
    /// A fila não passa de 300 ms e o alvo fica na faixa do que saiu pelo socket.
    #[test]
    fn three_viewers_drain_a_12_mbps_encoder_without_a_growing_queue() {
        let _timer = TimerPeriod::begin();
        let (wake, _wakes) = mpsc::channel();
        let mut state = test_loop_with(wake, false);
        let mut viewers = Vec::new();
        let mut browsers = Vec::new();
        for _ in 0..3 {
            let (mut browser, offer, pending) = Browser::offer(118, 0x42e02a);
            let (viewer, answer) = state
                .accept(&offer, None, Instant::now(), viewers.len())
                .expect("offer");
            browser.answer(pending, &answer);
            viewers.push(viewer);
            browsers.push(browser);
        }
        {
            let [a, b, c] = &mut browsers[..] else {
                unreachable!()
            };
            pump_until(&mut state, &mut viewers, &mut [a, b, c], |group| {
                group.iter().all(|browser| browser.connected)
            });
        }
        for viewer in &mut viewers {
            viewer.rtc.bwe().reset(Bitrate::bps(12_000_000));
            viewer
                .rtc
                .bwe()
                .set_bitrate(Bitrate::bps(12_000_000), Bitrate::bps(20_000_000));
        }
        state.governor.pin_applied(12_000_000);

        // Navegadores sem espera no socket: o que o teste mede é a fila, não o timer.
        // No runner (Windows Server 2025) um recv com timeout de 1 ms leva ~12 ms mesmo
        // depois do timeBeginPeriod, e o laço de 3 navegadores + host andava a ~55 ms por volta.
        for browser in &browsers {
            browser.socket.set_nonblocking(true).expect("socket do navegador sem espera");
        }
        // Diagnóstico: quanto custa de verdade um recv com timeout de 1 ms neste Windows.
        {
            let probe = UdpSocket::bind(SocketAddr::new(LOOPBACK, 0)).expect("UDP de calibração");
            probe
                .set_read_timeout(Some(Duration::from_millis(1)))
                .expect("timeout de calibração");
            let mut scratch = [0u8; 16];
            let begun = Instant::now();
            for _ in 0..20 {
                let _ = probe.recv_from(&mut scratch);
            }
            eprintln!("[diag] 20 recv com timeout de 1 ms: {:?}", begun.elapsed());
        }
        let mut pump_time = Duration::ZERO;
        let mut step_time = Duration::ZERO;
        let mut laps = 0u32;
        let started = Instant::now();
        let frame_every = Duration::from_nanos(1_000_000_000 / 30);
        let mut next_frame = started;
        let mut ticks = 0u64;
        let mut marked: Option<(Instant, Vec<u64>)> = None;
        while started.elapsed() < Duration::from_secs(2) {
            laps += 1;
            if Instant::now() >= next_frame {
                let key = ticks == 0 || viewers.iter().any(|viewer| viewer.awaiting_key);
                state.write(
                    &mut viewers,
                    paced_unit(ticks * 3_000, 50_000, key),
                    Instant::now(),
                );
                next_frame += frame_every;
                ticks += 1;
            }
            let lap_start = Instant::now();
            for browser in &mut browsers {
                browser.pump();
            }
            pump_time += lap_start.elapsed();
            let step_start = Instant::now();
            state.step(&mut viewers);
            step_time += step_start.elapsed();
            state.request_keyframe(Instant::now());
            if marked.is_none() && started.elapsed() >= Duration::from_secs(1) {
                marked = Some((
                    Instant::now(),
                    viewers.iter().map(|viewer| viewer.stats.socket_bytes).collect(),
                ));
            }
        }

        let (marked_at, before) = marked.expect("a janela de 1 s não abriu");
        let millis = marked_at.elapsed().as_millis().max(1) as u128;
        let rates: Vec<i64> = viewers
            .iter()
            .zip(before)
            .map(|(viewer, then)| {
                let bytes = viewer.stats.socket_bytes.saturating_sub(then);
                (bytes as u128 * 8 * 1000 / millis) as i64
            })
            .collect();
        let min_sent = rates.iter().copied().min().unwrap_or(0);
        let peak = viewers
            .iter()
            .map(|viewer| viewer.peak_queue_ms)
            .max()
            .unwrap_or(0);
        let target = state.governor.applied_bps();
        let estimates: Vec<_> = viewers.iter().map(|viewer| viewer.estimate_bps).collect();
        eprintln!("[diag] voltas {laps}, pump {pump_time:?}, step {step_time:?}, quadros {ticks}");
        assert!(ticks >= 50, "o encoder falso entregou {ticks} quadros");
        assert!(
            rates.iter().all(|rate| *rate >= 9_000_000),
            "envio preso: {rates:?} bps (alvo {target}) estimativa {estimates:?} fila {peak}"
        );
        assert!(peak <= 300, "fila de {peak} ms");
        assert!(
            (target as f64) <= min_sent as f64 * 1.15 + 500_000.0,
            "alvo {target} acima do que saiu {min_sent}"
        );
        assert!(
            target >= 8_000_000,
            "alvo {target} não convergiu para o envio {min_sent}"
        );
    }

    #[test]
    fn a_stuck_queue_keeps_the_ssrc_and_asks_for_a_picture_after_draining() {
        let (wake, _wakes) = mpsc::channel();
        let mut state = test_loop_with(wake, false);
        let (mut browser, offer, pending) = Browser::offer(118, 0x42e02a);
        let (viewer, answer) = state.accept(&offer, None, Instant::now(), 0).expect("offer");
        browser.answer(pending, &answer);
        let mut viewers = vec![viewer];
        pump_until(&mut state, &mut viewers, &mut [&mut browser], |group| {
            group[0].connected
        });
        state.write(&mut viewers, paced_unit(3_000, 4_000, true), Instant::now());
        pump_until(&mut state, &mut viewers, &mut [&mut browser], |group| {
            !group[0].frames.is_empty()
        });
        assert_eq!(browser.frames.len(), 1);

        let mid = viewers[0].mid.expect("mid");
        let ssrc = |viewer: &mut Viewer| {
            viewer.rtc.direct_api().stream_tx_by_mid(mid, None).expect("stream").ssrc()
        };
        let before = ssrc(&mut viewers[0]);
        let start = Instant::now();
        viewers[0].stats.written_bytes = viewers[0].stats.socket_bytes + 4_000_000;
        viewers[0].samples.clear();
        let socket = viewers[0].stats.socket_bytes.saturating_sub(10_000);
        viewers[0].samples.push_back(BytePoint {
            at: start - Duration::from_millis(900),
            socket,
            written: 0,
        });
        viewers[0].late_join = false;
        assert!(state.relieve_if_stuck(&mut viewers[0], start), "fila presa");
        assert!(viewers[0].waiting_idr);
        // O navegador não segue um SSRC novo no meio da live: a imagem congelava.
        assert_eq!(ssrc(&mut viewers[0]), before);

        let asked = state.gate.requests;
        viewers[0].draining_since = Some(start);
        state.resume_after_drain(&mut viewers[0], start + DRAIN_LIMIT);
        assert_eq!(state.gate.requests, asked + 1, "a retomada pede um quadro completo");
        assert!(viewers[0].draining_since.is_none());
        state.resume_after_drain(&mut viewers[0], start + DRAIN_LIMIT * 2);
        assert_eq!(state.gate.requests, asked + 1, "um pedido por fila presa");
    }

    #[test]
    fn a_local_name_candidate_never_blocks_the_media_loop() {
        let (tx, rx) = mpsc::channel();
        let line = "candidate:1 1 udp 1 nome-que-nao-existe-telinha.local 9 typ host";
        assert!(is_mdns_candidate(line));
        assert!(!is_mdns_candidate("candidate:1 1 udp 1 192.168.0.8 9 typ host"));
        let start = Instant::now();
        resolve_mdns_candidate(1, line.to_string(), tx);
        assert!(start.elapsed() < Duration::from_millis(100), "a tradução fica fora do laço");
        // Nome desconhecido: a thread termina sem devolver candidato.
        assert!(rx.recv_timeout(Duration::from_secs(20)).is_err());
    }

    #[test]
    fn candidato_sem_rota_nao_derruba_o_espectador() {
        let (wake, _wakes) = mpsc::channel();
        let mut state = test_loop_with(wake, false);
        let (_browser, offer, _pending) = Browser::offer(118, 0x42e02a);
        let (mut viewer, _answer) = state.accept(&offer, None, Instant::now(), 0).expect("offer");
        // Socket em 127.0.0.1 não alcança a rede: o Windows devolve 10051 e o Linux, EINVAL.
        let sent = state.write_udp(&mut viewer, b"stun", "192.0.2.1:9".parse().unwrap());
        assert!(matches!(sent, UdpSend::Sent));
        assert_eq!(viewer.gone, None);
        assert_eq!(viewer.stats.socket_bytes, 0);
    }

    /// O laço também escreve o vídeo: preso no socket, ele descartava quadros e a sala inteira
    /// congelava até o próximo quadro-chave.
    #[test]
    fn pacotes_chegando_sem_parar_nao_prendem_o_laco_do_host() {
        let mut state = test_loop();
        let target = state.socket.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&stop);
        let sender = thread::spawn(move || {
            let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
            while !flag.load(Ordering::SeqCst) {
                let _ = socket.send_to(b"ruido", target);
                thread::sleep(Duration::from_millis(1));
            }
        });
        thread::sleep(Duration::from_millis(20));
        let mut laps: Vec<Duration> = (0..20)
            .map(|_| {
                let started = Instant::now();
                state.step(&mut []);
                started.elapsed()
            })
            .collect();
        stop.store(true, Ordering::SeqCst);
        sender.join().unwrap();
        // Laço preso atrasa todas as voltas. Uma só lenta é a máquina de teste ocupada.
        laps.sort();
        assert!(laps[laps.len() / 2] < Duration::from_millis(33), "voltas: {laps:?}");
    }

    #[test]
    fn com_arvore_o_host_abre_tres_envios_e_enfileira_o_resto() {
        let (wake, _wakes) = mpsc::channel();
        let mut state = test_loop_with(wake, false);
        let mut viewers = Vec::new();
        let now = Instant::now();
        state.slots = Some(HostSlots::default());
        for index in 0..50 {
            state.slots.as_mut().unwrap().request(&format!("p{index}"), false, now, None, None);
        }
        open_waiting(&mut state, &mut viewers, now);
        assert_eq!(viewers.len(), crate::native_stream::host_slots::HOST_SLOTS);
        viewers.remove(0);
        open_waiting(&mut state, &mut viewers, now);
        assert_eq!(viewers.last().unwrap().key.as_deref(), Some("p3"), "a vaga livre vai para o próximo");
        assert_eq!(state.session_cap(), EMERGENCY_LIMIT + 2);
        state.slots = None;
        assert_eq!(state.session_cap(), MAX_VIEWERS, "sem árvore, o limite do release não muda");
    }

    #[test]
    fn only_a_connected_relay_parent_gets_a_second_session() {
        let (wake, _wakes) = mpsc::channel();
        let mut state = test_loop_with(wake, false);
        let (mut browser, offer, pending) = Browser::offer(118, 0x42e02a);
        let (viewer, answer) = state.accept(&offer, None, Instant::now(), 0).expect("offer");
        browser.answer(pending, &answer);
        let mut viewers = vec![viewer];
        pump_until(&mut state, &mut viewers, &mut [&mut browser], |group| {
            group[0].connected
        });
        state.write(&mut viewers, paced_unit(3_000, 4_000, true), Instant::now());
        pump_until(&mut state, &mut viewers, &mut [&mut browser], |group| {
            !group[0].frames.is_empty()
        });
        assert_eq!(browser.frames.len(), 1);

        let parents = HashMap::from([("filho".to_string(), "no".to_string())]);
        viewers[0].key = Some("no".into());
        assert!(wants_node_session(&viewers, &parents, "no"));
        assert!(!wants_node_session(&viewers, &HashMap::new(), "no"), "fora do plano");
        assert!(!wants_node_session(&viewers, &parents, "filho"), "não é retransmissor");
        viewers[0].connected_at = None;
        assert!(!wants_node_session(&viewers, &parents, "no"), "ainda abrindo");
    }

    #[test]
    fn a_full_video_queue_never_breaks_the_reference_chain() {
        let queue = VideoUnitQueue::default();
        let push = |ticks: u64, key: bool| {
            queue.push(Unit {
                data: vec![1],
                rtp_ticks: ticks,
                wallclock: Instant::now(),
                key,
                bitrate_changed: false,
            })
        };
        let taken = || queue.take_all().iter().map(|unit| unit.rtp_ticks).collect::<Vec<_>>();
        push(0, true);
        push(1, false);
        push(2, false);
        assert_eq!(taken(), [0, 1, 2], "atraso curto: tudo sai, em ordem");
        for ticks in 3..12 {
            push(ticks, false);
        }
        assert!(!queue.needs_key(), "a fila ainda não saiu");
        assert_eq!(taken(), [3, 4, 5, 6, 7, 8], "sai só o trecho contínuo");
        assert!(queue.needs_key());
        push(12, false);
        assert!(taken().is_empty(), "sem a referência, nada sai até o IDR");
        push(13, true);
        push(14, false);
        assert!(!queue.needs_key());
        assert_eq!(taken(), [13, 14]);
    }

    #[test]
    fn a_viewer_waiting_for_idr_drops_frames_until_sps_and_pps() {
        let (wake, _wakes) = mpsc::channel();
        let mut state = test_loop_with(wake, false);
        let (mut browser, offer, pending) = Browser::offer(118, 0x42e02a);
        let (viewer, answer) = state.accept(&offer, None, Instant::now(), 0).expect("offer");
        browser.answer(pending, &answer);
        let mut viewers = vec![viewer];
        pump_until(&mut state, &mut viewers, &mut [&mut browser], |group| {
            group[0].connected
        });
        state.write(&mut viewers, paced_unit(3_000, 4_000, true), Instant::now());
        pump_until(&mut state, &mut viewers, &mut [&mut browser], |group| {
            !group[0].frames.is_empty()
        });
        assert_eq!(browser.frames.len(), 1);

        viewers[0].waiting_idr = true;
        viewers[0].awaiting_key = true;
        viewers[0].held_frames = 0;
        for n in 0..3 {
            state.write(
                &mut viewers,
                paced_unit(6_000 + n * 3_000, 2_000, false),
                Instant::now(),
            );
        }
        state.write(
            &mut viewers,
            Unit {
                data: vec![0, 0, 0, 1, 0x65, 0x88, 0x84, 0x11],
                rtp_ticks: 20_000,
                wallclock: Instant::now(),
                key: true,
                bitrate_changed: false,
            },
            Instant::now(),
        );
        for _ in 0..5 {
            browser.pump();
            state.step(&mut viewers);
        }
        assert_eq!(browser.frames.len(), 1, "p e idr sem sps/pps não saem");
        assert!(viewers[0].waiting_idr);
        assert_eq!(viewers[0].held_frames, 4);

        let recovery = paced_unit(24_000, 4_000, true);
        assert!(opens_decoder(&recovery.data));
        state.write(&mut viewers, recovery, Instant::now());
        pump_until(&mut state, &mut viewers, &mut [&mut browser], |group| {
            group[0].frames.len() >= 2
        });
        assert!(!viewers[0].waiting_idr);
        assert!(!viewers[0].awaiting_key);
        assert_eq!(viewers[0].held_frames, 0);
        assert_eq!(browser.frames.len(), 2);
        let picture = &browser.frames[1].1;
        assert!(annexb_has_nal_type(picture, 7));
        assert!(annexb_has_nal_type(picture, 8));
        assert!(annexb_has_idr(picture));
    }

    #[test]
    fn a_failed_firewall_add_keeps_the_previous_rule() {
        assert!(matches!(firewall_add_result(true, ""), FirewallAdd::Added));
        assert!(matches!(
            firewall_add_result(false, "The specified rule already exists."),
            FirewallAdd::Kept
        ));
        assert!(matches!(
            firewall_add_result(false, "Já existe uma regra com o nome especificado."),
            FirewallAdd::Kept
        ));
        assert!(matches!(
            firewall_add_result(false, "The requested operation requires elevation."),
            FirewallAdd::Refused
        ));
    }

    #[test]
    fn srflx_renovado_vai_so_para_quem_nao_conectou() {
        let velho = SocketAddr::from(([203, 0, 113, 7], 40000));
        let novo = SocketAddr::from(([203, 0, 113, 7], 40001));
        let (tx, rx) = mpsc::channel();
        let mut state = test_loop();
        state.srflx = Some(velho);
        state.trickle = Some(tx);
        let mut viewers = Vec::new();
        let agora = Instant::now();
        state.originate(&mut viewers, "p4", agora).expect("offer");
        let sinais: Vec<FromRtc> = rx.try_iter().collect();
        let sdp = sinais
            .iter()
            .find_map(|sinal| match sinal {
                FromRtc::Offer { sdp, .. } => Some(sdp.clone()),
                _ => None,
            })
            .expect("offer no canal");
        let mid_offer = video_mline_mid(&sdp).expect("mid da offer");
        let velho_linha = format!("{} {} typ srflx", velho.ip(), velho.port());
        let novo_linha = format!("{} {} typ srflx", novo.ip(), novo.port());

        state.renew_srflx(&mut viewers, novo, agora);
        let novos: Vec<(String, String)> = rx
            .try_iter()
            .filter_map(|sinal| match sinal {
                FromRtc::Ice { mid, candidate, .. } => Some((mid, candidate)),
                _ => None,
            })
            .collect();
        assert_eq!(novos.len(), 1, "um candidato novo: {novos:?}");
        assert_eq!(novos[0].0, mid_offer, "mesmo mid da offer");
        assert!(novos[0].1.contains(&novo_linha), "{}", novos[0].1);

        // Offer nova: anuncia o endereço novo e não o velho.
        state.originate(&mut viewers, "p4", agora).expect("segunda offer");
        let sinais: Vec<FromRtc> = rx.try_iter().collect();
        let candidatos: Vec<String> = sinais
            .iter()
            .filter_map(|sinal| match sinal {
                FromRtc::Ice { candidate, .. } => Some(candidate.clone()),
                _ => None,
            })
            .collect();
        assert!(candidatos.iter().any(|linha| linha.contains(&novo_linha)), "{candidatos:?}");
        assert!(!candidatos.iter().any(|linha| linha.contains(&velho_linha)), "{candidatos:?}");
    }

    #[test]
    fn sala_offer_is_sendrecv_with_both_h264_profiles() {
        let (tx, rx) = mpsc::channel();
        let mut state = test_loop_audio(true);
        state.trickle = Some(tx);
        let mut viewers = Vec::new();
        state
            .originate(&mut viewers, "p2", Instant::now())
            .expect("offer");
        let FromRtc::Offer { peer, sdp, .. } = rx.try_recv().expect("offer no canal") else {
            panic!("a primeira mensagem é a offer");
        };
        assert_eq!(peer, "p2");
        assert!(sdp.contains("a=sendrecv"), "{sdp}");
        assert!(!sdp.contains("a=sendonly"), "{sdp}");
        assert!(sdp.contains("profile-level-id=42e02a"), "{sdp}");
        assert!(sdp.contains("profile-level-id=42002a"), "{sdp}");
        assert!(sdp.contains("opus/48000/2"), "{sdp}");
        assert!(matches!(rx.try_recv(), Ok(FromRtc::Ice { .. })));

        let mut quiet = test_loop();
        let (tx, rx) = mpsc::channel();
        quiet.trickle = Some(tx);
        quiet
            .originate(&mut Vec::new(), "p3", Instant::now())
            .expect("offer sem áudio");
        let FromRtc::Offer { sdp, .. } = rx.try_recv().expect("offer") else {
            panic!("offer");
        };
        assert!(!sdp.contains("opus/48000"));

        let relay = Candidate::from_sdp_string("candidate:1 1 udp 1 9.9.9.9 3478 typ relay")
            .expect("relay");
        assert_eq!(ice_kind_name(relay.kind()), "relay");
        assert_eq!(
            remote_ice_kind(relay.addr(), &[(relay.addr(), "relay")]),
            "relay"
        );
        let host = "127.0.0.1:9".parse().unwrap();
        let mapped = "203.0.113.5:9".parse().unwrap();
        assert_eq!(local_ice_kind(host, host, Some(mapped), None, &[]), "host");
        assert_eq!(local_ice_kind(mapped, host, Some(mapped), None, &[]), "srflx");
        let relay_addr: SocketAddr = "203.0.113.9:50000".parse().unwrap();
        assert_eq!(
            local_ice_kind(relay_addr, host, Some(mapped), Some(relay_addr), &[]),
            "relay"
        );
        let wifi: SocketAddr = "192.168.15.4:9".parse().unwrap();
        assert_eq!(local_ice_kind(wifi, host, Some(mapped), None, &[wifi]), "host");
        assert_eq!(
            literal_mdns_candidate("candidate:1 1 udp 1 192.168.0.8 9 typ host"),
            "candidate:1 1 udp 1 192.168.0.8 9 typ host"
        );
        assert_eq!(
            prefer_lan([
                Ipv4Addr::new(8, 8, 8, 8),
                Ipv4Addr::new(127, 0, 0, 1),
                Ipv4Addr::new(192, 168, 15, 4),
                Ipv4Addr::new(169, 254, 1, 1),
            ]),
            vec![Ipv4Addr::new(192, 168, 15, 4), Ipv4Addr::new(8, 8, 8, 8)]
        );
    }

    #[test]
    fn ice_candidates_go_out_once_in_order_with_the_video_mid() {
        let host: SocketAddr = "192.168.15.4:9".parse().unwrap();
        let other: SocketAddr = "10.0.0.4:9".parse().unwrap();
        let mapped: SocketAddr = "203.0.113.8:9".parse().unwrap();
        let loopback: SocketAddr = "127.0.0.1:9".parse().unwrap();
        assert!(usable_srflx(mapped, &[host]));
        assert!(!usable_srflx(loopback, &[host]));
        assert!(!usable_srflx(host, &[host]));
        assert!(!usable_srflx(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 9), &[host]));

        let lines = dedupe_ice(vec![
            format!("candidate:a 1 udp 1 {host} typ host"),
            format!("candidate:a 1 udp 1 {host} typ host"),
            format!("candidate:b 1 udp 1 {other} typ host"),
            format!("candidate:c 1 udp 1 {mapped} typ srflx raddr {host} rport 9"),
            "candidate:d 1 udp 1 203.0.113.9 50000 typ relay".into(),
        ]);
        assert_eq!(lines.len(), 4);
        assert!(lines[0].contains("typ host") && lines[0].contains("192.168.15.4"));
        assert!(lines[1].contains("typ host") && lines[1].contains("10.0.0.4"));
        assert!(lines[2].contains("typ srflx"));
        assert!(lines[3].contains("typ relay"));

        let (tx, rx) = mpsc::channel();
        let mut state = test_loop_audio(true);
        state.trickle = Some(tx);
        state.srflx = Some(mapped);
        let mut viewers = Vec::new();
        state.originate(&mut viewers, "p9", Instant::now()).expect("offer");
        let FromRtc::Offer { sdp, .. } = rx.try_recv().expect("offer") else {
            panic!("offer");
        };
        let mid = video_mline_mid(&sdp).expect("mid de vídeo");
        assert!(sdp.contains(&format!("a=mid:{mid}")));
        assert!(sdp.contains("a=sendrecv"));
        assert!(!sdp.contains("a=sendonly"));
        let mut seen = Vec::new();
        while let Ok(FromRtc::Ice { mid: ice_mid, candidate, .. }) = rx.try_recv() {
            assert_eq!(ice_mid, mid);
            assert!(!seen.contains(&candidate), "candidato duplicado: {candidate}");
            seen.push(candidate);
        }
        assert!(!seen.is_empty());
        let mut rank = 0;
        for candidate in &seen {
            let next = if candidate.contains("typ host") {
                0
            } else if candidate.contains("typ srflx") {
                1
            } else if candidate.contains("typ relay") {
                2
            } else {
                panic!("tipo inesperado: {candidate}");
            };
            assert!(next >= rank, "ordem {seen:?}");
            rank = next;
        }
        assert!(seen.iter().any(|line| line.contains("typ srflx")));
        assert!(matches!(
            picture_action(PictureWatch {
                connected_for: Duration::from_secs(5),
                awaiting_key: true,
                has_media: true,
                repairs: 0,
            }),
            PictureAction::Keyframe
        ));
        assert!(matches!(
            picture_action(PictureWatch {
                connected_for: Duration::from_secs(12),
                awaiting_key: true,
                has_media: false,
                repairs: 1,
            }),
            PictureAction::Drop
        ));
        assert!(matches!(
            picture_action(PictureWatch {
                connected_for: Duration::from_secs(30),
                awaiting_key: false,
                has_media: true,
                repairs: 0,
            }),
            PictureAction::Wait
        ));
    }

    /// O Chrome abre a prévia local com o código da janela e toca o H.264 do host.
    #[test]
    #[ignore = "Chrome real contra o str0m, com o site em :3000"]
    fn chrome_plays_the_local_preview() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let dir = std::env::temp_dir().join("telinha-local-preview-probe");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("pasta do probe");
        let mut node = std::process::Command::new("node")
            .arg(root.join("scripts/local-preview-probe.mjs"))
            .arg(&dir)
            .spawn()
            .expect("node do probe");
        let ready = wait_nonempty(&dir.join("offer.ready"), Duration::from_secs(25));
        if ready.is_none() {
            let _ = node.kill();
            panic!("o Chrome não mandou a offer");
        }
        let offer = std::fs::read_to_string(dir.join("offer.tmp")).expect("offer");
        let mut state = probe_loop();
        let mut viewers = Vec::new();
        let key = format!("{LOCAL_PREVIEW_PREFIX}probe");
        let answer = admit(&mut state, &mut viewers, &offer, Some(&key), Instant::now())
            .expect("offer do Chrome");
        std::fs::write(dir.join("answer.sdp"), answer).unwrap();
        std::fs::write(dir.join("answer.ready"), "1").unwrap();

        let units = crate::native_stream::synthetic_host::video_access_units();
        let start = Instant::now();
        let mut sent = 0u64;
        while start.elapsed() < Duration::from_secs(20) && !dir.join("result.txt").exists() {
            if viewers[0].connected_at.is_some()
                && start.elapsed() >= Duration::from_millis(sent * 33)
            {
                let (data, key) = units[sent as usize % units.len()].clone();
                let unit = Unit {
                    data,
                    rtp_ticks: sent * 3000,
                    wallclock: Instant::now(),
                    key,
                    bitrate_changed: false,
                };
                state.write(&mut viewers, unit, Instant::now());
                sent += 1;
            }
            state.step(&mut viewers);
        }
        let _ = node.wait();
        let result = std::fs::read_to_string(dir.join("result.txt")).expect("resultado");
        eprintln!("prévia no Chrome: {result}");
        let (size, frames) = result.split_once(' ').expect("formato");
        assert_eq!(size, "1280x720");
        assert!(frames.trim().parse::<u32>().unwrap() >= 60, "{result}");
        assert_eq!((state.connected, state.previews), (0, 1));
    }

    /// O Chrome entra numa live que o str0m já está pronto para enviar.
    /// Fica de fora do `cargo test` comum: precisa do servidor local, do Vite e do Chrome.
    #[test]
    #[ignore = "Chrome real contra o str0m, com o servidor em :4000 e o site em :3000"]
    fn chrome_late_join_paints_native_h264() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let dir = std::env::temp_dir().join("telinha-chrome-probe");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("pasta do probe");
        let mut node = std::process::Command::new("node")
            .arg(root.join("scripts/chrome-native-probe.mjs"))
            .arg(&dir)
            .current_dir(&root)
            .spawn()
            .expect("node do probe");

        let viewer = match wait_nonempty(&dir.join("viewer.txt"), Duration::from_secs(25)) {
            Some(text) => text.trim().to_string(),
            None => {
                let _ = node.kill();
                panic!("o Chrome não pediu a live");
            }
        };

        let (tx, rx) = mpsc::channel();
        let mut state = probe_loop();
        state.trickle = Some(tx);
        let mut viewers = Vec::new();
        state
            .originate(&mut viewers, &viewer, Instant::now())
            .expect("offer");
        let mut sdp = String::new();
        let mut mid = String::new();
        let mut candidates = Vec::new();
        let offer_deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < offer_deadline {
            match rx.try_recv() {
                Ok(FromRtc::Offer { sdp: offer, .. }) => sdp = offer,
                Ok(FromRtc::Ice { mid: ice_mid, candidate, .. }) => {
                    if mid.is_empty() {
                        mid = ice_mid;
                    }
                    candidates.push(candidate);
                }
                Err(_) => break,
            }
        }
        assert!(sdp.contains("a=sendrecv"), "offer sem sendrecv");
        assert!(sdp.contains("H264") || sdp.contains("h264") || sdp.contains("profile-level-id"));
        if mid.is_empty() {
            mid = video_mline_mid(&sdp).unwrap_or_else(|| "0".into());
        }
        std::fs::write(dir.join("offer.sdp"), &sdp).unwrap();
        std::fs::write(dir.join("offer.mid"), &mid).unwrap();
        std::fs::write(dir.join("offer.candidates"), candidates.join("\n")).unwrap();
        std::fs::write(dir.join("offer.ready"), "1").unwrap();

        let mut applied_ice = 0usize;
        let answer_deadline = Instant::now() + Duration::from_secs(20);
        let mut answered = false;
        while Instant::now() < answer_deadline && !answered {
            state.step(&mut viewers);
            applied_ice += take_remote_ice(&mut state, &mut viewers, &dir.join("remote-ice.txt"), &viewer, applied_ice);
            if let Ok(answer) = std::fs::read_to_string(dir.join("answer.sdp")) {
                if !answer.trim().is_empty() {
                    state.accept_remote_answer(&mut viewers, &viewer, &answer, 0);
                    answered = true;
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(answered, "o Chrome não respondeu a offer");

        let connect_deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < connect_deadline {
            state.step(&mut viewers);
            applied_ice += take_remote_ice(&mut state, &mut viewers, &dir.join("remote-ice.txt"), &viewer, applied_ice);
            if viewers.iter().any(|viewer| viewer.connected_at.is_some() && viewer.gone.is_none()) {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let connected = viewers.iter().any(|viewer| viewer.connected_at.is_some() && viewer.gone.is_none());
        assert!(connected, "ICE do str0m não conectou: {:?}", viewers.iter().map(|viewer| viewer.gone.clone()).collect::<Vec<_>>());

        let tiny = dir.join("tiny.h264");
        let ffmpeg = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-f", "lavfi",
                "-i", "color=c=red:s=160x90:r=10",
                "-frames:v", "20",
                "-c:v", "libx264",
                "-profile:v", "high",
                "-level", "3.1",
                "-pix_fmt", "yuv420p",
                "-g", "10",
                "-bf", "0",
                "-bsf:v", "h264_mp4toannexb",
                "-f", "h264",
            ])
            .arg(&tiny)
            .output()
            .expect("ffmpeg");
        assert!(ffmpeg.status.success(), "ffmpeg não gerou o H.264");
        let encoded = std::fs::read(&tiny).expect("tiny.h264");
        let units = annex_access_units(&encoded, 40);
        assert!(units.iter().any(|unit| opens_decoder(unit)), "H.264 sem IDR");
        eprintln!(
            "[probe] quadros {} primeiro {} bytes",
            units.len(),
            units.first().map(|unit| unit.len()).unwrap_or(0)
        );
        let mut ticks = 0u64;
        for unit in &units {
            state.write(
                &mut viewers,
                Unit {
                    data: unit.clone(),
                    rtp_ticks: ticks,
                    wallclock: Instant::now(),
                    key: opens_decoder(unit),
                    bitrate_changed: false,
                },
                Instant::now(),
            );
            ticks += 9_000;
            let slice = Instant::now() + Duration::from_millis(200);
            while Instant::now() < slice {
                state.step(&mut viewers);
                applied_ice += take_remote_ice(&mut state, &mut viewers, &dir.join("remote-ice.txt"), &viewer, applied_ice);
                std::thread::sleep(Duration::from_millis(5));
            }
            if let Some(sample) = wait_nonempty(&dir.join("sample.txt"), Duration::from_millis(1)) {
                let width: u32 = sample.split_whitespace().next().unwrap_or("0").parse().unwrap_or(0);
                if width > 0 {
                    break;
                }
            }
        }

        let result = wait_nonempty(&dir.join("result.txt"), Duration::from_secs(12))
            .or_else(|| wait_nonempty(&dir.join("sample.txt"), Duration::from_secs(1)))
            .unwrap_or_else(|| "sem resultado do Chrome".into());
        let _ = node.kill();
        let mut parts = result.split_whitespace();
        let width: u32 = parts.next().unwrap_or("0").parse().unwrap_or(0);
        let ready: u32 = parts.next().unwrap_or("0").parse().unwrap_or(0);
        assert!(
            width > 0 && ready >= 2,
            "o Chrome não mostrou a live nativa: {result}"
        );
    }

    fn probe_loop() -> RtcLoop {
        let (wake, _) = mpsc::channel();
        let socket = UdpSocket::bind("0.0.0.0:0").expect("UDP");
        let audio = AudioLink {
            enabled: false,
            reserve_bps: 0,
            ..AudioLink::default()
        };
        RtcLoop::new(
            wake,
            Arc::new(Counters::default()),
            audio,
            socket,
            None,
            None,
            None,
            rate::RISE_INTERVAL,
            FpsMode::Auto,
            crate::native_stream::session::test_session_arc(),
        )
        .expect("RtcLoop")
    }

    fn wait_nonempty(path: &std::path::Path, timeout: Duration) -> Option<String> {
        let started = Instant::now();
        while started.elapsed() < timeout {
            if let Ok(text) = std::fs::read_to_string(path) {
                if !text.trim().is_empty() {
                    return Some(text);
                }
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        None
    }

    fn take_remote_ice(
        state: &mut RtcLoop,
        viewers: &mut [Viewer],
        path: &std::path::Path,
        peer: &str,
        already: usize,
    ) -> usize {
        let Ok(text) = std::fs::read_to_string(path) else {
            return 0;
        };
        let lines: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
        let mut added = 0;
        for line in lines.iter().skip(already) {
            state.add_remote_ice(viewers, peer, line);
            added += 1;
        }
        added
    }

    fn annex_access_units(data: &[u8], limit: usize) -> Vec<Vec<u8>> {
        let mut starts = Vec::new();
        let mut index = 0;
        let end = data.len().min(8_000_000);
        while index + 3 < end {
            if data[index] == 0 && data[index + 1] == 0 && data[index + 2] == 1 {
                starts.push(index);
                index += 3;
                continue;
            }
            if index + 4 < end && data[index] == 0 && data[index + 1] == 0 && data[index + 2] == 0 && data[index + 3] == 1 {
                starts.push(index);
                index += 4;
                continue;
            }
            index += 1;
        }
        if starts.is_empty() {
            return Vec::new();
        }
        let mut units = Vec::new();
        let mut current = starts[0];
        let mut has_vcl = false;
        for pair in starts.windows(2) {
            let kind = nal_kind(data, pair[1]);
            let vcl = kind == 1 || kind == 5;
            if vcl && has_vcl {
                units.push(data[current..pair[1]].to_vec());
                current = pair[1];
                has_vcl = true;
                if units.len() >= limit {
                    return units;
                }
            } else if vcl {
                has_vcl = true;
            }
        }
        if has_vcl && units.len() < limit {
            let stop = starts.last().copied().unwrap_or(current);
            let next = starts.windows(2).map(|pair| pair[1]).find(|start| *start > stop).unwrap_or(end);
            if next > current {
                units.push(data[current..next].to_vec());
            }
        }
        units
    }

    fn nal_kind(data: &[u8], start: usize) -> u8 {
        let header = if data.get(start..start + 4) == Some(&[0, 0, 0, 1]) {
            start + 4
        } else {
            start + 3
        };
        data.get(header).copied().unwrap_or(0) & 0x1f
    }
}
