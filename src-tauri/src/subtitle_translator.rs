//! Legenda em português traduzida no próprio PC (inglês → português do Brasil).
//!
//! O motor (CTranslate2) roda num executável à parte, `telinha-tradutor`: não entra no exe do
//! app, não derruba o app se falhar e devolve a memória quando o filme acaba. O executável vem
//! da release desta versão; o modelo, do Hugging Face. Tudo conferido por SHA-256.
//!
//! Também abre o MKV que está tocando para ler as falas da legenda embutida (`mkv_subs`).

use crate::mkv_subs::{Bytes, MkvSubs, ReadyCues, SubTrack};
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};
use tauri::{Emitter, Manager};

const PROGRESS_EVENT: &str = "subtitle-translator-progress";
const RELEASES: &str = "https://github.com/cleberrandreazza/telinha-do-botecao/releases";
const ENGINE_ASSET: &str = "telinha-tradutor.exe.gz";
/// SHA-256 do executável, posto pelo workflow de release. Sem ele (dev), só vale o compilado aqui.
const ENGINE_SHA256: Option<&str> = option_env!("TELINHA_TRADUTOR_SHA256");

/// Opus-MT tc-big en→pt (Helsinki-NLP, base Apache-2.0/CC-BY 4.0) com LoRA PT-BR (v6), convertido para CTranslate2 int8. Commit fixo.
const MODEL_URL: &str = "https://huggingface.co/cleberandreazza/opus-mt-tc-big-en-pt-subtitulos-ptbr-ct2/resolve/54cacbb9e7f3c7b223255adcf74c96a139c03221";
/// Mesmo endereço (o modelo ajustado fica só nessa conta).
const MODEL_MIRROR: &str = MODEL_URL;
type ModelFile = (&'static str, u64, &'static str);
const MODEL_FILES: [ModelFile; 4] = [
    ("source.spm", 802_741, "7a7fcf812cf03a5785daa35d4932bbbe69e7e605c0fe56fce5a3f731d6c355aa"),
    ("target.spm", 824_855, "b3cf20ccd4e48a89882cfdba157c05fa1cd71a6b69517dfc80e3a34d387ea91f"),
    ("shared_vocabulary.json", 1_063_207, "c27223d6d29d670bfab4f6b7e073694ba1479ca9a3a9e723a5d0996989a84ff0"),
    ("model.bin", 238_225_291, "7ecb26080dfa4caf598308cb7c9758431e643fc10ea3eb4426643b7f9984389d"),
];
const MODEL_CONFIG: &str = r#"{"add_source_bos":false,"add_source_eos":false,"bos_token":"<s>","decoder_start_token":"</s>","eos_token":"</s>","layer_norm_epsilon":null,"multi_query_attention":false,"unk_token":"<unk>"}"#;

const MAX_LINES: usize = 256;
const MAX_LINE_CHARS: usize = 2_000;
/// Um lote cheio leva poucos segundos; passou disto, o processo travou e é trocado.
const REPLY_LIMIT: Duration = Duration::from_secs(120);
const MAX_SRT: usize = 4 * 1024 * 1024;

#[derive(Clone, serde::Serialize)]
struct Progress {
    received: u64,
    total: u64,
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map(|dir| dir.join("tradutor")).map_err(|e| e.to_string())
}

fn model_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("opus-mt-tc-big-en-pt"))
}

fn engine_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("TELINHA_TRADUTOR_PATH").map(PathBuf::from) {
        return path.is_file().then_some(path);
    }
    // Dev: o que `cargo build --release` deixou em translator/.
    if cfg!(debug_assertions) {
        let local = Path::new(env!("CARGO_MANIFEST_DIR")).join("../translator/target/release").join(format!("telinha-tradutor{}", std::env::consts::EXE_SUFFIX));
        if local.is_file() {
            return Some(local);
        }
    }
    // Linux: o motor vem na pasta do app, ao lado deste programa.
    if cfg!(target_os = "linux") {
        return std::env::current_exe().ok().map(|exe| exe.with_file_name("telinha-tradutor")).filter(|path| path.is_file());
    }
    downloaded_engine(app).filter(|path| path.is_file())
}

