//! Entrada NV12 do NVENC / MFT: conversão BGRA→NV12 em [`super::convert`].
//!
//! O video processor usa `DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709` na saída
//! (BT.709 limited range: Y 16..235, UV 16..240), alinhado ao VUI do NVENC.