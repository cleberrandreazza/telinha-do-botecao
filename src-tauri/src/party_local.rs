//! Servidor HTTP só em 127.0.0.1 para o player da watch party.
//! Entrega um arquivo único com Range (seek) e guarda no máximo 5 GB em disco.
//! Playlist HLS não entra aqui: o player abre o .m3u8 direto.
//! A URL de origem passa por `party_guard` antes de cada conexão.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::runtime::Handle as TokioHandle;
use librqbit::api::TorrentIdOrHash;
use librqbit::{AddTorrent, AddTorrentOptions, ManagedTorrent, Session as TorrentSession, SessionOptions};

use parking_lot::Mutex;
use reqwest::header::{LOCATION, RANGE};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::party_audio;
use crate::party_guard::{self, PinnedUrl};
use crate::party_storage;

pub const CACHE_LIMIT_BYTES: u64 = 5 * 1024 * 1024 * 1024;
const RANGE_CHUNK: u64 = 1024 * 1024;
/// Pedaço enviado assim que o torrent o tem, sem esperar o intervalo inteiro.
const TORRENT_SLICE: usize = 256 * 1024;
const SUBTITLE_LIMIT: usize = 512 * 1024;
const MAX_SUBTITLES: usize = 32;
/// Trackers públicos somados a todo torrent (o magnet do Torrentio vem sem nenhum).
const PUBLIC_TRACKERS: &[&str] = &[
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
    "udp://explodie.org:6969/announce",
    "udp://tracker.tiny-vps.com:6969/announce",
    "udp://tracker.dler.org:6969/announce",
    "https://tracker.tamersunion.org:443/announce",
];
/// Prazo de cada busca de metadados pelo magnet. Um motor saudável acha em 2 a 5 s; entre
/// uma tentativa e outra o motor é refeito do zero.
const MAGNET_ATTEMPTS_SECS: [u64; 2] = [25, 40];

/// Magnet com os trackers públicos dentro: em magnet o librqbit ignora `AddTorrentOptions::trackers`.
fn magnet_link(hash: &str) -> String {
    let mut link = format!("magnet:?xt=urn:btih:{hash}");
    for tracker in PUBLIC_TRACKERS {
        link.push_str("&tr=");
        link.push_str(&tracker.replace(':', "%3A").replace('/', "%2F"));
    }
    link
}

/// Erro de um início substituído por outro mais novo. O front ignora.
const SUPERSEDED_START: &str = "party-local-superseded";

pub struct PartyGateway {
    inner: Mutex<GatewayInner>,
}

impl Default for PartyGateway {
    fn default() -> Self {
        Self {
            inner: Mutex::new(GatewayInner { dir: None, port: 0, shared: None, token: None, latest_start: None }),
        }
    }
}

struct GatewayInner {
    dir: Option<PathBuf>,
    port: u16,
    shared: Option<Arc<Shared>>,
    token: Option<String>,
    /// Último `party_local_start` pedido. Um início mais antigo que termine depois
    /// não pode derrubar a sessão nova: ele se descarta. `party_local_stop` limpa.
    latest_start: Option<String>,
}

struct Shared {
    dir: PathBuf,
    sessions: Mutex<Vec<Session>>,
    stop: AtomicBool,
}

struct Session {
    token: String,
    upstream: Option<String>,
    total: u64,
    mime: String,
    media_path: PathBuf,
    /// Intervalos já gravados, `[início, fim)`.
    spans: Vec<(u64, u64)>,
    subtitles: Vec<PathBuf>,
    /// Quem abriu a fonte pediu um endereço local de propósito.
    allow_local: bool,
    torrent: Option<Arc<TorrentPlayback>>,
    /// Bytes 0/1 do cabeçalho MKV que escolhem a faixa de áudio.
    audio_flags: Vec<(u64, u8)>,
}

fn drop_on_plain_thread<T: Send + 'static>(value: T) {
    // spawn_blocking still runs with Tokio runtime context. librqbit/Tokio Runtime
    // must be dropped on a plain OS thread with no entered Tokio context.
    let _ = std::thread::Builder::new()
        .name("torrent-session-cleanup".into())
        .spawn(move || drop(value))
        .and_then(|thread| thread.join().map_err(|_| std::io::Error::other("torrent cleanup thread panicked")));
}

async fn stop_torrent_playback(torrent: Arc<TorrentPlayback>) -> PathBuf {
    let directory = torrent.directory.clone();
    if torrent.shared_session {
        // Motor compartilhado: só este torrent sai; o DHT e os peers continuam quentes.
        let _ = torrent._session.delete(TorrentIdOrHash::Id(torrent.handle.id()), false).await;
        stop_if_retired(&torrent._session).await;
    } else {
        let _ = torrent._session.stop().await;
    }
    let _ = tokio::task::spawn_blocking(move || drop_on_plain_thread(torrent)).await;
    directory
}

/// Motor BitTorrent único do app. Antes, cada filme criava uma sessão nova com DHT do zero
/// (busca de peers e metadados recomeçava toda vez). Uma sessão só também evita o problema
/// do endpoint UDP no Windows, que vinha de sessões sucessivas/concorrentes.
static SHARED_TORRENT: std::sync::OnceLock<tokio::sync::Mutex<Option<Arc<TorrentSession>>>> = std::sync::OnceLock::new();

async fn shared_torrent_session(default_dir: &Path) -> Result<Arc<TorrentSession>, String> {
    let mut slot = SHARED_TORRENT.get_or_init(|| tokio::sync::Mutex::new(None)).lock().await;
    if let Some(session) = slot.as_ref() {
        return Ok(Arc::clone(session));
    }
    fs::create_dir_all(default_dir).map_err(|err| format!("pasta do motor BitTorrent: {err}"))?;
    let session = tokio::time::timeout(
        Duration::from_secs(30),
        TorrentSession::new_with_opts(
            default_dir.to_path_buf(),
            SessionOptions { disable_dht_persistence: true, ..Default::default() },
        ),
    )
    .await
    .map_err(|_| "tempo esgotado ao inicializar o motor BitTorrent (DHT/rede).".to_string())?
    .map_err(|err| format!("inicializar motor BitTorrent: {err}"))?;
    *slot = Some(Arc::clone(&session));
    Ok(session)
}

/// Aposenta o motor atual: o próximo pedido cria outro, com sockets e DHT novos. Se um vídeo
/// ainda toca por ele, o motor antigo só para quando esse vídeo sair (`stop_if_retired`).
async fn retire_shared_engine(session: &Arc<TorrentSession>) {
    let Some(lock) = SHARED_TORRENT.get() else { return };
    {
        let mut slot = lock.lock().await;
        if slot.as_ref().is_some_and(|current| Arc::ptr_eq(current, session)) {
            *slot = None;
        }
    }
    stop_if_retired(session).await;
}

/// Para um motor que já foi substituído e não tem mais nenhum torrent.
async fn stop_if_retired(session: &Arc<TorrentSession>) {
    let Some(lock) = SHARED_TORRENT.get() else { return };
    let current = lock.lock().await.as_ref().is_some_and(|current| Arc::ptr_eq(current, session));
    if !current && session.with_torrents(|torrents| torrents.next().is_none()) {
        session.stop().await;
    }
}

/// Motor compartilhado (DHT já quente). Se não subir, cai numa sessão só deste vídeo.
async fn acquire_torrent_engine(base: &Path, torrent_dir: &Path) -> Result<(Arc<TorrentSession>, bool), String> {
    let err = match shared_torrent_session(base).await {
        Ok(session) => return Ok((session, true)),
        Err(err) => err,
    };
    gateway_debug(format_args!("motor compartilhado indisponível, usando sessão própria: {err}"));
    let session = tokio::time::timeout(
        Duration::from_secs(30),
        TorrentSession::new_with_opts(
            torrent_dir.to_path_buf(),
            SessionOptions { disable_dht_persistence: true, ..Default::default() },
        ),
    )
    .await
    .map_err(|_| "tempo esgotado ao inicializar o motor BitTorrent (DHT/rede).".to_string())?
    .map_err(|err| format!("inicializar motor BitTorrent: {err}"))?;
    Ok((session, false))
}

/// Desfaz um início que falhou: no motor compartilhado tira só o torrent; na sessão
/// efêmera (fallback), derruba a sessão inteira como antes.
async fn discard_torrent_start(session: Arc<TorrentSession>, shared: bool, id: Option<usize>) {
    if shared {
        if let Some(id) = id {
            let _ = session.delete(TorrentIdOrHash::Id(id), false).await;
        }
    } else {
        stop_and_drop_torrent_session(session).await;
    }
}

/// Liga o motor BitTorrent e o DHT antes de a pessoa escolher a fonte (Watch Party aberta).
#[tauri::command]
pub async fn party_torrent_warmup(app: AppHandle) -> Result<(), String> {
    let base = torrent_base_dir(&app, None)?;
    // Sobras de quando o app fechou com o filme aberto. O que estiver em uso fica.
    if let Ok(entries) = fs::read_dir(&base) {
        for path in entries.flatten().map(|entry| entry.path()).filter(|path| path.is_dir() && is_ephemeral_torrent_dir(path)) {
            party_storage::remove_unused(&path);
        }
    }
    shared_torrent_session(&base).await.map(|_| ())
}

/// Ao fechar o app: para o motor compartilhado.
pub async fn shutdown_shared_torrent() {
    let Some(lock) = SHARED_TORRENT.get() else { return };
    let session = lock.lock().await.take();
    if let Some(session) = session {
        stop_and_drop_torrent_session(session).await;
    }
}

async fn stop_and_drop_torrent_session(session: Arc<TorrentSession>) {
    let _ = session.stop().await;
    let _ = tokio::task::spawn_blocking(move || drop_on_plain_thread(session)).await;
}

/// `reqwest::blocking` sobe e derruba um runtime Tokio. No build de debug isso
/// panica dentro de `tokio-rt-worker` — e `spawn_blocking` continua com esse
/// contexto. A thread nova não entra nele.
async fn run_without_runtime<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    thread::Builder::new()
        .name("party-http-fetch".into())
        .spawn(move || {
            let _ = tx.send(work());
        })
        .map_err(|err| format!("thread da fonte: {err}"))?;
    rx.await.map_err(|_| "a busca da fonte foi interrompida".to_string())
}