/// O nome leva o hash: atualização do app não reaproveita o executável antigo.
fn downloaded_engine(app: &tauri::AppHandle) -> Option<PathBuf> {
    let hash = ENGINE_SHA256?.trim();
    Some(data_dir(app).ok()?.join(format!("telinha-tradutor-{}.exe", hash.get(..12)?)))
}

/// Guarda os hashes do modelo já conferido: um modelo novo pode ter o mesmo tamanho do antigo.
const MODEL_MARK: &str = "conferido.txt";

fn model_mark(files: &[ModelFile]) -> String {
    files.iter().map(|(name, _, hash)| format!("{hash}  {name}\n")).collect()
}

/// Os arquivos estão todos lá, desta versão do modelo ou de uma anterior.
fn model_complete(dir: &Path, files: &[ModelFile]) -> bool {
    dir.join("config.json").is_file()
        && files.iter().all(|(name, size, _)| dir.join(name).metadata().is_ok_and(|meta| meta.len() == *size))
}

/// Completo e já conferido como sendo o modelo desta versão do app.
fn model_ready(dir: &Path, files: &[ModelFile]) -> bool {
    model_complete(dir, files) && std::fs::read_to_string(dir.join(MODEL_MARK)).is_ok_and(|mark| mark == model_mark(files))
}

/// O que falta, está cortado ou é de outro modelo. Lê os arquivos inteiros.
fn model_outdated(dir: &Path, files: &[ModelFile]) -> Vec<ModelFile> {
    files.iter().copied().filter(|(name, size, hash)| {
        let path = dir.join(name);
        !path.metadata().is_ok_and(|meta| meta.len() == *size) || !sha256(&path).is_ok_and(|digest| digest == *hash)
    }).collect()
}

fn sha256(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let read = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            return Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect());
        }
        hasher.update(&buffer[..read]);
    }
}

/// O Hugging Face entrega os arquivos grandes por outros endereços dele.
fn allowed_host(host: &str) -> bool {
    host == "huggingface.co" || host.ends_with(".huggingface.co") || host == "hf.co" || host.ends_with(".hf.co") || crate::updater::github_host(host)
}

pub(crate) fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("telinha-do-botecao")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let ok = attempt.previous().len() < 8 && attempt.url().scheme() == "https" && attempt.url().host_str().is_some_and(allowed_host);
            if ok { attempt.follow() } else { attempt.stop() }
        }))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

/// Baixa para `part`, continuando de onde parou. `note` recebe quanto do arquivo já chegou.
pub(crate) async fn fetch(client: &reqwest::Client, url: &str, part: &Path, limit: u64, mut note: impl FnMut(u64)) -> Result<(), String> {
    use futures_util::StreamExt;
    use tokio::io::AsyncWriteExt;
    let mut have = part.metadata().map_or(0, |meta| meta.len());
    if have > limit {
        have = 0;
    }
    let mut request = client.get(url);
    if have > 0 {
        request = request.header("Range", format!("bytes={have}-"));
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        return Ok(());
    }
    if !status.is_success() {
        return Err(format!("o download respondeu {status}"));
    }
    let resumed = status == reqwest::StatusCode::PARTIAL_CONTENT;
    let mut file = tokio::fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(part).await.map_err(|e| e.to_string())?;
    let mut received = if resumed { have } else { 0 };
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        if received > limit {
            return Err("o arquivo baixado é maior que o esperado".into());
        }
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        note(received);
    }
    file.flush().await.map_err(|e| e.to_string())
}

pub(crate) async fn verified(path: PathBuf, expected: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || sha256(&path).map(|digest| digest == expected)).await.map_err(|e| e.to_string())?
}

/// Garante o motor e o modelo. Devolve `true` quando precisou baixar.
#[tauri::command]
pub async fn subtitle_translator_ensure(app: tauri::AppHandle) -> Result<bool, String> {
    static DOWNLOAD: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    let _busy = DOWNLOAD.get_or_init(|| tokio::sync::Mutex::new(())).lock().await;
    if !cfg!(any(windows, target_os = "linux")) {
        return Err("a tradução de legendas ainda não existe neste sistema".into());
    }
    let dir = model_dir(&app)?;
    let engine_missing = engine_path(&app).is_none();
    if !engine_missing && model_ready(&dir, &MODEL_FILES) {
        return Ok(false);
    }
    tokio::fs::create_dir_all(&dir).await.map_err(|e| format!("pasta do tradutor: {e}"))?;
    let client = client()?;
    if engine_missing {
        download_engine(&app, &client).await?;
    }
    match update_model(&app, &client, &dir).await {
        Ok(downloaded) => Ok(downloaded || engine_missing),
        // Sem internet para o modelo novo, o antigo ainda traduz; tenta de novo na próxima vez.
        Err(error) if model_complete(&dir, &MODEL_FILES) => {
            eprintln!("[legenda] segue com o modelo anterior: {error}");
            Ok(engine_missing)
        }
        Err(error) => Err(error),
    }
}

