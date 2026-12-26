//! Encaixe do mpv com YouTube: resolve o vídeo com yt-dlp (process.rs),
//! guarda o resultado por até 5 min e entrega ao player (native_mpv.rs).

pub(crate) mod captions;
pub(crate) mod link;
mod heights;
mod probe;
mod process;
mod tool;

use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

/// Argumentos do yt-dlp (pura). Altura fora de 144..=2160 vira 1080.
pub(super) fn tool_args(id: &str, max_height: u32) -> Vec<String> {
    let height = if (144..=2160).contains(&max_height) { max_height } else { 1080 };
    let format = format!("bv*[height<={height}][vcodec!^=av01]+ba/bv*[height<={height}]+ba/b");
    vec![
        "--no-config".to_string(),
        "--no-playlist".to_string(),
        "--no-warnings".to_string(),
        "--no-js-runtimes".to_string(),
        "--socket-timeout".to_string(),
        "8".to_string(),
        "-f".to_string(),
        format,
        "--print".to_string(),
        "%(.{is_live,live_status,duration,url,height,fps,vcodec,acodec,filesize,requested_formats,subtitles,automatic_captions})j".to_string(),
        // Segunda linha do stdout: alturas disponíveis (ver `heights`).
        "--print".to_string(),
        "%(formats.:.{height,vcodec})j".to_string(),
        "--".to_string(),
        format!("https://www.youtube.com/watch?v={id}"),
    ]
}

#[derive(serde::Serialize)]
pub struct YoutubeResolved {
    pub live: bool,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub codec: String,
    /// O vídeo tem som: sem faixa de áudio no mpv, algo falhou.
    pub audio: bool,
    pub captions: Vec<captions::Caption>,
    /// Alturas que o YouTube oferece (do maior para o menor). Vazio na live.
    pub heights: Vec<u32>,
}

struct Stored {
    id: String,
    resolved: link::Resolved,
    at: Instant,
}

static STORED: Mutex<Option<Stored>> = Mutex::new(None);

fn store(stored: Stored) {
    let mut guard = STORED.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(stored);
}

/// Retira o guardado se for do mesmo id e tiver menos de 5 min.
pub(crate) fn take(id: &str) -> Option<link::Resolved> {
    let mut guard = STORED.lock().unwrap_or_else(|e| e.into_inner());
    let stored = guard.as_ref()?;
    if stored.id != id || stored.at.elapsed() >= Duration::from_secs(300) {
        return None;
    }
    guard.take().map(|stored| stored.resolved)
}

/// Endereços que tocam até o fim. Recusados pelo YouTube, pede outros (ver `probe`).
async fn resolve(exe: &std::path::Path, args: &[String]) -> Result<(link::Resolved, Vec<captions::Caption>, Vec<u32>), String> {
    for _ in 0..probe::ATTEMPTS {
        let (exe, args) = (exe.to_path_buf(), args.to_vec());
        let out = tauri::async_runtime::spawn_blocking(move || process::run_tool(&exe, &args, Duration::from_secs(10)))
            .await
            .map_err(|_| "falha".to_string())??;
        if !out.ok {
            return Err(link::error_code(&out.stderr).to_string());
        }
        // Primeira linha: dados do vídeo. Segunda: alturas.
        let text = out.stdout.trim();
        let first = text.lines().next().unwrap_or("");
        let resolved = link::parse_resolved(first)?;
        if resolved.live || probe::playable(&resolved).await {
            return Ok((resolved, captions::parse(first), heights::parse_heights(text.lines().nth(1).unwrap_or(""))));
        }
    }
    Err("recusado".to_string())
}