struct TorrentPlayback {
    _session: Arc<TorrentSession>,
    /// `true` quando é o motor compartilhado (sair tira só o torrent, não para a sessão).
    shared_session: bool,
    handle: Arc<ManagedTorrent>,
    runtime: TokioHandle,
    file_idx: usize,
    mime: String,
    directory: PathBuf,
    keep: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyLocalStart {
    pub url: Option<String>,
    pub info_hash: Option<String>,
    pub file_idx: Option<u32>,
    pub subtitles: Option<Vec<PartyLocalSubtitleIn>>,
    /// Só a pessoa que escolheu um IP local (loopback ou rede privada) manda true.
    pub allow_local: Option<bool>,
    /// Pasta escolhida em Configurações. Vazia usa o cache do aplicativo.
    pub save_dir: Option<String>,
    /// Quando true, o arquivo continua na pasta depois da sessão.
    pub keep_download: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyLocalSubtitleIn {
    pub url: String,
    pub lang: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyLocalStarted {
    pub playback_url: String,
    pub info_hash: String,
    pub file_idx: u32,
    pub subtitles: Vec<PartyLocalSubtitleOut>,
    /// MIME type of the media being served. For torrent playbacks, this
    /// reflects the MIME derived from the original torrent filename
    /// extension. For HTTP sources, it is inferred from the URL
    /// (``video/webm`` or ``video/mp4``). The field is named in camelCase
    /// for JSON serialization.
    pub mime_type: String,
    /// Fases da abertura (ms desde o pedido), para medir a abertura de torrent.
    pub timings: PartyLocalTimings,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyLocalTimings {
    pub engine_ms: Option<u64>,
    pub metadata_ms: Option<u64>,
    pub metadata_from_cache: Option<bool>,
    pub files_ready_ms: Option<u64>,
    pub download_started_ms: Option<u64>,
    pub ready_ms: u64,
    /// Motor BitTorrent já estava ligado (pré-aquecido ou de um filme anterior).
    pub engine_warm: Option<bool>,
    pub shared_engine: Option<bool>,
    /// Quantas vezes o motor foi refeito para achar este vídeo.
    pub engine_restarts: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyLocalSubtitleOut {
    pub url: String,
    pub lang: String,
    pub label: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyAudioFlagIn {
    pub offset: u64,
    pub value: u8,
}

fn apply_audio_flags(bytes: &mut [u8], start: u64, flags: &[(u64, u8)]) {
    for (offset, value) in flags {
        if *value > 1 || *offset < start {
            continue;
        }
        let index = (*offset - start) as usize;
        if index < bytes.len() {
            bytes[index] = *value;
        }
    }
}

/// Range sem saber o tamanho ainda: `bytes=START-END` ou `bytes=START-`.
pub fn parse_open_range(header: &str) -> Option<(u64, u64)> {
    let value = header.trim().strip_prefix("bytes=")?.trim();
    let (start_raw, end_raw) = value.split_once('-')?;
    if start_raw.is_empty() {
        return Some((0, RANGE_CHUNK - 1));
    }
    let start: u64 = start_raw.parse().ok()?;
    let end = if end_raw.is_empty() {
        start.saturating_add(RANGE_CHUNK - 1)
    } else {
        end_raw.parse().ok()?
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

pub fn parse_byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    let value = header.trim().strip_prefix("bytes=")?.trim();
    let (start_raw, end_raw) = value.split_once('-')?;
    if total == 0 {
        return None;
    }
    if start_raw.is_empty() {
        let suffix: u64 = end_raw.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let len = suffix.min(total);
        return Some((total - len, total - 1));
    }
    let start: u64 = start_raw.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_raw.is_empty() {
        total - 1
    } else {
        let parsed: u64 = end_raw.parse().ok()?;
        parsed.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

pub fn clamp_range(start: u64, end: u64) -> (u64, u64) {
    let end = end.min(start.saturating_add(RANGE_CHUNK - 1));
    (start, end)
}

pub fn merge_span(spans: &mut Vec<(u64, u64)>, start: u64, end: u64) {
    if end <= start {
        return;
    }
    spans.push((start, end));
    spans.sort_by_key(|span| span.0);
    let mut merged: Vec<(u64, u64)> = Vec::new();
    for (start, end) in spans.drain(..) {
        if let Some(last) = merged.last_mut() {
            if start <= last.1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        merged.push((start, end));
    }
    *spans = merged;
}

pub fn range_covered(spans: &[(u64, u64)], start: u64, end: u64) -> bool {
    spans.iter().any(|(from, to)| *from <= start && *to >= end)
}

pub fn span_bytes(spans: &[(u64, u64)]) -> u64 {
    spans.iter().map(|(from, to)| to.saturating_sub(*from)).sum()
}

/// Apaga os mais antigos até caber `incoming` bytes, sem mexer nos caminhos protegidos.
pub fn eviction_plan(entries: &[(PathBuf, u64, SystemTime)], limit: u64, incoming: u64, keep: &[PathBuf]) -> Vec<PathBuf> {
    let mut total: u64 = entries.iter().map(|(_, size, _)| *size).sum();
    if total.saturating_add(incoming) <= limit {
        return Vec::new();
    }
    let mut order: Vec<usize> = (0..entries.len()).collect();
    order.sort_by_key(|index| entries[*index].2);
    let mut doomed = Vec::new();
    for index in order {
        if total.saturating_add(incoming) <= limit {
            break;
        }
        let (path, size, _) = &entries[index];
        if keep.iter().any(|kept| kept == path) {
            continue;
        }
        doomed.push(path.clone());
        total = total.saturating_sub(*size);
    }
    doomed
}

fn http_url(value: &str) -> Option<String> {
    let url = value.trim();
    if url.len() > 2048 || !(url.starts_with("https://") || url.starts_with("http://")) {
        return None;
    }
    Some(url.to_string())
}

fn info_hash(value: &str) -> Option<String> {
    let hash = value.trim().to_ascii_lowercase();
    if hash.len() == 40 && hash.chars().all(|ch| ch.is_ascii_hexdigit()) {
        Some(hash)
    } else {
        None
    }
}

fn token() -> String {
    let mut state = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(1);
    state ^= std::process::id() as u128;
    // O relógio do Windows anda de 100 em 100 ns: dois pedidos juntos sairiam iguais.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    state ^= (NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed) as u128) << 32;
    let mut out = String::with_capacity(32);
    for index in 0..16 {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(index + 1);
        out.push(char::from_digit(((state >> 33) as u8 & 0x0f) as u32, 16).unwrap_or('0'));
        out.push(char::from_digit(((state >> 37) as u8 & 0x0f) as u32, 16).unwrap_or('0'));
    }
    out
}

enum FetchMethod {
    Head,
    Get,
}

fn pinned_client(target: &PinnedUrl) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .redirect(Policy::none())
        .resolve(&target.host, target.addr)
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|err| format!("cliente http: {err}"))
}

/// Uma falha solta da fonte não pode virar 502: o mpv trata como fim do filme.
fn fetch_range_retrying(url: &str, allow_local: bool, start: u64, end: u64) -> Result<(Vec<u8>, Option<u64>), String> {
    let mut last = String::new();
    for wait_ms in [0, 500, 1_500] {
        thread::sleep(Duration::from_millis(wait_ms));
        match fetch_range(url, allow_local, start, end) {
            Ok((body, total)) if !body.is_empty() => return Ok((body, total)),
            Ok(_) => last = "a fonte respondeu vazio".into(),
            Err(err) => last = err,
        }
    }
    Err(last)
}

/// Busca a URL fixando o IP já conferido. Cada redirecionamento é conferido de novo.
fn send_checked(url: &str, allow_local: bool, method: FetchMethod, range: Option<(u64, u64)>) -> Result<reqwest::blocking::Response, String> {
    let mut current = url.to_string();
    let mut method = method;
    for _ in 0..party_guard::MAX_REDIRECTS {
        let target = party_guard::pin_upstream(&current, allow_local)?;
        let client = pinned_client(&target)?;
        let builder = match method {
            FetchMethod::Head => client.head(&target.url),
            FetchMethod::Get => client.get(&target.url),
        };
        let builder = if let Some((start, end)) = range {
            builder.header(RANGE, format!("bytes={start}-{end}"))
        } else {
            builder
        };
        let response = builder.send().map_err(|err| format!("fonte do vídeo: {err}"))?;
        let status = response.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| "redirecionamento sem destino".to_string())?;
            current = party_guard::next_url(&target.url, location)?;
            if matches!(status, 301 | 302 | 303) {
                method = FetchMethod::Get;
            }
            continue;
        }
        return Ok(response);
    }
    Err("muitos redirecionamentos".into())
}

fn probe_length(url: &str, allow_local: bool) -> u64 {
    let Ok(response) = send_checked(url, allow_local, FetchMethod::Head, None) else {
        return 0;
    };
    response.content_length().unwrap_or(0)
}

fn fetch_range(url: &str, allow_local: bool, start: u64, end: u64) -> Result<(Vec<u8>, Option<u64>), String> {
    let response = send_checked(url, allow_local, FetchMethod::Get, Some((start, end)))?;
    let from_range = response
        .headers()
        .get("content-range")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.rsplit('/').next())
        .and_then(|value| value.parse().ok());
    let status = response.status();
    if status.as_u16() != 200 && status.as_u16() != 206 {
        return Err(format!("a fonte respondeu {status}"));
    }
    let total = from_range.or_else(|| if status.as_u16() == 200 { response.content_length() } else { None });
    let mut body = Vec::new();
    response
        .take((end - start + 1).min(RANGE_CHUNK))
        .read_to_end(&mut body)
        .map_err(|err| format!("ler a fonte: {err}"))?;
    if status.as_u16() == 200 && start > 0 {
        return Err("a fonte ignorou o pedido de trecho".into());
    }
    Ok((body, total))
}

fn subtitle_as_vtt(body: &[u8]) -> Option<Vec<u8>> {
    let text = match std::str::from_utf8(body) {
        // Legenda antiga em Latin-1: cada byte é um caractere. Cortada no limite não é o caso.
        Err(error) if error.error_len().is_some() => body.iter().map(|byte| char::from(*byte)).collect(),
        _ => String::from_utf8_lossy(body),
    };
    let text = text.trim_start_matches('\u{feff}').to_string();
    let trimmed = text.trim_start();
    if trimmed.starts_with("WEBVTT") {
        return Some(text.into_bytes());
    }
    // SRT usa vírgula nos milissegundos; WebVTT exige ponto.
    if !trimmed.contains("-->") || !trimmed.contains(',') {
        return None;
    }
    let mut out = String::from("WEBVTT\n\n");
    for line in text.lines() {
        let line = if line.contains("-->") {
            line.replace(',', ".")
        } else {
            line.to_string()
        };
        out.push_str(&line);
        out.push('\n');
    }
    Some(out.into_bytes())
}

fn save_subtitle(dir: &Path, token: &str, index: usize, url: &str, allow_local: bool) -> Option<PathBuf> {
    let response = send_checked(url, allow_local, FetchMethod::Get, None).ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut body = Vec::new();
    response.take(SUBTITLE_LIMIT as u64).read_to_end(&mut body).ok()?;
    store_subtitle(dir, token, index, &body)
}

fn store_subtitle(dir: &Path, token: &str, index: usize, body: &[u8]) -> Option<PathBuf> {
    let body = subtitle_as_vtt(body)?;
    let path = dir.join(format!("{token}-{index}.vtt"));
    fs::write(&path, &body).ok()?;
    Some(path)
}

fn is_ephemeral_torrent_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with("torrent-") && name.len() > "torrent-".len())
}

fn torrent_base_dir(app: &AppHandle, requested: Option<&str>) -> Result<PathBuf, String> {
    let custom = requested.map(str::trim).filter(|value| !value.is_empty());
    if let Some(raw) = custom {
        let path = PathBuf::from(raw);
        if !path.is_absolute() {
            return Err("A pasta dos torrents precisa ser um caminho completo.".into());
        }
        if path.exists() && !path.is_dir() {
            return Err("A pasta dos torrents precisa ser um diretório.".into());
        }
        fs::create_dir_all(&path).map_err(|err| format!("criar pasta dos torrents: {err}"))?;
        return Ok(path);
    }
    let dir = cache_dir(app)?.join("torrents");
    fs::create_dir_all(&dir).map_err(|err| format!("pasta de torrents: {err}"))?;
    Ok(dir)
}

async fn finish_torrent(torrent: Arc<TorrentPlayback>) {
    let keep = torrent.keep;
    let directory = stop_torrent_playback(torrent).await;
    if keep || !is_ephemeral_torrent_dir(&directory) {
        return;
    }
    remove_dir_with_retry(directory);
}

/// Arquivo aberto não é apagado (ver `remove_unused`). Conexões antigas do player ainda
/// seguram o torrent por alguns segundos: tenta de novo em segundo plano.
fn remove_dir_with_retry(directory: PathBuf) {
    if party_storage::remove_unused(&directory) {
        return;
    }
    let _ = thread::Builder::new()
        .name("torrent-dir-cleanup".into())
        .spawn(move || {
            for _ in 0..30 {
                thread::sleep(Duration::from_secs(2));
                if party_storage::remove_unused(&directory) {
                    return;
                }
            }
            eprintln!("[party_local] não consegui apagar {}", directory.display());
        });
}

/// Pastas `torrent-*` que sobraram de sessões anteriores (falha ao apagar, app fechado no meio).
fn sweep_stale_torrent_dirs(base: &Path, current: &Path) {
    let Ok(read) = fs::read_dir(base) else { return };
    for item in read.flatten() {
        let path = item.path();
        if path == current || !path.is_dir() || !is_ephemeral_torrent_dir(&path) {
            continue;
        }
        remove_dir_with_retry(path);
    }
}

/// O que `sweep_stale_torrent_dirs` vai liberar quando este filme abrir.
fn stale_torrent_bytes(base: &Path, current: &Path) -> u64 {
    let Ok(read) = fs::read_dir(base) else { return 0 };
    read.flatten()
        .map(|item| item.path())
        .filter(|path| path != current && path.is_dir() && is_ephemeral_torrent_dir(path))
        .map(|path| party_storage::allocated_bytes(&path))
        .sum()
}

/// Metadados (.torrent) por infoHash. Fica fora das pastas de download, que são apagadas.
fn torrent_meta_path(app: &AppHandle, hash: &str) -> Option<PathBuf> {
    if hash.len() != 40 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let dir = cache_dir(app).ok()?.join("torrent-meta");
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join(format!("{}.torrent", hash.to_ascii_lowercase())))
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_cache_dir().map_err(|err| err.to_string())?.join("party-stream");
    fs::create_dir_all(&dir).map_err(|err| format!("pasta de cache: {err}"))?;
    Ok(dir)
}

fn ensure_server(inner: &mut GatewayInner, dir: PathBuf) -> Result<u16, String> {
    if inner.port != 0 && inner.shared.is_some() {
        inner.dir = Some(dir);
        return Ok(inner.port);
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|err| format!("porta local: {err}"))?;
    let port = listener.local_addr().map_err(|err| err.to_string())?.port();
    let shared = Arc::new(Shared { dir: dir.clone(), sessions: Mutex::new(Vec::new()), stop: AtomicBool::new(false) });
    let shared_thread = Arc::clone(&shared);
    thread::Builder::new()
        .name("party-http".into())
        .spawn(move || accept_loop(listener, shared_thread))
        .map_err(|err| format!("thread do player: {err}"))?;
    inner.dir = Some(dir);
    inner.port = port;
    inner.shared = Some(shared);
    Ok(port)
}

fn accept_loop(listener: TcpListener, shared: Arc<Shared>) {
    let _ = listener.set_nonblocking(false);
    while !shared.stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((mut socket, _)) => {
                let shared = Arc::clone(&shared);
                thread::spawn(move || {
                    let _ = socket.set_read_timeout(Some(Duration::from_secs(8)));
                    let _ = socket.set_write_timeout(Some(Duration::from_secs(20)));
                    let _ = handle_client(&mut socket, &shared);
                });
            }
            Err(_) => break,
        }
    }
}

