//! Vídeo H.264 pré-codificado para QA headless (`TELINHA_SYNTHETIC_HOST=1`).

use crate::native_stream::webrtc::annexb_has_idr;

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
    annex_access_units(QA_H264)
        .into_iter()
        .map(|unit| {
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
    let mut current = starts[0];
    let mut has_vcl = matches!(nal_kind(data, current), 1 | 5);
    let mut next_au: Option<usize> = None;
    for &start in &starts[1..] {
        let kind = nal_kind(data, start);
        let vcl = kind == 1 || kind == 5;
        if vcl {
            if has_vcl {
                let cut = next_au.unwrap_or(start);
                units.push(data[current..cut].to_vec());
                current = cut;
            }
            has_vcl = true;
            next_au = None;
        } else if has_vcl && next_au.is_none() && matches!(kind, 6..=9) {
            next_au = Some(start);
        }
    }
    if has_vcl && end > current {
        units.push(data[current..end].to_vec());
    }
    units
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_stream::webrtc::annexb_has_nal_type;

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
                    annexb_has_nal_type(unit, 7) && annexb_has_nal_type(unit, 8),
                    "IDR {index} sem SPS/PPS"
                );
            }
        }
    }
}