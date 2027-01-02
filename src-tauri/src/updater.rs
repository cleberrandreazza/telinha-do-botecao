use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use futures_util::StreamExt;
use semver::Version;
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

use crate::updater_linux;

const USER_AGENT: &str = "telinha-do-botecao";
const RELEASES_URL: &str =
    "https://api.github.com/repos/cleberrandreazza/telinha-do-botecao/releases/latest";
const EVENT_AVAILABLE: &str = "desktop-update-available";
const EVENT_PROGRESS: &str = "desktop-update-progress";

type ReleaseCheck = (std::time::Instant, Result<Option<UpdateInfo>, String>);
static RELEASE_CHECK: tokio::sync::Mutex<Option<ReleaseCheck>> = tokio::sync::Mutex::const_new(None);
static INSTALL_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub asset_name: String,
    pub download_url: String,
    /// Hash do asset, da API do GitHub. Só o Linux confere; não vai para a interface.
    #[serde(skip)]
    pub sha256: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub received: u64,
    pub total: Option<u64>,
}

#[derive(serde::Deserialize)]
struct GithubRelease {
    tag_name: String,
    assets: Vec<GithubAsset>,
}

#[derive(serde::Deserialize)]
pub(crate) struct GithubAsset {
    pub(crate) name: String,
    pub(crate) browser_download_url: String,
    pub(crate) digest: Option<String>,
}

/// Apaga `*.old.exe` deixados pela troca anterior. Não mexe no executável atual.
pub fn cleanup_old_executables() {
    let Ok(current) = std::env::current_exe() else { return };
    let Some(dir) = current.parent() else { return };
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.to_ascii_lowercase().ends_with(".old.exe") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

pub(crate) fn remote_is_newer(tag_name: &str, local: &str) -> bool {
    let remote = tag_name.trim().trim_start_matches('v');
    let Ok(remote) = Version::parse(remote) else { return false };
    let Ok(local) = Version::parse(local) else { return false };
    remote > local
}

const PREFERRED_PORTABLE_EXE: &[&str] = &["Telinha do Botecão.exe", "telinha-do-botecao.exe"];

fn pick_portable_exe(assets: &[GithubAsset]) -> Option<&GithubAsset> {
    for preferred in PREFERRED_PORTABLE_EXE {
        if let Some(asset) = assets.iter().find(|a| a.name == *preferred) {
            return Some(asset);
        }
    }
    assets.iter().find(|asset| is_portable_exe_name(&asset.name))
}

fn is_portable_exe_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.ends_with(".exe")
        && !name.ends_with(".old.exe")
        && !name.contains("setup")
        && !name.contains("installer")
        && !name.contains("uninstall")
}

pub(crate) fn github_host(host: &str) -> bool {
    matches!(
        host,
        "github.com"
            | "api.github.com"
            | "objects.githubusercontent.com"
            | "release-assets.githubusercontent.com"
            | "github-releases.githubusercontent.com"
    )
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            match attempt.url().host_str() {
                Some(host) if github_host(host) => attempt.follow(),
                _ => attempt.stop(),
            }
        }))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|error| error.to_string())
}

/// Versão achada vale até o app fechar. "Não há" e falha valem só um instante: a abertura
/// pergunta duas vezes seguidas, mas quem fica com o app aberto precisa achar a release que
/// saiu depois, senão a atualização exigida pelo servidor prende a pessoa no aviso.
fn check_still_valid(found_update: bool, age: Duration) -> bool {
    found_update || age < Duration::from_secs(20)
}

pub(crate) async fn cached_latest_release() -> Result<Option<UpdateInfo>, String> {
    let mut last = RELEASE_CHECK.lock().await;
    if let Some((at, result)) = last.as_ref() {
        if check_still_valid(matches!(result, Ok(Some(_))), at.elapsed()) {
            return result.clone();
        }
    }
    let result = latest_release().await;
    *last = Some((std::time::Instant::now(), result.clone()));
    result
}

