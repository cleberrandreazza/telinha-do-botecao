//! Disco dos torrents da watch party: saber se o filme cabe antes de baixar.

use std::fs;
use std::path::Path;

/// Folga que o filme não pode ocupar: disco zerado também derruba o Windows.
pub const DISK_RESERVE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Apaga a pasta só se ninguém estiver com um arquivo dela aberto. No Windows, apagar arquivo
/// aberto dá certo: o nome some na hora, mas o espaço fica preso em `$Extend\$Deleted` até o dono
/// fechar, e o torrent segue baixando num arquivo que ninguém vê.
pub fn remove_unused(path: &Path) -> bool {
    if in_use(path) {
        return false;
    }
    let removed = if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) };
    removed.is_ok() || !path.exists()
}

#[cfg(windows)]
fn in_use(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    if path.is_dir() {
        return fs::read_dir(path).is_ok_and(|entries| entries.flatten().any(|entry| in_use(&entry.path())));
    }
    // ERROR_SHARING_VIOLATION: outro handle aberto, deste processo ou de outro.
    fs::OpenOptions::new().read(true).share_mode(0).open(path).is_err_and(|err| err.raw_os_error() == Some(32))
}

#[cfg(not(windows))]
fn in_use(_path: &Path) -> bool {
    false
}

/// O filme inteiro vai para o disco. Sem espaço, o motor para em erro no meio e nada mais abre:
/// melhor recusar antes. `kept` é o que já está gravado; `reclaimable`, o que será apagado.
pub fn check_disk_room(len: u64, kept: u64, free: u64, reclaimable: u64) -> Result<(), String> {
    let needed = len.saturating_sub(kept).saturating_add(DISK_RESERVE_BYTES);
    if needed <= free.saturating_add(reclaimable) {
        return Ok(());
    }
    Err(format!("sem espaço no disco: o arquivo tem {} GB e há {} GB livres", gigabytes(len), gigabytes(free)))
}

fn gigabytes(bytes: u64) -> String {
    format!("{:.1}", bytes as f64 / (1024.0 * 1024.0 * 1024.0)).replace('.', ",")
}

/// Espaço ocupado de verdade: arquivo esparso declara o tamanho todo sem ocupar.
pub fn allocated_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::metadata(path) else { return 0 };
    if meta.is_dir() {
        let Ok(entries) = fs::read_dir(path) else { return 0 };
        return entries.flatten().map(|entry| allocated_bytes(&entry.path())).sum();
    }
    allocated_file(path).unwrap_or_else(|| meta.len())
}

#[cfg(windows)]
fn allocated_file(path: &Path) -> Option<u64> {
    use windows::Win32::Foundation::{GetLastError, SetLastError, NO_ERROR};
    use windows::Win32::Storage::FileSystem::{GetCompressedFileSizeW, INVALID_FILE_SIZE};
    let mut high = 0u32;
    let low = unsafe {
        SetLastError(NO_ERROR);
        GetCompressedFileSizeW(&windows::core::HSTRING::from(path), Some(&mut high))
    };
    if low == INVALID_FILE_SIZE && unsafe { GetLastError() } != NO_ERROR {
        return None;
    }
    Some((u64::from(high) << 32) | u64::from(low))
}

#[cfg(not(windows))]
fn allocated_file(path: &Path) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|meta| meta.blocks() * 512)
}

/// `None` quando o sistema não diz: aí ninguém é recusado.
#[cfg(windows)]
pub fn free_bytes(dir: &Path) -> Option<u64> {
    let mut free = 0u64;
    unsafe {
        windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(&windows::core::HSTRING::from(dir), Some(&mut free), None, None)
    }
    .ok()?;
    Some(free)
}

