//! Rota `GET /a/<token>?track=N&start=S` do gateway da watch party: entrega SÓ o áudio de uma
//! faixa, em Opus dentro de WebM, convertido por um FFmpeg à parte (`telinha-ffmpeg`).
//! Existe porque o Chromium do Linux não decodifica AC3, E-AC3, DTS e TrueHD.
//! Cada pedido vira um processo. Ele morre quando o cliente some, quando a sessão acaba,
//! quando o app morre (PR_SET_PDEATHSIG) ou quando passa de dois por sessão.

use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

/// Diz se o token ainda é de uma sessão aberta (o gateway consulta a própria lista).
pub type Exists = Arc<dyn Fn(&str) -> bool + Send + Sync>;

const PREFIX: &str = "/a/";
const MAX_TRACK: u8 = 63;
const MAX_START: f64 = 86_400.0;
const MAX_STREAMS_PER_SESSION: usize = 2;
const CHUNK: usize = 64 * 1024;
const WATCH_TICK: Duration = Duration::from_secs(1);
const CONTENT_TYPE: &str = "audio/webm; codecs=opus";

/// Processos de áudio em andamento. Um `Arc` por processo, compartilhado com a thread de conexão,
/// com a vigia e com quem encerra a sessão.
static ACTIVE: Mutex<Vec<Arc<Active>>> = Mutex::new(Vec::new());
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

struct Active {
    id: u64,
    token: String,
    child: Mutex<Child>,
    /// Cópia da conexão do cliente, só para derrubá-la (acorda uma escrita travada na pausa).
    conn: TcpStream,
}

impl Active {
    /// Derruba o processo e a conexão. Pode ser chamado mais de uma vez.
    fn stop(&self) {
        let _ = self.conn.shutdown(Shutdown::Both);
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
        }
    }
}

/// Endereço do FFmpeg de áudio: `TELINHA_FFMPEG` (dev) ou `telinha-ffmpeg` ao lado do backend.
/// Só existe no Linux; no Windows devolve `None` e nada muda.
pub fn ffmpeg_path() -> Option<PathBuf> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    if let Some(value) = std::env::var_os("TELINHA_FFMPEG").filter(|value| !value.is_empty()) {
        let path = PathBuf::from(value);
        return path.is_file().then_some(path);
    }
    let path = std::env::current_exe().ok()?.with_file_name("telinha-ffmpeg");
    path.is_file().then_some(path)
}

#[tauri::command]
pub fn party_audio_convert_available() -> bool {
    ffmpeg_path().is_some()
}

/// Token com a forma que o gateway gera (hexadecimal). Token fora disso nunca existe.
fn target(path: &str) -> Option<(&str, &str)> {
    let rest = path.strip_prefix(PREFIX)?;
    let (token, query) = rest.split_once('?').unwrap_or((rest, ""));
    let valid = !token.is_empty() && token.len() <= 64 && token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    valid.then_some((token, query))
}

/// Lê `track` e `start` da query. Faltando, repetido ou fora da faixa: `Err`.
pub fn parse_query(query: &str) -> Result<(u8, f64), ()> {
    let mut track = None;
    let mut start = None;
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        match key {
            "track" if track.replace(value).is_some() => return Err(()),
            "start" if start.replace(value).is_some() => return Err(()),
            _ => {}
        }
    }
    Ok((parse_track(track.ok_or(())?)?, parse_start(start.ok_or(())?)?))
}

fn parse_track(value: &str) -> Result<u8, ()> {
    if value.is_empty() || value.len() > 2 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(());
    }
    let track: u8 = value.parse().map_err(|_| ())?;
    if track > MAX_TRACK {
        return Err(());
    }
    Ok(track)
}

/// Decimal simples: `30`, `30.5`, `.5`. Sem sinal, sem expoente, sem `nan`/`inf`.
fn parse_start(value: &str) -> Result<f64, ()> {
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    let shape = match value.split_once('.') {
        Some((whole, fraction)) => (whole.is_empty() || digits(whole)) && digits(fraction),
        None => digits(value),
    };
    if !shape || value.len() > 16 {
        return Err(());
    }
    let start: f64 = value.parse().map_err(|_| ())?;
    if !start.is_finite() || !(0.0..=MAX_START).contains(&start) {
        return Err(());
    }
    Ok(start)
}

