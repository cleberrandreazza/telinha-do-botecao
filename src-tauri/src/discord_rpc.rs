//! Rich Presence. Sala privada não leva código, party nem botão ao Discord.
//! Se o Discord não está aberto, a falha fica neste processo.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const DEFAULT_WEB_ORIGIN: &str = "https://telinha-do-botecao.vercel.app";
/// ID público do aplicativo. O Rich Presence precisa dele mesmo sem o `.env` do servidor.
const DISCORD_APP_ID: &str = "1576204543526703144";
const JOIN_LABEL: &str = "Abrir o app";
const CODE_ALPHABET: &str = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceState {
    pub enabled: bool,
    pub in_room: bool,
    pub room_code: String,
    pub is_private: bool,
    pub is_streaming: bool,
    /// A atividade não mostra a contagem. O campo segue no estado enviado pelo app.
    #[allow(dead_code)]
    pub viewer_count: u32,
    /// A atividade não mostra o teto da sala. O campo segue no estado enviado pelo app.
    #[allow(dead_code)]
    pub max_peers: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordRpcStatus {
    pub connected: bool,
    pub admin_required: bool,
    pub is_elevated: bool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordVoiceState {
    pub guild_id: Option<String>,
    pub channel_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActivityPlan {
    Clear,
    Private,
    Public { join_url: Option<String> },
}

fn web_origin() -> String {
    let from_env = std::env::var("PUBLIC_WEB_URL").ok();
    let compiled = option_env!("PUBLIC_WEB_URL").map(str::to_string);
    let raw = from_env.or(compiled).unwrap_or_else(|| DEFAULT_WEB_ORIGIN.to_string());
    let trimmed = raw.trim().trim_end_matches('/').to_string();
    if trimmed.starts_with("https://") && !trimmed.contains(' ') {
        trimmed
    } else {
        DEFAULT_WEB_ORIGIN.to_string()
    }
}

fn client_id() -> Option<String> {
    let from_env = std::env::var("DISCORD_CLIENT_ID").ok();
    let compiled = option_env!("DISCORD_CLIENT_ID").map(str::to_string);
    let raw = from_env.or(compiled).unwrap_or_else(|| DISCORD_APP_ID.to_string());
    let id = raw.trim();
    if id.len() >= 8 && id.chars().all(|c| c.is_ascii_digit()) {
        Some(id.to_string())
    } else {
        None
    }
}

pub fn normalize_room_code(raw: &str) -> Option<String> {
    let code: String = raw
        .chars()
        .filter(|c| *c != '-' && !c.is_whitespace())
        .flat_map(|c| c.to_uppercase())
        .collect();
    if code.len() == 6 && code.chars().all(|c| CODE_ALPHABET.contains(c)) {
        Some(code)
    } else {
        None
    }
}

/// O ícone no canal de voz só existe enquanto a tela está sendo compartilhada.
/// Sala privada não expõe código, party ou convite.
pub fn plan_activity(state: &PresenceState) -> ActivityPlan {
    if !state.enabled || !state.in_room || !state.is_streaming {
        return ActivityPlan::Clear;
    }
    if state.is_private {
        return ActivityPlan::Private;
    }
    let code = normalize_room_code(&state.room_code);
    let join_url = code
        .as_ref()
        .map(|room| format!("{}/abrir/{}", web_origin(), room));
    ActivityPlan::Public { join_url }
}

#[cfg(test)]
fn plan_text(plan: &ActivityPlan) -> String {
    match plan {
        ActivityPlan::Clear => String::new(),
        ActivityPlan::Private => "🔴 LIVE — Transmitindo tela em sala privada".to_string(),
        ActivityPlan::Public { join_url } => format!(
            "🔴 LIVE — Transmitindo tela|{}",
            join_url.as_deref().unwrap_or("")
        ),
    }
}

/// O cliente atual do Discord mostra `{label, url}`. O formato antigo,
/// rótulo numa lista e URL em `metadata.button_urls`, fica de reserva.
#[derive(Clone, Copy)]
enum ButtonShape {
    Objects,
    Metadata,
    None,
}

/// `Playing` com o nome do aplicativo. Sala pública ganha o botão que abre o app.
fn activity_value(plan: &ActivityPlan, shape: ButtonShape) -> Option<Value> {
    let details = match plan {
        ActivityPlan::Clear => return None,
        ActivityPlan::Private => "🔴 LIVE — Transmitindo tela em sala privada",
        ActivityPlan::Public { .. } => "🔴 LIVE — Transmitindo tela",
    };
    let mut activity = json!({
        "type": 0,
        "status_display_type": 0,
        "name": "Telinha do Botecão",
        "details": details,
    });
    if let ActivityPlan::Public { join_url: Some(url) } = plan {
        match shape {
            ButtonShape::Objects => {
                activity["buttons"] = json!([{ "label": JOIN_LABEL, "url": url }]);
            }
            ButtonShape::Metadata => {
                activity["buttons"] = json!([JOIN_LABEL]);
                activity["metadata"] = json!({ "button_urls": [url] });
            }
            ButtonShape::None => {}
        }
    }
    Some(activity)
}

fn frame_rejected(value: &Value) -> bool {
    value.get("evt").and_then(|item| item.as_str()) == Some("ERROR")
}

#[cfg(any(windows, target_os = "linux"))]
mod ipc {
    use std::io::{Read, Write};

    use super::*;
    #[cfg(target_os = "linux")]
    use super::unix_socket::{open_discord_pipe, stream_alive, Stream};
    #[cfg(windows)]
    use super::windows_pipe::{open_discord_pipe, stream_alive, Stream};

    const OP_HANDSHAKE: u32 = 0;
    const OP_FRAME: u32 = 1;

    pub struct DiscordPipe {
        file: Stream,
    }

    impl DiscordPipe {
        pub fn connect() -> Result<Self, ()> {
            let id = client_id().ok_or(())?;
            let file = open_discord_pipe().map_err(|err| {
                remember("abrir", &err);
            })?;
            let mut pipe = Self { file };
            let hello = json!({ "v": 1, "client_id": id });
            if let Err(err) = pipe.write_frame(OP_HANDSHAKE, &hello) {
                remember("handshake", &format!("{err:?}"));
                return Err(());
            }
            match pipe.read_frame() {
                Ok(reply) if !frame_rejected(&reply) => Ok(pipe),
                Ok(reply) => {
                    remember("handshake", &reply.to_string());
                    Err(())
                }
                Err(err) => {
                    remember("handshake", &format!("{err:?}"));
                    Err(())
                }
            }
        }

        pub fn alive(&self) -> bool {
            stream_alive(&self.file)
        }

        pub fn publish(&mut self, plan: &ActivityPlan) -> Result<(), ()> {
            let shapes: &[ButtonShape] = match plan {
                ActivityPlan::Public { join_url: Some(_) } => {
                    &[ButtonShape::Objects, ButtonShape::Metadata, ButtonShape::None]
                }
                _ => &[ButtonShape::None],
            };
            for shape in shapes {
                match self.set_activity(activity_value(plan, *shape)) {
                    Ok(()) => return Ok(()),
                    Err(IpcError::Rejected(message)) if !matches!(shape, ButtonShape::None) => {
                        remember("botao", &message);
                    }
                    Err(IpcError::Rejected(_)) => {}
                    Err(IpcError::Dead) => {
                        remember("atividade", "conexao encerrada");
                        return Err(());
                    }
                }
            }
            Err(())
        }

        pub fn selected_voice_channel(&mut self) -> Result<DiscordVoiceState, String> {
            let nonce = next_nonce();
            let request = json!({ "cmd": "GET_SELECTED_VOICE_CHANNEL", "nonce": nonce, "args": {} });
            self.write_frame(OP_FRAME, &request).map_err(|_| "Discord IPC desconectado".to_string())?;
            let reply = self.read_frame().map_err(|_| "Discord IPC desconectado".to_string())?;
            if frame_rejected(&reply) {
                return Err("Discord não autorizou a leitura do canal de voz via IPC".into());
            }
            let channel = reply.get("data").filter(|value| !value.is_null());
            let Some(channel) = channel else { return Ok(DiscordVoiceState::default()); };
            let channel_id = channel.get("id").and_then(Value::as_str).map(str::to_string);
            let guild_id = channel.get("guild_id").and_then(Value::as_str).map(str::to_string);
            Ok(DiscordVoiceState { guild_id, channel_id })
        }

        fn set_activity(&mut self, activity: Option<Value>) -> Result<(), IpcError> {
            let nonce = next_nonce();
            let body = json!({
                "cmd": "SET_ACTIVITY",
                "nonce": nonce,
                "args": {
                    "pid": std::process::id(),
                    "activity": activity,
                }
            });
            self.write_frame(OP_FRAME, &body)?;
            let reply = self.read_frame()?;
            if frame_rejected(&reply) {
                let message: String = reply.to_string().chars().filter(|c| !c.is_control()).take(300).collect();
                Err(IpcError::Rejected(message))
            } else {
                Ok(())
            }
        }

        fn write_frame(&mut self, opcode: u32, payload: &Value) -> Result<(), IpcError> {
            let bytes = payload.to_string().into_bytes();
            let mut header = [0u8; 8];
            header[..4].copy_from_slice(&opcode.to_le_bytes());
            header[4..].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
            self.write_all(&header)?;
            self.write_all(&bytes)
        }

        fn write_all(&mut self, data: &[u8]) -> Result<(), IpcError> {
            self.file.write_all(data).map_err(|_| IpcError::Dead)
        }

        fn read_frame(&mut self) -> Result<Value, IpcError> {
            let mut header = [0u8; 8];
            self.file.read_exact(&mut header).map_err(|_| IpcError::Dead)?;
            let opcode = u32::from_le_bytes(header[..4].try_into().unwrap());
            let length = u32::from_le_bytes(header[4..].try_into().unwrap()) as usize;
            if opcode == 2 || length > 65_536 {
                return Err(IpcError::Dead);
            }
            let mut body = vec![0u8; length];
            self.file.read_exact(&mut body).map_err(|_| IpcError::Dead)?;
            serde_json::from_slice(&body).map_err(|_| IpcError::Dead)
        }
    }

    #[derive(Debug)]
    enum IpcError {
        Dead,
        Rejected(String),
    }

}

#[cfg(windows)]
mod windows_pipe {
    use std::fs::{File, OpenOptions};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle};

    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{GENERIC_READ, GENERIC_WRITE, HANDLE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_MODE, OPEN_EXISTING,
    };
    use windows::Win32::System::Pipes::{PeekNamedPipe, WaitNamedPipeW};

    /// O pipe do Discord recusa GENERIC_* sem o nível de identificação.
    const PIPE_QOS: u32 = 0x0010_0000 | 0x0001_0000;

    pub type Stream = File;

    pub fn stream_alive(file: &Stream) -> bool {
        let mut available = 0u32;
        unsafe {
            PeekNamedPipe(HANDLE(file.as_raw_handle()), None, 0, None, Some(&mut available), None).is_ok()
        }
    }

    pub fn open_discord_pipe() -> Result<File, String> {
        let mut denied = false;
        let mut last = String::from("canal ausente");
        for index in 0..10 {
            for path in [
                format!(r"\\?\pipe\discord-ipc-{index}"),
                format!(r"\\.\pipe\discord-ipc-{index}"),
            ] {
                match OpenOptions::new().access_mode(0x3).share_mode(0).open(&path) {
                    Ok(file) => {
                        pipe_admin_required_store(false);
                        return Ok(file);
                    }
                    Err(err) => {
                        let code = pipe_error_code(err.kind(), err.raw_os_error());
                        note_pipe_failure(
                            &mut denied,
                            &mut last,
                            format!("{path} aberto pelo modo dev: {err}"),
                            code,
                        );
                    }
                }
                if let Some(file) = open_with_qos(&path, &mut denied, &mut last) {
                    pipe_admin_required_store(false);
                    return Ok(file);
                }
            }
        }
        pipe_admin_required_store(denied);
        Err(last)
    }

    fn open_with_qos(path: &str, denied: &mut bool, last: &mut String) -> Option<File> {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = std::ffi::OsStr::new(path).encode_wide().chain(Some(0)).collect();
        let name = PCWSTR(wide.as_ptr());
        for _attempt in 0..2 {
            let opened = unsafe {
                CreateFileW(
                    name,
                    GENERIC_READ.0 | GENERIC_WRITE.0,
                    FILE_SHARE_MODE(0),
                    None,
                    OPEN_EXISTING,
                    FILE_FLAGS_AND_ATTRIBUTES(PIPE_QOS),
                    None,
                )
            };
            match opened {
                Ok(handle) => {
                    return Some(unsafe { File::from_raw_handle(handle.0) });
                }
                Err(err) => {
                    let code = (err.code().0 as u32) & 0xFFFF;
                    note_pipe_failure(denied, last, format!("{path} qos {code}"), code);
                    if code == 231 {
                        unsafe { let _ = WaitNamedPipeW(name, 400); }
                        continue;
                    }
                    return None;
                }
            }
        }
        None
    }
}

/// No Linux o Discord escuta num socket: direto na pasta de execução do usuário, ou numa
/// subpasta quando veio por Flatpak ou Snap.
#[cfg(target_os = "linux")]
mod unix_socket {
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    pub type Stream = UnixStream;

    const SUBDIRS: [&str; 5] = [
        "",
        "app/com.discordapp.Discord",
        "snap.discord",
        "app/dev.vencord.Vesktop",
        ".flatpak/dev.vencord.Vesktop/xdg-run",
    ];
    /// Menor que os 3 s que os comandos esperam pelo `worker`.
    const IO_TIMEOUT: Duration = Duration::from_secs(2);

    pub fn open_discord_pipe() -> Result<Stream, String> {
        let base = std::env::var_os("XDG_RUNTIME_DIR").map_or_else(std::env::temp_dir, PathBuf::from);
        open_in(&base)
    }

    pub(super) fn open_in(base: &Path) -> Result<Stream, String> {
        let mut last = String::from("canal ausente");
        for dir in SUBDIRS {
            for index in 0..10 {
                let path = base.join(dir).join(format!("discord-ipc-{index}"));
                if !path.exists() {
                    continue;
                }
                // Socket esquecido por um Discord que já fechou recusa a conexão: tenta o próximo.
                let opened = UnixStream::connect(&path).and_then(|stream| {
                    stream.set_read_timeout(Some(IO_TIMEOUT))?;
                    stream.set_write_timeout(Some(IO_TIMEOUT))?;
                    Ok(stream)
                });
                match opened {
                    Ok(stream) => return Ok(stream),
                    Err(err) => last = format!("discord-ipc-{index}: {err}"),
                }
            }
        }
        Err(last)
    }

    /// Olha o socket sem consumir nada: 0 bytes é o outro lado fechado.
    pub fn stream_alive(stream: &Stream) -> bool {
        let mut byte = 0u8;
        let read = unsafe {
            libc::recv(
                stream.as_raw_fd(),
                (&mut byte as *mut u8).cast(),
                1,
                libc::MSG_PEEK | libc::MSG_DONTWAIT,
            )
        };
        match read {
            0 => false,
            1.. => true,
            _ => std::io::Error::last_os_error().kind() == std::io::ErrorKind::WouldBlock,
        }
    }
}

fn remember(stage: &str, detail: &str) {
    let path = std::env::temp_dir().join("telinha-discord.txt");
    let _ = std::fs::write(path, format!("{stage}: {detail}\n"));
}

static PIPE_ADMIN_REQUIRED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn pipe_admin_required_store(value: bool) {
    PIPE_ADMIN_REQUIRED.store(value, Ordering::Relaxed);
}

fn pipe_admin_required() -> bool {
    PIPE_ADMIN_REQUIRED.load(Ordering::Relaxed)
}

/// Código Win32 do `CreateFile` / `OpenOptions`. Sem código nativo, o tipo da
/// `io::Error` ainda distingue acesso negado de arquivo ausente.
fn pipe_error_code(kind: std::io::ErrorKind, raw: Option<i32>) -> u32 {
    if let Some(code) = raw {
        return code as u32;
    }
    match kind {
        std::io::ErrorKind::PermissionDenied => 5,
        std::io::ErrorKind::NotFound => 2,
        _ => 0,
    }
}

/// O acesso negado (5) do pipe que existe fica. Um `FILE_NOT_FOUND` (2) posterior
/// não substitui essa causa.
fn note_pipe_failure(denied: &mut bool, last: &mut String, detail: String, code: u32) {
    if code == 5 {
        *denied = true;
        *last = detail;
        return;
    }
    if *denied {
        return;
    }
    *last = detail;
}

#[cfg(windows)]
fn process_is_elevated() -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token = windows::Win32::Foundation::HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut returned = 0u32;
        let read = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut TOKEN_ELEVATION as *mut _),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        );
        let _ = CloseHandle(token);
        read.is_ok() && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
