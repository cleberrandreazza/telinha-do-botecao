//! Ponto de encaixe do vídeo no Linux: captura nativa (PipeWire) + encoder (NVENC).
//!
//! No Linux este arquivo ocupa o lugar de `convert.rs` (mod.rs faz o `#[path]`), então
//! `encode.rs` e `webrtc.rs` usam o mesmo `convert::Gpu` e `convert::Converted` nos dois
//! sistemas. Hoje tudo devolve `VIDEO_UNAVAILABLE`: nenhum panic, nenhuma métrica inventada.
//!
//! ## Contrato
//!
//! **Abrir a fonte.** `session_linux::run_in_room` roda na thread `native-stream` (criada
//! por `host::start`). Chama `open_source(&SourceRequest)` **uma vez** no boot, com a fonte
//! que o app escolheu (`kind` = "monitor" ou "janela", `source_id`), a altura alvo (720 ou
//! 1080) e o fps. Erro aqui volta ao app como erro de `start_native_transmission`, e o app
//! segue no modo do navegador.
//!
//! **Quem chama o quê.** Só o laço de encode de `webrtc.rs` (`encode_frames`) chama
//! `VideoSource::next_frame(wait)`, e só enquanto há espectador. `wait` é um teto: a fonte
//! nunca pode bloquear sem prazo. Sem quadro novo dentro de `wait`, devolve `Ok(None)` e o
//! laço segue (a tela parada reaproveita o último quadro, como no Windows).
//!
//! **Threads da fonte.** A fonte tem as próprias threads de captura (PipeWire). Elas
//! entregam ao laço por uma fila de tamanho 1 que guarda só o quadro mais novo, como o
//! `latest` do WGC no Windows. Nenhuma thread da captura chama o encoder.
//!
//! **Dois modos de entrega** (`VideoSource::delivery`):
//! - `Delivery::Slot`: a fonte entrega um `Converted` (NV12 já num slot do `Gpu`). O encode
//!   é o `LiveEncode::encode_frame(gpu, slot, FrameAction)`, igual ao Windows.
//! - `Delivery::Encoded`: a fonte entrega `EncodedFrame` (H.264 Annex B) já codificado
//!   pelo NVENC. O `LiveEncode` devolvido por `open_encoder` ignora o slot e devolve o
//!   quadro pronto. O laço continua recebendo `FrameAction` (bitrate, IDR, `cap_qp`).
//!
//! **Troca de fonte** (`switch`): o app pede por `switch_native_capture`. A thread da sessão
//! chama `switch`; o encoder NÃO é reaberto e o primeiro quadro novo já vem da fonte nova.
//! Se a fonte nova não abre, a anterior continua e o erro volta ao app.
//!
//! **Troca de resolução** (`set_target_height`): vale no próximo quadro. O encoder é
//! reaberto com IDR, sem derrubar espectadores (mesmo comportamento do Windows).
//!
//! **Encoder.** `open_encoder` é o único ponto de abertura. Ele recebe o mesmo que
//! `open_one_encoder` do Windows. A ordem NVENC → fallback fica em `webrtc.rs`.
//!
//! **Parada.** `VideoSource::stop` encerra as threads da captura e solta os quadros. Chamado
//! ao sair de `run_in_room` ou ao trocar de fonte que falhou.
//!
//! **Métricas.** Quem produz `Converted` preenche `convert_ms`/`wait_ms`. Se a fonte não
//! mede um valor, não envia zero no lugar: o campo vira `None` no relatório, como em
//! `stats.rs`.

use std::time::Duration;

use super::encode::{EncodedFrame, LiveEncode};
use super::schedule::{RunConfig, VideoEncoderKind};

/// Mensagem que sobe ao app enquanto a captura nativa do Linux não está ligada.
pub const VIDEO_UNAVAILABLE: &str = "A captura nativa do Linux ainda não está ligada.";

/// Contexto de GPU do encode. No Linux ainda não existe: o tipo é opaco e só é criado
/// quando a captura e o encoder do Linux entrarem.
pub struct Gpu {
    _private: (),
}

/// Resumo da espera pela GPU, para o log final. Mesmos campos do Windows.
#[derive(Debug, Clone, Copy)]
pub struct WaitStats {
    pub mode: &'static str,
    pub total: u64,
    pub slow: u64,
    pub max_ms: f64,
}

/// Quadro convertido num slot do `Gpu`. Mesmos campos do Windows.
pub struct Converted {
    pub slot: usize,
    pub width: u32,
    pub height: u32,
    /// Do início da conversão até a GPU terminar.
    pub convert_ms: f64,
    /// Só a espera pela GPU.
    pub wait_ms: f64,
    pub color_limited: bool,
}

/// O que o app escolheu e a qualidade pedida, na abertura da fonte.
#[derive(Debug, Clone)]
pub struct SourceRequest {
    /// `monitor` ou `janela`, como o seletor do app manda.
    pub kind: String,
    pub source_id: u32,
    /// Teto de altura (720 ou 1080).
    pub target_height: u32,
    /// Ritmo alvo (30 ou 60).
    pub fps: u32,
}

/// Como a fonte entrega os quadros. Ver o contrato no topo do arquivo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    Slot,
    Encoded,
}

/// Um quadro da fonte, no formato do modo dela.
pub enum VideoFrame {
    Slot(Converted),
    Encoded(EncodedFrame),
}

/// Fonte de vídeo aberta. Vive só na thread `native-stream`.
pub trait VideoSource: Send {
    fn delivery(&self) -> Delivery;
    /// Próximo quadro novo, com espera de no máximo `wait`. `Ok(None)` = sem quadro novo.
    fn next_frame(&mut self, wait: Duration) -> Result<Option<VideoFrame>, String>;
    /// Troca de fonte sem reabrir o encoder. Em erro, a fonte anterior segue.
    fn switch(&mut self, kind: &str, source_id: u32) -> Result<(), String>;
    /// Nova altura alvo; vale no próximo quadro.
    fn set_target_height(&mut self, height: u32) -> Result<(), String>;
    /// Para as threads da captura e solta os quadros.
    fn stop(&mut self);
}

/// Abre a fonte escolhida. Ponto único, chamado uma vez no boot.
pub fn open_source(_request: &SourceRequest) -> Result<Box<dyn VideoSource>, String> {
    Err(VIDEO_UNAVAILABLE.into())
}

/// Resolve `Auto` para um encoder concreto. `Auto` ainda não tem critério no Linux.
pub fn resolve_encoder(kind: VideoEncoderKind) -> Result<(VideoEncoderKind, String), String> {
    if kind != VideoEncoderKind::Auto {
        return Ok((kind, "pedido explicito".into()));
    }
    Err("encoder auto não foi resolvido: o Linux ainda não tem encoder ligado".into())
}

/// Abre o encoder do Linux (NVENC). Mesmos parâmetros de `open_one_encoder` do Windows.
pub fn open_encoder(
    kind: VideoEncoderKind,
    _gpu: &Gpu,
    _width: u32,
    _height: u32,
    _bitrate: i64,
    _config: &RunConfig,
) -> Result<Box<dyn LiveEncode>, String> {
    Err(format!("encoder {} ainda não está ligado no Linux", kind.name()))
}