/// Baixa só o que mudou e troca tudo no fim: um download cortado não estraga o modelo em uso.
async fn update_model(app: &tauri::AppHandle, client: &reqwest::Client, dir: &Path) -> Result<bool, String> {
    let checked = dir.to_path_buf();
    let outdated = tauri::async_runtime::spawn_blocking(move || model_outdated(&checked, &MODEL_FILES)).await.map_err(|e| e.to_string())?;
    let total: u64 = outdated.iter().map(|(_, size, _)| size).sum();
    let mut done = 0;
    for &(name, size, hash) in &outdated {
        let part = dir.join(format!("{name}.part"));
        let mut last_error = String::new();
        let mut ok = false;
        for base in [MODEL_URL, MODEL_MIRROR] {
            let mut mark = 0;
            let result = fetch(client, &format!("{base}/{name}"), &part, size, |received| {
                if received - mark.min(received) >= 1 << 20 || received == size {
                    mark = received;
                    let _ = app.emit(PROGRESS_EVENT, Progress { received: done + received, total });
                }
            }).await;
            match result {
                Ok(()) if verified(part.clone(), hash.to_string()).await? => { ok = true; break; }
                // Conteúdo errado não serve de começo para a próxima tentativa.
                Ok(()) => { let _ = std::fs::remove_file(&part); last_error = "o arquivo não confere com o esperado".into(); }
                Err(error) => last_error = error,
            }
        }
        if !ok {
            return Err(format!("Não foi possível baixar o tradutor de legendas: {last_error}"));
        }
        done += size;
    }
    let install = |error: std::io::Error| format!("instalar o tradutor: {error}");
    for (name, _, _) in &outdated {
        std::fs::rename(dir.join(format!("{name}.part")), dir.join(name)).map_err(install)?;
    }
    std::fs::write(dir.join("config.json"), MODEL_CONFIG).map_err(install)?;
    std::fs::write(dir.join(MODEL_MARK), model_mark(&MODEL_FILES)).map_err(install)?;
    Ok(!outdated.is_empty())
}

async fn download_engine(app: &tauri::AppHandle, client: &reqwest::Client) -> Result<(), String> {
    if cfg!(target_os = "linux") {
        return Err("o tradutor de legendas não veio na pasta do app".into());
    }
    let (Some(target), Some(hash)) = (downloaded_engine(app), ENGINE_SHA256) else {
        return Err("tradutor não compilado: rode `cargo build --release` em translator/".into());
    };
    let packed = target.with_extension("gz.part");
    let _ = std::fs::remove_file(&packed);
    let url = format!("{RELEASES}/download/v{}/{ENGINE_ASSET}", env!("CARGO_PKG_VERSION"));
    fetch(client, &url, &packed, 100 * 1024 * 1024, |_| {}).await.map_err(|e| format!("Não foi possível baixar o tradutor de legendas: {e}"))?;
    let hash = hash.trim().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let unpacked = target.with_extension("part");
        let result = (|| {
            let mut input = flate2::read::GzDecoder::new(BufReader::new(std::fs::File::open(&packed).map_err(|e| e.to_string())?));
            let mut output = std::fs::File::create(&unpacked).map_err(|e| e.to_string())?;
            std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
            drop(output);
            if sha256(&unpacked)? != hash {
                return Err("O tradutor baixado não confere com a versão esperada".to_string());
            }
            std::fs::rename(&unpacked, &target).map_err(|e| e.to_string())
        })();
        let _ = std::fs::remove_file(&packed);
        let _ = std::fs::remove_file(&unpacked);
        result
    }).await.map_err(|e| e.to_string())?
}

