//! Arquivos recebidos pelo chat: salva na pasta Downloads e mostra no Explorador.

use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, State};

/// Mesmo teto do envio (`CHAT_FILE_MAX_BYTES`).
const MAX_BYTES: usize = 50 * 1024 * 1024;

/// O que o app salvou nesta sessão: `reveal_chat_file` só abre estes caminhos.
#[derive(Default)]
pub struct SavedChatFiles(Mutex<HashSet<PathBuf>>);

/// O nome vem de outra pessoa: sem pastas, sem caracteres que o Windows recusa ou trata à parte.
fn safe_file_name(raw: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = last
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        // Inversão de escrita esconde a extensão verdadeira ("gpj.exe" vira "exe.jpg").
        .filter(|c| !matches!(c, '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
        .collect();
    let clean = clean.trim().trim_end_matches(['.', ' ']);
    if clean.is_empty() {
        return "arquivo".to_string();
    }
    let (stem, ext) = split_name(clean);
    let stem: String = stem.chars().take(120).collect();
    let ext: String = ext.chars().take(20).collect();
    let device = stem.split('.').next().unwrap_or_default().trim().to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (device.len() == 4
            && (device.starts_with("COM") || device.starts_with("LPT"))
            && device.ends_with(|c: char| c.is_ascii_digit()));
    format!("{}{stem}{ext}", if reserved { "_" } else { "" })
}

/// Nome e extensão (com o ponto).
fn split_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(index) if index > 0 => name.split_at(index),
        _ => (name, ""),
    }
}

/// Nunca sobrescreve: "foto.png" já existe, vira "foto (1).png".
fn create_unique(dir: &Path, name: &str) -> std::io::Result<(File, PathBuf)> {
    let (stem, ext) = split_name(name);
    for attempt in 0..1000 {
        let path = if attempt == 0 {
            dir.join(name)
        } else {
            dir.join(format!("{stem} ({attempt}){ext}"))
        };
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((file, path)),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(std::io::Error::new(ErrorKind::AlreadyExists, "já existem muitas cópias deste arquivo"))
}

fn save_in(dir: &Path, raw_name: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let (mut file, path) = create_unique(dir, &safe_file_name(raw_name))?;
    if let Err(error) = file.write_all(bytes) {
        drop(file);
        let _ = std::fs::remove_file(&path);
        return Err(error);
    }
    // Marca de "veio da internet", como o navegador faz: o Windows avisa antes de executar.
    // Em disco sem fluxos alternativos (FAT) não há onde gravar.
    #[cfg(windows)]
    {
        let mut mark = path.clone().into_os_string();
        mark.push(":Zone.Identifier");
        let _ = std::fs::write(mark, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    Ok(path)
}

#[tauri::command]
pub async fn save_chat_file(
    app: AppHandle,
    request: Request<'_>,
    saved: State<'_, SavedChatFiles>,
) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("arquivo inválido".to_string());
    };
    if bytes.len() > MAX_BYTES {
        return Err("arquivo acima de 50 MB".to_string());
    }
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|value| base64::engine::general_purpose::STANDARD.decode(value.as_bytes()).ok())
        .and_then(|value| String::from_utf8(value).ok())
        .unwrap_or_default();
    let dir = app.path().download_dir().map_err(|error| error.to_string())?;
    let path = save_in(&dir, &name, bytes).map_err(|error| error.to_string())?;
    saved.0.lock().map_err(|error| error.to_string())?.insert(path.clone());
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn reveal_chat_file(path: String, saved: State<'_, SavedChatFiles>) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !saved.0.lock().map_err(|error| error.to_string())?.contains(&path) {
        return Err("arquivo desconhecido".to_string());
    }
    let folder = path.parent().ok_or_else(|| "pasta desconhecida".to_string())?;
    let mut command;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command = std::process::Command::new("explorer.exe");
        if path.exists() {
            // O Explorador só entende as aspas em volta do caminho; o nome já foi limpo delas.
            command.raw_arg(format!("/select,\"{}\"", path.display()));
        } else {
            command.arg(folder);
        }
    }
    #[cfg(not(windows))]
    {
        command = std::process::Command::new("xdg-open");
        command.arg(folder);
    }
    command.spawn().map(|_| ()).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nome_recebido_nao_sai_da_pasta() {
        assert_eq!(safe_file_name("..\\..\\Startup\\x.bat"), "x.bat");
        assert_eq!(safe_file_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_file_name("a:b?.txt"), "ab.txt");
        assert_eq!(safe_file_name("legenda pt-BR ção.srt"), "legenda pt-BR ção.srt");
        assert_eq!(safe_file_name(".."), "arquivo");
        assert_eq!(safe_file_name(""), "arquivo");
        assert_eq!(safe_file_name("con.txt"), "_con.txt");
        assert_eq!(safe_file_name("foto\u{202E}gpj.exe"), "fotogpj.exe");
        assert!(safe_file_name(&format!("{}.mp4", "a".repeat(400))).ends_with("a.mp4"));
    }

    #[test]
    fn nao_sobrescreve_arquivo_que_ja_existe() {
        let dir = std::env::temp_dir().join(format!("telinha-chat-file-{}", std::process::id()));
        let first = save_in(&dir, "foto.png", b"um").unwrap();
        let second = save_in(&dir, "foto.png", b"dois").unwrap();
        assert_eq!(first.file_name().unwrap(), "foto.png");
        assert_eq!(second.file_name().unwrap(), "foto (1).png");
        assert_eq!(std::fs::read(&first).unwrap(), b"um");
        assert_eq!(std::fs::read(&second).unwrap(), b"dois");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
