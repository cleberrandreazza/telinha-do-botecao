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
    let mut units = Vec::new();
    let mut current = starts[0];
    let mut has_vcl = false;
    for pair in starts.windows(2) {
        let kind = nal_kind(data, pair[1]);
        let vcl = kind == 1 || kind == 5;
        if vcl && has_vcl {
            units.push(data[current..pair[1]].to_vec());
            current = pair[1];
            has_vcl = true;
        } else if vcl {
            has_vcl = true;
        }
    }
    if has_vcl {
        let stop = starts.last().copied().unwrap_or(current);
        let next = starts
            .windows(2)
            .map(|pair| pair[1])
            .find(|start| *start > stop)
            .unwrap_or(end);
        if next > current {
            units.push(data[current..next].to_vec());
        }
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
    }
}