struct Engine {
    child: Child,
    /// Escrita e leitura em threads próprias: um processo travado não prende quem pediu.
    input: mpsc::Sender<String>,
    output: mpsc::Receiver<String>,
    next: u64,
    limit: Duration,
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(serde::Deserialize)]
struct Reply {
    id: Option<u64>,
    ready: Option<bool>,
    lines: Option<Vec<String>>,
    error: Option<String>,
}

impl Engine {
    fn start(exe: &Path, model: &Path) -> Result<Self, String> {
        // Dois bastam (~60 ms por fala) e cada um a mais custa uns 240 MB de memória.
        let threads = std::thread::available_parallelism().map_or(1, |count| (count.get() / 2).clamp(1, 2));
        let mut command = Command::new(exe);
        command.arg(model).arg(threads.to_string()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // Sem janela e abaixo da prioridade normal: o filme e o jogo passam na frente.
            command.creation_flags(0x0800_0000 | 0x0000_4000);
        }
        let mut child = command.spawn().map_err(|e| format!("abrir o tradutor: {e}"))?;
        // Como no Windows, o filme e o jogo passam na frente. Recusa só deixa a prioridade normal.
        #[cfg(target_os = "linux")]
        unsafe { libc::setpriority(libc::PRIO_PROCESS, child.id(), 5) };
        let mut stdin = child.stdin.take().ok_or("tradutor sem entrada")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("tradutor sem saída")?);
        let (input, requests) = mpsc::channel::<String>();
        let (replies, output) = mpsc::channel();
        // As duas acabam sozinhas quando o processo fecha ou o `Engine` some.
        std::thread::spawn(move || {
            for request in requests {
                if stdin.write_all(request.as_bytes()).and_then(|()| stdin.flush()).is_err() {
                    break;
                }
            }
        });
        std::thread::spawn(move || {
            for line in stdout.lines().map_while(Result::ok) {
                if replies.send(line).is_err() {
                    break;
                }
            }
        });
        let mut engine = Self { child, input, output, next: 1, limit: REPLY_LIMIT };
        if engine.reply()?.ready != Some(true) {
            return Err("o tradutor não iniciou".into());
        }
        Ok(engine)
    }

    fn reply(&mut self) -> Result<Reply, String> {
        let line = self.output.recv_timeout(self.limit).map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => "o tradutor parou de responder",
            mpsc::RecvTimeoutError::Disconnected => "o tradutor fechou",
        })?;
        serde_json::from_str(&line).map_err(|e| format!("resposta do tradutor inválida: {e}"))
    }

    fn translate(&mut self, lines: &[String]) -> Result<Vec<String>, String> {
        let id = self.next;
        self.next += 1;
        let request = serde_json::json!({ "id": id, "lines": lines }).to_string() + "\n";
        self.input.send(request).map_err(|_| "o tradutor fechou")?;
        let reply = self.reply()?;
        if let Some(error) = reply.error {
            return Err(error);
        }
        match reply.lines {
            Some(out) if reply.id == Some(id) && out.len() == lines.len() => Ok(out),
            _ => Err("resposta do tradutor fora de ordem".into()),
        }
    }
}

static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);

/// Traduz frases do inglês para o português do Brasil, na mesma ordem.
#[tauri::command]
pub async fn subtitle_translate(app: tauri::AppHandle, lines: Vec<String>) -> Result<Vec<String>, String> {
    if lines.len() > MAX_LINES || lines.iter().any(|line| line.chars().count() > MAX_LINE_CHARS) {
        return Err("texto demais num pedido de tradução".into());
    }
    let exe = engine_path(&app).ok_or("tradutor não instalado")?;
    let model = model_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = ENGINE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if slot.is_none() {
            *slot = Some(Engine::start(&exe, &model)?);
        }
        let result = slot.as_mut().ok_or("tradutor fechado")?.translate(&lines);
        // Um processo que falhou não é reaproveitado: o próximo pedido abre outro.
        if result.is_err() {
            *slot = None;
        }
        result
    }).await.map_err(|e| e.to_string())?
}

/// Fecha o tradutor e o MKV de `source`: devolve a memória quando o filme acaba.
#[tauri::command]
pub async fn subtitle_translator_stop(source: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        *ENGINE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        // O próximo filme pode já ter aberto o dele.
        let mut open = OPEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if open.as_ref().is_some_and(|(url, _)| *url == source) {
            *open = None;
        }
    }).await.map_err(|e| e.to_string())
}