#[cfg(not(windows))]
pub fn free_bytes(_dir: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, SeekFrom, Write};

    const GB: u64 = 1024 * 1024 * 1024;

    #[cfg(windows)]
    #[test]
    fn pasta_com_filme_aberto_nao_e_apagada() {
        let dir = std::env::temp_dir().join(format!("telinha-aberto-{}", std::process::id()));
        fs::create_dir_all(dir.join("Filme")).unwrap();
        let movie = dir.join("Filme").join("filme.mkv");
        fs::write(&movie, b"dados").unwrap();
        // Como o librqbit abre: leitura e escrita, compartilhando tudo, inclusive apagar.
        let open = fs::OpenOptions::new().read(true).write(true).open(&movie).unwrap();
        assert!(!remove_unused(&dir));
        assert!(movie.exists());
        drop(open);
        assert!(remove_unused(&dir));
        assert!(!dir.exists());
    }

    #[test]
    fn filme_maior_que_o_disco_e_recusado_antes_de_baixar() {
        // Caso real de 24/12/2026: 141,7 GB com 18,6 GB livres parava aos 5 min de filme.
        let err = check_disk_room(141_689_763_896, 0, 18 * GB, 0).unwrap_err();
        assert_eq!(err, "sem espaço no disco: o arquivo tem 132,0 GB e há 18,0 GB livres");
        assert!(check_disk_room(10 * GB, 0, 18 * GB, 0).is_ok());
        // Precisa sobrar a folga.
        assert!(check_disk_room(17 * GB, 0, 18 * GB, 0).is_err());
        // Já baixado e o filme anterior (que será apagado) contam a favor.
        assert!(check_disk_room(40 * GB, 30 * GB, 18 * GB, 0).is_ok());
        assert!(check_disk_room(40 * GB, 0, 18 * GB, 30 * GB).is_ok());
    }

    /// Só o tempo importa: 20 GB sobre arquivo de 0 byte levavam ~8 s de SHA-1.
    #[tokio::test(flavor = "multi_thread")]
    async fn torrent_novo_abre_sem_conferir_o_filme_inteiro() {
        use librqbit::{AddTorrent, AddTorrentOptions, Session, SessionOptions};
        let dir = std::env::temp_dir().join(format!("telinha-conferir-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (piece, count) = (16 * 1024 * 1024u64, 1280usize);
        let mut torrent = format!("d8:announce4:none4:infod6:lengthi{}e4:name9:filme.mkv12:piece lengthi{piece}e6:pieces{}:", piece * count as u64, count * 20).into_bytes();
        torrent.extend(std::iter::repeat(9u8).take(count * 20));
        torrent.extend(b"ee");
        let session = Session::new_with_opts(dir.clone(), SessionOptions { disable_dht: true, disable_dht_persistence: true, ..Default::default() }).await.unwrap();
        let options = AddTorrentOptions { paused: true, overwrite: true, output_folder: Some(dir.join("filme").to_string_lossy().into_owned()), ..Default::default() };
        let began = std::time::Instant::now();
        let handle = session.add_torrent(AddTorrent::from_bytes(torrent), Some(options)).await.unwrap().into_handle().unwrap();
        handle.wait_until_initialized().await.unwrap();
        assert!(began.elapsed().as_secs_f64() < 2.0, "conferiu o arquivo inteiro: {:?}", began.elapsed());
        assert_eq!(handle.stats().progress_bytes, 0);
        session.stop().await;
        drop((handle, session));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn espaco_ocupado_ignora_o_tamanho_declarado_do_esparso() {
        let dir = std::env::temp_dir().join(format!("telinha-disco-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("filme.mkv"), b"").unwrap();
        crate::party_local::prepare_sparse_torrent_file(&dir, Path::new("filme.mkv"), 100 * GB).unwrap();
        let mut file = fs::OpenOptions::new().write(true).open(dir.join("filme.mkv")).unwrap();
        file.seek(SeekFrom::Start(50 * GB)).unwrap();
        file.write_all(&vec![7u8; 1024 * 1024]).unwrap();
        file.sync_all().unwrap();
        drop(file);
        let used = allocated_bytes(&dir);
        assert!((1024 * 1024..64 * 1024 * 1024).contains(&used), "{used}");
        assert!(free_bytes(&dir).unwrap() > 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