/// Argumentos do FFmpeg. Sempre em lista, nunca por shell. A URL vem do servidor, não do pedido.
pub fn ffmpeg_args(upstream: &str, track: u8, start: f64) -> Vec<String> {
    [
        "-nostdin",
        "-v",
        "error",
        "-ss",
        &start.to_string(),
        "-i",
        upstream,
        "-map",
        &format!("0:a:{track}"),
        "-vn",
        "-sn",
        "-dn",
        "-ac",
        "2",
        "-c:a",
        "libopus",
        "-b:a",
        "192k",
        "-f",
        "webm",
        "pipe:1",
    ]
    .iter()
    .map(|arg| arg.to_string())
    .collect()
}

fn cors(status: &str, content_type: Option<&str>) -> String {
    let mut out = format!(
        "HTTP/1.1 {status}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\n"
    );
    if let Some(content_type) = content_type {
        out.push_str(&format!("Content-Type: {content_type}\r\n"));
    }
    out.push_str("Connection: close\r\n\r\n");
    out
}

fn respond(socket: &mut TcpStream, status: &str) -> io::Result<()> {
    socket.write_all(cors(status, None).as_bytes())
}

/// Atende `/a/...`. `port` é o do próprio gateway: o FFmpeg lê o vídeo por `/m/<token>` dele.
pub fn serve(socket: TcpStream, port: u16, path: &str, head: bool, exists: Exists) -> io::Result<()> {
    serve_with(socket, port, path, head, exists, ffmpeg_path())
}

fn serve_with(mut socket: TcpStream, port: u16, path: &str, head: bool, exists: Exists, program: Option<PathBuf>) -> io::Result<()> {
    let Some((token, query)) = target(path).filter(|(token, _)| exists(token)) else {
        return respond(&mut socket, "404 Not Found");
    };
    let Ok((track, start)) = parse_query(query) else {
        return respond(&mut socket, "400 Bad Request");
    };
    let Some(program) = program else {
        return respond(&mut socket, "501 Not Implemented");
    };
    if head {
        return socket.write_all(cors("200 OK", Some(CONTENT_TYPE)).as_bytes());
    }
    let upstream = format!("http://127.0.0.1:{port}/m/{token}");
    let args = ffmpeg_args(&upstream, track, start);
    start_stream(socket, &program, &args, token, exists)
}

fn lock_registry() -> MutexGuard<'static, Vec<Arc<Active>>> {
    ACTIVE.lock().unwrap_or_else(PoisonError::into_inner)
}