/// O vídeo que está tocando, pelo gateway local.
struct Gateway {
    client: reqwest::blocking::Client,
    url: String,
    only_ready: bool,
}

impl Bytes for Gateway {
    fn only_ready(&mut self, on: bool) {
        self.only_ready = on;
    }

    fn read_at(&mut self, start: u64, len: usize) -> Result<Vec<u8>, String> {
        let mut data = Vec::with_capacity(len);
        // O gateway devolve no máximo 1 MB por pedido.
        while data.len() < len {
            let from = start + data.len() as u64;
            let mut request = self.client.get(&self.url).header("Range", format!("bytes={from}-{}", start + len as u64 - 1));
            if self.only_ready {
                request = request.header(crate::party_local::ONLY_READY_HEADER, "1");
            }
            let response = request.send().map_err(|e| e.to_string())?;
            if response.status() == reqwest::StatusCode::TOO_EARLY {
                return Err(crate::mkv_subs::NOT_READY.into());
            }
            if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
                break;
            }
            if response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
                return Err(format!("o vídeo respondeu {}", response.status()));
            }
            let end = response.headers().get("content-range").and_then(|value| value.to_str().ok()).and_then(|value| value.rsplit('/').next()?.parse::<u64>().ok());
            let body = response.bytes().map_err(|e| e.to_string())?;
            if body.is_empty() {
                break;
            }
            data.extend_from_slice(&body);
            if end.is_some_and(|total| start + data.len() as u64 >= total) {
                break;
            }
        }
        data.truncate(len);
        Ok(data)
    }
}

type OpenFile = (String, Arc<Mutex<MkvSubs>>);
static OPEN: Mutex<Option<OpenFile>> = Mutex::new(None);

fn opened(source: &str) -> Result<Arc<Mutex<MkvSubs>>, String> {
    let slot = OPEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    slot.as_ref().filter(|(url, _)| url == source).map(|(_, file)| Arc::clone(file)).ok_or_else(|| "vídeo não aberto para ler legendas".into())
}

/// Roda numa thread comum: o cliente HTTP bloqueante não pode viver dentro do runtime.
async fn on_plain_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || { let _ = sender.send(work()); });
    receiver.await.map_err(|_| "leitura interrompida".to_string())?
}

/// Abre o MKV que está tocando e lista as legendas dele.
#[tauri::command]
pub async fn embedded_subtitles_open(source: String) -> Result<Vec<SubTrack>, String> {
    if !crate::native_mpv::is_gateway_media(&source) {
        return Err("a fonte não é o gateway local".into());
    }
    on_plain_thread(move || {
        let client = reqwest::blocking::Client::builder().no_proxy().timeout(Duration::from_secs(90)).build().map_err(|e| e.to_string())?;
        let file = MkvSubs::open(Box::new(Gateway { client, url: source.clone(), only_ready: false }))?;
        let tracks = file.tracks().to_vec();
        let old = OPEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).replace((source, Arc::new(Mutex::new(file))));
        drop(old);
        Ok(tracks)
    }).await
}

/// Horários das falas da faixa no filme inteiro (só o índice, sem texto).
#[tauri::command]
pub async fn embedded_subtitles_timeline(source: String, track: u64) -> Result<Vec<(f64, f64)>, String> {
    on_plain_thread(move || Ok(opened(&source)?.lock().map_err(|e| e.to_string())?.timeline(track))).await
}

/// Falas da faixa que começam em `[from, to)`, só do que já foi baixado (`MkvSubs::read`).
#[tauri::command]
pub async fn embedded_subtitles_read(source: String, track: u64, from: f64, to: f64, position: f64) -> Result<ReadyCues, String> {
    on_plain_thread(move || opened(&source)?.lock().map_err(|e| e.to_string())?.read(track, from, to, position)).await
}

/// Grava a legenda e devolve o caminho, para o mpv abrir como arquivo. `from_site`: a do próprio
/// YouTube, num arquivo só dela, para a tradução nunca gravar por cima.
pub fn write_generated(app: &tauri::AppHandle, text: &str, from_site: bool) -> Result<PathBuf, String> {
    if text.len() > MAX_SRT {
        return Err("legenda grande demais".into());
    }
    let dir = data_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Um arquivo por processo: dois Telinhas abertos (perfil de QA) não se atropelam.
    let path = generated_path(&dir, from_site);
    let part = path.with_extension("srt.part");
    std::fs::write(&part, text).map_err(|e| e.to_string())?;
    std::fs::rename(&part, &path).map_err(|e| e.to_string())?;
    Ok(path)
}