fn handle_client(socket: &mut TcpStream, shared: &Arc<Shared>) -> std::io::Result<()> {
    let mut headers = Vec::new();
    let mut byte = [0u8; 1];
    while headers.len() < 8192 {
        if socket.read(&mut byte)? == 0 {
            break;
        }
        headers.push(byte[0]);
        if headers.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&headers);
    let mut lines = text.lines();
    let Some(request) = lines.next() else {
        return Ok(());
    };
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");
    if method == "OPTIONS" {
        let _ = socket.write_all(cors_headers(204, "text/plain", &[]).as_bytes());
        return Ok(());
    }
    if method != "GET" && method != "HEAD" {
        let _ = socket.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n");
        return Ok(());
    }
    let range = text.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        if name.eq_ignore_ascii_case("range") {
            Some(value.trim().to_string())
        } else {
            None
        }
    });
    let only_ready = text.lines().any(|line| line.split_once(':').is_some_and(|(name, _)| name.eq_ignore_ascii_case(ONLY_READY_HEADER)));
    if path.starts_with("/a/") {
        // Áudio convertido (`party_audio`): a sessão precisa existir, e o FFmpeg lê o vídeo daqui.
        let sessions = Arc::clone(shared);
        let exists: party_audio::Exists = Arc::new(move |token: &str| sessions.sessions.lock().iter().any(|session| session.token == token));
        let port = socket.local_addr()?.port();
        return party_audio::serve(socket.try_clone()?, port, path, method == "HEAD", exists);
    }
    if let Some(subtitle) = subtitle_target(path) {
        return write_subtitle(socket, shared, &subtitle.0, subtitle.1, method == "HEAD");
    }
    let Some(token) = path.strip_prefix("/m/") else {
        let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        return Ok(());
    };
    if only_ready {
        let torrent = shared.sessions.lock().iter().find(|session| session.token == token).and_then(|session| session.torrent.clone());
        if let Some(torrent) = torrent {
            return write_ready_torrent_media(socket, &torrent, range.as_deref());
        }
    }
    write_media(socket, shared, token, range.as_deref(), method == "HEAD")
}

fn subtitle_target(path: &str) -> Option<(String, usize)> {
    let rest = path.strip_prefix("/t/")?;
    let (token, file) = rest.split_once('/')?;
    let index = file.strip_suffix(".vtt")?.parse().ok()?;
    Some((token.to_string(), index))
}

fn cors_headers(status: u16, content_type: &str, extra: &[(&str, String)]) -> String {
    let mut out = format!(
        "HTTP/1.1 {status} {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\nAccept-Ranges: bytes\r\nContent-Type: {content_type}\r\nConnection: close\r\n",
        reason(status)
    );
    for (name, value) in extra {
        out.push_str(name);
        out.push_str(": ");
        out.push_str(value);
        out.push_str("\r\n");
    }
    out.push_str("\r\n");
    out
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        404 => "Not Found",
        416 => "Range Not Satisfiable",
        425 => "Too Early",
        _ => "Error",
    }
}

fn write_subtitle(socket: &mut TcpStream, shared: &Shared, token: &str, index: usize, head: bool) -> std::io::Result<()> {
    let path = {
        let sessions = shared.sessions.lock();
        sessions.iter().find(|session| session.token == token).and_then(|session| session.subtitles.get(index).cloned())
    };
    let Some(path) = path else {
        let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        return Ok(());
    };
    let bytes = fs::read(&path).unwrap_or_default();
    let header = cors_headers(200, "text/vtt; charset=utf-8", &[("Content-Length", bytes.len().to_string())]);
    socket.write_all(header.as_bytes())?;
    if !head {
        socket.write_all(&bytes)?;
    }
    Ok(())
}

fn write_media(socket: &mut TcpStream, shared: &Shared, token: &str, range: Option<&str>, head: bool) -> std::io::Result<()> {
    let snapshot = {
        let sessions = shared.sessions.lock();
        sessions.iter().find(|session| session.token == token).map(|session| {
            (
                session.upstream.clone(),
                session.total,
                session.mime.clone(),
                session.media_path.clone(),
                session.spans.clone(),
                session.allow_local,
                session.torrent.clone(),
                session.audio_flags.clone(),
            )
        })
    };
    let Some((upstream, mut total, mime, path, spans, allow_local, torrent, audio_flags)) = snapshot else {
        let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        return Ok(());
    };
    if let Some(torrent) = torrent.as_ref() {
        return write_torrent_media(socket, torrent, range, head, &audio_flags);
    }
    if total == 0 {
        if let Some(url) = upstream.as_deref() {
            total = probe_length(url, allow_local);
            if total > 0 {
                store_total(shared, token, total);
            }
        }
    }
    if total == 0 && upstream.is_none() {
        let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        return Ok(());
    }
    let parsed = if total > 0 {
        match range {
            Some(value) => parse_byte_range(value, total),
            None => Some((0, total - 1)),
        }
    } else {
        Some(range.and_then(parse_open_range).unwrap_or((0, RANGE_CHUNK - 1)))
    };
    let Some((start, requested_end)) = parsed else {
        let _ = socket.write_all(b"HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\n\r\n");
        return Ok(());
    };
    let (start, end) = clamp_range(start, requested_end);
    let len = (end - start + 1) as usize;
    let bytes = if range_covered(&spans, start, end + 1) {
        read_at(&path, start, len).unwrap_or_default()
    } else if let Some(url) = upstream.as_deref() {
        match fetch_range_retrying(url, allow_local, start, end) {
            Ok((body, discovered)) => {
                if let Some(discovered) = discovered.filter(|value| *value > 0) {
                    if total == 0 {
                        total = discovered;
                    }
                    store_total(shared, token, discovered);
                }
                remember(shared, token, &path, start, &body);
                body
            }
            Err(err) => {
                eprintln!("[party-local] {err}");
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };
    if bytes.is_empty() {
        let _ = socket.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        return Ok(());
    }
    let mut bytes = bytes;
    apply_audio_flags(&mut bytes, start, &audio_flags);
    if total == 0 {
        total = start + bytes.len() as u64;
    }
    let end = start + bytes.len() as u64 - 1;
    let header = cors_headers(
        206,
        &mime,
        &[
            ("Content-Range", format!("bytes {start}-{end}/{total}")),
            ("Content-Length", bytes.len().to_string()),
        ],
    );
    socket.write_all(header.as_bytes())?;
    if !head {
        socket.write_all(&bytes)?;
    }
    Ok(())
}

enum TorrentBody {
    Head { total: u64, start: u64, end: u64 },
    Streamed,
    /// O corpo já começou. Fechar o socket, sem um segundo status HTTP.
    Broken,
}

/// O librqbit baixa primeiro o primeiro e o último pedaço de cada arquivo. No NTFS,
/// arquivo comum escrito perto do fim reserva o tamanho inteiro: um REMUX de 94 GB
/// num disco com 42 GB livres falhava no primeiro pedaço ("error writing chunk to
/// disk") e o torrent inteiro parava em erro. Esparso, só ocupa o que foi baixado.
/// O arquivo fica em `dir/relativo` (um arquivo só) ou `dir/<nome>/relativo`.
pub(crate) fn prepare_sparse_torrent_file(dir: &Path, relative: &Path, len: u64) -> Result<(), String> {
    let mut candidates = vec![dir.join(relative)];
    if let Ok(entries) = fs::read_dir(dir) {
        candidates.extend(entries.flatten().filter(|entry| entry.path().is_dir()).map(|entry| entry.path().join(relative)));
    }
    let path = candidates.into_iter().find(|path| path.is_file())
        .ok_or_else(|| format!("arquivo {} não encontrado em {}", relative.display(), dir.display()))?;
    let file = fs::OpenOptions::new().write(true).open(&path).map_err(|err| format!("abrir {}: {err}", path.display()))?;
    mark_sparse(&file).map_err(|err| format!("marcar {} como esparso: {err}", path.display()))?;
    if file.metadata().map(|meta| meta.len()).unwrap_or(0) < len {
        file.set_len(len).map_err(|err| format!("ajustar tamanho de {}: {err}", path.display()))?;
    }
    gateway_debug(format_args!("arquivo esparso pronto: {} ({len} bytes)", path.display()));
    Ok(())
}

#[cfg(windows)]
fn mark_sparse(file: &File) -> Result<(), String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Ioctl::FSCTL_SET_SPARSE;
    use windows::Win32::System::IO::DeviceIoControl;
    let mut returned = 0u32;
    unsafe {
        DeviceIoControl(HANDLE(file.as_raw_handle()), FSCTL_SET_SPARSE, None, 0, None, 0, Some(&mut returned), None)
    }
    .map_err(|err| err.to_string())
}

/// Fora do Windows os sistemas de arquivos comuns já criam arquivo esparso no `set_len`.
#[cfg(not(windows))]
fn mark_sparse(_file: &File) -> Result<(), String> {
    Ok(())
}

/// Pedido que só serve se os bytes já estiverem no disco (leitor de legendas).
pub const ONLY_READY_HEADER: &str = "x-telinha-only-ready";

/// Lê do torrent sem esperar pedaço nenhum; `None` quando falta algum. Um stream do librqbit que
/// espera entra na fila de download e divide a banda com o vídeo: este nasce e morre na hora.
async fn read_ready(torrent: &TorrentPlayback, start: u64, len: usize) -> Option<Vec<u8>> {
    let mut stream = torrent.handle.clone().stream(torrent.file_idx).ok()?;
    stream.seek(SeekFrom::Start(start)).await.ok()?;
    let mut bytes = vec![0u8; len];
    futures_util::FutureExt::now_or_never(stream.read_exact(&mut bytes))?.ok()?;
    Some(bytes)
}

fn write_ready_torrent_media(socket: &mut TcpStream, torrent: &TorrentPlayback, range: Option<&str>) -> std::io::Result<()> {
    let total = torrent.handle
        .with_metadata(|metadata| metadata.file_infos.get(torrent.file_idx).map_or(0, |file| file.len))
        .unwrap_or(0);
    let Some((start, end)) = range.and_then(|value| parse_byte_range(value, total)) else {
        return socket.write_all(cors_headers(416, "text/plain", &[("Content-Length", "0".into())]).as_bytes());
    };
    let (start, end) = clamp_range(start, end);
    let len = (end - start + 1) as usize;
    let Some(bytes) = torrent.runtime.block_on(read_ready(torrent, start, len)) else {
        return socket.write_all(cors_headers(425, "text/plain", &[("Content-Length", "0".into())]).as_bytes());
    };
    socket.write_all(cors_headers(206, &torrent.mime, &[
        ("Content-Range", format!("bytes {start}-{end}/{total}")),
        ("Content-Length", len.to_string()),
    ]).as_bytes())?;
    socket.write_all(&bytes)
}

/// Diagnóstico só no build de dev: cada Range que o gateway serve do torrent, em
/// `%TEMP%\telinha-gateway-debug.log`. No release não grava nada.
fn gateway_debug(line: std::fmt::Arguments<'_>) {
    if !cfg!(debug_assertions) {
        return;
    }
    let path = std::env::temp_dir().join("telinha-gateway-debug.log");
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or_default();
        let _ = writeln!(file, "{now} {line}");
    }
}

