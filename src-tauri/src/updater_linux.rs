//! Atualização no Linux. Só vale para o backend instalado pelo `.deb` em /opt: fora dele
//! (pasta solta, build de dev) não há atualização. Baixa `telinha-do-botecao_<versao>_amd64.deb`
//! da última release, confere o sha256 que a API do GitHub informa e instala com
//! `pkexec apt-get install`. A senha é pedida pelo sistema, nunca pelo app.

use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::updater::{self, GithubAsset};

const INSTALLED_BACKEND: &str = "/opt/telinha-do-botecao/resources/telinha-backend";
const PKEXEC: &str = "pkexec";
const APT_GET: &str = "/usr/bin/apt-get";

/// Este processo é o backend que o `.deb` instalou? Só então há atualização.
pub fn installed_here() -> bool {
    std::env::current_exe().is_ok_and(|exe| is_installed_path(&exe))
}

fn is_installed_path(exe: &Path) -> bool {
    exe == Path::new(INSTALLED_BACKEND)
}

pub fn deb_name(version: &str) -> String {
    format!("telinha-do-botecao_{version}_amd64.deb")
}

/// Escolhe o `.deb` da versão da release. Sem ele a release não oferta nada (não é erro).
pub fn pick_deb<'a>(assets: &'a [GithubAsset], version: &str) -> Option<&'a GithubAsset> {
    let wanted = deb_name(version);
    assets.iter().find(|asset| asset.name == wanted)
}