fn process_is_elevated() -> bool {
    false
}

#[cfg(any(windows, target_os = "linux"))]
fn connect_only(client: &mut Option<ipc::DiscordPipe>) -> bool {
    match ipc::DiscordPipe::connect() {
        Ok(pipe) => {
            *client = Some(pipe);
            true
        }
        Err(()) => {
            *client = None;
            false
        }
    }
}

#[cfg(any(windows, target_os = "linux"))]
fn is_handshake_up(client: &mut Option<ipc::DiscordPipe>, last: Option<&PresenceState>) -> bool {
    if client.as_ref().is_some_and(|pipe| pipe.alive()) {
        return true;
    }
    *client = None;
    match last {
        Some(state) => apply(client, &plan_activity(state)).is_ok() && client.is_some(),
        None => connect_only(client),
    }
}

#[cfg(any(windows, target_os = "linux"))]
fn apply(client: &mut Option<ipc::DiscordPipe>, plan: &ActivityPlan) -> Result<(), ()> {
    if client_id().is_none() {
        return Ok(());
    }
    if client.is_none() {
        connect_only(client);
    }
    let Some(pipe) = client.as_mut() else {
        return Err(());
    };
    if pipe.publish(plan).is_err() {
        *client = None;
        return Err(());
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn connect_only(client: &mut Option<()>) -> bool {
    *client = None;
    false
}

#[cfg(not(any(windows, target_os = "linux")))]
fn is_handshake_up(client: &mut Option<()>, _last: Option<&PresenceState>) -> bool {
    *client = None;
    false
}

#[cfg(not(any(windows, target_os = "linux")))]
fn apply(client: &mut Option<()>, _plan: &ActivityPlan) -> Result<(), ()> {
    *client = None;
    Err(())
}

fn next_nonce() -> String {
    static N: AtomicU64 = AtomicU64::new(1);
    format!("{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed))
}

enum PresenceJob {
    Update {
        state: PresenceState,
        reply: mpsc::Sender<bool>,
    },
    Status {
        reply: mpsc::Sender<DiscordRpcStatus>,
    },
    VoiceState {
        reply: mpsc::Sender<Result<DiscordVoiceState, String>>,
    },
}

#[cfg(any(windows, target_os = "linux"))]
type PresenceClient = ipc::DiscordPipe;
#[cfg(not(any(windows, target_os = "linux")))]
type PresenceClient = ();

fn worker(rx: mpsc::Receiver<PresenceJob>) {
    let mut client: Option<PresenceClient> = None;
    let mut last: Option<PresenceState> = None;
    loop {
        let job = match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(job) => job,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                // Mantém a conexão independente da janela principal. `is_handshake_up`
                // reconecta e reaplica a última atividade depois de uma reinicialização do Discord.
                if is_handshake_up(&mut client, last.as_ref()) {
                    pipe_admin_required_store(false);
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        match job {
            PresenceJob::Update { state, reply } => {
                last = Some(state.clone());
                let up = apply(&mut client, &plan_activity(&state)).is_ok() && client.is_some();
                let _ = reply.send(up);
            }
            PresenceJob::Status { reply } => {
                let up = is_handshake_up(&mut client, last.as_ref());
                if up {
                    pipe_admin_required_store(false);
                }
                let _ = reply.send(DiscordRpcStatus {
                    connected: up,
                    admin_required: !up && pipe_admin_required(),
                    is_elevated: process_is_elevated(),
                });
            }
            PresenceJob::VoiceState { reply } => {
                let result = if !is_handshake_up(&mut client, last.as_ref()) {
                    Err("Discord IPC desconectado".to_string())
                } else {
                    #[cfg(any(windows, target_os = "linux"))]
                    {
                        match client.as_mut() {
                            Some(ipc_client) => ipc_client.selected_voice_channel(),
                            None => Err("Discord IPC desconectado".to_string()),
                        }
                    }
                    #[cfg(not(any(windows, target_os = "linux")))]
                    { Err("Discord IPC de voz indisponível neste sistema".to_string()) }
                };
                let _ = reply.send(result);
            }
        }
    }
}

fn sender() -> &'static mpsc::Sender<PresenceJob> {
    static TX: OnceLock<mpsc::Sender<PresenceJob>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("discord-presence".into())
            .spawn(move || worker(rx))
            .ok();
        tx
    })
}

/// Pede ao `worker`, dono único do pipe, e espera a resposta por até 3 s. Os comandos são
/// assíncronos e a espera fica no pool de bloqueio: na thread principal ela congelava a
/// janela e a sinalização do relay sempre que o Discord demorava.
async fn roundtrip<T: Send + 'static>(
    build: impl FnOnce(mpsc::Sender<T>) -> PresenceJob + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || ask_worker(build))
        .await
        .map_err(|err| err.to_string())?
}