/// Termina quando o player fecha a conexão (saltou para outro ponto ou saiu).
async fn client_gone(socket: &TcpStream) {
    let mut byte = [0u8; 1];
    loop {
        tokio::time::sleep(Duration::from_millis(200)).await;
        // O modo não bloqueante vale para o socket inteiro: volta antes de qualquer escrita.
        let _ = socket.set_nonblocking(true);
        let peeked = socket.peek(&mut byte);
        let _ = socket.set_nonblocking(false);
        match peeked {
            Ok(0) => return,
            Err(err) if err.kind() != std::io::ErrorKind::WouldBlock => return,
            _ => {}
        }
    }
}

fn write_torrent_media(
    socket: &mut TcpStream,
    torrent: &TorrentPlayback,
    range: Option<&str>,
    head: bool,
    audio_flags: &[(u64, u8)],
) -> std::io::Result<()> {
    let _ = socket.set_write_timeout(Some(Duration::from_secs(120)));
    let started = std::time::Instant::now();
    let writer = if head { None } else { Some(socket.try_clone()?) };
    let result = torrent.runtime.block_on(async {
        let mut stream = torrent.handle.clone().stream(torrent.file_idx)
            .map_err(|err| format!("abrir arquivo do torrent: {err}"))?;
        let total = stream.len();
        if total == 0 {
            return Err("o arquivo selecionado no torrent está vazio".to_string());
        }
        let (start, requested_end) = match range {
            Some(value) => parse_byte_range(value, total)
                .ok_or_else(|| "intervalo HTTP fora do arquivo torrent".to_string())?,
            None => (0, total - 1),
        };
        let (start, end) = clamp_range(start, requested_end);
        gateway_debug(format_args!(
            "pedido range={range:?} head={head} -> {start}-{end}/{total} ({:.1}% do arquivo)",
            start as f64 * 100.0 / total as f64
        ));
        if head {
            return Ok(TorrentBody::Head { total, start, end });
        }
        stream.seek(SeekFrom::Start(start)).await
            .map_err(|err| format!("posicionar stream torrent: {err}"))?;
        let length = end - start + 1;
        let mut writer = writer.ok_or_else(|| "socket do torrent sem escrita".to_string())?;
        let mut left = length;
        let mut offset = start;
        // O cabeçalho sai antes dos pedaços: enquanto a conexão está aberta o player espera o tempo
        // que for. Um 503 por demora virava "fim do filme" para a sala inteira.
        let header = cors_headers(
            206,
            &torrent.mime,
            &[
                ("Content-Range", format!("bytes {start}-{end}/{total}")),
                ("Content-Length", length.to_string()),
            ],
        );
        if writer.write_all(header.as_bytes()).is_err() {
            return Ok(TorrentBody::Broken);
        }
        while left > 0 {
            let size = usize::try_from(left.min(TORRENT_SLICE as u64)).unwrap_or(TORRENT_SLICE);
            let mut bytes = vec![0u8; size];
            // Player que desistiu solta o stream na hora: senão o librqbit continua dividindo o
            // download com um trecho que ninguém mais espera.
            let read = tokio::select! {
                read = stream.read_exact(&mut bytes) => read.map(|_| ()),
                _ = client_gone(&writer) => return Ok(TorrentBody::Broken),
            };
            if let Err(error) = read {
                gateway_debug(format_args!("ler pedaços do torrent: {error}"));
                return Ok(TorrentBody::Broken);
            }
            apply_audio_flags(&mut bytes, offset, audio_flags);
            if writer.write_all(&bytes).is_err() {
                return Ok(TorrentBody::Broken);
            }
            offset += size as u64;
            left -= size as u64;
        }
        Ok(TorrentBody::Streamed)
    });
    gateway_debug(format_args!(
        "resposta range={range:?} em {} ms: {}",
        started.elapsed().as_millis(),
        match &result {
            Ok(TorrentBody::Head { .. }) => "HEAD".to_string(),
            Ok(TorrentBody::Streamed) => "enviado inteiro".to_string(),
            Ok(TorrentBody::Broken) => "cortado no meio (o player fechou ou a leitura falhou)".to_string(),
            Err(error) => format!("503: {error}"),
        }
    ));
    match result {
        Ok(TorrentBody::Head { total, start, end }) => {
            let length = end - start + 1;
            let header = cors_headers(
                206,
                &torrent.mime,
                &[
                    ("Content-Range", format!("bytes {start}-{end}/{total}")),
                    ("Content-Length", length.to_string()),
                ],
            );
            socket.write_all(header.as_bytes())?;
            Ok(())
        }
        Ok(TorrentBody::Streamed) | Ok(TorrentBody::Broken) => Ok(()),
        Err(error) => {
            let body = error.as_bytes();
            let header = format!(
                "HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(header.as_bytes())?;
            if !head { socket.write_all(body)?; }
            Ok(())
        }
    }
}

fn read_at(path: &Path, start: u64, len: usize) -> std::io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut buf = vec![0u8; len];
    let read = file.read(&mut buf)?;
    buf.truncate(read);
    Ok(buf)
}

fn remember(shared: &Shared, token: &str, path: &Path, start: u64, bytes: &[u8]) {
    if bytes.is_empty() {
        return;
    }
    let incoming = bytes.len() as u64;
    let keep = {
        let sessions = shared.sessions.lock();
        let Some(session) = sessions.iter().find(|session| session.token == token) else {
            return;
        };
        if start.saturating_add(incoming) > CACHE_LIMIT_BYTES || span_bytes(&session.spans).saturating_add(incoming) > CACHE_LIMIT_BYTES {
            return;
        }
        let mut keep = vec![session.media_path.clone()];
        keep.extend(session.subtitles.clone());
        keep
    };
    evict_dir(&shared.dir, incoming, &keep);
    if let Ok(mut file) = OpenOptions::new().create(true).write(true).open(path) {
        if file.seek(SeekFrom::Start(start)).is_ok() && file.write_all(bytes).is_ok() {
            let mut sessions = shared.sessions.lock();
            if let Some(session) = sessions.iter_mut().find(|session| session.token == token) {
                merge_span(&mut session.spans, start, start + incoming);
            }
        }
    }
}

fn evict_dir(dir: &Path, incoming: u64, keep: &[PathBuf]) {
    let mut entries = Vec::new();
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    for item in read.flatten() {
        let path = item.path();
        let Ok(meta) = item.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(UNIX_EPOCH);
        entries.push((path, meta.len(), modified));
    }
    for path in eviction_plan(&entries, CACHE_LIMIT_BYTES, incoming, keep) {
        let _ = fs::remove_file(path);
    }
}

fn store_total(shared: &Shared, token: &str, total: u64) {
    if total == 0 {
        return;
    }
    let mut sessions = shared.sessions.lock();
    if let Some(session) = sessions.iter_mut().find(|session| session.token == token) {
        if session.total == 0 {
            session.total = total;
        }
    }
}

fn delete_session_files(session: &Session) {
    let _ = fs::remove_file(&session.media_path);
    for subtitle in &session.subtitles {
        let _ = fs::remove_file(subtitle);
    }
}

fn torrent_options(file_idx: usize, output_folder: Option<String>) -> AddTorrentOptions {
    AddTorrentOptions {
        only_files: Some(vec![file_idx]),
        trackers: Some(PUBLIC_TRACKERS.iter().map(|tracker| tracker.to_string()).collect()),
        paused: true,
        output_folder,
        // Filme mantido no disco: confere o que já existe e baixa só o resto. Sem isto o librqbit
        // recusa a pasta ("allow_overwrite = false") e o filme guardado não abre mais.
        overwrite: true,
        ..Default::default()
    }
}

/// Reabrir um filme mantido relê o arquivo inteiro para conferir os pedaços: 60 MB/s é um HD lento.
fn prepare_limit(kept_bytes: u64) -> Duration {
    Duration::from_secs(90 + kept_bytes / (60 * 1024 * 1024))
}

fn dir_bytes(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else { return 0 };
    entries.flatten().map(|entry| match entry.metadata() {
        Ok(meta) if meta.is_dir() => dir_bytes(&entry.path()),
        Ok(meta) => meta.len(),
        Err(_) => 0,
    }).sum()
}

