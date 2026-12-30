//! Testes de tool.rs. O que usa a internet fica marcado com `#[ignore]`.

use super::*;
use std::time::{Duration, SystemTime};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("telinha-tool-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn set_at(path: &Path, at: SystemTime) {
    std::fs::OpenOptions::new().write(true).open(path).unwrap().set_modified(at).unwrap();
}

fn set_age(path: &Path, age: Duration) {
    set_at(path, SystemTime::now().checked_sub(age).unwrap());
}

fn hash64(ch: char) -> String {
    std::iter::repeat(ch).take(64).collect()
}

#[test]
fn expected_hash_acha_a_linha_do_exe_no_meio_das_outras() {
    let a = hash64('a');
    let b = hash64('b');
    let sums = format!("{a}  yt-dlp_x86.exe\n{b}  yt-dlp.exe\n{a}  yt-dlp_x86.exe\n");
    assert_eq!(expected_hash(&sums).as_deref(), Some(b.as_str()));
    // Caixa alta vira minúscula.
    let sums = format!("{}  yt-dlp.exe\n", b.to_uppercase());
    assert_eq!(expected_hash(&sums).as_deref(), Some(b.as_str()));
}

#[test]
fn expected_hash_so_tem_x86_devolve_nada() {
    let sums = format!("{}  yt-dlp_x86.exe\n", hash64('c'));
    assert_eq!(expected_hash(&sums), None);
}

#[test]
fn expected_hash_curto_devolve_nada() {
    let sums = format!("{}  yt-dlp.exe\n", "abc123");
    assert_eq!(expected_hash(&sums), None);
}

#[test]
fn expected_hash_aceita_asterisco_antes_do_nome() {
    let b = hash64('b');
    for sums in [format!("{b}  *yt-dlp.exe\n"), format!("{b} *yt-dlp.exe\r\n")] {
        assert_eq!(expected_hash(&sums).as_deref(), Some(b.as_str()));
    }
}

#[test]
fn installed_escolhe_o_mais_novo_e_ignora_part() {
    let dir = temp_dir("installed");
    let old = dir.join("yt-dlp-aaa.exe");
    let new = dir.join("yt-dlp-bbb.exe");
    let part = dir.join("yt-dlp-ccc.exe.part");
    for path in [&old, &new, &part] {
        std::fs::write(path, b"x").unwrap();
    }
    set_age(&old, Duration::from_secs(7200));
    set_age(&new, Duration::from_secs(60));
    // Mais novo que os dois, mas é .part: não conta.
    set_age(&part, Duration::from_secs(1));
    assert_eq!(installed(&dir).as_deref(), Some(new.as_path()));
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn stale_sem_arquivo_e_com_arquivo_recem_criado() {
    let dir = temp_dir("stale");
    assert!(stale(&dir));
    std::fs::write(dir.join("conferido"), []).unwrap();
    assert!(!stale(&dir));
    // Data no futuro conta como velha.
    set_at(&dir.join("conferido"), SystemTime::now() + Duration::from_secs(3600));
    assert!(stale(&dir));
    std::fs::remove_dir_all(&dir).unwrap();
}

fn sha256_of(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = std::fs::File::open(path).unwrap();
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let read = file.read(&mut buffer).unwrap();
        if read == 0 {
            return hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
        }
        hasher.update(&buffer[..read]);
    }
}

#[test]
fn trusted_confere_o_nome_com_o_hash_do_conteudo() {
    let dir = temp_dir("trusted");
    let path = dir.join("yt-dlp-000000000000.exe");
    std::fs::write(&path, b"conteudo conhecido").unwrap();
    // Renomeia para os 12 primeiros hex do SHA-256 real do conteudo.
    let digest = sha256_of(&path);
    let renamed = dir.join(format!("yt-dlp-{}.exe", &digest[..12]));
    std::fs::rename(&path, &renamed).unwrap();
    assert!(trusted(&renamed));
    // Nome com hash errado devolve false.
    let wrong = dir.join("yt-dlp-ffffffffffff.exe");
    std::fs::write(&wrong, b"conteudo conhecido").unwrap();
    assert!(!trusted(&wrong));
    // Arquivo inexistente devolve false.
    assert!(!trusted(&dir.join("yt-dlp-123456789abc.exe")));
    std::fs::remove_dir_all(&dir).unwrap();
}

/// Manual (usa a internet): `cargo test --lib -- --ignored --nocapture baixa_de_verdade`.
#[test]
#[ignore = "usa a internet"]
fn baixa_de_verdade() {
    let dir = temp_dir("verdade");
    // Versão anterior e sobra de baixa interrompida.
    let old = dir.join("yt-dlp-000000000000.exe");
    std::fs::write(&old, b"x").unwrap();
    std::fs::write(dir.join("SHA2-256SUMS-1.part"), b"x").unwrap();
    set_age(&old, Duration::from_secs(3600));
    let (exe, first, second) = tauri::async_runtime::block_on(async {
        update(&dir).await?;
        let exe = installed(&dir).ok_or("exe não instalado".to_string())?;
        // Um vídeo pode estar abrindo com a anterior: ela só sai na conferência seguinte.
        assert!(old.is_file() && exe != old);
        let first = std::fs::metadata(&exe).map_err(|e| e.to_string())?.modified().map_err(|e| e.to_string())?;
        // A segunda vez não baixa de novo: só regrava `conferido`.
        update(&dir).await?;
        let second = std::fs::metadata(&exe).map_err(|e| e.to_string())?.modified().map_err(|e| e.to_string())?;
        Ok::<_, String>((exe, first, second))
    })
    .unwrap();
    assert!(!old.exists());
    assert_eq!(first, second, "a segunda chamada regravou o exe");
    // O nome leva os 12 primeiros hex do SHA-256 do exe.
    let digest = sha256_of(&exe);
    let stem = exe.file_stem().unwrap().to_string_lossy().into_owned();
    assert_eq!(&digest[..12], stem.strip_prefix("yt-dlp-").unwrap());
    // Não sobrou .part na pasta.
    let parts: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".part"))
        .collect();
    assert!(parts.is_empty(), "sobrou .part: {:?}", parts);
    std::fs::remove_dir_all(&dir).unwrap();
}