fn ask_worker<T>(build: impl FnOnce(mpsc::Sender<T>) -> PresenceJob) -> Result<T, String> {
    let (reply, rx) = mpsc::channel();
    sender()
        .send(build(reply))
        .map_err(|_| "presença do Discord indisponível".to_string())?;
    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|_| "presença do Discord sem resposta".to_string())
}

#[tauri::command(async)]
pub async fn update_discord_presence(state: PresenceState) -> Result<bool, String> {
    roundtrip(move |reply| PresenceJob::Update { state, reply }).await
}

/// Handshake no `discord-ipc-*`, e se a falha foi acesso negado por Discord elevado.
#[tauri::command(async)]
pub async fn get_discord_rpc_status() -> Result<DiscordRpcStatus, String> {
    roundtrip(|reply| PresenceJob::Status { reply }).await
}

#[tauri::command(async)]
pub async fn get_discord_rpc_voice_state() -> Result<DiscordVoiceState, String> {
    roundtrip(|reply| PresenceJob::VoiceState { reply }).await?
}

/// Abre de novo este executável com o verbo `runas`. O app atual só fecha
/// depois que o Windows aceita o UAC. Cancelar o prompt devolve erro e fica.
#[tauri::command]
pub fn restart_as_admin(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let exe = std::env::current_exe().map_err(|err| err.to_string())?;
        let file = wide_null(exe.as_os_str());
        let verb = wide_null(std::ffi::OsStr::new("runas"));
        let launched = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(verb.as_ptr()),
                PCWSTR(file.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        let code = launched.0 as isize;
        if code <= 32 {
            return Err(if code == 5 {
                "A permissão de Administrador foi cancelada.".into()
            } else {
                format!("O Windows não abriu o Telinha como Administrador ({code}).")
            });
        }
        app.exit(0);
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("Disponível só no Windows.".into())
    }
}