#[tauri::command]
pub async fn party_local_start(app: AppHandle, gateway: State<'_, PartyGateway>, request: PartyLocalStart) -> Result<PartyLocalStarted, String> {
    let started_at = std::time::Instant::now();
    let elapsed = move || started_at.elapsed().as_millis() as u64;
    let mut timings = PartyLocalTimings::default();
    let allow_local = request.allow_local.unwrap_or(false);
    let url = match request.url.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        Some(raw) => {
            if party_guard::is_hls_playlist(raw) {
                return Err("HLS abre direto no player, sem o servidor local de arquivo.".into());
            }
            let pinned = party_guard::pin_upstream(raw, allow_local)?;
            Some(pinned.url)
        }
        None => None,
    };
    let hash = request.info_hash.as_deref().and_then(info_hash).unwrap_or_default();
    let file_idx = request.file_idx.unwrap_or(0);
    if url.is_none() && hash.is_empty() {
        return Err("A fonte não trouxe URL HTTP(S) nem um infoHash BitTorrent válido.".into());
    }
    let dir = cache_dir(&app)?;
    let session_token = token();
    gateway.inner.lock().latest_start = Some(session_token.clone());
    let keep_download = request.keep_download.unwrap_or(false);
    let torrent = if url.is_none() {
        let base = torrent_base_dir(&app, request.save_dir.as_deref())?;
        let torrent_dir = if keep_download && !hash.is_empty() {
            base.join(&hash)
        } else {
            base.join(format!("torrent-{}", session_token))
        };
        let runtime = TokioHandle::current();
        let engine_warm = SHARED_TORRENT.get().is_some_and(|lock| lock.try_lock().is_ok_and(|slot| slot.is_some()));
        let (mut torrent_session, mut shared_session) = acquire_torrent_engine(&base, &torrent_dir).await?;
        timings.engine_ms = Some(elapsed());
        timings.engine_warm = Some(engine_warm);
        timings.shared_engine = Some(shared_session);
        // Mesmo torrent ainda no motor (filme reaberto antes de a sessão anterior sair):
        // tira antes, senão o librqbit devolve o antigo, gravando na pasta que vai ser apagada.
        if shared_session {
            if let Ok(id20) = hash.parse::<librqbit::dht::Id20>() {
                if torrent_session.get(TorrentIdOrHash::Hash(id20)).is_some() {
                    let _ = torrent_session.delete(TorrentIdOrHash::Hash(id20), false).await;
                }
            }
        }
        // Entra pausado: o arquivo vira esparso antes do primeiro pedaço (ver
        // `prepare_sparse_torrent_file`) e só então o download começa (`unpause`).
        // No motor compartilhado cada filme grava na própria pasta (a mesma de antes).
        let output_folder = torrent_dir.to_string_lossy().into_owned();
        let kept_bytes = dir_bytes(&torrent_dir);
        let options = |shared: bool| torrent_options(file_idx as usize, shared.then(|| output_folder.clone()));
        // Metadados guardados da abertura anterior: reabrir não depende de achar peers
        // (DHT) só para ler a lista de arquivos. Arquivo inválido cai no magnet.
        let meta_path = torrent_meta_path(&app, &hash);
        let cached_meta = meta_path.as_ref().and_then(|path| fs::read(path).ok()).filter(|bytes| !bytes.is_empty());
        let mut added = None;
        if let Some(bytes) = cached_meta {
            let attempt = tokio::time::timeout(
                Duration::from_secs(30),
                torrent_session.add_torrent(AddTorrent::from_bytes(bytes), Some(options(shared_session))),
            )
            .await;
            if matches!(attempt, Ok(Ok(_))) {
                added = Some(attempt);
            } else if let Some(path) = &meta_path {
                let _ = fs::remove_file(path);
            }
        }
        // Pelo magnet, o `add_torrent` do librqbit já espera os metadados chegarem dos peers
        // (resolve_magnet): o prazo aqui é o da busca de metadados, não só o de registrar.
        // Sem resposta, o motor é refeito (sockets e DHT novos) e a busca recomeça sozinha.
        let from_magnet = added.is_none();
        let mut attempts = MAGNET_ATTEMPTS_SECS.iter().enumerate();
        let handle = loop {
            let result = match added.take() {
                Some(attempt) => attempt,
                None => {
                    let Some((index, seconds)) = attempts.next() else {
                        discard_torrent_start(torrent_session, shared_session, None).await;
                        return Err("tempo esgotado aguardando metadados do torrent.".into());
                    };
                    if index > 0 {
                        // Fechou o player ou escolheu outra fonte enquanto esperava.
                        if gateway.inner.lock().latest_start.as_deref() != Some(session_token.as_str()) {
                            discard_torrent_start(torrent_session, shared_session, None).await;
                            return Err(SUPERSEDED_START.into());
                        }
                        gateway_debug(format_args!("sem metadados: refazendo o motor BitTorrent"));
                        if shared_session {
                            retire_shared_engine(&torrent_session).await;
                        } else {
                            stop_and_drop_torrent_session(torrent_session).await;
                        }
                        (torrent_session, shared_session) = acquire_torrent_engine(&base, &torrent_dir).await?;
                        timings.engine_restarts += 1;
                    }
                    tokio::time::timeout(
                        Duration::from_secs(*seconds),
                        torrent_session.add_torrent(AddTorrent::from_url(magnet_link(&hash)), Some(options(shared_session))),
                    )
                    .await
                }
            };
            match result {
                Err(_) => continue,
                Ok(Err(err)) => {
                    // `{:#}`: a causa (disco cheio, rede) vem no fim da cadeia.
                    gateway_debug(format_args!("adicionar torrent: {err:#}"));
                    if attempts.len() > 0 {
                        continue;
                    }
                    discard_torrent_start(torrent_session, shared_session, None).await;
                    return Err(format!("adicionar torrent: {err:#}"));
                }
                Ok(Ok(response)) => match response.into_handle() {
                    Some(handle) => break handle,
                    None => {
                        discard_torrent_start(torrent_session, shared_session, None).await;
                        return Err("o motor BitTorrent não retornou um torrent ativo".into());
                    }
                },
            }
        };
        timings.metadata_ms = Some(elapsed());
        timings.metadata_from_cache = Some(!from_magnet);
        let prepare_limit = prepare_limit(kept_bytes);
        let initialized = tokio::time::timeout(prepare_limit, handle.wait_until_initialized()).await;
        match initialized {
            Err(_) => {
                discard_torrent_start(torrent_session, shared_session, Some(handle.id())).await;
                return Err(format!("tempo esgotado preparando os arquivos do torrent ({} s).", prepare_limit.as_secs()));
            }
            Ok(Err(err)) => {
                discard_torrent_start(torrent_session, shared_session, Some(handle.id())).await;
                return Err(format!("preparar os arquivos do torrent: {err:#}"));
            }
            Ok(Ok(())) => {}
        }
        let relative = handle
            .with_metadata(|metadata| metadata.file_infos.get(file_idx as usize).map(|file| (file.relative_filename.clone(), file.len)))
            .ok()
            .flatten();
        if let Some((relative, len)) = relative {
            if let Some(free) = party_storage::free_bytes(&torrent_dir) {
                let kept = party_storage::allocated_bytes(&torrent_dir);
                if let Err(err) = party_storage::check_disk_room(len, kept, free, stale_torrent_bytes(&base, &torrent_dir)) {
                    discard_torrent_start(torrent_session, shared_session, Some(handle.id())).await;
                    if !keep_download {
                        remove_dir_with_retry(torrent_dir);
                    }
                    return Err(err);
                }
            }
            if let Err(err) = prepare_sparse_torrent_file(&torrent_dir, &relative, len) {
                // Sem esparso o download ainda pode dar certo (disco com espaço sobrando).
                eprintln!("[party_local] arquivo esparso: {err}");
                gateway_debug(format_args!("arquivo esparso falhou: {err}"));
            }
        }
        timings.files_ready_ms = Some(elapsed());
        if let Err(err) = torrent_session.unpause(&handle).await {
            discard_torrent_start(torrent_session, shared_session, Some(handle.id())).await;
            return Err(format!("iniciar o download do torrent: {err:#}"));
        }
        if let Some(path) = &meta_path {
            if !path.exists() {
                if let Ok(bytes) = handle.with_metadata(|metadata| metadata.torrent_bytes.clone()) {
                    if !bytes.is_empty() {
                        let _ = fs::write(path, &bytes);
                    }
                }
            }
        }
        timings.download_started_ms = Some(elapsed());
        let mime = match handle.with_metadata(|metadata| {
            let extension = metadata.file_infos.get(file_idx as usize)
                .and_then(|file| file.relative_filename.extension())
                .and_then(|value| value.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            match extension.as_str() {
                "mp4" | "m4v" => "video/mp4",
                "webm" => "video/webm",
                "mkv" => "video/x-matroska",
                "mov" => "video/quicktime",
                "avi" => "video/x-msvideo",
                "ogv" => "video/ogg",
                _ => "application/octet-stream",
            }
        }) {
            Ok(mime) => mime.to_string(),
            Err(err) => {
                discard_torrent_start(torrent_session, shared_session, Some(handle.id())).await;
                return Err(format!("identificar arquivo do torrent: {err}"));
            }
        };
        Some(Arc::new(TorrentPlayback {
            _session: torrent_session,
            shared_session,
            handle,
            runtime,
            file_idx: file_idx as usize,
            mime,
            directory: torrent_dir.clone(),
            keep: keep_download,
        }))
    } else { None };
    // Determine the MIME type to advertise for this session before creating the
    // gateway session.  For torrent playbacks we use the MIME derived from the
    // torrent filename.  For HTTP sources we keep the existing inference logic.
    let session_mime = if let Some(torrent) = &torrent {
        torrent.mime.clone()
    } else if url.as_deref().is_some_and(|value| value.to_ascii_lowercase().contains(".webm")) {
        "video/webm".to_string()
    } else {
        "video/mp4".to_string()
    };

    let committed = {
        let mut inner = gateway.inner.lock();
        if inner.latest_start.as_deref() != Some(session_token.as_str()) {
            None
        } else {
        let mut previous_torrent = None;
        if let Some(shared) = &inner.shared {
            let mut sessions = shared.sessions.lock();
            if let Some(index) = inner.token.as_ref().and_then(|token| sessions.iter().position(|session| &session.token == token)) {
                let session = sessions.remove(index);
                delete_session_files(&session);
                previous_torrent = session.torrent.clone();
            }
        }
        let port = ensure_server(&mut inner, dir.clone())?;
        let shared = inner.shared.clone().ok_or("servidor local não subiu")?;
        let media_path = dir.join(format!("{session_token}.bin"));
        let _ = File::create(&media_path);
        // The MIME type is already defined above; use it here.
        shared.sessions.lock().push(Session {
            token: session_token.clone(),
            upstream: url.clone(),
            total: 0,
            mime: session_mime.clone(),
            media_path: media_path.clone(),
            spans: Vec::new(),
            subtitles: Vec::new(),
            allow_local,
            torrent: torrent.clone(),
            audio_flags: Vec::new(),
        });
        inner.token = Some(session_token.clone());
        Some((port, shared, previous_torrent))
        }
    };
    let Some((port, shared, previous_torrent)) = committed else {
        // Outro início (ou uma saída) veio depois deste: descarta o que abriu aqui.
        if let Some(torrent) = torrent {
            finish_torrent(torrent).await;
        }
        return Err(SUPERSEDED_START.into());
    };
    if let Some(previous) = previous_torrent {
        finish_torrent(previous).await;
    }
    if let Some(torrent) = &torrent {
        if !torrent.keep {
            if let Some(base) = torrent.directory.parent() {
                sweep_stale_torrent_dirs(base, &torrent.directory);
            }
        }
    }
    let published = request.subtitles.unwrap_or_default().into_iter().filter_map(|subtitle| {
        let url = http_url(&subtitle.url)?;
        let lang = subtitle.lang.unwrap_or_else(|| "und".into()).chars().take(16).collect::<String>();
        let label = subtitle.label.unwrap_or_else(|| lang.clone()).chars().take(40).collect::<String>();
        Some(PartyLocalSubtitleOut { url, lang, label })
    }).collect();
    let total = match url.clone() {
        Some(value) => run_without_runtime(move || probe_length(&value, allow_local)).await?,
        None => 0,
    };
    let inner = gateway.inner.lock();
    if inner.token.as_deref() != Some(session_token.as_str()) {
        return Err("a sessão local foi encerrada antes de abrir".into());
    }
    {
        let mut sessions = shared.sessions.lock();
        let Some(session) = sessions.iter_mut().find(|session| session.token == session_token) else {
            return Err("a sessão local foi encerrada antes de abrir".into());
        };
        session.total = total;
    }
    Ok(PartyLocalStarted {
        playback_url: format!("http://127.0.0.1:{port}/m/{session_token}"),
        info_hash: hash,
        file_idx,
        subtitles: published,
        mime_type: session_mime,
        timings: PartyLocalTimings { ready_ms: elapsed(), ..timings },
    })
}

/// Legenda do mesmo torrent: `telinha-torrent:<arquivo>` (ver `torrentSubtitles.ts`).
const TORRENT_SUBTITLE: &str = "telinha-torrent:";
/// Quanto esperar o pedaço da legenda chegar. Depois disso vale a do OpenSubtitles.
const TORRENT_SUBTITLE_LIMIT: Duration = Duration::from_secs(30);

