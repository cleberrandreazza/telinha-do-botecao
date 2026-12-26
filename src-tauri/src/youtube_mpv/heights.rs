//! Alturas de vídeo disponíveis, lidas da segunda linha do `--print` do yt-dlp (pura).

/// Lista de `{height, vcodec}`. Sem vídeo, sem altura ou linha inválida = lista vazia.
/// Ignora áudio (vcodec "none" ou ausente), altura fora de 144..=2160 e AV1 (o `tool_args` também o evita).
/// Sem repetição, do maior para o menor.
pub(super) fn parse_heights(line: &str) -> Vec<u32> {
    let Ok(serde_json::Value::Array(formats)) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
        return Vec::new();
    };
    let mut heights: Vec<u32> = formats
        .iter()
        .filter_map(|format| {
            let vcodec = format.get("vcodec").and_then(|v| v.as_str())?;
            if vcodec == "none" || vcodec.starts_with("av01") {
                return None;
            }
            let height = format.get("height").and_then(|v| v.as_u64())?;
            u32::try_from(height).ok().filter(|h| (144..=2160).contains(h))
        })
        .collect();
    heights.sort_unstable_by(|a, b| b.cmp(a));
    heights.dedup();
    heights
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alturas_ordenadas_sem_repetir() {
        let line = r#"[{"vcodec":"none"},{"height":144,"vcodec":"avc1.4D400B"},{"height":720,"vcodec":"vp9"},{"height":720,"vcodec":"avc1.64001F"},{"height":1080,"vcodec":"vp09.00.40.08"}]"#;
        assert_eq!(parse_heights(line), vec![1080, 720, 144]);
    }

    #[test]
    fn ignora_audio_av01_e_fora_da_faixa() {
        let line = r#"[{"height":2160,"vcodec":"av01.0.12M.08"},{"height":2160,"vcodec":"vp9"},{"height":100,"vcodec":"vp9"},{"height":4320,"vcodec":"vp9"},{"height":480},{"height":480,"vcodec":null},{"height":"720","vcodec":"vp9"},{"height":240,"vcodec":"none"}]"#;
        assert_eq!(parse_heights(line), vec![2160]);
    }

    #[test]
    fn vertical_passa_sem_tratamento_especial() {
        let line = r#"[{"height":1920,"vcodec":"vp9"},{"height":1280,"vcodec":"vp9"}]"#;
        assert_eq!(parse_heights(line), vec![1920, 1280]);
    }

    #[test]
    fn linha_invalida_vira_vazia() {
        assert!(parse_heights("").is_empty());
        assert!(parse_heights("NA").is_empty());
        assert!(parse_heights(r#"{"height":720,"vcodec":"vp9"}"#).is_empty());
        assert!(parse_heights("[1,2").is_empty());
        assert!(parse_heights("[]").is_empty());
    }
}