async fn latest_release() -> Result<Option<UpdateInfo>, String> {
    let response = http_client()?
        .get(RELEASES_URL)
        .header("User-Agent", USER_AGENT)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| error.to_string())?;

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(format!("GitHub respondeu {}", response.status()));
    }

    let release: GithubRelease = response.json().await.map_err(|error| error.to_string())?;
    let local = env!("CARGO_PKG_VERSION");
    if !remote_is_newer(&release.tag_name, local) {
        return Ok(None);
    }
    let version = release.tag_name.trim().trim_start_matches('v').to_string();
    let asset = if cfg!(target_os = "linux") {
        // Release sem o .deb da versão não oferta atualização no Linux: não é erro.
        match updater_linux::pick_deb(&release.assets, &version) {
            Some(asset) => asset,
            None => return Ok(None),
        }
    } else {
        pick_portable_exe(&release.assets)
            .ok_or_else(|| "A release não tem um .exe portátil.".to_string())?
    };
    if !download_url_allowed(&asset.browser_download_url) {
        return Err("O asset da release não está no GitHub.".into());
    }
    Ok(Some(UpdateInfo {
        version,
        asset_name: asset.name.clone(),
        download_url: asset.browser_download_url.clone(),
        sha256: updater_linux::expected_sha256(asset.digest.as_deref()).ok(),
    }))
}

fn download_url_allowed(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else { return false };
    parsed.scheme() == "https" && parsed.host_str().is_some_and(github_host)
}

fn portable_paths(current: &Path) -> Result<(PathBuf, PathBuf), String> {
    let parent = current.parent().ok_or("O executável não tem pasta.")?;
    let stem = current
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or("O nome do executável é inválido.")?;
    Ok((
        parent.join(format!("{stem}.new.exe")),
        parent.join(format!("{stem}.old.exe")),
    ))
}

fn swap_executable(current: &Path, downloaded: &Path) -> Result<(), String> {
    let (_, old_path) = portable_paths(current)?;
    if old_path.exists() {
        std::fs::remove_file(&old_path)
            .map_err(|error| format!("Não apaguei o executável antigo: {error}"))?;
    }
    std::fs::rename(current, &old_path)
        .map_err(|error| format!("Não renomeei o executável em execução: {error}"))?;
    if let Err(error) = std::fs::rename(downloaded, current) {
        let _ = std::fs::rename(&old_path, current);
        return Err(format!("Não coloquei o executável novo no lugar: {error}"));
    }
    Ok(())
}

pub(crate) async fn download_update(app: &AppHandle, info: &UpdateInfo, destination: &Path) -> Result<(), String> {
    let response = http_client()?
        .get(&info.download_url)
        .header("User-Agent", USER_AGENT)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("O download respondeu {}", response.status()));
    }

    let total = response.content_length();
    let mut stream = response.bytes_stream();
    let mut file = tokio::fs::File::create(destination)
        .await
        .map_err(|error| error.to_string())?;
    let mut received: u64 = 0;
    let mut last_mark = 0u64;

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| error.to_string())?;
        file.write_all(&chunk).await.map_err(|error| error.to_string())?;
        received += chunk.len() as u64;
        let changed = match total {
            Some(total) if total > 0 => {
                let percent = received.saturating_mul(100) / total;
                let previous = last_mark.saturating_mul(100) / total;
                percent != previous || received == total
            }
            _ => received - last_mark >= 512 * 1024,
        };
        if changed {
            last_mark = received;
            let _ = app.emit(EVENT_PROGRESS, UpdateProgress { received, total });
        }
    }
    file.flush().await.map_err(|error| error.to_string())?;
    Ok(())
}

/// Consulta a release em segundo plano e avisa a janela sem segurar a abertura.
pub fn spawn_startup(app: AppHandle) {
    // Build de debug (`tauri:dev`): nunca consulta nem instala release. O instalador troca o
    // próprio .exe em execução, que em dev é `target/debug/...`: ele viraria o app de produção.
    if cfg!(debug_assertions) {
        return;
    }
    // Linux: só o backend instalado pelo .deb em /opt se atualiza.
    if cfg!(target_os = "linux") && !updater_linux::installed_here() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        cleanup_old_executables();
        match cached_latest_release().await {
            Ok(Some(info)) => {
                let _ = app.emit(EVENT_AVAILABLE, info);
            }
            Ok(None) => {}
            Err(error) => eprintln!("[updater] {error}"),
        }
    });
}

#[tauri::command]
pub async fn check_for_update() -> Result<Option<UpdateInfo>, String> {
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    if cfg!(target_os = "linux") && !updater_linux::installed_here() {
        return Ok(None);
    }
    cached_latest_release().await
}