#[derive(Debug, PartialEq, Serialize)]
pub struct PartyTorrentFile {
    pub index: usize,
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyTorrentFiles {
    pub file_idx: usize,
    pub files: Vec<PartyTorrentFile>,
}

fn has_extension(path: &Path, accepted: &[&str]) -> bool {
    path.extension().and_then(|value| value.to_str()).is_some_and(|value| accepted.contains(&value.to_ascii_lowercase().as_str()))
}

/// Vídeos e legendas em texto do torrent. Legenda grande demais fica de fora.
fn torrent_files(handle: &ManagedTorrent) -> Vec<PartyTorrentFile> {
    handle.with_metadata(|metadata| {
        metadata.file_infos.iter().enumerate().filter(|(_, file)| {
            let path = &file.relative_filename;
            has_extension(path, &["mp4", "m4v", "webm", "mkv", "mov", "avi", "ogv", "ts"])
                || (file.len <= SUBTITLE_LIMIT as u64 && has_extension(path, &["srt", "vtt"]))
        }).map(|(index, file)| PartyTorrentFile { index, path: file.relative_filename.to_string_lossy().into_owned(), size: file.len }).collect()
    }).unwrap_or_default()
}

/// Lê do torrent uma legenda que não está entre os arquivos escolhidos: só os pedaços dela
/// entram na frente da fila, e o resto do torrent continua sem baixar.
async fn read_torrent_subtitle(handle: &Arc<ManagedTorrent>, file: usize) -> Result<Vec<u8>, String> {
    if !torrent_files(handle).iter().any(|item| item.index == file && has_extension(Path::new(&item.path), &["srt", "vtt"])) {
        return Err("essa legenda não está no torrent".into());
    }
    let began = std::time::Instant::now();
    while began.elapsed() < TORRENT_SUBTITLE_LIMIT {
        let mut stream = handle.clone().stream(file).map_err(|e| format!("abrir a legenda do torrent: {e:#}"))?;
        let mut body = Vec::new();
        // Com o filme completo o motor solta os peers, e só abrir uma leitura os chama de volta:
        // por isso reabre de tempos em tempos. O que já baixou continua no disco.
        if let Ok(read) = tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut body)).await {
            return read.map(|_| body).map_err(|e| format!("ler a legenda do torrent: {e}"));
        }
    }
    Err("a legenda do torrent demorou a chegar".into())
}

/// Torrent da sessão atual e o token dela. `None` sem sessão ou quando o vídeo é um link.
fn current_torrent(gateway: &PartyGateway) -> Option<(String, Arc<TorrentPlayback>)> {
    let inner = gateway.inner.lock();
    let token = inner.token.clone()?;
    let shared = inner.shared.clone()?;
    let sessions = shared.sessions.lock();
    let torrent = sessions.iter().find(|session| session.token == token)?.torrent.clone()?;
    Some((token, torrent))
}

/// O que veio no mesmo torrent do vídeo de `token`. `None` se não é a sessão atual ou não é torrent.
#[tauri::command]
pub fn party_local_torrent_files(gateway: State<'_, PartyGateway>, token: String) -> Option<PartyTorrentFiles> {
    let (_, torrent) = current_torrent(&gateway).filter(|(current, _)| *current == token)?;
    Some(PartyTorrentFiles { file_idx: torrent.file_idx, files: torrent_files(&torrent.handle) })
}

/// Baixa uma legenda da lista quando a pessoa escolhe. Não baixa a lista inteira na abertura.
#[tauri::command]
pub async fn party_local_subtitle(gateway: State<'_, PartyGateway>, request: PartyLocalSubtitleIn) -> Result<PartyLocalSubtitleOut, String> {
    // Lida antes de reservar o número: a espera pelo pedaço não recusa outra legenda pedida junto.
    let bundled = match request.url.strip_prefix(TORRENT_SUBTITLE) {
        Some(file) => {
            let file = file.parse().map_err(|_| "legenda do torrent inválida".to_string())?;
            let (token, torrent) = current_torrent(&gateway).ok_or("o vídeo atual não é um torrent")?;
            Some((token, read_torrent_subtitle(&torrent.handle, file).await?))
        }
        None => None,
    };
    let subtitle_url = if bundled.is_some() { String::new() } else { http_url(&request.url).ok_or_else(|| "legenda sem URL http(s)".to_string())? };
    let (dir, token, allow_local, index, port) = {
        let inner = gateway.inner.lock();
        let token = inner.token.clone().ok_or_else(|| "nenhuma sessão local aberta".to_string())?;
        let shared = inner.shared.clone().ok_or_else(|| "servidor local não subiu".to_string())?;
        let dir = inner.dir.clone().ok_or_else(|| "pasta de cache ausente".to_string())?;
        let port = inner.port;
        let sessions = shared.sessions.lock();
        let session = sessions.iter().find(|session| session.token == token).ok_or_else(|| "sessão local não encontrada".to_string())?;
        if session.subtitles.len() >= MAX_SUBTITLES {
            return Err("limite de legendas desta sessão".into());
        }
        (dir, token, session.allow_local, session.subtitles.len(), port)
    };
    if bundled.as_ref().is_some_and(|(from, _)| *from != token) {
        return Err("a sessão local foi encerrada".into());
    }
    let saved = run_without_runtime({
        let dir = dir.clone();
        let token = token.clone();
        let subtitle_url = subtitle_url.clone();
        move || match bundled {
            Some((_, body)) => store_subtitle(&dir, &token, index, &body),
            None => save_subtitle(&dir, &token, index, &subtitle_url, allow_local),
        }
    }).await?;
    let Some(path) = saved else {
        return Err("não consegui baixar essa legenda".into());
    };
    let lang = request.lang.unwrap_or_else(|| "und".into()).chars().take(16).collect::<String>();
    let label = request.label.unwrap_or_else(|| lang.clone()).chars().take(40).collect::<String>();
    let inner = gateway.inner.lock();
    if inner.token.as_deref() != Some(token.as_str()) {
        let _ = fs::remove_file(&path);
        return Err("a sessão local foi encerrada".into());
    }
    let shared = inner.shared.clone().ok_or_else(|| "servidor local não subiu".to_string())?;
    let mut sessions = shared.sessions.lock();
    let Some(session) = sessions.iter_mut().find(|session| session.token == token) else {
        let _ = fs::remove_file(&path);
        return Err("a sessão local foi encerrada".into());
    };
    if session.subtitles.len() != index {
        let _ = fs::remove_file(&path);
        return Err("outra legenda foi pedida ao mesmo tempo".into());
    }
    session.subtitles.push(path);
    Ok(PartyLocalSubtitleOut {
        url: format!("http://127.0.0.1:{port}/t/{token}/{index}.vtt"),
        lang,
        label,
    })
}

/// Estado do motor local para a tela de carregamento: peers e quanto do arquivo já chegou.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyLocalStatus {
    pub torrent: bool,
    /// Peers conectados trocando dados.
    pub peers_live: usize,
    /// Peers sendo contatados agora.
    pub peers_connecting: usize,
    /// Peers conhecidos (DHT/trackers), conectados ou não.
    pub peers_seen: usize,
    /// MiB/s.
    pub download_mibps: f64,
    /// Bytes do arquivo escolhido já baixados e conferidos.
    pub file_done: u64,
    pub file_total: u64,
}

/// Progresso da sessão `playback_url` (ou da atual). `None` quando não há sessão.
#[tauri::command]
pub fn party_local_status(gateway: State<'_, PartyGateway>, token: Option<String>) -> Result<Option<PartyLocalStatus>, String> {
    let torrent = {
        let inner = gateway.inner.lock();
        let Some(current) = inner.token.clone() else { return Ok(None) };
        if token.as_deref().is_some_and(|wanted| wanted != current) {
            return Ok(None);
        }
        let Some(shared) = inner.shared.clone() else { return Ok(None) };
        let sessions = shared.sessions.lock();
        let Some(session) = sessions.iter().find(|session| session.token == current) else { return Ok(None) };
        session.torrent.clone()
    };
    let Some(torrent) = torrent else {
        return Ok(Some(PartyLocalStatus {
            torrent: false,
            peers_live: 0,
            peers_connecting: 0,
            peers_seen: 0,
            download_mibps: 0.0,
            file_done: 0,
            file_total: 0,
        }));
    };
    let stats = torrent.handle.stats();
    let peers = stats.live.as_ref().map(|live| &live.snapshot.peer_stats);
    let file_total = torrent
        .handle
        .with_metadata(|metadata| metadata.file_infos.get(torrent.file_idx).map(|file| file.len).unwrap_or(0))
        .unwrap_or(0);
    Ok(Some(PartyLocalStatus {
        torrent: true,
        peers_live: peers.map(|p| p.live).unwrap_or(0),
        peers_connecting: peers.map(|p| p.connecting).unwrap_or(0),
        peers_seen: peers.map(|p| p.seen).unwrap_or(0),
        download_mibps: stats.live.as_ref().map(|live| live.download_speed.mbps).unwrap_or(0.0),
        file_done: stats.file_progress.get(torrent.file_idx).copied().unwrap_or(0),
        file_total,
    }))
}

/// Guarda quais bytes do cabeçalho escolhem a faixa de áudio. Vale só nesta sessão local.
#[tauri::command]
pub async fn party_local_audio_flags(gateway: State<'_, PartyGateway>, flags: Vec<PartyAudioFlagIn>) -> Result<(), String> {
    if flags.len() > 64 {
        return Err("faixas de áudio demais".into());
    }
    let stored = flags.into_iter().map(|flag| {
        if flag.offset > 8 * 1024 * 1024 || flag.value > 1 {
            return Err("faixa de áudio inválida".to_string());
        }
        Ok((flag.offset, flag.value))
    }).collect::<Result<Vec<_>, _>>()?;
    let inner = gateway.inner.lock();
    let token = inner.token.clone().ok_or_else(|| "nenhuma sessão local aberta".to_string())?;
    let shared = inner.shared.clone().ok_or_else(|| "servidor local não subiu".to_string())?;
    let mut sessions = shared.sessions.lock();
    let session = sessions.iter_mut().find(|session| session.token == token).ok_or_else(|| "sessão local não encontrada".to_string())?;
    session.audio_flags = stored;
    Ok(())
}

#[tauri::command]
pub async fn party_local_stop(gateway: State<'_, PartyGateway>, token: Option<String>) -> Result<(), String> {
    let removed = {
        let mut inner = gateway.inner.lock();
        match token.as_deref() {
            // Parada de uma sessão específica (obsoleta): não mexe na atual nem num início pendente.
            Some(wanted) => {
                if inner.token.as_deref() != Some(wanted) {
                    return Ok(());
                }
            }
            // Parada geral (fechar o player, sair): cancela também o início pendente.
            None => inner.latest_start = None,
        }
        inner.token.take().and_then(|token| {
            inner.shared.as_ref().and_then(|shared| {
                let mut sessions = shared.sessions.lock();
                sessions.iter().position(|session| session.token == token)
                    .map(|index| sessions.remove(index))
            })
        })
    };
    if let Some(session) = removed {
        delete_session_files(&session);
        let torrent = session.torrent.clone();
        drop(session);
        if let Some(torrent) = torrent {
            finish_torrent(torrent).await;
        }
    }
    Ok(())
}

