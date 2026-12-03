//! Vídeo H.264 pré-codificado para QA headless (`TELINHA_SYNTHETIC_HOST=1`).

use crate::native_stream::webrtc::{annexb_has_idr, supply_idr_parameter_sets, ParameterSets};

const QA_H264: &[u8] = include_bytes!("assets/synthetic_qa.bin");

pub(crate) fn enabled() -> bool {
    std::env::var("TELINHA_SYNTHETIC_HOST").as_deref() == Ok("1")
}

pub(crate) fn recoverable_capture_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("887a0004")
        || lower.contains("dxgi_error_unsupported")
        || lower.contains("d3d11createdevice")
        || lower.contains("featurelevelnotsatisfied")
        || lower.contains("wgc:")
        || lower.contains("gpu:")
}

/// Ciclos de access units Annex B (dados, é keyframe).
pub(crate) fn video_access_units() -> Vec<(Vec<u8>, bool)> {
    let mut sets = ParameterSets::default();
    annex_access_units(QA_H264)
        .into_iter()
        .map(|mut unit| {
            sets.observe(&unit);
            if annexb_has_idr(&unit) {
                let _ = supply_idr_parameter_sets(&mut unit, &sets);
            }
            let key = annexb_has_idr(&unit);
            (unit, key)
        })
        .collect()
}

fn nal_kind(data: &[u8], start: usize) -> u8 {
    let header = if data.get(start..start + 4) == Some(&[0, 0, 0, 1]) {
        start + 4
    } else {
        start + 3
    };
    data.get(header).map(|byte| byte & 0x1f).unwrap_or(0)
}

fn is_vcl(kind: u8) -> bool {
    kind == 1 || kind == 5
}

fn is_non_vcl_au_boundary(kind: u8) -> bool {
    matches!(kind, 6 | 7 | 8 | 9)
}

struct BitReader<'a> {
    data: &'a [u8],
    bit: usize,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, bit: 0 }
    }

    fn read_bit(&mut self) -> Option<u8> {
        let byte_index = self.bit / 8;
        let bit_index = 7 - (self.bit % 8);
        let byte = *self.data.get(byte_index)?;
        self.bit += 1;
        Some((byte >> bit_index) & 1)
    }

    fn read_ue(&mut self) -> Option<u32> {
        let mut zeros = 0u32;
        while self.read_bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        let mut value = 1u32;
        for _ in 0..zeros {
            value = (value << 1) | u32::from(self.read_bit()?);
        }
        value -= 1;
        Some(value)
    }
}

fn annex_starts(data: &[u8]) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut index = 0;
    let end = data.len();
    while index + 3 < end {
        if data[index] == 0 && data[index + 1] == 0 && data[index + 2] == 1 {
            starts.push(index);
            index += 3;
            continue;
        }
        if index + 4 < end
            && data[index] == 0
            && data[index + 1] == 0
            && data[index + 2] == 0
            && data[index + 3] == 1
        {
            starts.push(index);
            index += 4;
            continue;
        }
        index += 1;
    }
    starts
}

fn rbsp_for_nal(data: &[u8], nal_start: usize) -> Option<&[u8]> {
    let header = if data.get(nal_start..nal_start + 4) == Some(&[0, 0, 0, 1]) {
        nal_start + 4
    } else {
        nal_start + 3
    };
    let payload_start = header + 1;
    let starts = annex_starts(data);
    let index = starts.iter().position(|start| *start == nal_start)?;
    let end = starts.get(index + 1).copied().unwrap_or(data.len());
    if payload_start >= end {
        return Some(&[]);
    }
    Some(&data[payload_start..end])
}

fn vcl_first_mb_in_slice_zero(data: &[u8], nal_start: usize) -> bool {
    let kind = nal_kind(data, nal_start);
    if !is_vcl(kind) {
        return false;
    }
    let Some(rbsp) = rbsp_for_nal(data, nal_start) else {
        return false;
    };
    let mut reader = BitReader::new(rbsp);
    reader.read_ue() == Some(0)
}

fn annex_access_units(data: &[u8]) -> Vec<Vec<u8>> {
    let mut starts = Vec::new();
    let mut index = 0;
    let end = data.len().min(8_000_000);
    while index + 3 < end {
        if data[index] == 0 && data[index + 1] == 0 && data[index + 2] == 1 {
            starts.push(index);
            index += 3;
            continue;
        }
        if index + 4 < end
            && data[index] == 0
            && data[index + 1] == 0
            && data[index + 2] == 0
            && data[index + 3] == 1
        {
            starts.push(index);
            index += 4;
            continue;
        }
        index += 1;
    }
    if starts.is_empty() {
        return Vec::new();
    }
    // SPS (7), PPS (8), SEI (6) e AUD (9) depois de um slice abrem o próximo
    // access unit: o IDR precisa levar o SPS/PPS que vem antes dele.
    let mut units = Vec::new();
    let mut au_start = starts[0];
    let mut saw_vcl = false;
    for (index, &nal_start) in starts.iter().enumerate() {
        let kind = nal_kind(data, nal_start);
        let vcl = is_vcl(kind);
        let boundary = saw_vcl
            && index > 0
            && (is_non_vcl_au_boundary(kind) || (vcl && vcl_first_mb_in_slice_zero(data, nal_start)));
        if boundary {
            units.push(data[au_start..nal_start].to_vec());
            au_start = nal_start;
            saw_vcl = false;
        }
        if vcl {
            saw_vcl = true;
        }
    }
    if saw_vcl || au_start < end {
        units.push(data[au_start..end].to_vec());
    }
    units
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_stream::webrtc::annexb_has_nal_type;
    fn idr_starts_with_parameter_sets(unit: &[u8]) -> bool {
        let mut saw_sps = false;
        let mut saw_pps = false;
        for start in annex_starts(unit) {
            let kind = nal_kind(unit, start);
            match kind {
                7 => saw_sps = true,
                8 if saw_sps => saw_pps = true,
                5 => return saw_sps && saw_pps,
                _ => {}
            }
        }
        false
    }

    #[test]
    fn qa_stream_has_idr_access_units() {
        let units = video_access_units();
        assert!(!units.is_empty(), "synthetic_qa.h264 vazio");
        assert!(units[0].1, "o access unit 0 precisa ser IDR");
        assert!(
            units.iter().any(|(unit, key)| *key && annexb_has_nal_type(unit, 7)),
            "sem IDR com SPS"
        );
        for (index, (unit, key)) in units.iter().enumerate() {
            if *key {
                assert!(
                    idr_starts_with_parameter_sets(unit),
                    "IDR {index} precisa de SPS/PPS antes do slice"
                );
                assert!(annexb_has_nal_type(unit, 7));
                assert!(annexb_has_nal_type(unit, 8));
                assert!(annexb_has_idr(unit));
            }
        }
    }
}