#[tauri::command]
pub async fn install_portable_update(app: AppHandle) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("Atualização automática desligada no build de desenvolvimento.".into());
    }
    if INSTALL_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Já há uma atualização em andamento.".into());
    }

    if cfg!(target_os = "linux") {
        let result = updater_linux::install(&app).await;
        INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
        return result;
    }

    let local = env!("CARGO_PKG_VERSION");
    let info = match cached_latest_release().await {
        Ok(Some(info)) if remote_is_newer(&info.version, local) => info,
        Ok(_) => {
            INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
            return Err("Nenhuma atualização disponível.".to_string());
        }
        Err(error) => {
            INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
            return Err(error);
        }
    };

    let current = std::env::current_exe().map_err(|error| error.to_string())?;
    let (new_path, _) = portable_paths(&current)?;
    if let Err(error) = download_update(&app, &info, &new_path).await {
        let _ = tokio::fs::remove_file(&new_path).await;
        INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
        return Err(error);
    }
    // Windows: renomeia o .exe em execução para .old antes de colocar o novo no lugar.
    if let Err(error) = swap_executable(&current, &new_path) {
        let _ = tokio::fs::remove_file(&new_path).await;
        INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
        return Err(error);
    }
    std::process::Command::new(&current)
        .spawn()
        .map_err(|error| format!("Não iniciei o executável novo: {error}"))?;
    // Sai sem passar pelo fim normal do app: a limpeza é aqui.
    crate::subtitle_translator::remove_generated(&app);
    std::process::exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn so_a_versao_achada_fica_guardada() {
        let hour = std::time::Duration::from_secs(3600);
        assert!(super::check_still_valid(true, hour));
        assert!(super::check_still_valid(false, std::time::Duration::from_secs(5)));
        assert!(!super::check_still_valid(false, hour));
    }

    #[test]
    fn tag_com_v_maior_que_a_versao_local_pede_update() {
        assert!(remote_is_newer("v0.2.0", "0.1.0"));
        assert!(remote_is_newer("0.1.1", "0.1.0"));
        assert!(!remote_is_newer("v0.1.0", "0.1.0"));
        assert!(!remote_is_newer("v0.0.9", "0.1.0"));
        assert!(!remote_is_newer("lancamento", "0.1.0"));
    }

    #[test]
    fn escolhe_o_exe_portatil_e_ignora_instalador() {
        let assets = vec![
            GithubAsset {
                name: "Telinha-setup.exe".into(),
                browser_download_url: "https://github.com/x/y/releases/download/v1/setup.exe".into(),
                digest: None,
            },
            GithubAsset {
                name: "notas.txt".into(),
                browser_download_url: "https://github.com/x/y/releases/download/v1/notas.txt".into(),
                digest: None,
            },
            GithubAsset {
                name: "telinha-do-botecao.exe".into(),
                browser_download_url: "https://github.com/x/y/releases/download/v1/app.exe".into(),
                digest: None,
            },
        ];
        let picked = pick_portable_exe(&assets).unwrap();
        assert_eq!(picked.name, "telinha-do-botecao.exe");
    }

    #[test]
    fn prefere_o_nome_novo_do_exe_na_release() {
        let assets = vec![
            GithubAsset {
                name: "telinha-do-botecao.exe".into(),
                browser_download_url: "https://github.com/x/y/releases/download/v1/old.exe".into(),
                digest: None,
            },
            GithubAsset {
                name: "Telinha do Botecão.exe".into(),
                browser_download_url: "https://github.com/x/y/releases/download/v1/new.exe".into(),
                digest: None,
            },
        ];
        let picked = pick_portable_exe(&assets).unwrap();
        assert_eq!(picked.name, "Telinha do Botecão.exe");
    }

    #[test]
    fn url_de_download_fica_no_github() {
        assert!(download_url_allowed(
            "https://github.com/cleberrandreazza/telinha-do-botecao/releases/download/v0.2.0/app.exe"
        ));
        assert!(download_url_allowed(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/app.exe"
        ));
        assert!(!download_url_allowed("http://github.com/a/b.exe"));
        assert!(!download_url_allowed("https://example.test/app.exe"));
    }

    #[test]
    fn nomes_do_exe_novo_e_antigo_ficam_ao_lado_do_atual() {
        let current = PathBuf::from("C:/Apps/Telinha do Botecao.exe");
        let (new_path, old_path) = portable_paths(&current).unwrap();
        assert_eq!(new_path, PathBuf::from("C:/Apps/Telinha do Botecao.new.exe"));
        assert_eq!(old_path, PathBuf::from("C:/Apps/Telinha do Botecao.old.exe"));
    }
}