fn open_folder(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(path)
            .spawn()
            .map_err(|err| format!("abrir pasta: {err}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("abrir pasta: {err}"))
    }
}

fn path_is_kept(path: &Path, keep: &[PathBuf]) -> bool {
    keep.iter().any(|item| path == item || item.starts_with(path))
}

fn clear_dir_except(dir: &Path, keep: &[PathBuf]) {
    let Ok(read) = fs::read_dir(dir) else { return };
    for item in read.flatten() {
        let path = item.path();
        if path_is_kept(&path, keep) {
            if path.is_dir() && !keep.iter().any(|item| item == &path) {
                clear_dir_except(&path, keep);
            }
            continue;
        }
        // Vídeo ainda abrindo não está em `keep`: a pasta em uso fica.
        if path.is_dir() && !is_ephemeral_torrent_dir(&path) && path.file_name().is_some_and(|name| name == "torrents") {
            clear_dir_except(&path, keep);
        } else {
            party_storage::remove_unused(&path);
        }
    }
}

#[tauri::command]
pub fn party_open_torrent_dir(app: AppHandle, save_dir: Option<String>) -> Result<(), String> {
    let dir = torrent_base_dir(&app, save_dir.as_deref())?;
    open_folder(&dir)
}

#[tauri::command]
pub fn party_clear_torrent_cache(app: AppHandle, gateway: State<'_, PartyGateway>) -> Result<(), String> {
    let dir = cache_dir(&app)?;
    let keep = {
        let inner = gateway.inner.lock();
        let mut paths = Vec::new();
        if let Some(shared) = &inner.shared {
            let sessions = shared.sessions.lock();
            if let Some(token) = &inner.token {
                if let Some(session) = sessions.iter().find(|session| &session.token == token) {
                    paths.push(session.media_path.clone());
                    paths.extend(session.subtitles.clone());
                    if let Some(torrent) = &session.torrent {
                        paths.push(torrent.directory.clone());
                    }
                }
            }
        }
        paths
    };
    clear_dir_except(&dir, &keep);
    Ok(())
}

#[tauri::command]
pub fn party_pick_torrent_dir() -> Result<Option<String>, String> {
    let path = rfd::FileDialog::new()
        .set_title("Pasta dos torrents")
        .pick_folder();
    Ok(path.map(|path| path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn party_local_clear(gateway: State<'_, PartyGateway>) -> Result<(), String> {
    let (removed, dir) = {
        let mut inner = gateway.inner.lock();
        inner.latest_start = None;
        let removed = inner.token.take().and_then(|token| {
            inner.shared.as_ref().and_then(|shared| {
                let mut sessions = shared.sessions.lock();
                sessions.iter().position(|session| session.token == token)
                    .map(|index| sessions.remove(index))
            })
        });
        (removed, inner.dir.clone())
    };
    if let Some(session) = removed {
        delete_session_files(&session);
        let torrent = session.torrent.clone();
        drop(session);
        if let Some(torrent) = torrent {
            finish_torrent(torrent).await;
        }
    }
    if let Some(dir) = dir {
        if let Ok(read) = fs::read_dir(&dir) {
            for item in read.flatten() {
                let path = item.path();
                if path.is_file() {
                    let _ = fs::remove_file(path);
                } else if path.is_dir() && is_ephemeral_torrent_dir(&path) {
                    party_storage::remove_unused(&path);
                } else if path.is_dir() && path.file_name().and_then(|name| name.to_str()) == Some("torrents") {
                    if let Ok(children) = fs::read_dir(&path) {
                        for child in children.flatten() {
                            let child_path = child.path();
                            if child_path.is_dir() && is_ephemeral_torrent_dir(&child_path) {
                                party_storage::remove_unused(&child_path);
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod kept_torrent_tests {
    use super::*;

    /// Sem rede: o "download" é um arquivo já pronto (ou pela metade) na pasta do filme.
    #[tokio::test(flavor = "multi_thread")]
    async fn filme_mantido_reabre_do_disco_e_so_o_que_falta_nao_esta_pronto() {
        let base = std::env::temp_dir().join(format!("telinha-mantido-{}", token()));
        let folder = base.join("filme");
        fs::create_dir_all(&folder).unwrap();
        let piece = 64 * 1024;
        let movie: Vec<u8> = (0..piece * 4).map(|at| (at / 7 % 251) as u8).collect();
        fs::write(folder.join("filme.mkv"), &movie).unwrap();
        let created = librqbit::create_torrent(&folder.join("filme.mkv"), librqbit::CreateTorrentOptions { name: None, piece_length: Some(piece as u32) }).await.unwrap();
        // Metade final ainda não baixada.
        let mut half = movie.clone();
        half[piece * 2..].fill(0);
        fs::write(folder.join("filme.mkv"), &half).unwrap();

        let session = TorrentSession::new_with_opts(base.clone(), SessionOptions { disable_dht: true, disable_dht_persistence: true, ..Default::default() }).await.unwrap();
        let options = AddTorrentOptions { trackers: None, ..torrent_options(0, Some(folder.to_string_lossy().into_owned())) };
        let handle = session.add_torrent(AddTorrent::from_bytes(created.as_bytes().unwrap()), Some(options)).await.unwrap().into_handle().unwrap();
        handle.wait_until_initialized().await.unwrap();
        assert_eq!(handle.stats().progress_bytes, piece as u64 * 2);

        let playback = TorrentPlayback {
            _session: session.clone(), shared_session: false, handle, runtime: TokioHandle::current(), file_idx: 0,
            mime: "video/x-matroska".into(), directory: folder.clone(), keep: true,
        };
        assert_eq!(read_ready(&playback, 1000, piece).await.unwrap(), movie[1000..1000 + piece]);
        assert!(read_ready(&playback, piece as u64 * 2 - 10, 20).await.is_none());
        assert!(read_ready(&playback, piece as u64 * 3, 10).await.is_none());

        // O mesmo pelo HTTP, como o leitor de legendas pede: 425 na hora, sem esperar o pedaço.
        let playback = tokio::task::spawn_blocking(move || {
            let ask = |range: &str| {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
                write_ready_torrent_media(&mut listener.accept().unwrap().0, &playback, Some(range)).unwrap();
                let mut answer = Vec::new();
                client.read_to_end(&mut answer).unwrap();
                answer
            };
            let ready = ask("bytes=1000-1099");
            assert!(ready.starts_with(b"HTTP/1.1 206") && ready.ends_with(&movie[1000..1100]));
            assert!(ask(&format!("bytes={}-", piece * 3)).starts_with(b"HTTP/1.1 425"));
            playback
        }).await.unwrap();
        session.stop().await;
        drop(playback);
        remove_dir_with_retry(base);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn pasta_nova_baixa_grava_e_confere() {
        let base = std::env::temp_dir().join(format!("telinha-novo-{}", token()));
        let (seed, folder) = (base.join("origem"), base.join("destino"));
        fs::create_dir_all(&seed).unwrap();
        fs::create_dir_all(&folder).unwrap();
        let movie: Vec<u8> = (0..256 * 1024usize).map(|at| (at / 7 % 251) as u8).collect();
        fs::write(seed.join("filme.mkv"), &movie).unwrap();
        let created = librqbit::create_torrent(&seed.join("filme.mkv"), librqbit::CreateTorrentOptions { name: None, piece_length: Some(16 * 1024) }).await.unwrap();
        let bytes = created.as_bytes().unwrap();
        let options = || AddTorrentOptions { trackers: None, ..torrent_options(0, Some(folder.to_string_lossy().into_owned())) };
        let quiet = || SessionOptions { disable_dht: true, disable_dht_persistence: true, ..Default::default() };
        let session = TorrentSession::new_with_opts(base.clone(), quiet()).await.unwrap();
        let handle = session.add_torrent(AddTorrent::from_bytes(bytes.clone()), Some(options())).await.unwrap().into_handle().unwrap();
        handle.wait_until_initialized().await.unwrap();
        assert_eq!(handle.stats().progress_bytes, 0);

        // Baixa de verdade de outra sessão local e confere o conteúdo.
        let seeder = TorrentSession::new_with_opts(seed.clone(), SessionOptions { listen_port_range: Some(42_310..42_330), ..quiet() }).await.unwrap();
        let source = AddTorrentOptions { paused: false, trackers: None, ..torrent_options(0, Some(seed.to_string_lossy().into_owned())) };
        let seeding = seeder.add_torrent(AddTorrent::from_bytes(bytes.clone()), Some(source)).await.unwrap().into_handle().unwrap();
        seeding.wait_until_initialized().await.unwrap();
        session.delete(TorrentIdOrHash::Id(handle.id()), true).await.unwrap();
        drop(handle);
        let peer = std::net::SocketAddr::from(([127, 0, 0, 1], seeder.tcp_listen_port().unwrap()));
        let handle = session.add_torrent(AddTorrent::from_bytes(bytes), Some(AddTorrentOptions { initial_peers: Some(vec![peer]), ..options() })).await.unwrap().into_handle().unwrap();
        handle.wait_until_initialized().await.unwrap();
        session.unpause(&handle).await.unwrap();
        tokio::time::timeout(Duration::from_secs(30), handle.wait_until_completed()).await.expect("o download não terminou").unwrap();
        assert_eq!(fs::read(folder.join("filme.mkv")).unwrap(), movie);
        session.stop().await;
        seeder.stop().await;
        drop((handle, seeding));
        remove_dir_with_retry(base);
    }

    /// Só o vídeo está escolhido e ainda baixa: a legenda ao lado vem quando pedida.
    #[tokio::test(flavor = "multi_thread")]
    async fn legenda_ao_lado_do_video_baixa_do_torrent() {
        let base = std::env::temp_dir().join(format!("telinha-legenda-{}", token()));
        let (seed, folder) = (base.join("origem"), base.join("destino"));
        fs::create_dir_all(seed.join("Subs")).unwrap();
        fs::create_dir_all(&folder).unwrap();
        let movie: Vec<u8> = (0..256 * 1024usize).map(|at| (at / 7 % 251) as u8).collect();
        let subtitle = "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n".repeat(900).into_bytes();
        fs::write(seed.join("filme.mkv"), &movie).unwrap();
        fs::write(seed.join("Subs").join("English.srt"), &subtitle).unwrap();
        fs::write(seed.join("capa.jpg"), vec![7u8; 90_000]).unwrap();
        // Falta o meio do filme em quem envia: ele não termina durante o teste. As pontas ficam,
        // porque dividem pedaço com o arquivo vizinho.
        let created = librqbit::create_torrent(&seed, librqbit::CreateTorrentOptions { name: None, piece_length: Some(16 * 1024) }).await.unwrap();
        let bytes = created.as_bytes().unwrap();
        let mut half = movie.clone();
        half[64 * 1024..192 * 1024].fill(255);
        fs::write(seed.join("filme.mkv"), &half).unwrap();
        let quiet = || SessionOptions { disable_dht: true, disable_dht_persistence: true, ..Default::default() };
        let options = |video: usize, folder: &Path| AddTorrentOptions { trackers: None, ..torrent_options(video, Some(folder.to_string_lossy().into_owned())) };

        let seeder = TorrentSession::new_with_opts(seed.clone(), SessionOptions { listen_port_range: Some(42_331..42_350), ..quiet() }).await.unwrap();
        let seeding = seeder.add_torrent(AddTorrent::from_bytes(bytes.clone()), Some(AddTorrentOptions { paused: false, only_files: None, ..options(0, &seed) })).await.unwrap().into_handle().unwrap();
        seeding.wait_until_initialized().await.unwrap();
        let files = torrent_files(&seeding);
        assert_eq!(files.len(), 2, "{files:?}");
        let index = |end: &str| files.iter().find(|file| file.path.ends_with(end)).unwrap().index;

        let session = TorrentSession::new_with_opts(base.clone(), quiet()).await.unwrap();
        let peer = std::net::SocketAddr::from(([127, 0, 0, 1], seeder.tcp_listen_port().unwrap()));
        let handle = session.add_torrent(AddTorrent::from_bytes(bytes), Some(AddTorrentOptions { initial_peers: Some(vec![peer]), ..options(index("filme.mkv"), &folder) })).await.unwrap().into_handle().unwrap();
        handle.wait_until_initialized().await.unwrap();
        session.unpause(&handle).await.unwrap();
        assert_eq!(read_torrent_subtitle(&handle, index("English.srt")).await.unwrap(), subtitle);
        assert!(read_torrent_subtitle(&handle, index("filme.mkv")).await.is_err());
        assert!(!handle.stats().finished);
        session.stop().await;
        seeder.stop().await;
        drop((handle, seeding));
        remove_dir_with_retry(base);
    }

    #[test]
    fn filme_grande_tem_mais_tempo_para_conferir() {
        assert_eq!(prepare_limit(0).as_secs(), 90);
        assert!(prepare_limit(50 * 1024 * 1024 * 1024).as_secs() > 900);
    }
}

#[cfg(test)]
mod subtitle_format_tests {
    use super::{apply_audio_flags, subtitle_as_vtt};

    #[test]
    fn aplica_o_byte_da_faixa_de_audio_no_trecho_certo() {
        let mut bytes = vec![0, 1, 0, 9];
        apply_audio_flags(&mut bytes, 100, &[(101, 0), (99, 1), (103, 0), (200, 1)]);
        assert_eq!(bytes, vec![0, 0, 0, 0]);
    }

    #[test]
    fn converts_srt_subtitles_to_webvtt() {
        let srt = b"1\r\n00:00:01,200 --> 00:00:03,400\r\nHello\r\n";
        let converted = subtitle_as_vtt(srt).expect("valid SRT");
        let converted = String::from_utf8(converted).expect("UTF-8");
        assert!(converted.starts_with("WEBVTT\n\n"));
        assert!(converted.contains("00:00:01.200 --> 00:00:03.400"));
        assert!(converted.contains("Hello"));
    }

    #[test]
    fn legenda_em_latin1_mantem_os_acentos() {
        let converted = subtitle_as_vtt(b"1\n00:00:01,000 --> 00:00:02,000\nN\xe3o, voc\xea\n").unwrap();
        assert!(String::from_utf8(converted).unwrap().contains("Não, você"));
    }

    #[test]
    fn keeps_webvtt_subtitles_unchanged() {
        let vtt = b"WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello\n";
        assert_eq!(subtitle_as_vtt(vtt).as_deref(), Some(vtt.as_slice()));
    }

    #[test]
    fn rejects_unknown_subtitle_formats() {
        assert!(subtitle_as_vtt(b"<html>not a subtitle</html>").is_none());
    }

    }


mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpStream;

    #[test]
    fn cache_em_uso_nao_entra_na_limpeza() {
        let root = Path::new(r"C:\cache");
        let active = root.join("torrent-ativo");
        let kept = vec![active.clone()];
        assert!(path_is_kept(&active, &kept));
        assert!(path_is_kept(root, &kept));
        assert!(!path_is_kept(&root.join("torrent-velho"), &kept));
    }

    #[test]
    #[cfg(windows)]
    fn pasta_temporaria_de_torrent_pode_ser_apagada() {
        assert!(is_ephemeral_torrent_dir(Path::new(r"C:\cache\torrent-abc")));
        assert!(!is_ephemeral_torrent_dir(Path::new(r"C:\Filmes")));
        assert!(!is_ephemeral_torrent_dir(Path::new(r"C:\cache\torrent-")));
        assert!(!is_ephemeral_torrent_dir(Path::new(r"C:\cache\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")));
    }

    #[test]
    fn varredura_apaga_pastas_torrent_antigas_e_preserva_a_atual() {
        let base = std::env::temp_dir().join(format!("telinha-sweep-{}", token()));
        let atual = base.join("torrent-atual");
        let velha = base.join("torrent-velha");
        let filmes = base.join("Filmes");
        for dir in [&atual, &velha, &filmes] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("a.mkv"), b"x").unwrap();
        }
        sweep_stale_torrent_dirs(&base, &atual);
        assert!(atual.exists());
        assert!(!velha.exists());
        assert!(filmes.exists());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn info_hash_bit_torrent_valida_e_normaliza() {
        assert_eq!(info_hash(&"AB".repeat(20)), Some("ab".repeat(20)));
        assert_eq!(info_hash("0123456789abcdef"), None);
        assert_eq!(info_hash(&"g0".repeat(20)), None);
    }

    #[test]
    fn range_e_corte_de_um_megabyte() {
        assert_eq!(parse_byte_range("bytes=0-3", 26), Some((0, 3)));
        assert_eq!(parse_byte_range("bytes=20-", 26), Some((20, 25)));
        assert_eq!(parse_byte_range("bytes=-4", 26), Some((22, 25)));
        assert_eq!(parse_byte_range("bytes=30-40", 26), None);
        assert_eq!(parse_open_range("bytes=1000-"), Some((1000, 1000 + RANGE_CHUNK - 1)));
        let (start, end) = clamp_range(0, 9_000_000);
        assert_eq!(end - start + 1, RANGE_CHUNK);
    }

    #[test]
    fn spans_juntam_e_contam_bytes() {
        let mut spans = Vec::new();
        merge_span(&mut spans, 0, 10);
        merge_span(&mut spans, 8, 20);
        merge_span(&mut spans, 30, 40);
        assert_eq!(spans, vec![(0, 20), (30, 40)]);
        assert!(range_covered(&spans, 0, 20));
        assert!(!range_covered(&spans, 0, 21));
        assert_eq!(span_bytes(&spans), 30);
    }

    #[test]
    fn evict_apaga_o_mais_antigo_e_preserva_a_sessao() {
        let keep = PathBuf::from("ativo.bin");
        let old = PathBuf::from("velho.bin");
        let entries = vec![
            (keep.clone(), 100, UNIX_EPOCH + Duration::from_secs(10)),
            (old.clone(), 100, UNIX_EPOCH),
        ];
        assert_eq!(eviction_plan(&entries, 150, 80, &[keep]), vec![old]);
        assert!(eviction_plan(&entries, 300, 10, &[]).is_empty());
    }

    #[tokio::test]
    async fn cliente_bloqueante_nao_panica_no_worker() {
        let built = run_without_runtime(|| {
            reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(1))
                .build()
                .is_ok()
        })
        .await
        .expect("thread da fonte");
        assert!(built);
    }

    #[test]
    fn servidor_responde_206_no_trecho_pedido() {
        let dir = std::env::temp_dir().join(format!("telinha-party-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let token = "abc123".to_string();
        let media = dir.join("abc123.bin");
        fs::write(&media, b"abcdefghijklmnopqrstuvwxyz").unwrap();
        let shared = Arc::new(Shared {
            dir: dir.clone(),
            sessions: Mutex::new(vec![Session {
                token: token.clone(),
                upstream: None,
                total: 26,
                mime: "video/mp4".into(),
                media_path: media,
                spans: vec![(0, 26)],
                subtitles: Vec::new(),
                allow_local: false,
                torrent: None,
                audio_flags: Vec::new(),
            }]),
            stop: AtomicBool::new(false),
        });
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let shared_thread = Arc::clone(&shared);
        thread::spawn(move || accept_loop(listener, shared_thread));
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        socket.write_all(b"GET /m/abc123 HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-3\r\n\r\n").unwrap();
        let mut buf = Vec::new();
        socket.read_to_end(&mut buf).unwrap();
        let text = String::from_utf8_lossy(&buf);
        assert!(text.contains("206"), "{text}");
        assert!(text.contains("Content-Range: bytes 0-3/26"), "{text}");
        assert!(text.ends_with("abcd"), "{text}");
        shared.stop.store(true, Ordering::Relaxed);
        let _ = TcpStream::connect(("127.0.0.1", port));
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod sparse_tests {
    use super::*;

    #[test]
    fn token_nao_se_repete_nem_no_mesmo_instante() {
        let all: std::collections::HashSet<_> = (0..20_000).map(|_| token()).collect();
        assert_eq!(all.len(), 20_000);
    }

    #[test]
    fn arquivo_do_torrent_fica_esparso_com_o_tamanho_todo_sem_ocupar_disco() {
        let dir = std::env::temp_dir().join(format!("telinha-sparse-{}", token()));
        let sub = dir.join("Filme.2160p");
        fs::create_dir_all(&sub).unwrap();
        // Como o librqbit deixa quando o set_len falha: arquivo criado e vazio.
        fs::write(sub.join("filme.mkv"), b"").unwrap();
        let len = 200 * 1024 * 1024 * 1024u64; // 200 GB: mais que qualquer disco de CI livre.

        prepare_sparse_torrent_file(&dir, Path::new("filme.mkv"), len).unwrap();

        let path = sub.join("filme.mkv");
        assert_eq!(fs::metadata(&path).unwrap().len(), len);
        // Escrever perto do fim não pode reservar o arquivo inteiro.
        let mut file = fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.seek(SeekFrom::Start(len - 16)).unwrap();
        file.write_all(&[7u8; 16]).unwrap();
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn arquivo_do_torrent_ausente_vira_erro_legivel() {
        let dir = std::env::temp_dir().join(format!("telinha-sparse-{}", token()));
        fs::create_dir_all(&dir).unwrap();
        let err = prepare_sparse_torrent_file(&dir, Path::new("nada.mkv"), 10).unwrap_err();
        assert!(err.contains("não encontrado"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod torrent_engine_tests {
    use super::*;

    #[test]
    fn magnet_leva_os_trackers_publicos() {
        // O librqbit ignora `AddTorrentOptions::trackers` em magnet: só vale o que está no link.
        let magnet = librqbit::Magnet::parse(&magnet_link("08ada5a7a6183aae1e09d831df6748d566095a10")).unwrap();
        assert_eq!(magnet.trackers, PUBLIC_TRACKERS);
    }

    /// No Windows, responder a um peer com a porta fechada faz o `recv_from` seguinte devolver
    /// WSAECONNRESET. Antes isso encerrava o DHT e nenhum torrent abria até reiniciar o app.
    #[tokio::test]
    async fn dht_sobrevive_a_peer_com_a_porta_fechada() {
        use librqbit::dht::{DhtConfig, DhtState};
        const PING: &[u8] = b"d1:ad2:id20:abcdefghij0123456789e1:q4:ping1:t2:aa1:y1:qe";
        let dht = DhtState::with_config(DhtConfig {
            bootstrap_addrs: Some(vec!["127.0.0.1:9".into()]),
            ..Default::default()
        })
        .await
        .unwrap();
        let target = ("127.0.0.1", dht.listen_addr().port());
        for _ in 0..5 {
            let gone = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
            gone.send_to(PING, target).unwrap();
            drop(gone);
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let peer = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        peer.send_to(PING, target).await.unwrap();
        let mut buf = [0u8; 512];
        let answer = tokio::time::timeout(Duration::from_secs(3), peer.recv_from(&mut buf)).await;
        assert!(matches!(answer, Ok(Ok(_))), "o DHT parou de responder: {answer:?}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn motor_aposentado_da_lugar_a_um_novo() {
        let base = std::env::temp_dir().join(format!("telinha-engine-{}", token()));
        let first = shared_torrent_session(&base).await.unwrap();
        assert!(Arc::ptr_eq(&first, &shared_torrent_session(&base).await.unwrap()));
        retire_shared_engine(&first).await;
        assert!(first.cancellation_token().is_cancelled(), "o motor antigo, sem torrent, precisa parar");
        let second = shared_torrent_session(&base).await.unwrap();
        assert!(!Arc::ptr_eq(&first, &second));
        assert!(!second.cancellation_token().is_cancelled());
        // Aposentar de novo o antigo não pode derrubar o atual.
        retire_shared_engine(&first).await;
        assert!(Arc::ptr_eq(&second, &shared_torrent_session(&base).await.unwrap()));
        shutdown_shared_torrent().await;
        let _ = fs::remove_dir_all(&base);
    }
}

#[cfg(test)]
mod client_gone_tests {
    use super::*;

    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        (client, listener.accept().unwrap().0)
    }

    #[test]
    fn player_que_fecha_a_conexao_solta_a_espera_do_torrent() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap();
        let (client, server) = pair();
        // Conectado e quieto: continua esperando, e o socket segue bloqueante para a escrita.
        assert!(runtime.block_on(async { tokio::time::timeout(Duration::from_millis(700), client_gone(&server)).await }).is_err());
        drop(client);
        assert!(runtime.block_on(async { tokio::time::timeout(Duration::from_secs(3), client_gone(&server)).await }).is_ok());
    }
}
