//! Confere se o YouTube entrega o arquivo inteiro antes de tocar.
//!
//! Medido em 2026-12-25: em cerca de 1 a cada 5 aberturas os endereços só valem para o começo do
//! arquivo (o resto responde 403), e o vídeo tocava mudo ou parava. Ler o fim do arquivo separou
//! os dois casos em 36 de 36 aberturas. Endereços novos costumam resolver.

use super::link::{valid_media_url, Resolved};
use std::time::Duration;

/// Quantas vezes pedir endereços antes de deixar para o player oficial.
pub(super) const ATTEMPTS: usize = 3;
const TAIL: u64 = 1024;

fn tail_range(size: u64) -> Option<String> {
    (size > 0).then(|| format!("bytes={}-{}", size.saturating_sub(TAIL), size - 1))
}

async fn refused(client: &reqwest::Client, url: &str, size: Option<u64>) -> bool {
    // Sem tamanho (HLS) não há fim para conferir.
    let Some(range) = size.and_then(tail_range) else { return false };
    if !valid_media_url(url) {
        return true;
    }
    // Só a recusa clara conta: rede lenta ou outra resposta ficam para o mpv decidir.
    matches!(client.get(url).header("Range", range).send().await, Ok(response) if response.status() == reqwest::StatusCode::FORBIDDEN)
}

pub(super) async fn playable(resolved: &Resolved) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
    else {
        return true;
    };
    let video = refused(&client, &resolved.video, resolved.video_size);
    let audio = async {
        match &resolved.audio {
            Some(url) => refused(&client, url, resolved.audio_size).await,
            None => false,
        }
    };
    let (video, audio) = tokio::join!(video, audio);
    !video && !audio
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pede_so_o_fim_do_arquivo() {
        assert_eq!(tail_range(10_000).as_deref(), Some("bytes=8976-9999"));
        assert_eq!(tail_range(10).as_deref(), Some("bytes=0-9"));
        assert_eq!(tail_range(0), None);
    }
}