fn spawn(program: &Path, args: &[String]) -> io::Result<(Child, ChildStdout)> {
    let mut command = Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // Morre com a thread que o criou. Essa thread é a da conexão, que só termina depois de
        // recolher o processo (`finish`), então o sinal só chega quando o app morre.
        unsafe {
            command.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    let mut child = command.spawn()?;
    match child.stdout.take() {
        Some(stdout) => Ok((child, stdout)),
        None => {
            let _ = child.kill();
            let _ = child.wait();
            Err(io::Error::other("FFmpeg sem saída"))
        }
    }
}

fn start_stream(mut socket: TcpStream, program: &Path, args: &[String], token: &str, exists: Exists) -> io::Result<()> {
    let conn = socket.try_clone()?;
    // A pausa do cliente não é erro: sem limite de escrita. Cliente sumido é visto pela vigia.
    socket.set_write_timeout(None)?;
    let (active, mut stdout) = {
        let mut registry = lock_registry();
        // No máximo dois por sessão: o mais antigo sai antes do novo entrar.
        while registry.iter().filter(|active| active.token == token).count() >= MAX_STREAMS_PER_SESSION {
            let Some(index) = registry.iter().position(|active| active.token == token) else { break };
            registry.remove(index).stop();
        }
        let spawned = spawn(program, args);
        let (child, stdout) = match spawned {
            Ok(pair) => pair,
            Err(_) => {
                drop(registry);
                return respond(&mut socket, "501 Not Implemented");
            }
        };
        let active = Arc::new(Active { id: NEXT_ID.fetch_add(1, Ordering::Relaxed), token: token.to_string(), child: Mutex::new(child), conn });
        registry.push(Arc::clone(&active));
        (active, stdout)
    };
    let reader = match socket.try_clone() {
        Ok(reader) => reader,
        Err(err) => {
            finish(&active);
            return Err(err);
        }
    };
    if let Err(err) = socket.write_all(cors("200 OK", Some(CONTENT_TYPE)).as_bytes()) {
        finish(&active);
        return Err(err);
    }
    let watch_active = Arc::clone(&active);
    let watch_exists = Arc::clone(&exists);
    let watched = thread::Builder::new().name("party-audio-watch".into()).spawn(move || watch(watch_active, reader, watch_exists));
    if let Err(err) = watched {
        finish(&active);
        return Err(err);
    }
    let mut buf = vec![0u8; CHUNK];
    loop {
        let read = match stdout.read(&mut buf) {
            Ok(0) => break,
            Ok(read) => read,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        if socket.write_all(&buf[..read]).is_err() {
            break;
        }
    }
    finish(&active);
    Ok(())
}

/// Vigia da conexão: fica num `read` com prazo de um segundo. Cliente que fecha (EOF) ou sessão
/// que acaba derruba o processo. Durante a pausa não há leitura do cliente: só o prazo, sem custo.
fn watch(active: Arc<Active>, mut reader: TcpStream, exists: Exists) {
    let _ = reader.set_read_timeout(Some(WATCH_TICK));
    let mut probe = [0u8; 64];
    loop {
        match reader.read(&mut probe) {
            Ok(0) => break,
            Ok(_) => {}
            Err(err) if matches!(err.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted) => {}
            Err(_) => break,
        }
        if !exists(&active.token) {
            break;
        }
    }
    active.stop();
}

/// Encerra, tira do registro e recolhe o processo. Sempre chamada ao fim, com ou sem erro.
fn finish(active: &Arc<Active>) {
    active.stop();
    lock_registry().retain(|other| other.id != active.id);
    if let Ok(mut child) = active.child.lock() {
        let _ = child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::net::TcpListener;
    use std::time::Instant;

    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        (server, client)
    }

    fn always() -> Exists {
        Arc::new(|_: &str| true)
    }

    fn only(token: &'static str) -> Exists {
        Arc::new(move |wanted: &str| wanted == token)
    }

    fn read_all(client: &mut TcpStream) -> String {
        let mut out = Vec::new();
        client.read_to_end(&mut out).unwrap();
        String::from_utf8_lossy(&out).into_owned()
    }

    /// Script de mentira: anota o próprio PID em `pids` e escreve sem parar (como um FFmpeg).
    #[cfg(target_os = "linux")]
    fn fake_ffmpeg(dir: &Path) -> PathBuf {
        let script = dir.join("telinha-ffmpeg-falso");
        let body = format!(
            "#!/bin/sh\necho $$ >> '{}'\nwhile :; do printf 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\\n'; done\n",
            dir.join("pids").display()
        );
        fs::write(&script, body).unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("telinha-audio-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn aceita_os_limites_do_contrato() {
        assert_eq!(parse_query("track=0&start=0"), Ok((0, 0.0)));
        assert_eq!(parse_query("track=63&start=86400"), Ok((63, 86400.0)));
        assert_eq!(parse_query("start=30.25&track=2"), Ok((2, 30.25)));
        assert_eq!(parse_query("track=1&start=.5"), Ok((1, 0.5)));
    }

    #[test]
    fn recusa_track_e_start_invalidos() {
        for query in [
            "track=64&start=0",
            "track=100&start=0",
            "track=-1&start=0",
            "track=+1&start=0",
            "track=&start=0",
            "track=1x&start=0",
            "track=0",
            "start=0",
            "track=0&start=",
            "track=0&start=-1",
            "track=0&start=86400.5",
            "track=0&start=nan",
            "track=0&start=inf",
            "track=0&start=1e3",
            "track=0&start=5.",
            "track=0&start=1&start=2",
            "track=0&track=1&start=0",
        ] {
            assert!(parse_query(query).is_err(), "deveria recusar: {query}");
        }
    }

    #[test]
    fn token_fora_do_formato_nunca_existe() {
        assert!(target("/a/../etc?track=0&start=0").is_none());
        assert!(target("/a/ab/cd?track=0&start=0").is_none());
        assert!(target("/a/?track=0&start=0").is_none());
        assert!(target("/m/abc?track=0&start=0").is_none());
        assert_eq!(target("/a/abc123?track=0&start=0"), Some(("abc123", "track=0&start=0")));
    }

    #[test]
    fn argumentos_sao_lista_fixa_com_a_url_do_servidor() {
        let args = ffmpeg_args("http://127.0.0.1:4321/m/tok", 2, 30.5);
        let pair = |flag: &str| args.iter().position(|arg| arg == flag).map(|index| args[index + 1].clone());
        assert_eq!(pair("-ss").as_deref(), Some("30.5"));
        assert_eq!(pair("-i").as_deref(), Some("http://127.0.0.1:4321/m/tok"));
        assert_eq!(pair("-map").as_deref(), Some("0:a:2"));
        assert_eq!(args.last().map(String::as_str), Some("pipe:1"));
        assert!(args.iter().any(|arg| arg == "-vn") && args.iter().any(|arg| arg == "libopus"));
    }

    #[test]
    fn sessao_inexistente_responde_404() {
        let (server, mut client) = pair();
        serve_with(server, 1, "/a/nao-existe?track=0&start=0", false, only("outra"), Some(PathBuf::from("/bin/false"))).unwrap();
        assert!(read_all(&mut client).starts_with("HTTP/1.1 404"));
    }

    #[test]
    fn parametro_ruim_responde_400_e_sem_ffmpeg_responde_501() {
        let (server, mut client) = pair();
        serve_with(server, 1, "/a/abc?track=64&start=0", false, always(), Some(PathBuf::from("/bin/false"))).unwrap();
        assert!(read_all(&mut client).starts_with("HTTP/1.1 400"));
        let (server, mut client) = pair();
        serve_with(server, 1, "/a/abc?track=0&start=0", false, always(), None).unwrap();
        assert!(read_all(&mut client).starts_with("HTTP/1.1 501"));
    }

    #[test]
    fn head_responde_so_os_cabecalhos() {
        let (server, mut client) = pair();
        serve_with(server, 1, "/a/abc?track=0&start=0", true, always(), Some(PathBuf::from("/bin/false"))).unwrap();
        let text = read_all(&mut client);
        assert!(text.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(text.contains("Content-Type: audio/webm; codecs=opus\r\n"));
        assert!(text.contains("Access-Control-Allow-Origin: *\r\n"));
        assert!(!text.contains("\r\nContent-Length:") && !text.contains("\r\nAccept-Ranges:"));
        assert!(text.ends_with("\r\n\r\n"), "HEAD não pode trazer corpo: {text:?}");
    }

    #[cfg(target_os = "linux")]
    fn read_pids(dir: &Path) -> Vec<u32> {
        fs::read_to_string(dir.join("pids")).unwrap_or_default().lines().filter_map(|line| line.trim().parse().ok()).collect()
    }

    #[cfg(target_os = "linux")]
    fn alive(pid: u32) -> bool {
        Path::new(&format!("/proc/{pid}")).exists()
    }

    #[cfg(target_os = "linux")]
    fn wait_until(mut check: impl FnMut() -> bool) -> bool {
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until {
            if check() {
                return true;
            }
            thread::sleep(Duration::from_millis(50));
        }
        check()
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn processo_morre_quando_o_cliente_some_durante_a_pausa() {
        let dir = temp_dir("sumiu");
        let program = fake_ffmpeg(&dir);
        let (server, client) = pair();
        let handle = thread::spawn(move || serve_with(server, 1, "/a/pausa01?track=0&start=0", false, always(), Some(program)));
        // Cliente não lê nada: a pausa enche o buffer e o processo fica travado na escrita.
        assert!(wait_until(|| read_pids(&dir).len() == 1), "o processo de mentira não subiu");
        let pid = read_pids(&dir)[0];
        thread::sleep(Duration::from_millis(300));
        assert!(alive(pid));
        drop(client);
        assert!(wait_until(|| !alive(pid)), "o processo sobreviveu ao cliente que sumiu");
        assert!(wait_until(|| handle.is_finished()));
        handle.join().unwrap().unwrap();
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn processo_morre_quando_a_sessao_acaba() {
        let dir = temp_dir("sessao");
        let program = fake_ffmpeg(&dir);
        let live = Arc::new(Mutex::new(true));
        let flag = Arc::clone(&live);
        let exists: Exists = Arc::new(move |_: &str| *flag.lock().unwrap());
        let (server, _client) = pair();
        let handle = thread::spawn(move || serve_with(server, 1, "/a/sessao01?track=0&start=0", false, exists, Some(program)));
        assert!(wait_until(|| read_pids(&dir).len() == 1));
        let pid = read_pids(&dir)[0];
        *live.lock().unwrap() = false;
        assert!(wait_until(|| !alive(pid)), "o processo sobreviveu ao fim da sessão");
        assert!(wait_until(|| handle.is_finished()));
        handle.join().unwrap().unwrap();
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn no_maximo_dois_processos_por_sessao_e_sai_o_mais_antigo() {
        let dir = temp_dir("limite");
        let program = fake_ffmpeg(&dir);
        let mut clients = Vec::new();
        let mut handles = Vec::new();
        for expected in 1..=3usize {
            let (server, client) = pair();
            clients.push(client);
            let program = program.clone();
            handles.push(thread::spawn(move || serve_with(server, 1, "/a/limite01?track=0&start=0", false, always(), Some(program))));
            assert!(wait_until(|| read_pids(&dir).len() == expected));
        }
        let pids = read_pids(&dir);
        assert!(wait_until(|| !alive(pids[0])), "o mais antigo deveria ter saído");
        assert!(alive(pids[1]) && alive(pids[2]));
        drop(clients);
        for pid in pids {
            assert!(wait_until(|| !alive(pid)), "sobrou processo {pid}");
        }
        for handle in handles {
            assert!(wait_until(|| handle.is_finished()));
            handle.join().unwrap().unwrap();
        }
        fs::remove_dir_all(&dir).ok();
    }

    /// Servidor mínimo de arquivo com Range, no lugar do `/m/<token>` do gateway.
    fn file_server(files: Vec<(String, PathBuf)>) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let files = files.clone();
                thread::spawn(move || answer_file(stream, &files));
            }
        });
        port
    }

    fn answer_file(mut conn: TcpStream, files: &[(String, PathBuf)]) {
        let mut request = Vec::new();
        let mut byte = [0u8; 1];
        while !request.ends_with(b"\r\n\r\n") {
            if conn.read(&mut byte).unwrap_or(0) == 0 {
                return;
            }
            request.push(byte[0]);
        }
        let text = String::from_utf8_lossy(&request).into_owned();
        let path = text.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("/").to_string();
        let token = path.strip_prefix("/m/").unwrap_or("");
        let Some((_, file)) = files.iter().find(|(name, _)| name == token) else {
            let _ = conn.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return;
        };
        let data = fs::read(file).unwrap();
        let total = data.len();
        let from = text
            .lines()
            .find_map(|line| line.to_ascii_lowercase().strip_prefix("range: bytes=").map(str::to_string))
            .and_then(|range| range.split_once('-').and_then(|(from, _)| from.trim().parse::<usize>().ok()));
        let (status, start) = match from {
            Some(start) => ("206 Partial Content", start.min(total)),
            None => ("200 OK", 0),
        };
        let mut head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n", total - start);
        if from.is_some() {
            head.push_str(&format!("Content-Range: bytes {start}-{}/{total}\r\n", total - 1));
        }
        head.push_str("\r\n");
        let _ = conn.write_all(head.as_bytes());
        let _ = conn.write_all(&data[start..]);
    }

    fn run_ffmpeg(program: &Path, args: &[&str]) -> (bool, String) {
        let out = Command::new(program).args(args).output().expect("ffmpeg de prova");
        (out.status.success(), String::from_utf8_lossy(&out.stderr).into_owned())
    }

    /// Frequência média de cada segundo, por cruzamentos de zero (PCM s16 mono 16 kHz).
    fn tone_per_second(pcm: &[u8]) -> Vec<f64> {
        let samples: Vec<i16> = pcm.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]])).collect();
        samples
            .chunks(16_000)
            .filter(|second| second.len() == 16_000)
            .map(|second| {
                let crossings = second.windows(2).filter(|pair| (pair[0] < 0) != (pair[1] < 0)).count();
                crossings as f64 / 2.0
            })
            .collect()
    }

    /// Prova real, fora do CI: `TELINHA_FFMPEG=/caminho/ffmpeg cargo test --lib party_audio -- --ignored --nocapture`.
    /// Gera AC3 5.1 e E-AC3 5.1 com tons que mudam a cada segundo (300 + 100·s Hz) e confere a rota.
    #[test]
    #[ignore]
    fn prova_real_ac3_e_eac3_saem_audiveis_e_alinhados() {
        let ffmpeg = PathBuf::from(std::env::var("TELINHA_FFMPEG").expect("defina TELINHA_FFMPEG"));
        let dir = temp_dir("prova");
        let tone = "aevalsrc=0.5*sin(2*PI*(300+100*floor(t))*t):s=48000:d=60:c=5.1";
        for (name, codec, bitrate) in [("ac3", "ac3", "448k"), ("eac3", "eac3", "384k")] {
            let out = dir.join(format!("{name}.mkv"));
            let (ok, err) = run_ffmpeg(&ffmpeg, &["-nostdin", "-v", "error", "-f", "lavfi", "-i", tone, "-c:a", codec, "-b:a", bitrate, "-f", "matroska", out.to_str().unwrap()]);
            assert!(ok, "não gerou {name}: {err}");
        }
        let port = file_server(vec![("ac3".into(), dir.join("ac3.mkv")), ("eac3".into(), dir.join("eac3.mkv"))]);
        for token in ["ac3", "eac3"] {
            for start in [0u32, 30] {
                let (server, mut client) = pair();
                let path = format!("/a/{token}?track=0&start={start}");
                let began = Instant::now();
                let route = thread::spawn(move || serve_with(server, port, &path, false, always(), Some(ffmpeg_path_for_test())));
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    client.read_exact(&mut byte).unwrap();
                    head.push(byte[0]);
                }
                assert!(String::from_utf8_lossy(&head).starts_with("HTTP/1.1 200 OK"), "status: {}", String::from_utf8_lossy(&head));
                client.read_exact(&mut byte).unwrap();
                let first_byte = began.elapsed();
                let mut bytes = vec![byte[0]];
                client.read_to_end(&mut bytes).unwrap();
                route.join().unwrap().unwrap();
                let webm = dir.join(format!("saida-{token}-{start}.webm"));
                fs::write(&webm, &bytes).unwrap();
                let (_, volume) = run_ffmpeg(&ffmpeg, &["-nostdin", "-i", webm.to_str().unwrap(), "-af", "volumedetect", "-f", "null", "-"]);
                let mean = volume.lines().find(|line| line.contains("mean_volume")).unwrap_or("mean_volume: ?").trim().to_string();
                let out = Command::new(&ffmpeg)
                    .args(["-nostdin", "-v", "error", "-i", webm.to_str().unwrap(), "-f", "s16le", "-ac", "1", "-ar", "16000", "pipe:1"])
                    .output()
                    .unwrap();
                let tones = tone_per_second(&out.stdout);
                eprintln!("[prova] {token} start={start}: primeiro byte em {:?}, {} bytes, {mean}", first_byte, bytes.len());
                eprintln!("[prova] {token} start={start}: Hz por segundo (primeiros 5): {:?}", &tones[..5.min(tones.len())]);
                let expected_first = 300.0 + 100.0 * start as f64;
                assert!(tones.len() >= 5, "áudio curto demais");
                for (index, hz) in tones[..3].iter().enumerate() {
                    let want = expected_first + 100.0 * index as f64;
                    assert!((hz - want).abs() <= want * 0.03, "{token} start={start}: segundo {index} deu {hz} Hz, esperado {want}");
                }
            }
        }
        let _ = fs::remove_dir_all(&dir);
    }

    fn ffmpeg_path_for_test() -> PathBuf {
        PathBuf::from(std::env::var("TELINHA_FFMPEG").expect("defina TELINHA_FFMPEG"))
    }
}
