//! Baixa e mantém atualizado o `yt-dlp.exe` oficial, conferido por SHA-256.
//! O exe não vem com o app: sai da release mais nova do GitHub. O nome guardado
//! leva o hash (`yt-dlp-<12 hex>.exe`), porque o Windows não troca exe em uso.

use std::{
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use tauri::Manager;

const RELEASE: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
const EXE: &str = "yt-dlp.exe";
const SUMS: &str = "SHA2-256SUMS";
/// Teto do exe (hoje ~30 MB) e do arquivo de somas.
const MAX_SIZE: u64 = 64 * 1024 * 1024;
const MAX_SUMS: u64 = 64 * 1024;
/// Conferência da release no máximo uma vez por dia.
const CHECK_EVERY: Duration = Duration::from_secs(24 * 3600);
/// Com `force`, só vai à internet se a conferência tiver mais de 1 h.
const FORCE_MIN: Duration = Duration::from_secs(3600);
/// Espera máxima da primeira baixa em `wait_ready`.
const WAIT_LIMIT: Duration = Duration::from_secs(20);
/// Teto da baixa inteira: uma conexão pingando não pode prender a trava para sempre.
const UPDATE_LIMIT: Duration = Duration::from_secs(15 * 60);

fn tool_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("yt-dlp"))
}

/// `yt-dlp.exe` ao lado do executável (como antes).
fn beside_exe() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let beside = exe.parent()?.join(EXE);
    beside.is_file().then_some(beside)
}

/// O `yt-dlp-*.exe` mais novo da pasta (ignora `.part` e outros nomes).
fn installed(dir: &Path) -> Option<PathBuf> {
    let mut best: Option<(SystemTime, PathBuf)> = None;
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("yt-dlp-") || !name.ends_with(".exe") {
            continue;
        }
        let Ok(modified) = entry.metadata().and_then(|meta| meta.modified()) else { continue };
        if best.as_ref().map_or(true, |(at, _)| modified > *at) {
            best = Some((modified, entry.path()));
        }
    }
    best.map(|(_, path)| path)
}

/// `yt-dlp.exe` ao lado do executável; senão o baixado na pasta de dados.
pub fn tool_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    beside_exe().or_else(|| tool_dir(app).and_then(|dir| installed(&dir)))
}

/// Hash da linha `yt-dlp.exe` do SHA2-256SUMS (nome exato, `*` opcional).
fn expected_hash(sums: &str) -> Option<String> {
    for line in sums.lines() {
        let Some((hash, name)) = line.split_once(' ') else { continue };
        let name = name.trim_start();
        let name = name.strip_prefix('*').unwrap_or(name);
        if name != EXE {
            continue;
        }
        let hash = hash.trim().to_ascii_lowercase();
        return (hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())).then_some(hash);
    }
    None
}

/// `conferido` gravado há menos de `limit`; sem arquivo ou data futura não conta.
fn checked_within(dir: &Path, limit: Duration) -> bool {
    std::fs::metadata(dir.join("conferido"))
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .is_some_and(|age| age < limit)
}

/// `conferido` não existe, tem 24 h ou mais, ou tem data no futuro.
fn stale(dir: &Path) -> bool {
    !checked_within(dir, CHECK_EVERY)
}

/// Registra a conferência (data de modificação do vazio `conferido`).
async fn touch(dir: &Path) -> Result<(), String> {
    tokio::fs::write(dir.join("conferido"), []).await.map_err(|e| e.to_string())
}