fn generated_path(dir: &Path, from_site: bool) -> PathBuf {
    dir.join(format!("legenda-{}{}.srt", std::process::id(), if from_site { ".site" } else { "" }))
}

/// Apaga a legenda traduzida deste app, que está fechando. Sair da sessão não apaga.
pub fn remove_generated(app: &tauri::AppHandle) {
    if let Ok(dir) = data_dir(app) {
        remove_own(&dir);
    }
}

fn remove_own(dir: &Path) {
    for path in [generated_path(dir, false), generated_path(dir, true)] {
        let _ = std::fs::remove_file(path.with_extension("srt.part"));
        let _ = std::fs::remove_file(path);
    }
}

/// Apaga o que ficou de outras vezes: legendas de Telinhas já fechados e tradutores de outras versões.
pub fn sweep_generated(app: &tauri::AppHandle) {
    use sysinfo::{Pid, ProcessesToUpdate, System};
    let Ok(dir) = data_dir(app) else { return };
    let engine = downloaded_engine(app).and_then(|path| Some(path.file_stem()?.to_string_lossy().into_owned()));
    sweep_dir(&dir, engine.as_deref(), |pid| {
        let pid = Pid::from_u32(pid);
        let mut system = System::new();
        system.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
        system.process(pid).is_some()
    });
}

