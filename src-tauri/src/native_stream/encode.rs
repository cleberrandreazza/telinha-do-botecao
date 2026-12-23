//! Tipos que o NVENC direto e o Media Foundation compartilham.
//! O encoder do FFmpeg não entra no app.

use super::convert::Gpu;

pub struct EncodedFrame {
    pub bytes: u64,
    pub key: bool,
    pub encode_ms: f64,
    pub reconfigure_ok: bool,
    pub had_packet: bool,
    /// Annex B dos pacotes deste quadro.
    pub data: Vec<u8>,
    /// QP médio do quadro, quando o encoder põe isso no pacote.
    pub qp: Option<i32>,
    /// Tempo entre o envio do quadro e a saída.
    pub mft_delay_ms: Option<f64>,
    /// Quadros dentro do encoder ao devolver este.
    pub mft_depth: Option<u32>,
}

pub enum FrameAction {
    None,
    /// Escreve o bitrate no encoder já aberto. Não marca o quadro como I.
    Bitrate { bps: i64, vbv_ms: u64 },
    /// Pede um quadro I. Não altera o bitrate.
    Keyframe,
    /// Escreve o bitrate e pede um quadro I no mesmo quadro.
    BitrateKeyframe { bps: i64, vbv_ms: u64 },
}

/// `level_idc` 42 (nível 4.2): até 1920×1080 @ 60 fps — exigido pelo OpenH264 do Brave.
pub const H264_LEVEL_IDC_42: u32 = 42;

/// Taxa nominal do encode ao vivo (NVENC e MF); o ritmo real vem do `target_fps` da captura.
pub const ENCODE_FPS: u32 = 60;
/// Intervalo de GOP em segundos: keyframe periódico para quem entra tarde ou perde o primeiro IDR.
pub const H264_GOP_SECONDS: u32 = 2;
/// Quadros por GOP (~2 s no teto de 60 FPS).
pub const H264_GOP_FRAMES: u32 = ENCODE_FPS * H264_GOP_SECONDS;

/// Largura e altura pares antes do encode (NVENC, MF e 4:2:0).
pub fn encode_even_dims(width: u32, height: u32) -> (u32, u32) {
    use super::schedule::even_dim;
    (even_dim(width).max(2), even_dim(height).max(2))
}

/// Perfil H.264 pedido ao encoder. Baseline / Constrained Baseline (sem B-frames)
/// para decoders como o OpenH264 do Brave (`profile-level-id=42e02a`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum H264EncodeProfile {
    Baseline,
}

impl H264EncodeProfile {
    pub fn nvenc_name(self) -> &'static str {
        match self {
            Self::Baseline => "baseline",
        }
    }
}

pub fn rate_control(name: &str) -> &'static str {
    match name {
        "nvenc" => "vbr",
        "mf" => "vbr_peak",
        _ => "padrao",
    }
}

/// O que a sala precisa do encoder: Media Foundation ou NVENC direto.
pub trait LiveEncode {
    fn encode_frame(
        &mut self,
        gpu: &Gpu,
        slot: usize,
        action: FrameAction,
    ) -> Result<EncodedFrame, String>;
    fn encoder_name(&self) -> &str;
    /// Teto de QP dos próximos quadros; `None` volta ao normal. `false`: o encoder não tem
    /// esse controle e a tela parada fica como saiu.
    fn cap_qp(&mut self, _max: Option<u32>) -> Result<bool, String> {
        Ok(false)
    }

    fn frame_size(&self) -> (u32, u32);
    fn profile_name(&self) -> &'static str;
    fn rate_label(&self) -> &'static str {
        rate_control(self.encoder_name())
    }
}
