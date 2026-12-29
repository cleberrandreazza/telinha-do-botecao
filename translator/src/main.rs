//! Tradutor local de legendas. Fala JSON por linha com o app:
//! entra `{"id":1,"lines":["Hello."]}`, sai `{"id":1,"lines":["Olá."]}` ou `{"id":1,"error":"…"}`.
//! A primeira linha da saída é `{"ready":true}`, depois de o modelo carregar.
//! Uso: `telinha-tradutor <pasta do modelo> [threads]`. Termina quando a entrada fecha.
#![forbid(unsafe_code)]

use ct2rs::{ComputeType, Config, Tokenizer, TranslationOptions, Translator};
use sentencepiece::SentencePieceProcessor;
use std::io::{BufRead, Write};

mod text;

/// Português do Brasil no Opus-MT (`por` é o de Portugal).
const TARGET: &str = ">>pob<<";
const MAX_LINES: usize = 512;

/// O modelo espera o idioma de destino antes do texto e o fim de frase depois.
struct Brazilian {
    source: SentencePieceProcessor,
    target: SentencePieceProcessor,
}

impl Tokenizer for Brazilian {
    fn encode(&self, input: &str) -> anyhow::Result<Vec<String>> {
        let mut tokens: Vec<String> = self.source.encode(input)?.into_iter().map(|piece| piece.piece).collect();
        tokens.retain(|token| token != "</s>");
        tokens.insert(0, TARGET.to_string());
        tokens.push("</s>".to_string());
        Ok(tokens)
    }

    fn decode(&self, tokens: Vec<String>) -> anyhow::Result<String> {
        let known_word = |word: &str| self.target.piece_to_id(word).ok().flatten().is_some();
        let repairs = text::plan_unknown_repairs(&tokens, known_word);
        if !repairs.iter().any(Option::is_some) {
            return Ok(self.target.decode_pieces(&tokens)?);
        }
        // Sem marcador livre, decodifica como antes em vez de arriscar trocar o caractere errado.
        let Some(sentinel) = text::SENTINELS.into_iter().find(|sentinel| tokens.iter().all(|token| !token.contains(*sentinel))) else {
            return Ok(self.target.decode_pieces(&tokens)?);
        };
        let mut marked = tokens;
        let letters = text::apply_unknown_repairs(&mut marked, &repairs, sentinel);
        let decoded = self.target.decode_pieces(&marked)?;
        Ok(text::splice_repairs(&decoded, sentinel, &letters))
    }
}

#[derive(serde::Deserialize)]
struct Request {
    id: u64,
    lines: Vec<String>,
}

#[derive(serde::Serialize)]
struct Reply {
    id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    lines: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn run() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let model = args.next().ok_or_else(|| anyhow::anyhow!("falta a pasta do modelo"))?;
    let threads = args.next().and_then(|value| value.parse().ok()).unwrap_or(2usize).clamp(1, 16);
    let dir = std::path::Path::new(&model);
    let tokenizer = Brazilian {
        source: SentencePieceProcessor::open(dir.join("source.spm"))?,
        target: SentencePieceProcessor::open(dir.join("target.spm"))?,
    };
    // Uma réplica por thread, todas com os mesmos pesos: cada uma traduz um lote.
    let config = Config { compute_type: ComputeType::INT8, num_threads_per_replica: 1, device_indices: vec![0; threads], ..Default::default() };
    let translator = Translator::with_tokenizer(dir, tokenizer, &config)?;
    let options = TranslationOptions { beam_size: 2, max_batch_size: 8, ..Default::default() };

    let mut output = std::io::stdout().lock();
    writeln!(output, "{{\"ready\":true}}")?;
    output.flush()?;
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let request: Request = serde_json::from_str(&line)?;
        let result = if request.lines.len() > MAX_LINES {
            Err(anyhow::anyhow!("linhas demais num pedido"))
        } else if request.lines.is_empty() {
            Ok(Vec::new())
        } else {
            let prepared: Vec<_> = request.lines.iter().map(|line| text::fold_source(line)).collect();
            let sources: Vec<&str> = prepared.iter().map(|(folded, _)| folded.as_str()).collect();
            translator.translate_batch(&sources, &options, None).map(|all| {
                all.into_iter()
                    .zip(&prepared)
                    .map(|((translated, _), (_, pairs))| text::restore_source_words(&translated, pairs))
                    .collect()
            })
        };
        let reply = match result {
            Ok(lines) => Reply { id: request.id, lines: Some(lines), error: None },
            Err(error) => Reply { id: request.id, lines: None, error: Some(error.to_string()) },
        };
        writeln!(output, "{}", serde_json::to_string(&reply)?)?;
        output.flush()?;
    }
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("telinha-tradutor: {error:#}");
        std::process::exit(1);
    }
}