/// `engine`: nome, sem extensão, do tradutor desta versão. Sem ele (dev), nenhum tradutor é apagado.
fn sweep_dir(dir: &Path, engine: Option<&str>, alive: impl Fn(u32) -> bool) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let stale = if let Some(rest) = name.strip_prefix("legenda-") {
            // `legenda-<processo>.srt`: outro Telinha aberto ainda usa a dele.
            let old = entry.metadata().and_then(|meta| meta.modified()).ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age > Duration::from_secs(86_400));
            old || rest.split('.').next().and_then(|pid| pid.parse().ok()).is_some_and(|pid| !alive(pid))
        } else {
            name.starts_with("telinha-tradutor-") && engine.is_some_and(|engine| !name.starts_with(engine))
        };
        // Um tradutor em uso não sai agora: o Windows recusa, e fica para a próxima abertura.
        if stale {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downloads_so_dos_enderecos_esperados() {
        for ok in ["huggingface.co", "cdn-lfs-us-1.hf.co", "us.aws.cdn.hf.co", "github.com"] {
            assert!(allowed_host(ok), "{ok}");
        }
        for bad in ["huggingface.co.evil.com", "evilhuggingface.co", "evilhf.co", "example.com"] {
            assert!(!allowed_host(bad), "{bad}");
        }
    }

    #[test]
    fn modelo_incompleto_nao_conta_como_pronto() {
        let dir = std::env::temp_dir().join(format!("telinha-modelo-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), MODEL_CONFIG).unwrap();
        std::fs::write(dir.join("model.bin"), b"cortado").unwrap();
        assert!(!model_complete(&dir, &MODEL_FILES));
        assert!(!model_ready(&dir, &MODEL_FILES));
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(serde_json::from_str::<serde_json::Value>(MODEL_CONFIG).is_ok());
    }

    #[test]
    fn modelo_antigo_do_mesmo_tamanho_e_trocado() {
        // SHA-256 de "novo" e de "igual".
        let files: [ModelFile; 2] = [
            ("model.bin", 4, "332a35baaefc44113f815a691b78b5a28d94bb4074ff817e330138c3bd4cf5e2"),
            ("source.spm", 5, "af5d4bb6359bb613b071279257b53113a6f78e18aa550db382ab30aaa345ce4a"),
        ];
        let dir = std::env::temp_dir().join(format!("telinha-modelo-antigo-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), MODEL_CONFIG).unwrap();
        std::fs::write(dir.join("model.bin"), b"velh").unwrap();
        std::fs::write(dir.join("source.spm"), b"igual").unwrap();
        // Serve de reserva, mas não conta como pronto, e só o que mudou é baixado.
        assert!(model_complete(&dir, &files));
        assert!(!model_ready(&dir, &files));
        assert_eq!(model_outdated(&dir, &files), [files[0]]);

        std::fs::write(dir.join("model.bin"), b"novo").unwrap();
        assert!(model_outdated(&dir, &files).is_empty());
        std::fs::write(dir.join(MODEL_MARK), model_mark(&files)).unwrap();
        assert!(model_ready(&dir, &files));
        // A próxima troca de modelo muda a marca e volta a conferir.
        assert!(!model_ready(&dir, &[files[0]]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn fechar_o_app_apaga_so_a_legenda_deste_app() {
        let dir = std::env::temp_dir().join(format!("telinha-saida-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let other = dir.join("legenda-1.srt");
        std::fs::write(&other, b"x").unwrap();
        let own = [generated_path(&dir, false), generated_path(&dir, true)];
        assert_ne!(own[0], own[1]);
        own.iter().for_each(|path| std::fs::write(path, b"x").unwrap());
        remove_own(&dir);
        assert!(own.iter().all(|path| !path.exists()));
        assert!(other.exists());
        // Nada para apagar: não falha.
        remove_own(&dir);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn limpeza_apaga_legendas_de_apps_fechados_e_tradutores_antigos() {
        let dir = std::env::temp_dir().join(format!("telinha-limpeza-{}", std::process::id()));
        let left = || {
            let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        };
        std::fs::create_dir_all(dir.join("opus-mt-tc-big-en-pt")).unwrap();
        for name in ["legenda-10.srt", "legenda-20.srt", "legenda-20.srt.part", "legenda-20.site.srt", "telinha-tradutor-aaa.exe", "telinha-tradutor-bbb.exe", "telinha-tradutor-aaa.gz.part"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        sweep_dir(&dir, None, |pid| pid == 10);
        assert_eq!(left(), ["legenda-10.srt", "opus-mt-tc-big-en-pt", "telinha-tradutor-aaa.exe", "telinha-tradutor-aaa.gz.part", "telinha-tradutor-bbb.exe"]);
        sweep_dir(&dir, Some("telinha-tradutor-bbb"), |pid| pid == 10);
        assert_eq!(left(), ["legenda-10.srt", "opus-mt-tc-big-en-pt", "telinha-tradutor-bbb.exe"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn so_le_legenda_do_video_do_gateway() {
        let aceita = crate::native_mpv::is_gateway_media;
        assert!(aceita("http://127.0.0.1:44987/m/0123456789abcdef0123456789abcdef"));
        assert!(!aceita("http://127.0.0.1:44987/t/0123456789abcdef/0.vtt"));
        assert!(!aceita("http://192.168.0.2:44987/m/0123456789abcdef"));
        assert!(!aceita("/etc/hostname"));
    }

    #[test]
    #[cfg(windows)]
    fn tradutor_travado_nao_prende_o_app() {
        let exe = std::env::temp_dir().join(format!("telinha-travado-{}.cmd", std::process::id()));
        std::fs::write(&exe, "@echo {\"ready\":true}\r\n@ping -n 5 127.0.0.1 >nul\r\n").unwrap();
        let mut engine = Engine::start(&exe, Path::new("modelo")).unwrap();
        engine.limit = Duration::from_millis(300);
        let began = std::time::Instant::now();
        // Maior que o buffer do pipe: a escrita também travaria.
        let error = engine.translate(&vec!["x".repeat(2_000); 200]).unwrap_err();
        drop(engine);
        assert_eq!(error, "o tradutor parou de responder");
        assert!(began.elapsed() < Duration::from_secs(3));
        let _ = std::fs::remove_file(&exe);
    }

    /// `TELINHA_TRADUTOR_PATH=exe TELINHA_TEST_MODEL=pasta cargo test tradutor_real -- --ignored --nocapture`.
    #[test]
    #[ignore = "precisa do tradutor compilado e do modelo"]
    fn tradutor_real_traduz_na_ordem() {
        let exe = PathBuf::from(std::env::var("TELINHA_TRADUTOR_PATH").unwrap());
        let model = PathBuf::from(std::env::var("TELINHA_TEST_MODEL").unwrap());
        let mut engine = Engine::start(&exe, &model).unwrap();
        let out = engine.translate(&["You can't do that.".into(), "A machine?".into()]).unwrap();
        assert_eq!(out, ["Não pode fazer isso.", "Uma máquina?"]);
    }
}
