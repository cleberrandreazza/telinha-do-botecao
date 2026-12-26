//! Regras puras do encaixe do mpv com YouTube: validação de id/endereço,
//! montagem de opções e leitura da resposta do resolvedor. Sem rede nem processo.

pub(crate) fn valid_video_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(crate) fn valid_media_url(url: &str) -> bool {
    let n = url.len();
    if n == 0 || n >= 8192 {
        return false;
    }
    for b in url.as_bytes() {
        if *b <= 0x20 || *b == 0x7f {
            return false;
        }
    }
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let auth_end = rest
        .find(['/', '?', '#'])
        .unwrap_or(rest.len());
    let auth = &rest[..auth_end];
    if auth.is_empty() || auth.contains('@') {
        return false;
    }
    let (host, port) = match auth.find(':') {
        Some(i) => (&auth[..i], Some(&auth[i + 1..])),
        None => (auth, None),
    };
    if host.is_empty() || host.len() >= 256 {
        return false;
    }
    if let Some(p) = port {
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    if !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') {
        return false;
    }
    let host = host.to_ascii_lowercase();
    const DOMAIN: &str = "googlevideo.com";
    host == DOMAIN
        || (host.len() > DOMAIN.len() + 1
            && host.as_bytes()[host.len() - DOMAIN.len() - 1] == b'.'
            && host.ends_with(DOMAIN))
}

pub(crate) fn option_list_item(url: &str) -> String {
    url.replace(';', "%3B")
}

#[derive(Clone)]
pub(crate) struct Resolved {
    pub live: bool,
    pub video: String,
    pub audio: Option<String>,
    pub duration: Option<f64>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub codec: String,
    pub has_audio: bool,
    /// Bytes de cada arquivo, quando o YouTube diz (HLS não diz).
    pub video_size: Option<u64>,
    pub audio_size: Option<u64>,
}

// Debug sem os endereços: contêm o IP da pessoa.
impl std::fmt::Debug for Resolved {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Resolved")
            .field("live", &self.live)
            .field("video", &"<oculto>")
            .field("audio", &self.audio.as_ref().map(|_| "<oculto>"))
            .field("duration", &self.duration)
            .field("height", &self.height)
            .field("fps", &self.fps)
            .field("codec", &self.codec)
            .finish()
    }
}

fn opt_f64(v: &serde_json::Value, key: &str) -> Option<f64> {
    v.get(key).and_then(|x| x.as_f64())
}

fn opt_u32(v: &serde_json::Value, key: &str) -> Option<u32> {
    v.get(key).and_then(|x| x.as_u64()).and_then(|x| u32::try_from(x).ok())
}

pub(crate) fn parse_resolved(json: &str) -> Result<Resolved, &'static str> {
    let v: serde_json::Value = serde_json::from_str(json).map_err(|_| "resposta")?;
    let obj = v.as_object().ok_or("resposta")?;

    let is_live = obj.get("is_live").and_then(|x| x.as_bool()) == Some(true);
    let live_status = obj.get("live_status").and_then(|x| x.as_str());
    let live = is_live
        || matches!(
            live_status,
            Some("is_live") | Some("is_upcoming") | Some("post_live")
        );
    let duration = opt_f64(&v, "duration");

    if live {
        return Ok(Resolved {
            live: true,
            video: String::new(),
            audio: None,
            duration,
            height: None,
            fps: None,
            codec: String::new(),
            has_audio: false,
            video_size: None,
            audio_size: None,
        });
    }

    let formats = obj.get("requested_formats").and_then(|x| x.as_array());
    let size = |item: &serde_json::Value| item.get("filesize").and_then(|x| x.as_u64());
    let (video_url, audio_url, height, fps, codec, video_size, audio_size) = match formats {
        Some(items) => {
            let mut video: Option<&serde_json::Value> = None;
            let mut audio: Option<&serde_json::Value> = None;
            for item in items {
                let vcodec = item.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none");
                // Só `"none"` quer dizer sem som: nas faixas HLS o yt-dlp manda `null` (desconhecido).
                let acodec = item.get("acodec").and_then(|x| x.as_str()).unwrap_or("?");
                if vcodec != "none" && video.is_none() {
                    video = Some(item);
                } else if vcodec == "none" && acodec != "none" && audio.is_none() {
                    audio = Some(item);
                }
            }
            let video = video.ok_or("resposta")?;
            if items.len() > 1 && audio.is_none() {
                return Err("sem-som");
            }
            let url = video.get("url").and_then(|x| x.as_str()).ok_or("resposta")?;
            (
                url.to_string(),
                audio.and_then(|a| a.get("url").and_then(|x| x.as_str()).map(str::to_string)),
                opt_u32(video, "height"),
                opt_f64(video, "fps"),
                video
                    .get("vcodec")
                    .and_then(|x| x.as_str())
                    .unwrap_or("none")
                    .to_string(),
                size(video),
                audio.and_then(size),
            )
        }
        None => {
            let url = obj.get("url").and_then(|x| x.as_str()).ok_or("resposta")?;
            (
                url.to_string(),
                None,
                opt_u32(&v, "height"),
                opt_f64(&v, "fps"),
                obj.get("vcodec")
                    .and_then(|x| x.as_str())
                    .unwrap_or("none")
                    .to_string(),
                size(&v),
                None,
            )
        }
    };

    if !valid_media_url(&video_url) {
        return Err("endereco");
    }
    if let Some(a) = &audio_url {
        if !valid_media_url(a) {
            return Err("endereco");
        }
    }

    let muxed = formats.is_none() && obj.get("acodec").and_then(|x| x.as_str()) != Some("none");
    Ok(Resolved {
        live: false,
        has_audio: audio_url.is_some() || muxed,
        video_size,
        audio_size,
        video: video_url,
        audio: audio_url,
        duration,
        height,
        fps,
        codec,
    })
}

