//! Busca o spec da sprite sheet na watch page. O parse fica no cliente.
//! Só `https://www.youtube.com/watch?v=` mais um ID de 11 caracteres.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use parking_lot::Mutex;
use reqwest::redirect::Policy;

const SPEC_MARK: &str = "\"playerStoryboardSpecRenderer\"";
const BODY_LIMIT: usize = 3_000_000;
const HIT_TTL: Duration = Duration::from_secs(600);
const MISS_TTL: Duration = Duration::from_secs(60);
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

struct CachedSpec {
    at: Instant,
    spec: Option<String>,
}

fn cache() -> &'static Mutex<HashMap<String, CachedSpec>> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<String, CachedSpec>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn youtube_host(host: &str) -> bool {
    matches!(
        host,
        "www.youtube.com" | "youtube.com" | "m.youtube.com" | "consent.youtube.com"
    )
}

fn decode_json_string(input: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = input.chars();
    while let Some(ch) = chars.next() {
        if ch == '"' {
            return Some(out);
        }
        if ch != '\\' {
            out.push(ch);
            if out.len() > 8000 {
                return None;
            }
            continue;
        }
        match chars.next()? {
            '"' => out.push('"'),
            '\\' => out.push('\\'),
            '/' => out.push('/'),
            'n' => out.push('\n'),
            'u' => {
                let hex: String = chars.by_ref().take(4).collect();
                if hex.len() != 4 {
                    return None;
                }
                let code = u32::from_str_radix(&hex, 16).ok()?;
                out.push(char::from_u32(code)?);
            }
            other => out.push(other),
        }
        if out.len() > 8000 {
            return None;
        }
    }
    None
}

/// O renderer de live não contém este nome. A janela cobre o spec inteiro e para no fim dele.
pub fn extract_storyboard_spec(html: &str) -> Option<String> {
    let mut from = 0;
    while let Some(relative) = html[from..].find(SPEC_MARK) {
        let at = from + relative;
        let end = (at + SPEC_MARK.len() + 8000).min(html.len());
        let slice = &html[at..end];
        if let Some(spec_at) = slice.find("\"spec\"") {
            let after = &slice[spec_at + 6..];
            if let Some(colon) = after.find(':') {
                if colon <= 8 {
                    let rest = after[colon + 1..].trim_start();
                    if let Some(raw) = rest.strip_prefix('"') {
                        if let Some(spec) = decode_json_string(raw) {
                            if spec.contains('|') && spec.starts_with("https://i.ytimg.com/sb/") {
                                return Some(spec);
                            }
                        }
                    }
                }
            }
        }
        from = at + SPEC_MARK.len();
        if from >= html.len() {
            break;
        }
    }
    None
}

fn cached(video_id: &str) -> Option<Option<String>> {
    let guard = cache().lock();
    let entry = guard.get(video_id)?;
    let ttl = if entry.spec.is_some() { HIT_TTL } else { MISS_TTL };
    if entry.at.elapsed() > ttl {
        return None;
    }
    Some(entry.spec.clone())
}

fn store(video_id: &str, spec: Option<String>) {
    let mut guard = cache().lock();
    if guard.len() > 64 {
        guard.clear();
    }
    guard.insert(
        video_id.to_string(),
        CachedSpec {
            at: Instant::now(),
            spec,
        },
    );
}

async fn fetch_spec(video_id: &str) -> Option<String> {
    let url = format!("https://www.youtube.com/watch?v={video_id}");
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(4))
        .redirect(Policy::custom(|attempt| {
            match attempt.url().host_str() {
                Some(host) if youtube_host(host) => attempt.follow(),
                _ => attempt.stop(),
            }
        }))
        .build()
        .ok()?;
    let response = client
        .get(url)
        .header("Accept", "text/html,application/xhtml+xml")
        .header("Accept-Language", "en")
        .header("Cookie", "SOCS=CAI")
        .send()
        .await
        .ok()?;
    let final_host = response.url().host_str().unwrap_or("");
    if !response.status().is_success() || !youtube_host(final_host) {
        return None;
    }
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.ok()?;
        if body.len() >= BODY_LIMIT {
            break;
        }
        let room = BODY_LIMIT - body.len();
        if chunk.len() > room {
            body.extend_from_slice(&chunk[..room]);
            break;
        }
        body.extend_from_slice(&chunk);
    }
    let html = String::from_utf8_lossy(&body);
    extract_storyboard_spec(&html)
}

#[tauri::command]
pub async fn youtube_storyboard_spec(video_id: String) -> Result<Option<String>, String> {
    if !valid_video_id(&video_id) {
        return Ok(None);
    }
    if let Some(hit) = cached(&video_id) {
        return Ok(hit);
    }
    let spec = fetch_spec(&video_id).await;
    store(&video_id, spec.clone());
    Ok(spec)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_id_is_eleven_url_safe_chars() {
        assert!(valid_video_id("dQw4w9WgXcQ"));
        assert!(!valid_video_id("curto"));
        assert!(!valid_video_id("dQw4w9WgXcQ<script>"));
        assert!(!valid_video_id("https://evil.test"));
    }

    #[test]
    fn extract_skips_live_renderer_and_unescapes() {
        let html = r#"{"playerLiveStoryboardSpecRenderer":{"spec":"https://i.ytimg.com/sb/live/storyboard3_L$L/$N.jpg|48#27#1#1#1#0#default#x"},"playerStoryboardSpecRenderer":{"recommendedLevel":2,"spec":"https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L$L/$N.jpg?sqp=abc\u0026x=1|160#90#10#5#5#1000#M$M#rs$SIG"}}"#;
        assert_eq!(
            extract_storyboard_spec(html).as_deref(),
            Some("https://i.ytimg.com/sb/dQw4w9WgXcQ/storyboard3_L$L/$N.jpg?sqp=abc&x=1|160#90#10#5#5#1000#M$M#rs$SIG")
        );
        assert!(extract_storyboard_spec("sem spec").is_none());
    }
}
