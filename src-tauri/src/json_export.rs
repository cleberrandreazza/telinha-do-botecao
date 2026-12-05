/// Salva o JSON de estatísticas pelo seletor nativo.
/// O WebView2 bloqueia download por `blob:` + `<a download>`.

#[tauri::command]
pub fn save_json_file(default_filename: String, content: String) -> Result<Option<String>, String> {
    let path = rfd::FileDialog::new()
        .set_file_name(&default_filename)
        .add_filter("JSON", &["json"])
        .save_file();
    let Some(path) = path else {
        return Ok(None);
    };
    std::fs::write(&path, content).map_err(|error| error.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}


/// Salva o pacote ZIP de diagnósticos pelo seletor nativo.
#[tauri::command]
pub fn save_zip_file(default_filename: String, content_base64: String) -> Result<Option<String>, String> {
    use base64::Engine;
    let path = rfd::FileDialog::new()
        .set_file_name(&default_filename)
        .add_filter("Arquivo ZIP", &["zip"])
        .save_file();
    let Some(path) = path else {
        return Ok(None);
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(content_base64)
        .map_err(|error| format!("ZIP inválido: {error}"))?;
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
