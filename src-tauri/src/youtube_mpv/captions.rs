//! Legendas do próprio YouTube, para o mpv: lista vinda do yt-dlp e download do texto.
//! Os endereços têm o IP da pessoa: ficam aqui, a tela só recebe a chave e o nome.

use std::{sync::Mutex, time::Duration};

const MAX_CAPTIONS: usize = 40;
const MAX_BYTES: usize = 4 * 1024 * 1024;
const PREFIX: &str = "https://www.youtube.com/api/timedtext?";

#[derive(Clone, serde::Serialize)]
pub struct Caption {
    pub key: String,
    pub label: String,
    /// Gerada pelo reconhecimento de fala do YouTube.
    pub auto: bool,
    #[serde(skip)]
    url: String,
}

fn valid_url(url: &str) -> bool {
    url.len() < 8192 && url.starts_with(PREFIX) && url.bytes().all(|b| b > 0x20 && b < 0x7f)
}

fn valid_key(key: &str) -> bool {
    (2..=32).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn caption(key: &str, formats: &serde_json::Value, auto: bool) -> Option<Caption> {
    let formats = formats.as_array()?;
    let pick = |ext: &str| formats.iter().find(|item| item.get("ext").and_then(|x| x.as_str()) == Some(ext));
    let item = pick("json3").or_else(|| pick("vtt"))?;
    let url = item.get("url").and_then(|x| x.as_str()).filter(|url| valid_url(url))?;
    let key = key.strip_suffix("-orig").unwrap_or(key);
    if !valid_key(key) {
        return None;
    }
    let label = item.get("name").and_then(|x| x.as_str()).unwrap_or(key).chars().take(40).collect();
    Some(Caption { key: key.to_string(), label, auto, url: url.to_string() })
}

/// As feitas por pessoas primeiro; depois a automática no idioma original. As traduções
/// automáticas ficam de fora: o YouTube recusa ("muitos pedidos") e o app traduz no PC.
pub(super) fn parse(json: &str) -> Vec<Caption> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else { return Vec::new() };
    let entries = |name: &str| value.get(name).and_then(|x| x.as_object()).into_iter().flatten().collect::<Vec<_>>();
    let mut found: Vec<Caption> = entries("subtitles").into_iter()
        .filter_map(|(key, formats)| caption(key, formats, false))
        .take(MAX_CAPTIONS)
        .collect();
    for (key, formats) in entries("automatic_captions").into_iter().filter(|(key, _)| key.ends_with("-orig")) {
        if let Some(item) = caption(key, formats, true).filter(|item| !found.iter().any(|known| known.key == item.key)) {
            found.push(item);
        }
    }
    found
}

/// Do último vídeo aberto. Trocar de vídeo troca a lista.
static CURRENT: Mutex<Option<(String, Vec<Caption>)>> = Mutex::new(None);

pub(super) fn keep(video_id: &str, captions: Vec<Caption>) {
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some((video_id.to_string(), captions));
}

fn url_of(video_id: &str, key: &str) -> Option<String> {
    let guard = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
    let (id, captions) = guard.as_ref()?;
    captions.iter().find(|item| id == video_id && item.key == key).map(|item| item.url.clone())
}

/// Texto da legenda (`json3` ou WebVTT). Erros em código curto, sem o endereço.
#[tauri::command]
pub async fn youtube_mpv_caption(video_id: String, key: String) -> Result<String, String> {
    let url = url_of(&video_id, &key).ok_or("indisponivel")?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "falha")?;
    let mut response = client.get(url).send().await.map_err(|_| "falha")?;
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("limite".into());
    }
    if !response.status().is_success() {
        return Err("falha".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "falha")? {
        if body.len() + chunk.len() > MAX_BYTES {
            return Err("grande".into());
        }
        body.extend_from_slice(&chunk);
    }
    if body.is_empty() {
        return Err("vazia".into());
    }
    String::from_utf8(body).map_err(|_| "falha".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const JSON: &str = r#"{
        "subtitles": {
            "en": [{"ext":"vtt","url":"https://www.youtube.com/api/timedtext?f=vtt","name":"English"},
                   {"ext":"json3","url":"https://www.youtube.com/api/timedtext?f=json3","name":"English"}],
            "live_chat": [{"ext":"json","url":"https://www.youtube.com/live_chat"}],
            "de": [{"ext":"json3","url":"https://evil.example.com/api/timedtext?x"}]},
        "automatic_captions": {
            "en-orig": [{"ext":"json3","url":"https://www.youtube.com/api/timedtext?asr","name":"English (Original)"}],
            "ko-orig": [{"ext":"json3","url":"https://www.youtube.com/api/timedtext?ko","name":"Korean (Original)"}],
            "pt": [{"ext":"json3","url":"https://www.youtube.com/api/timedtext?tlang=pt","name":"Portuguese"}]}}"#;

    #[test]
    fn lista_as_originais_sem_repetir_idioma() {
        let found = parse(JSON);
        let keys: Vec<_> = found.iter().map(|item| (item.key.as_str(), item.auto)).collect();
        assert_eq!(keys, [("en", false), ("ko", true)]);
        assert!(found[0].url.ends_with("f=json3"));
        assert!(parse("nada").is_empty());
        assert!(parse(r#"{"subtitles":null}"#).is_empty());
    }

    #[test]
    fn a_tela_nao_recebe_o_endereco() {
        let sent = serde_json::to_string(&parse(JSON)).unwrap();
        assert!(!sent.contains("timedtext"));
    }

    #[test]
    fn so_entrega_as_do_video_atual() {
        keep("dQw4w9WgXcQ", parse(JSON));
        assert!(url_of("dQw4w9WgXcQ", "en").is_some());
        assert!(url_of("outroVideo1", "en").is_none());
        assert!(url_of("dQw4w9WgXcQ", "fr").is_none());
    }
}