/// Só aceita `sha256:` seguido de 64 dígitos hexadecimais. Qualquer outra coisa é recusada.
pub fn expected_sha256(digest: Option<&str>) -> Result<String, String> {
    digest
        .and_then(|value| value.strip_prefix("sha256:"))
        .filter(|hex| hex.len() == 64 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .map(|hex| hex.to_ascii_lowercase())
        .ok_or_else(|| "A release não traz o hash do pacote; a instalação foi recusada.".to_string())
}

fn verify_file(path: &Path, expected: &str) -> Result<(), String> {
    let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let actual: String = hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    if actual == expected {
        Ok(())
    } else {
        Err("O pacote baixado não bate com o hash da release; a instalação foi recusada.".into())
    }
}

/// Pasta nova só do usuário (0700) dentro do cache do app: o `.deb` nunca fica em lugar comum.
fn new_private_dir(cache: &Path) -> Result<PathBuf, String> {
    let parent = cache.join("updates");
    std::fs::create_dir_all(&parent).map_err(|error| error.to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    let dir = parent.join(format!("{}-{stamp}", std::process::id()));
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|error| error.to_string())?;
    }
    #[cfg(not(unix))]
    std::fs::create_dir(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

/// Roda como root. O `.deb` baixado é do usuário e poderia ser trocado enquanto a janela da
/// senha está aberta: o root copia para uma pasta só dele, confere a cópia e instala a cópia.
/// A cópia fica fechada (0700) até o hash bater. `--force-confold`: sem terminal para
/// perguntar, um perfil do AppArmor que a pessoa mudou fica como está.
const ROOT_INSTALL: &str = r#"set -eu
umask 077
dir=$(mktemp -d /var/tmp/telinha-update.XXXXXXXX)
trap 'rm -rf "$dir"' EXIT
cat -- "$1" > "$dir/telinha.deb"
echo "$2  $dir/telinha.deb" | sha256sum -c --status - || exit 65
chmod 755 "$dir"
chmod 644 "$dir/telinha.deb"
"$3" install -y --allow-downgrades=false -o Dpkg::Options::=--force-confold "$dir/telinha.deb"
"#;

/// Caminho e hash vão como argumentos, nunca dentro do texto do script.
pub fn install_args(deb: &Path, sha256: &str) -> Vec<OsString> {
    vec![
        "/bin/sh".into(),
        "-c".into(),
        ROOT_INSTALL.into(),
        "telinha-update".into(),
        deb.as_os_str().to_owned(),
        sha256.into(),
        APT_GET.into(),
    ]
}

pub fn pkexec_message(code: Option<i32>) -> String {
    match code {
        // 126: senha recusada ou janela fechada. 127: o pedido de senha falhou.
        Some(126) | Some(127) => {
            "A instalação foi cancelada ou a senha não foi confirmada. O app continua aberto; tente de novo."
                .into()
        }
        Some(65) => "O pacote baixado não bate com o hash da release; a instalação foi recusada.".into(),
        Some(code) => format!("A instalação falhou (código {code}). O app continua aberto."),
        None => "A instalação foi interrompida. O app continua aberto.".into(),
    }
}

fn run_pkexec(program: &Path, args: &[OsString]) -> Result<(), String> {
    let status = std::process::Command::new(program)
        .args(args)
        // A saída padrão do backend é o canal da janela: o texto do apt ali derrubaria a conversa.
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .status()
        .map_err(|error| format!("Não consegui pedir a senha para instalar: {error}"))?;
    if status.success() {
        return Ok(());
    }
    Err(pkexec_message(status.code()))
}

/// Baixa, confere e instala. Limpa a pasta temporária com sucesso ou não.
pub async fn install(app: &AppHandle) -> Result<(), String> {
    if !installed_here() {
        return Err("A atualização automática só funciona no app instalado pelo pacote .deb.".into());
    }
    let local = env!("CARGO_PKG_VERSION");
    let info = match updater::cached_latest_release().await? {
        Some(info) if updater::remote_is_newer(&info.version, local) => info,
        _ => return Err("Nenhuma atualização disponível.".to_string()),
    };
    // Recusa antes de baixar: sem hash confiável não há o que conferir.
    let expected = expected_sha256(info.sha256.as_deref())?;

    let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?;
    let dir = new_private_dir(&cache)?;
    let result = download_and_install(app, &info, &dir, &expected).await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    result
}

async fn download_and_install(
    app: &AppHandle,
    info: &updater::UpdateInfo,
    dir: &Path,
    expected: &str,
) -> Result<(), String> {
    let deb = dir.join(deb_name(&info.version));
    updater::download_update(app, info, &deb).await?;
    verify_file(&deb, expected)?;
    let args = install_args(&deb, expected);
    tauri::async_runtime::spawn_blocking(move || run_pkexec(Path::new(PKEXEC), &args))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: &str) -> GithubAsset {
        GithubAsset {
            name: name.into(),
            browser_download_url: format!("https://github.com/x/y/releases/download/v1/{name}"),
            digest: None,
        }
    }

    const HASH_ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[test]
    fn escolhe_o_deb_da_versao_e_ignora_o_resto() {
        let assets = vec![
            asset("Telinha do Botecão.exe"),
            asset("telinha-do-botecao_0.1.0_amd64.deb"),
            asset("telinha-do-botecao_0.2.0_amd64.deb"),
        ];
        let picked = pick_deb(&assets, "0.2.0").unwrap();
        assert_eq!(picked.name, "telinha-do-botecao_0.2.0_amd64.deb");
        assert!(pick_deb(&assets, "0.3.0").is_none());
        assert!(pick_deb(&[asset("Telinha do Botecão.exe")], "0.2.0").is_none());
    }

    #[test]
    fn so_roda_no_caminho_do_deb_instalado() {
        assert!(is_installed_path(Path::new(INSTALLED_BACKEND)));
        assert!(!is_installed_path(Path::new("/home/u/app/telinha-backend")));
        assert!(!is_installed_path(Path::new("/home/u/x/target/debug/telinha-do-botecao")));
        assert!(!is_installed_path(Path::new("/opt/telinha-do-botecao/resources/telinha-backend.old")));
    }

    #[test]
    fn digest_ausente_ou_errado_recusa_a_instalacao() {
        assert!(expected_sha256(None).is_err());
        assert!(expected_sha256(Some("md5:00")).is_err());
        assert!(expected_sha256(Some("sha256:123")).is_err());
        let upper = format!("sha256:{}", HASH_ABC.to_ascii_uppercase());
        assert_eq!(expected_sha256(Some(&upper)).unwrap(), HASH_ABC);
    }

    #[test]
    fn arquivo_com_hash_errado_nao_passa() {
        let dir = std::env::temp_dir().join(format!("telinha-sha-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("pacote.deb");
        std::fs::write(&file, b"abc").unwrap();
        assert!(verify_file(&file, HASH_ABC).is_ok());
        assert!(verify_file(&file, &"0".repeat(64)).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn pasta_de_download_e_so_do_usuario() {
        use std::os::unix::fs::PermissionsExt;
        let cache = std::env::temp_dir().join(format!("telinha-cache-{}", std::process::id()));
        let first = new_private_dir(&cache).unwrap();
        let second = new_private_dir(&cache).unwrap();
        assert_ne!(first, second);
        let mode = std::fs::metadata(&first).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        let _ = std::fs::remove_dir_all(&cache);
    }

    /// Roda o script de verdade, sem root, com um apt de mentira.
    #[cfg(target_os = "linux")]
    #[test]
    fn root_instala_a_copia_conferida_e_recusa_pacote_trocado() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("telinha root {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (deb, apt, log) = (dir.join("pacote.deb"), dir.join("apt"), dir.join("apt.log"));
        std::fs::write(&apt, "#!/bin/sh\nfor a; do f=$a; done\n{ echo \"$*\"; cat \"$f\"; } > \"$0.log\"\n").unwrap();
        std::fs::set_permissions(&apt, std::fs::Permissions::from_mode(0o755)).unwrap();
        let run = |hash: &str| {
            let mut args = install_args(&deb, hash);
            *args.last_mut().unwrap() = apt.as_os_str().to_owned();
            run_pkexec(Path::new("/usr/bin/env"), &args)
        };

        std::fs::write(&deb, b"trocado").unwrap();
        assert!(run(HASH_ABC).unwrap_err().contains("hash"));
        assert!(!log.exists());

        std::fs::write(&deb, b"abc").unwrap();
        run(HASH_ABC).unwrap();
        let text = std::fs::read_to_string(&log).unwrap();
        assert!(text.contains("--allow-downgrades=false") && text.ends_with("abc"));
        let copy = text.lines().next().unwrap().rsplit(' ').next().unwrap();
        assert!(copy.starts_with("/var/tmp/telinha-update."));
        assert!(!Path::new(copy).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn codigos_do_pkexec_viram_mensagem_amigavel() {
        assert!(pkexec_message(Some(126)).contains("cancelada"));
        assert!(pkexec_message(Some(127)).contains("tente de novo"));
        assert!(pkexec_message(Some(1)).contains("código 1"));
        assert!(pkexec_message(None).contains("interrompida"));
    }

    #[cfg(unix)]
    #[test]
    fn pkexec_falso_recebe_argumentos_e_cancelamento_vira_erro() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("telinha-pkexec-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("pkexec-falso");
        // Executável de mentira: grava os argumentos recebidos e sai com o código pedido.
        std::fs::write(
            &script,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$0.args\"\nexit \"$(cat \"$0.code\")\"\n",
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let args = install_args(Path::new("/tmp/x/pacote.deb"), HASH_ABC);

        std::fs::write(dir.join("pkexec-falso.code"), "126").unwrap();
        let err = run_pkexec(&script, &args).unwrap_err();
        assert!(err.contains("cancelada"));
        let recebidos = std::fs::read_to_string(dir.join("pkexec-falso.args")).unwrap();
        assert!(recebidos.ends_with(&format!("/tmp/x/pacote.deb\n{HASH_ABC}\n/usr/bin/apt-get\n")));

        std::fs::write(dir.join("pkexec-falso.code"), "0").unwrap();
        assert!(run_pkexec(&script, &args).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