#[cfg(windows)]
fn wide_null(value: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    value.encode_wide().chain(Some(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(private: bool) -> PresenceState {
        PresenceState {
            enabled: true,
            in_room: true,
            room_code: "AB234C".into(),
            is_private: private,
            is_streaming: true,
            viewer_count: 4,
            max_peers: 50,
        }
    }

    #[test]
    fn private_room_shows_live_without_room_details() {
        let plan = plan_activity(&sample(true));
        assert_eq!(plan, ActivityPlan::Private);
        let text = plan_text(&plan);
        assert!(!text.contains("AB234C"));
        assert!(!text.contains("https://"));
        assert_eq!(text, "🔴 LIVE — Transmitindo tela em sala privada");
    }

    #[test]
    fn public_room_shows_live_without_viewer_count() {
        let plan = plan_activity(&sample(false));
        assert_eq!(
            plan,
            ActivityPlan::Public {
                join_url: Some("https://telinha-do-botecao.vercel.app/abrir/AB234C".to_string())
            }
        );
        let text = plan_text(&plan);
        assert!(text.starts_with("🔴 LIVE — Transmitindo tela"));
        assert!(!text.contains("4 / 50"));
    }

    #[test]
    fn voice_icon_only_while_sharing() {
        let mut stopped = sample(false);
        stopped.is_streaming = false;
        assert_eq!(plan_activity(&stopped), ActivityPlan::Clear);

        let mut outside = sample(false);
        outside.in_room = false;
        outside.is_streaming = true;
        assert_eq!(plan_activity(&outside), ActivityPlan::Clear);
    }

    #[test]
    fn disabled_presence_clears_activity() {
        let mut state = sample(false);
        state.enabled = false;
        assert_eq!(plan_activity(&state), ActivityPlan::Clear);
    }

    #[test]
    fn invalid_code_does_not_create_join_button() {
        let mut state = sample(false);
        state.room_code = "IO0000".into();
        assert_eq!(plan_activity(&state), ActivityPlan::Public { join_url: None });
    }

    #[test]
    fn public_button_opens_the_app() {
        let plan = plan_activity(&sample(false));
        let activity = activity_value(&plan, ButtonShape::Objects).expect("atividade");
        assert_eq!(activity["buttons"][0]["label"], "Abrir o app");
        assert_eq!(activity["buttons"][0]["url"], "https://telinha-do-botecao.vercel.app/abrir/AB234C");
        assert!(activity.get("metadata").is_none());
    }

    #[test]
    fn public_button_keeps_the_old_ipc_shape() {
        let plan = plan_activity(&sample(false));
        let activity = activity_value(&plan, ButtonShape::Metadata).expect("atividade");
        assert_eq!(activity["buttons"][0], "Abrir o app");
        assert_eq!(activity["metadata"]["button_urls"][0], "https://telinha-do-botecao.vercel.app/abrir/AB234C");
    }

    #[test]
    fn rejected_button_falls_back_without_link() {
        let plan = plan_activity(&sample(false));
        let activity = activity_value(&plan, ButtonShape::None).expect("atividade");
        assert!(activity.get("buttons").is_none());
        assert!(activity.get("metadata").is_none());
        assert_eq!(activity["type"], 0);
        assert_eq!(activity["name"], "Telinha do Botecão");
    }

    #[test]
    fn access_denied_is_not_replaced_by_a_missing_pipe() {
        let mut denied = false;
        let mut last = String::from("canal ausente");
        note_pipe_failure(&mut denied, &mut last, r"\\.\pipe\discord-ipc-0 qos 5".into(), 5);
        note_pipe_failure(&mut denied, &mut last, r"\\.\pipe\discord-ipc-9 qos 2".into(), 2);
        assert!(denied);
        assert_eq!(last, r"\\.\pipe\discord-ipc-0 qos 5");
    }

    #[test]
    fn a_later_access_denied_replaces_file_not_found() {
        let mut denied = false;
        let mut last = String::new();
        note_pipe_failure(&mut denied, &mut last, r"\\.\pipe\discord-ipc-0 qos 2".into(), 2);
        note_pipe_failure(&mut denied, &mut last, r"\\.\pipe\discord-ipc-0 qos 5".into(), 5);
        assert!(denied);
        assert!(last.ends_with("qos 5"));
    }

    #[test]
    fn permission_denied_without_raw_code_is_access_denied() {
        assert_eq!(pipe_error_code(std::io::ErrorKind::PermissionDenied, None), 5);
        assert_eq!(pipe_error_code(std::io::ErrorKind::NotFound, None), 2);
        assert_eq!(pipe_error_code(std::io::ErrorKind::Other, Some(5)), 5);
    }

    #[test]
    fn private_room_has_no_open_button() {
        let activity = activity_value(&plan_activity(&sample(true)), ButtonShape::Objects).expect("atividade");
        assert!(activity.get("buttons").is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_finds_the_socket_and_notices_when_discord_closes() {
        use std::os::unix::net::UnixListener;
        let base = std::env::temp_dir().join(format!("telinha-ipc-{}", std::process::id()));
        let flatpak = base.join("app/com.discordapp.Discord");
        std::fs::create_dir_all(&flatpak).unwrap();
        assert!(unix_socket::open_in(&base).is_err());
        // Socket morto na pasta principal não impede de achar o vivo.
        drop(UnixListener::bind(base.join("discord-ipc-0")).unwrap());
        let server = UnixListener::bind(flatpak.join("discord-ipc-0")).unwrap();
        let stream = unix_socket::open_in(&base).unwrap();
        let (peer, _) = server.accept().unwrap();
        assert!(unix_socket::stream_alive(&stream));
        drop(peer);
        assert!(!unix_socket::stream_alive(&stream));
        std::fs::remove_dir_all(&base).unwrap();
    }
}
