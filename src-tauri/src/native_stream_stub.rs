//! Stub da transmissão nativa no Linux: comandos existem, mas respondem
//! indisponível. Nenhuma métrica é inventada (ausente é `None`).

#[path = "native_stream/live_pacer.rs"]
pub(crate) mod live_pacer;

#[path = "native_stream/live_tap.rs"]
pub(crate) mod live_tap;

pub(crate) mod usage {
    /// Sem laço de vídeo nativo no Linux.
    pub fn take_loop_gap_ms() -> Option<f64> {
        None
    }
}

pub(crate) mod relay_node {
    /// Sem nó relay nativo: ausente fica `None`.
    pub fn egress_loss() -> Option<f64> {
        None
    }

    /// Nenhum relay filho ativo.
    pub fn active_relay_children() -> u8 {
        0
    }
}

pub(crate) mod stats {
    use serde::Serialize;

    /// Relatório da transmissão nativa. Só os campos lidos por `ai_router`.
    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct NativeStreamReport {
        pub target_bps: Option<i64>,
    }

    /// Caminho medido até um espectador (aqui sempre vazio).
    #[derive(Debug, Clone, Serialize, PartialEq)]
    #[serde(rename_all = "camelCase")]
    pub struct PeerPath {
        pub peer_id: String,
        pub rtt_ms: Option<f64>,
        pub loss: Option<f64>,
    }

    pub fn current() -> Option<NativeStreamReport> {
        None
    }

    pub fn peer_paths() -> Vec<PeerPath> {
        Vec::new()
    }
}

pub fn bind_signal_app(_app: tauri::AppHandle) {}

pub(crate) mod host {
    use super::stats::{NativeStreamReport, PeerPath};

    const UNAVAILABLE: &str = "Transmissão nativa indisponível no Linux";

    #[tauri::command]
    pub async fn start_native_transmission(
        _app: tauri::AppHandle,
        _source_id: String,
        _kind: String,
        _capture_audio: bool,
        _room_code: String,
        _nickname: String,
        _signal_url: String,
        _password: Option<String>,
        _client_id: Option<String>,
        _fps_mode: Option<String>,
        _target_height: Option<u32>,
    ) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }

    #[tauri::command]
    pub async fn stop_native_transmission() -> Result<(), String> {
        Ok(())
    }

    #[tauri::command]
    pub async fn switch_native_capture(
        _source_id: String,
        _kind: String,
        _capture_audio: Option<bool>,
    ) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }

    #[tauri::command]
    pub fn set_native_resolution(_target_height: u32) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }

    #[tauri::command]
    pub fn push_native_signal(_message: String) {}

    #[tauri::command]
    pub fn sync_native_relay_node(
        _app: tauri::AppHandle,
        _sharer_id: String,
        _parent_id: String,
        _child_peer_ids: Vec<String>,
        _local_peer_id: Option<String>,
    ) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }

    #[tauri::command]
    pub fn stop_native_relay_node(_sharer_id: String) -> Result<(), String> {
        Ok(())
    }

    #[tauri::command]
    pub fn push_native_relay_signal(_message: String) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }

    #[tauri::command]
    pub fn native_stream_stats() -> Option<NativeStreamReport> {
        super::stats::current()
    }

    #[tauri::command]
    pub fn native_viewer_paths() -> Vec<PeerPath> {
        super::stats::peer_paths()
    }

    #[tauri::command]
    pub fn native_pipeline_error() -> Option<String> {
        None
    }

    #[tauri::command]
    pub fn set_native_broadcast_preview(_active: bool, _expanded: Option<bool>) {}

    #[tauri::command]
    pub async fn open_local_preview(
        _id: String,
        _sdp: String,
    ) -> Result<String, String> {
        Err(UNAVAILABLE.into())
    }

    #[tauri::command]
    pub fn close_local_preview(_id: String) -> Result<(), String> {
        Ok(())
    }
}
