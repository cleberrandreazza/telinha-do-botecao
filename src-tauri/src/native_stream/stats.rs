//! Relatório da transmissão nativa. Campo ausente fica `null`.
//! Zero é contagem real. Um número não preenche outro.

use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::native_stream::viewers::IdrReason;

static LATEST: Mutex<Option<NativeStreamReport>> = Mutex::new(None);
static ENCODER: Mutex<Option<String>> = Mutex::new(None);
static PATH: Mutex<PathStatus> = Mutex::new(PathStatus::EMPTY);
static PIPELINE_ERROR: Mutex<Option<String>> = Mutex::new(None);

/// Caminho medido até um espectador, com o id dele na sala. Uso interno da eleição do
/// relay: fica fora do `NativeStreamReport`, que é exportável e não leva ids.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PeerPath {
    pub peer_id: String,
    pub rtt_ms: Option<f64>,
    pub loss: Option<f64>,
}

static PEER_PATHS: Mutex<Vec<PeerPath>> = Mutex::new(Vec::new());

pub fn set_peer_paths(paths: Vec<PeerPath>) {
    *PEER_PATHS.lock().unwrap_or_else(|err| err.into_inner()) = paths;
}

pub fn peer_paths() -> Vec<PeerPath> {
    PEER_PATHS.lock().unwrap_or_else(|err| err.into_inner()).clone()
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativeStreamReport {
    /// Relógio do processo na leitura. `null` se o relógio não responder.
    pub read_at_ms: Option<u64>,
    pub encoder: Option<String>,
    /// Alvo aplicado no encoder, em bits por segundo.
    pub target_bps: Option<i64>,
    /// Bytes codificados no último intervalo válido, em bits por segundo.
    pub encoded_bps: Option<i64>,
    /// Quadros codificados no último intervalo válido.
    pub encoded_fps: Option<f64>,
    pub idr: IdrReport,
    pub viewers: Vec<ViewerReport>,
    /// `null` quando esta sessão não tem áudio. Não usa contador de vídeo.
    pub audio: Option<AudioReport>,
    /// `true` quando o STUN descobriu um endereço. O endereço em si não sai daqui.
    pub srflx: Option<bool>,
    /// Motivo de o srflx não existir, sem endereço. `null` quando ele existe.
    pub srflx_error: Option<String>,
    /// `true` só quando `TURN_URL`, `TURN_USER` e `TURN_PASSWORD` estão definidos.
    pub turn_configured: bool,
    /// `true` só quando a alocação devolveu um endereço relay.
    pub turn_active: bool,
    /// `active` ou `unavailable`. Nunca implica relay se a alocação falhou.
    pub turn_status: String,
    /// Texto do erro de alocação. `null` quando o relay está ativo ou nem foi tentado.
    pub turn_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PathStatus {
    srflx: Option<bool>,
    srflx_error: Option<String>,
    turn_configured: bool,
    turn_active: bool,
    turn_status: String,
    turn_error: Option<String>,
}

impl PathStatus {
    const EMPTY: Self = Self {
        srflx: None,
        srflx_error: None,
        turn_configured: false,
        turn_active: false,
        turn_status: String::new(),
        turn_error: None,
    };
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IdrReport {
    pub conexao: u64,
    pub pli: u64,
    pub fir: u64,
    pub troca_bitrate: u64,
    pub espontaneo: u64,
    pub fila: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ViewerReport {
    /// Índice interno do espectador. Não é o peerId da sala.
    pub viewer: u32,
    pub transmission_id: Option<String>,
    pub link_id: Option<String>,
    pub queue_ms: Option<u64>,
    pub rtt_ms: Option<f64>,
    pub loss: Option<f64>,
    /// `null` até existir par ICE selecionado. Sem endereço.
    pub ice: Option<IceReport>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IceReport {
    pub local_candidate_type: String,
    pub remote_candidate_type: String,
    /// Protocolo do par selecionado. Não é um valor fixo.
    pub protocol: String,
    pub local_relayed: bool,
    pub remote_relayed: bool,
    /// `host`, `srflx`, `prflx` ou `relay`.
    pub route: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioReport {
    pub opus_frames: u64,
    pub opus_bytes: u64,
    pub packets: u64,
    pub rtp_bytes: u64,
    pub dropped_samples: u64,
    pub silence_no_source: u64,
    pub gap: u64,
    /// Média do intervalo. `null` sem pacote de áudio nesse intervalo.
    pub delay_ms: Option<f64>,
}

/// Intervalo válido das taxas, o mesmo do diagnóstico: 200 ms a 5 s.
pub fn per_second(count: u64, dt: Duration) -> Option<f64> {
    let ms = dt.as_millis();
    if !(200..=5_000).contains(&ms) {
        return None;
    }
    Some(count as f64 * 1000.0 / ms as f64)
}

pub fn bits_per_second(bytes: u64, dt: Duration) -> Option<i64> {
    let ms = dt.as_millis();
    if !(200..=5_000).contains(&ms) {
        return None;
    }
    Some((bytes as u128 * 8 * 1000 / ms as u128) as i64)
}

pub fn set_encoder(name: &str) {
    *ENCODER.lock().expect("encoder") = Some(name.to_string());
}

pub fn clear() {
    *LATEST.lock().expect("stats") = None;
    set_peer_paths(Vec::new());
    *ENCODER.lock().expect("encoder") = None;
    *PATH.lock().expect("path") = PathStatus::EMPTY;
}

pub fn clear_pipeline_error() {
    *PIPELINE_ERROR.lock().expect("pipeline") = None;
}

/// Última falha de abertura WGC, GPU ou encoder desta sessão nativa.
pub fn set_pipeline_error(err: &str) {
    let trimmed = err.trim();
    if trimmed.is_empty() {
        return;
    }
    *PIPELINE_ERROR.lock().expect("pipeline") = Some(trimmed.to_string());
}

pub fn pipeline_error() -> Option<String> {
    PIPELINE_ERROR.lock().expect("pipeline").clone()
}

pub fn set_path(
    srflx_ready: bool,
    srflx_error: Option<String>,
    turn_configured: bool,
    turn_active: bool,
    turn_error: Option<String>,
) {
    *PATH.lock().expect("path") = PathStatus {
        srflx: Some(srflx_ready),
        srflx_error: srflx_error.as_deref().and_then(redact_addresses),
        turn_configured,
        turn_active,
        turn_status: if turn_active {
            "active".to_string()
        } else {
            "unavailable".to_string()
        },
        turn_error: turn_error.as_deref().and_then(redact_addresses),
    };
}

/// O endereço público foi renovado: o srflx existe de novo, sem tocar nos campos TURN.
pub fn set_srflx_ready() {
    let mut path = PATH.lock().expect("path");
    path.srflx = Some(true);
    path.srflx_error = None;
}

/// Tira IPv4, IPv6 e porta de um texto que pode ir para a tela ou para o JSON.
fn redact_addresses(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut index = 0;
    while index < bytes.len() {
        if let Some(end) = address_end(text, index) {
            index = end;
            continue;
        }
        let ch = text[index..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        index += ch.len_utf8();
    }
    let trimmed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.is_empty() { None } else { Some(trimmed) }
}

fn address_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if start > 0 && bytes[start - 1].is_ascii_digit() {
        return None;
    }
    if bytes.get(start) == Some(&b'[') {
        return ipv6_end(text, start);
    }
    let mut pos = 0;
    let rest = &bytes[start..];
    for octet in 0..4 {
        let mut digits = 0;
        while pos < rest.len() && rest[pos].is_ascii_digit() && digits < 3 {
            pos += 1;
            digits += 1;
        }
        if digits == 0 {
            return None;
        }
        if octet < 3 {
            if rest.get(pos) != Some(&b'.') {
                return None;
            }
            pos += 1;
        }
    }
    if rest.get(pos).is_some_and(|byte| byte.is_ascii_digit() || *byte == b'.') {
        return None;
    }
    Some(start + optional_port(rest, pos))
}

fn ipv6_end(text: &str, start: usize) -> Option<usize> {
    let rest = &text[start + 1..];
    let close = rest.find(']')?;
    let inner = &rest[..close];
    if !inner.contains(':') || !inner.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b':') {
        return None;
    }
    let bytes = text.as_bytes();
    let after = start + 1 + close + 1;
    Some(after - start + optional_port(&bytes[after..], 0) + start)
}

fn optional_port(bytes: &[u8], pos: usize) -> usize {
    if bytes.get(pos) != Some(&b':') {
        return pos;
    }
    let mut end = pos + 1;
    let mut digits = 0;
    while end < bytes.len() && bytes[end].is_ascii_digit() && digits < 5 {
        end += 1;
        digits += 1;
    }
    if digits == 0 || bytes.get(end).is_some_and(|byte| byte.is_ascii_digit()) {
        pos
    } else {
        end
    }
}

/// `relay` se qualquer lado do par for relay. Senão, o tipo local.
pub fn ice_route(local: &str, remote: &str) -> String {
    if local == "relay" || remote == "relay" {
        "relay".to_string()
    } else {
        local.to_string()
    }
}

pub fn current() -> Option<NativeStreamReport> {
    LATEST.lock().expect("stats").clone()
}

pub fn idr_report(counts: &[u64; IdrReason::COUNT]) -> IdrReport {
    IdrReport {
        conexao: counts[IdrReason::Connection.index()],
        pli: counts[IdrReason::Pli.index()],
        fir: counts[IdrReason::Fir.index()],
        troca_bitrate: counts[IdrReason::BitrateChange.index()],
        espontaneo: counts[IdrReason::Spontaneous.index()],
        fila: counts[IdrReason::Fila.index()],
    }
}

pub fn publish(
    dt: Duration,
    encoded_bytes: u64,
    encoded_frames: u64,
    target_bps: i64,
    idr: IdrReport,
    viewers: Vec<ViewerReport>,
    audio: Option<AudioReport>,
) {
    let read_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX));
    let path = PATH.lock().expect("path").clone();
    let turn_status = if path.turn_status.is_empty() {
        "unavailable".to_string()
    } else {
        path.turn_status
    };
    let report = NativeStreamReport {
        read_at_ms,
        encoder: ENCODER.lock().expect("encoder").clone(),
        target_bps: (target_bps > 0).then_some(target_bps),
        encoded_bps: bits_per_second(encoded_bytes, dt),
        encoded_fps: per_second(encoded_frames, dt),
        idr,
        viewers,
        audio,
        srflx: path.srflx,
        srflx_error: path.srflx_error,
        turn_configured: path.turn_configured,
        turn_active: path.turn_active,
        turn_status,
        turn_error: path.turn_error,
    };
    *LATEST.lock().expect("stats") = Some(report);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_or_long_interval_leaves_the_rate_empty() {
        assert_eq!(per_second(30, Duration::from_millis(199)), None);
        assert_eq!(bits_per_second(1000, Duration::from_millis(5_001)), None);
        assert_eq!(per_second(30, Duration::from_millis(1_000)), Some(30.0));
        assert_eq!(bits_per_second(125_000, Duration::from_millis(1_000)), Some(1_000_000));
    }

    #[test]
    fn zero_frames_in_a_valid_interval_stays_zero() {
        assert_eq!(per_second(0, Duration::from_millis(1_000)), Some(0.0));
        assert_eq!(bits_per_second(0, Duration::from_millis(1_000)), Some(0));
    }

    #[test]
    fn pipeline_error_persists_until_clear() {
        clear_pipeline_error();
        assert_eq!(pipeline_error(), None);
        set_pipeline_error("gpu: ID3D11VideoDevice indisponível");
        assert_eq!(
            pipeline_error().as_deref(),
            Some("gpu: ID3D11VideoDevice indisponível")
        );
        clear();
        assert_eq!(
            pipeline_error().as_deref(),
            Some("gpu: ID3D11VideoDevice indisponível")
        );
        clear_pipeline_error();
        assert_eq!(pipeline_error(), None);
    }

    #[test]
    fn the_report_keeps_absent_queue_ice_and_audio_empty() {
        clear();
        publish(
            Duration::from_millis(100),
            50_000,
            30,
            0,
            IdrReport {
                conexao: 1,
                pli: 0,
                fir: 0,
                troca_bitrate: 0,
                espontaneo: 0,
                fila: 0,
            },
            vec![ViewerReport {
                viewer: 1,
                transmission_id: None,
                link_id: None,
                queue_ms: None,
                rtt_ms: None,
                loss: Some(0.0),
                ice: None,
            }],
            None,
        );
        let report = current().expect("relatório");
        assert_eq!(report.encoder, None);
        assert_eq!(report.target_bps, None);
        assert_eq!(report.encoded_bps, None);
        assert_eq!(report.encoded_fps, None);
        assert_eq!(report.idr.conexao, 1);
        assert_eq!(report.idr.pli, 0);
        assert_eq!(report.viewers[0].queue_ms, None);
        assert_eq!(report.viewers[0].ice, None);
        assert_eq!(report.viewers[0].loss, Some(0.0));
        assert_eq!(report.audio, None);
        let json = serde_json::to_string(&report).unwrap();
        assert!(json.contains("\"queueMs\":null"));
        assert!(json.contains("\"ice\":null"));
        assert!(json.contains("\"audio\":null"));
        assert!(!json.contains("peerId"));
        clear();
    }

    #[test]
    fn the_route_is_relay_only_when_a_side_is_relayed() {
        assert_eq!(ice_route("host", "prflx"), "host");
        assert_eq!(ice_route("host", "relay"), "relay");
        assert_eq!(ice_route("relay", "srflx"), "relay");
        set_path(
            true,
            None,
            true,
            true,
            Some("relay 203.0.113.9:3478".into()),
        );
        publish(
            Duration::from_millis(1_000),
            0,
            0,
            1,
            IdrReport {
                conexao: 0,
                pli: 0,
                fir: 0,
                troca_bitrate: 0,
                espontaneo: 0,
                fila: 0,
            },
            vec![ViewerReport {
                viewer: 1,
                transmission_id: None,
                link_id: None,
                queue_ms: None,
                rtt_ms: None,
                loss: None,
                ice: Some(IceReport {
                    local_candidate_type: "relay".into(),
                    remote_candidate_type: "relay".into(),
                    protocol: "udp".into(),
                    local_relayed: true,
                    remote_relayed: true,
                    route: ice_route("relay", "relay"),
                }),
            }],
            None,
        );
        let report = current().expect("relatório");
        assert_eq!(report.turn_status, "active");
        assert_eq!(report.turn_configured, true);
        assert_eq!(report.srflx, Some(true));
        assert_eq!(report.srflx_error, None);
        assert_eq!(report.turn_error.as_deref(), Some("relay"));
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("203.0.113"));
        assert_eq!(report.viewers[0].ice.as_ref().unwrap().route, "relay");
        clear();
        set_path(false, None, false, false, Some("allocate 400".into()));
        publish(
            Duration::from_millis(1_000),
            0,
            0,
            1,
            IdrReport {
                conexao: 0,
                pli: 0,
                fir: 0,
                troca_bitrate: 0,
                espontaneo: 0,
                fila: 0,
            },
            Vec::new(),
            None,
        );
        let failed = current().expect("relatório");
        assert_eq!(failed.turn_status, "unavailable");
        assert!(!failed.turn_active);
        assert!(!failed.turn_configured);
        assert_eq!(failed.turn_error.as_deref(), Some("allocate 400"));
        let json = serde_json::to_string(&failed).unwrap();
        assert!(json.contains("\"turnStatus\":\"unavailable\""));
        assert!(!json.contains("\"turnActive\":true"));
        clear();
    }
}