#[tauri::command]
pub async fn youtube_mpv_resolve(
    app: tauri::AppHandle,
    video_id: String,
    max_height: u32,
) -> Result<YoutubeResolved, String> {
    if !link::valid_video_id(&video_id) {
        return Err("indisponivel".to_string());
    }
    let exe = tool::wait_ready(&app).await?;
    let (resolved, found, heights) = match resolve(&exe, &tool_args(&video_id, max_height)).await {
        Ok(ok) => ok,
        Err(error) => {
            if error == "falha" {
                // O YouTube pode ter mudado: a versão nova do yt-dlp já pode ter o conserto.
                let app = app.clone();
                tauri::async_runtime::spawn(async move { let _ = tool::ensure(&app, true).await; });
            }
            return Err(error);
        }
    };
    if resolved.live {
        // Live não fica guardado; limpa o guardado do mesmo id.
        let mut guard = STORED.lock().unwrap_or_else(|e| e.into_inner());
        if guard.as_ref().is_some_and(|s| s.id == video_id) {
            *guard = None;
        }
        return Ok(YoutubeResolved { live: true, height: None, fps: None, codec: String::new(), audio: false, captions: Vec::new(), heights: Vec::new() });
    }
    captions::keep(&video_id, found.clone());
    store(Stored { id: video_id.clone(), resolved: resolved.clone(), at: Instant::now() });
    Ok(YoutubeResolved {
        live: false,
        height: resolved.height,
        fps: resolved.fps,
        codec: resolved.codec,
        audio: resolved.has_audio,
        captions: found,
        heights,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn args_pura() {
        let args = tool_args("dQw4w9WgXcQ", 720);
        assert!(args.contains(&"--no-config".to_string()));
        assert!(args.contains(&"--no-js-runtimes".to_string()));
        assert!(args.contains(&"bv*[height<=720][vcodec!^=av01]+ba/bv*[height<=720]+ba/b".to_string()));
        assert_eq!(args.last().unwrap(), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        // Segundo --print: alturas disponíveis, em linha própria.
        assert!(args.windows(2).any(|pair| pair[0] == "--print" && pair[1] == "%(formats.:.{height,vcodec})j"));
        // Altura fora da faixa vira 1080.
        let args = tool_args("dQw4w9WgXcQ", 100);
        assert!(args.contains(&"bv*[height<=1080][vcodec!^=av01]+ba/bv*[height<=1080]+ba/b".to_string()));
    }

    #[test]
    fn take_guardado() {
        let resolved = link::Resolved {
            live: false,
            video: "https://rr1.googlevideo.com/v".to_string(),
            audio: None,
            duration: None,
            height: None,
            fps: None,
            codec: "vp9".to_string(),
            has_audio: true,
            video_size: None,
            audio_size: None,
        };
        // Retira uma vez só.
        store(Stored { id: "take1test01".to_string(), resolved: resolved.clone(), at: Instant::now() });
        assert!(take("take1test01").is_some());
        assert!(take("take1test01").is_none());
        // Id diferente não retira.
        store(Stored { id: "take2test01".to_string(), resolved, at: Instant::now() });
        assert!(take("outraCoisa1").is_none());
        assert!(take("take2test01").is_some());
    }

    /// Manual (usa a internet): `TELINHA_YTDLP=<yt-dlp.exe> cargo test --lib -- --ignored youtube_de_verdade`.
    #[test]
    #[ignore = "precisa do yt-dlp e da internet"]
    fn youtube_de_verdade() {
        let exe = PathBuf::from(std::env::var("TELINHA_YTDLP").expect("TELINHA_YTDLP"));
        let id = "dQw4w9WgXcQ";
        let (resolved, found, heights) = tauri::async_runtime::block_on(resolve(&exe, &tool_args(id, 1080))).unwrap();
        assert!(!heights.is_empty());
        assert!(resolved.has_audio && resolved.audio.is_some() && resolved.audio_size.is_some());
        assert!(tauri::async_runtime::block_on(probe::playable(&resolved)));
        assert!(found.iter().any(|item| item.key == "pt-BR"));
        captions::keep(id, found);
        for key in ["en", "pt-BR"] {
            let text = tauri::async_runtime::block_on(captions::youtube_mpv_caption(id.into(), key.into())).unwrap();
            println!("{key}: {} bytes, json {}", text.len(), text.starts_with('{'));
            assert!(text.len() > 500);
        }
    }
}