/// Apaga os outros `yt-dlp-*.exe` e os `.part` desta pasta, sem reclamar de erro.
fn clean(dir: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep {
            continue;
        }
        let Some(name) = path.file_name().map(|name| name.to_string_lossy().into_owned()) else { continue };
        if name.ends_with(".part") || (name.starts_with("yt-dlp-") && name.ends_with(".exe")) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Baixa as somas, confere o SHA-256 e instala o exe. Nunca deixa um .exe não conferido.
async fn update(dir: &Path) -> Result<(), String> {
    tokio::fs::create_dir_all(dir).await.map_err(|e| e.to_string())?;
    let client = crate::subtitle_translator::client()?;
    // As somas como texto, com teto de tamanho.
    let own = std::process::id();
    let sums_path = dir.join(format!("SHA2-256SUMS-{own}.part"));
    // Sobra de uma baixa interrompida seria continuada com o conteúdo de outra versão.
    let _ = tokio::fs::remove_file(&sums_path).await;
    crate::subtitle_translator::fetch(&client, &format!("{RELEASE}/{SUMS}"), &sums_path, MAX_SUMS, |_| {}).await?;
    let sums = tokio::fs::read_to_string(&sums_path).await.map_err(|e| e.to_string())?;
    let _ = tokio::fs::remove_file(&sums_path).await;
    let hash = expected_hash(&sums).ok_or("SHA2-256SUMS sem a linha do yt-dlp.exe")?;
    let target = dir.join(format!("yt-dlp-{}.exe", &hash[..12]));
    if target.is_file() {
        // Já instalado: regrava a conferência. A versão anterior só sai aqui, e não logo depois
        // da troca, porque um vídeo pode estar abrindo com ela.
        clean(dir, &target);
        return touch(dir).await;
    }
    // O processo no nome: dois apps abertos não escrevem no mesmo arquivo.
    let part = dir.join(format!("yt-dlp-{}-{own}.part", &hash[..12]));
    crate::subtitle_translator::fetch(&client, &format!("{RELEASE}/{EXE}"), &part, MAX_SIZE, |_| {}).await?;
    if !crate::subtitle_translator::verified(part.clone(), hash.clone()).await? {
        let _ = tokio::fs::remove_file(&part).await;
        return Err("yt-dlp baixado não confere com o SHA-256".into());
    }
    tokio::fs::rename(&part, &target).await.map_err(|e| e.to_string())?;
    // Primeira execução: o antivírus examina o arquivo novo agora, e não na abertura do vídeo.
    let warm = target.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        super::process::run_tool(&warm, &["--version".to_string()], Duration::from_secs(30))
    })
    .await;
    touch(dir).await
}

/// Garante a ferramenta: baixa ou atualiza no máximo uma vez por dia (ou com `force`).
pub async fn ensure(app: &tauri::AppHandle, force: bool) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("o yt-dlp do app está disponível somente no Windows".into());
    }
    if beside_exe().is_some() {
        return Ok(());
    }
    // Uma execução por vez, como em subtitle_translator_ensure.
    static DOWNLOAD: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    let _busy = DOWNLOAD.get_or_init(|| tokio::sync::Mutex::new(())).lock().await;
    let dir = tool_dir(app).ok_or("pasta de dados indisponível")?;
    if installed(&dir).is_some() && !stale(&dir) && !force {
        return Ok(());
    }
    if force && checked_within(&dir, FORCE_MIN) {
        return Ok(());
    }
    tokio::time::timeout(UPDATE_LIMIT, update(&dir)).await.map_err(|_| "a baixa do yt-dlp demorou demais")?
}

/// Caminho para usar agora. Sem ferramenta, espera até 20 s pela primeira baixa.
pub async fn wait_ready(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(path) = tool_path(&app) {
        if let Some(dir) = tool_dir(&app) {
            if stale(&dir) {
                // Conferência de novo em segundo plano; o caminho já serve.
                let app = app.clone();
                tauri::async_runtime::spawn(async move { let _ = ensure(&app, false).await; });
            }
        }
        return Ok(path);
    }
    let task_app = app.clone();
    let task = tauri::async_runtime::spawn(async move { ensure(&task_app, false).await });
    match tokio::time::timeout(WAIT_LIMIT, task).await {
        // Estourar o tempo não cancela o download: a próxima abertura acha o exe pronto.
        Err(_) => Err("baixando".into()),
        Ok(Ok(Ok(()))) => tool_path(app).ok_or("sem-ferramenta".to_string()),
        Ok(_) => Err("sem-ferramenta".into()),
    }
}

#[cfg(test)]
#[path = "tool_tests.rs"]
mod tests;
