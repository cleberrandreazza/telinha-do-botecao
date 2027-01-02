//! Stub de captura no Linux: listas vazias, sem fontes de tela/janela.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSourceDto {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub app_name: String,
    pub width: u32,
    pub height: u32,
    pub thumbnail: String,
    pub minimized: bool,
}

#[tauri::command]
pub async fn list_open_apps() -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub async fn list_capture_sources(
    _show_all: Option<bool>,
) -> Result<Vec<CaptureSourceDto>, String> {
    Ok(Vec::new())
}