pub(crate) fn error_code(stderr: &str) -> &'static str {
    let s = stderr.to_ascii_lowercase();
    if s.contains("not a bot") {
        "robo"
    } else if s.contains("private video")
        || s.contains("unavailable")
        || s.contains("not available")
        || s.contains("removed")
    {
        "indisponivel"
    } else if s.contains("age") && s.contains("confirm") {
        "idade"
    } else if s.contains("429") {
        "limite"
    } else {
        "falha"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids() {
        assert!(valid_video_id("dQw4w9WgXcQ"));
        assert!(!valid_video_id("dQw4w9WgXc")); // 10
        assert!(!valid_video_id("dQw4w9WgXcQ1")); // 12
        assert!(!valid_video_id("dQw4w9WgXc!")); // caractere inválido
    }

    #[test]
    fn urls() {
        assert!(valid_media_url(
            "https://rr1---sn-abc.googlevideo.com/videoplayback?id=1&mime=video"
        ));
        assert!(valid_media_url("https://googlevideo.com/x"));
        assert!(valid_media_url("https://rr1.googlevideo.com:443/x"));
        assert!(!valid_media_url("https://evil.example.com/x"));
        assert!(!valid_media_url("http://rr1.googlevideo.com/x"));
        assert!(!valid_media_url("https://user@rr1.googlevideo.com/x"));
        assert!(!valid_media_url("https://rr1.googlevideo.com:abc/x"));
        assert!(!valid_media_url("https://xgooglevideo.com/x"));
        assert!(!valid_media_url("https://rr1.googlevideo.com/x y"));
    }

    #[test]
    fn option_item() {
        assert_eq!(option_list_item("https://a/b;c"), "https://a/b%3Bc");
    }

    #[test]
    fn resolved_pair() {
        let json = r#"{"is_live":false,"live_status":null,"duration":180.0,
            "requested_formats":[
              {"url":"https://rr1.googlevideo.com/v","vcodec":"vp9","acodec":"none","height":720,"fps":30.0},
              {"url":"https://rr1.googlevideo.com/a","vcodec":"none","acodec":"opus","filesize":3433755,"height":null,"fps":null}],
            "vcodec":"none","height":null,"fps":null}"#;
        let r = parse_resolved(json).unwrap();
        assert!(!r.live);
        assert_eq!(r.video, "https://rr1.googlevideo.com/v");
        assert_eq!(r.audio.as_deref(), Some("https://rr1.googlevideo.com/a"));
        assert_eq!(r.height, Some(720));
        assert_eq!(r.fps, Some(30.0));
        assert_eq!(r.codec, "vp9");
        assert_eq!(r.duration, Some(180.0));
        assert_eq!((r.video_size, r.audio_size), (None, Some(3_433_755)));
    }

    #[test]
    fn som_hls_sem_nome_do_codec_nao_se_perde() {
        let pair = |acodec: &str| format!(r#"{{"requested_formats":[
            {{"url":"https://rr1.googlevideo.com/v","vcodec":"vp9","acodec":"none"}},
            {{"url":"https://manifest.googlevideo.com/a","vcodec":"none","acodec":{acodec}}}]}}"#);
        let r = parse_resolved(&pair("null")).unwrap();
        assert_eq!(r.audio.as_deref(), Some("https://manifest.googlevideo.com/a"));
        assert!(r.has_audio);
        assert_eq!(parse_resolved(&pair("\"none\"")).unwrap_err(), "sem-som");
    }

    #[test]
    fn resolved_single_file() {
        let json = r#"{"is_live":false,"duration":60.0,"url":"https://rr2.googlevideo.com/f",
            "height":360,"fps":25.0,"vcodec":"h264","requested_formats":null}"#;
        let r = parse_resolved(json).unwrap();
        assert_eq!(r.video, "https://rr2.googlevideo.com/f");
        assert_eq!(r.audio, None);
        assert_eq!(r.codec, "h264");
    }

    #[test]
    fn resolved_live() {
        let json = r#"{"is_live":true,"live_status":"is_live","duration":null}"#;
        let r = parse_resolved(json).unwrap();
        assert!(r.live);
        assert!(r.video.is_empty());
        let json2 = r#"{"is_live":null,"live_status":"post_live"}"#;
        assert!(parse_resolved(json2).unwrap().live);
    }

    #[test]
    fn resolved_errors() {
        assert!(parse_resolved("não é json").is_err());
        assert!(parse_resolved(r#"{"is_live":false}"#).unwrap_err() == "resposta");
        assert!(
            parse_resolved(r#"{"is_live":false,"url":"https://evil.com/x"}"#).unwrap_err()
                == "endereco"
        );
    }

    #[test]
    fn debug_oculta_endereco() {
        let json = r#"{"is_live":false,"url":"https://rr1.googlevideo.com/segredo"}"#;
        let r = parse_resolved(json).unwrap();
        let d = format!("{r:?}");
        assert!(!d.contains("googlevideo.com"));
        assert!(d.contains("<oculto>"));
    }

    #[test]
    fn codigos_de_erro() {
        assert_eq!(error_code("ERROR: not a bot"), "robo");
        assert_eq!(error_code("private video"), "indisponivel");
        assert_eq!(error_code("video unavailable"), "indisponivel");
        assert_eq!(error_code("not available in your country"), "indisponivel");
        assert_eq!(error_code("video removed"), "indisponivel");
        assert_eq!(error_code("confirm your age"), "idade");
        assert_eq!(error_code("HTTP 429"), "limite");
        assert_eq!(error_code("boom"), "falha");
    }
}
