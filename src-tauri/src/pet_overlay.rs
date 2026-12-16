use std::{
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const PET_LABEL: &str = "pet";
static PET_BEHAVIOR: OnceLock<Mutex<String>> = OnceLock::new();
static PET_VISIBILITY: OnceLock<Mutex<PetVisibility>> = OnceLock::new();
static PET_SKIN: OnceLock<Mutex<String>> = OnceLock::new();
static PET_TARGET_WINDOW: OnceLock<Mutex<Option<String>>> = OnceLock::new();
static PET_SCALE: OnceLock<Mutex<f64>> = OnceLock::new();

/// Preferência, sala e esconde manual são conceitos separados: a janela só
/// aparece quando os três permitem. Esconder nunca fecha a janela.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PetVisibility {
    room_active: bool,
    user_preference: bool,
    manual_hidden: bool,
}

impl Default for PetVisibility {
    fn default() -> Self {
        Self {
            room_active: false,
            user_preference: true,
            manual_hidden: false,
        }
    }
}

impl PetVisibility {
    /// Decisão única usada por toda exibição automática da janela.
    fn effective_visible(self) -> bool {
        self.room_active && self.user_preference && !self.manual_hidden
    }

    fn set_room_active(&mut self, active: bool) {
        if self.room_active == active {
            return;
        }
        self.room_active = active;
        // Esconde manual vale só para a sala atual: uma sala nova (ou uma
        // reconexão confirmada) volta a respeitar a preferência.
        if active {
            self.manual_hidden = false;
        }
    }

    fn set_user_preference(&mut self, visible: bool) {
        // Ligar a preferência é um pedido explícito de mostrar; desligá-la não
        // apaga o esconde manual, que continua valendo se ela voltar.
        if visible && !self.user_preference {
            self.manual_hidden = false;
        }
        self.user_preference = visible;
    }

    fn request_show(&mut self) {
        self.manual_hidden = false;
    }

    fn request_hide(&mut self) {
        self.manual_hidden = true;
    }
}

fn behavior_slot() -> &'static Mutex<String> {
    PET_BEHAVIOR.get_or_init(|| Mutex::new("free".into()))
}
fn visibility_slot() -> &'static Mutex<PetVisibility> {
    PET_VISIBILITY.get_or_init(|| Mutex::new(PetVisibility::default()))
}
fn skin_slot() -> &'static Mutex<String> {
    PET_SKIN.get_or_init(|| Mutex::new("retro".into()))
}
fn target_window_slot() -> &'static Mutex<Option<String>> {
    PET_TARGET_WINDOW.get_or_init(|| Mutex::new(None))
}
fn scale_slot() -> &'static Mutex<f64> {
    PET_SCALE.get_or_init(|| Mutex::new(1.0))
}

fn read_visibility() -> PetVisibility {
    *visibility_slot().lock().unwrap_or_else(|e| e.into_inner())
}

fn update_visibility(change: impl FnOnce(&mut PetVisibility)) -> PetVisibility {
    let mut visibility = visibility_slot().lock().unwrap_or_else(|e| e.into_inner());
    change(&mut visibility);
    *visibility
}

/// Aplica a decisão central só na janela nativa do Pet: mostra ou esconde,
/// nunca fecha/destrói, não mexe na sala nem na mídia.
fn apply_pet_visibility(app: &AppHandle) -> Result<(), String> {
    let Some(pet) = app.get_webview_window(PET_LABEL) else {
        return Ok(());
    };
    if read_visibility().effective_visible() {
        pet.show().map_err(|error| error.to_string())
    } else {
        pet.hide().map_err(|error| error.to_string())
    }
}

pub fn init(app: &tauri::App) -> tauri::Result<()> {
    if app.get_webview_window(PET_LABEL).is_some() {
        return Ok(());
    }
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        // The configured main WebView2 is still initializing during setup on
        // Windows. Delay the companion window so both controllers are not
        // created concurrently against the same WebView2 environment.
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let url = if tauri::is_dev() {
            handle
                .config()
                .build
                .dev_url
                .as_ref()
                .map(|dev| WebviewUrl::External(dev.clone()))
                .unwrap_or_else(|| WebviewUrl::App("index.html".into()))
        } else {
            WebviewUrl::App("index.html".into())
        };
        let pet = match WebviewWindowBuilder::new(&handle, PET_LABEL, url)
            .title("Telinha — Pet")
            .inner_size(380.0, 440.0)
            .data_directory(
                handle
                    .path()
                    .app_data_dir()
                    .unwrap_or_else(|_| std::env::temp_dir())
                    .join("pet-webview"),
            )
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .visible(false)
            .build()
        {
            Ok(window) => window,
            Err(error) => {
                eprintln!("[telinha] janela do Pet não criada: {error}");
                return;
            }
        };
        if let (Ok(Some(monitor)), Ok(size)) = (pet.current_monitor(), pet.outer_size()) {
            let origin = monitor.position();
            let bounds = monitor.size();
            let margin = 24i32;
            let x = origin
                .x
                .saturating_add(bounds.width as i32)
                .saturating_sub(size.width as i32)
                .saturating_sub(margin);
            let y = origin
                .y
                .saturating_add(bounds.height as i32)
                .saturating_sub(size.height as i32)
                .saturating_sub(margin);
            let _ = pet.set_position(tauri::PhysicalPosition::new(x, y));
        }
        if let Ok(saved) = load_settings_file(&handle) {
            if let Some(settings) = saved {
                *behavior_slot().lock().unwrap_or_else(|e| e.into_inner()) =
                    settings.behavior.clone();
                update_visibility(|visibility| visibility.set_user_preference(settings.visible));
                *skin_slot().lock().unwrap_or_else(|e| e.into_inner()) = settings.skin.clone();
                *target_window_slot()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = settings.target_window_title.clone();
                *scale_slot().lock().unwrap_or_else(|e| e.into_inner()) =
                    if settings.scale.is_finite() {
                        settings.scale.clamp(0.7, 1.5)
                    } else {
                        1.0
                    };
                let _ = move_pet_to_corner(handle.clone(), settings.position.clone());
                let _ = pet.set_always_on_top(settings.behavior != "desktop");
            }
        }
        let _ = pet.set_ignore_cursor_events(true);
        // Criada escondida e reconciliada pela política: sem sala ativa continua oculta.
        let _ = apply_pet_visibility(&handle);
        let pet = pet.clone();
        thread::spawn(move || {
            let mut ignoring = true;
            let mut outside_since: Option<Instant> = None;
            // A janela nasce escondida: a primeira volta reconcilia com a política.
            let mut was_hidden_for_anchor = true;
            let mut last_anchor: Option<(i32, i32)> = None;
            let mut last_facing: Option<&'static str> = None;
            loop {
                let behavior = behavior_slot()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                let policy_visible = read_visibility().effective_visible();
                let skin = skin_slot()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                if !policy_visible {
                    let _ = pet.hide();
                    was_hidden_for_anchor = true;
                    last_anchor = None;
                } else if behavior == "discord" {
                    let target_window_title = target_window_slot()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone();
                    match discord_window_rect(target_window_title.as_deref()) {
                        Some((_left, top, right, _bottom, minimized)) if !minimized => {
                            let target = (right.saturating_sub(170), top.saturating_add(10));
                            if last_anchor != Some(target) {
                                let _ = pet
                                    .set_position(tauri::PhysicalPosition::new(target.0, target.1));
                                last_anchor = Some(target);
                            }
                            let _ = pet.show();
                            was_hidden_for_anchor = false;
                        }
                        _ => {
                            let _ = pet.hide();
                            was_hidden_for_anchor = true;
                            last_anchor = None;
                        }
                    }
                } else if was_hidden_for_anchor {
                    let _ = pet.show();
                    was_hidden_for_anchor = false;
                    last_anchor = None;
                }
                let cursor_state = (|| {
                    let position = pet.outer_position().ok()?;
                    let size = pet.outer_size().ok()?;
                    let cursor = pet.cursor_position().ok()?;
                    let scale = pet.scale_factor().ok()?;
                    let facing = if cursor.x < f64::from(position.x) + f64::from(size.width) / 2.0 {
                        "left"
                    } else {
                        "right"
                    };
                    let x = cursor.x - f64::from(position.x);
                    let y = cursor.y - f64::from(position.y);
                    let inside = x >= 0.0
                        && y >= 0.0
                        && x < f64::from(size.width)
                        && y < f64::from(size.height);
                    let hit = if ignoring && skin == "none" {
                        x >= 32.0 * scale
                            && x <= 348.0 * scale
                            && y >= 380.0 * scale
                            && y <= 435.0 * scale
                    } else if ignoring {
                        {
                            let pet_scale = *scale_slot().lock().unwrap_or_else(|e| e.into_inner());
                            x >= 120.0 * pet_scale * scale
                                && x <= 260.0 * pet_scale * scale
                                && y >= 255.0 * pet_scale * scale
                                && y <= 395.0 * pet_scale * scale
                        }
                    } else {
                        x >= 40.0 * scale
                            && x <= 340.0 * scale
                            && y >= 110.0 * scale
                            && y <= 435.0 * scale
                    };
                    Some((inside && hit, facing))
                })();
                let interactive = if let Some((interactive, facing)) = cursor_state {
                    if last_facing != Some(facing) {
                        let _ = pet.emit("telinha-pet-facing", facing);
                        last_facing = Some(facing);
                    }
                    interactive
                } else {
                    false
                };
                if interactive {
                    outside_since = None;
                    if ignoring {
                        let _ = pet.set_ignore_cursor_events(false);
                        ignoring = false;
                    }
                } else if !ignoring {
                    let since = outside_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= Duration::from_millis(180) {
                        let _ = pet.set_ignore_cursor_events(true);
                        ignoring = true;
                        outside_since = None;
                    }
                }
                thread::sleep(Duration::from_millis(30));
            }
        });
    });
    Ok(())
}

#[cfg(windows)]
fn discord_window_rect(target_window_title: Option<&str>) -> Option<(i32, i32, i32, i32, bool)> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{LPARAM, RECT, TRUE};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowTextW, IsIconic, IsWindowVisible,
    };
    struct Found {
        rect: Option<(i32, i32, i32, i32, bool)>,
        needle: String,
    }
    unsafe extern "system" fn find(hwnd: windows::Win32::Foundation::HWND, data: LPARAM) -> BOOL {
        let Some(found) = (data.0 as *mut Found).as_mut() else {
            return TRUE;
        };
        if !IsWindowVisible(hwnd).as_bool() {
            return TRUE;
        }
        let mut title = [0u16; 512];
        let len = GetWindowTextW(hwnd, &mut title);
        if len <= 0
            || !String::from_utf16_lossy(&title[..len as usize])
                .to_lowercase()
                .contains(&found.needle)
        {
            return TRUE;
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_ok() {
            found.rect = Some((
                rect.left,
                rect.top,
                rect.right,
                rect.bottom,
                IsIconic(hwnd).as_bool(),
            ));
            return BOOL(0);
        }
        TRUE
    }
    let needle = target_window_title
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .unwrap_or("discord")
        .to_lowercase();
    let mut found = Found { rect: None, needle };
    unsafe {
        let _ = EnumWindows(Some(find), LPARAM(&mut found as *mut Found as isize));
    }
    found.rect
}

#[cfg(not(windows))]
fn discord_window_rect(_target_window_title: Option<&str>) -> Option<(i32, i32, i32, i32, bool)> {
    None
}

pub fn show_pet(app: &AppHandle) {
    // Pedido explícito: limpa só o esconde manual. Sala ativa e preferência
    // salva continuam mandando na decisão final.
    update_visibility(|visibility| visibility.request_show());
    let _ = apply_pet_visibility(app);
    if read_visibility().effective_visible() {
        if let Some(pet) = app.get_webview_window(PET_LABEL) {
            let _ = pet.set_focus();
        }
    }
}

#[tauri::command]
pub async fn set_main_window_mode(
    app: AppHandle,
    compact: bool,
    mode: Option<String>,
) -> Result<(), String> {
    use tauri::LogicalSize;
    // Entrar em uma sala usa a janela principal do jeito que ela já está: o
    // formulário ocupa a janela inteira, sem tamanho compacto nem recentralizar.
    if mode.as_deref() == Some("join-room") {
        return Ok(());
    }
    let window = app
        .get_webview_window("main")
        .ok_or("Janela principal indisponível.")?;
    if compact {
        window
            .set_size(LogicalSize::new(820.0, 620.0))
            .map_err(|error| error.to_string())?;
    } else {
        window
            .set_size(LogicalSize::new(1280.0, 800.0))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main" && tauri::is_dev() {
            // Em `tauri dev`, fechar a janela principal também encerra o processo
            // para que o CLI possa finalizar o servidor Vite junto com o app.
            window.app_handle().exit(0);
        } else if window.label() == "main" || window.label() == PET_LABEL {
            api.prevent_close();
            if window.label() == "main" {
                let _ = window.emit("telinha-main-close", ());
            } else if window.label() == PET_LABEL {
                // Fechar o Pet é escondê-lo na bandeja, nunca destruir a janela.
                // Janelas `pet-tool-*` não passam por aqui.
                update_visibility(|visibility| visibility.request_hide());
            }
            let _ = window.hide();
        } else if let Some(tool) = window.label().strip_prefix("pet-tool-") {
            let _ = window.emit_to("main", "telinha-pet-tool-closed", tool.to_string());
        }
    }
}

#[tauri::command]
pub async fn open_pet_tool_window(app: AppHandle, tool: String) -> Result<(), String> {
    let (label, title, width, height, page) = match tool.as_str() {
        "preview" => (
            "pet-tool-preview",
            "Prévia da transmissão",
            960.0,
            600.0,
            "pet-tool-preview.html",
        ),
        "chat" => (
            "pet-tool-chat",
            "Chat da sala",
            420.0,
            640.0,
            "pet-tool-chat.html",
        ),
        "diagnostics" => (
            "pet-tool-diagnostics",
            "Diagnóstico da transmissão",
            520.0,
            760.0,
            "pet-tool-diagnostics.html",
        ),
        _ => return Err("Janela auxiliar desconhecida.".into()),
    };
    if let Some(window) = app.get_webview_window(label) {
        window.unminimize().map_err(|error| error.to_string())?;
        window.show().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
        return Ok(());
    }

    let url = if tauri::is_dev() {
        app.config()
            .build
            .dev_url
            .as_ref()
            .and_then(|dev| dev.join(page).ok())
            .map(WebviewUrl::External)
            .unwrap_or_else(|| WebviewUrl::App(page.into()))
    } else {
        WebviewUrl::App(page.into())
    };
    let data_directory = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join(format!("{label}-webview"));

    WebviewWindowBuilder::new(&app, label, url)
        .title(title)
        .inner_size(width, height)
        .min_inner_size(360.0, 420.0)
        .resizable(true)
        .decorations(false)
        .transparent(false)
        .skip_taskbar(false)
        .data_directory(data_directory)
        .devtools(tauri::is_dev())
        .on_page_load(|window, payload| {
            eprintln!(
                "[telinha] {} carregou {:?}: {}",
                window.label(),
                payload.event(),
                payload.url()
            );
        })
        .build()
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn show_main_window(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Janela principal indisponível.")?;
    // Uma ação do PET pede o Desktop de volta: se ele estava minimizado,
    // `show` sozinho não restaura (e `set_focus` ignora janela minimizada).
    window.unminimize().map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn hide_main_window(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Janela principal indisponível.")?;
    window.hide().map_err(|error| error.to_string())
}

/// Liga/desliga a moldura nativa da janela principal.
///
/// A Home usa a barra nativa do Windows; a Room e as telas do PET desenham a
/// própria barra e precisam da janela sem moldura. Fica separado de
/// `set_main_window_mode` para tamanho e moldura nunca se contradizerem: só o
/// estado atual da tela decide a moldura.
#[tauri::command]
pub async fn set_main_window_decorations(app: AppHandle, decorated: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Janela principal indisponível.")?;
    window
        .set_decorations(decorated)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn hide_pet_window(app: AppHandle) -> Result<(), String> {
    // Esconde manual da sala atual: não altera a preferência salva.
    update_visibility(|visibility| visibility.request_hide());
    let window = app
        .get_webview_window(PET_LABEL)
        .ok_or("Janela do Pet indisponível.")?;
    window.hide().map_err(|error| error.to_string())
}

/// Atualiza a sala ativa para a política de visibilidade do Pet.
/// Idempotente: repetir o mesmo estado não desfaz um esconde manual.
#[tauri::command]
pub fn set_pet_room_active(app: AppHandle, active: bool) -> Result<(), String> {
    update_visibility(|visibility| visibility.set_room_active(active));
    apply_pet_visibility(&app)
}

#[tauri::command]
pub fn exit_application(app: AppHandle) {
    app.exit(0);
}

fn valid_pet_mood(mood: &str) -> Option<&'static str> {
    match mood {
        "idle" => Some("idle"),
        "alert" => Some("alert"),
        "active" => Some("active"),
        "sleep" => Some("sleep"),
        "away" => Some("away"),
        "sad" => Some("sad"),
        _ => None,
    }
}

#[tauri::command]
pub fn save_pet_sprite(
    app: AppHandle,
    mood: String,
    bytes: Vec<u8>,
    ext: String,
) -> Result<String, String> {
    let mood = valid_pet_mood(&mood).ok_or("Estado de Pet inválido.")?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("A imagem pode ter no máximo 2 MB.".into());
    }
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let signature_matches = match ext.as_str() {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        _ => return Err("Formato de imagem inválido. Use PNG, WebP ou GIF.".into()),
    };
    if !signature_matches {
        return Err("O conteúdo do arquivo não corresponde ao formato informado.".into());
    }
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("pet-sprites");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join(format!("{mood}.{ext}"));
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn remove_pet_sprite(app: AppHandle, mood: String) -> Result<(), String> {
    let mood = valid_pet_mood(&mood).ok_or("Estado de Pet inválido.")?;
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("pet-sprites");
    for ext in ["png", "webp", "gif"] {
        let path = directory.join(format!("{mood}.{ext}"));
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSettingsPayload {
    visible: bool,
    #[serde(default = "default_pet_skin")]
    skin: String,
    behavior: String,
    #[serde(default)]
    custom_sprite: Option<String>,
    #[serde(default)]
    target_window_title: Option<String>,
    #[serde(default = "default_pet_scale")]
    scale: f64,
    #[serde(default = "default_pet_position")]
    position: String,
}

fn default_pet_skin() -> String {
    "retro".into()
}
fn default_pet_scale() -> f64 {
    1.0
}
fn default_pet_position() -> String {
    "bottom-right".into()
}

#[tauri::command]
pub fn apply_pet_settings(app: AppHandle, mut settings: PetSettingsPayload) -> Result<(), String> {
    settings.scale = if settings.scale.is_finite() {
        settings.scale.clamp(0.7, 1.5)
    } else {
        1.0
    };
    if let Some(pet) = app.get_webview_window(PET_LABEL) {
        pet.set_always_on_top(settings.behavior != "desktop")
            .map_err(|error| error.to_string())?;
    }
    *behavior_slot().lock().unwrap_or_else(|e| e.into_inner()) = settings.behavior.clone();
    update_visibility(|visibility| visibility.set_user_preference(settings.visible));
    *skin_slot().lock().unwrap_or_else(|e| e.into_inner()) = settings.skin.clone();
    *target_window_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = settings.target_window_title.clone();
    *scale_slot().lock().unwrap_or_else(|e| e.into_inner()) = settings.scale;
    let config = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&config).map_err(|error| error.to_string())?;
    let path = config.join("pet-settings.json");
    let json = serde_json::to_vec(&settings).map_err(|error| error.to_string())?;
    std::fs::write(path, json).map_err(|error| error.to_string())?;
    // Recalcula na hora: sala ativa e esconde manual continuam valendo.
    apply_pet_visibility(&app)
}

#[tauri::command]
pub fn move_pet_to_corner(app: AppHandle, corner: String) -> Result<(), String> {
    let pet = app
        .get_webview_window(PET_LABEL)
        .ok_or("Janela do Pet indisponível.")?;
    let corner = match corner.as_str() {
        "top-left" | "top-right" | "bottom-left" | "bottom-right" => corner.as_str(),
        _ => return Err("Posição do Pet inválida.".into()),
    };
    let monitor = pet
        .primary_monitor()
        .map_err(|error| error.to_string())?
        .ok_or("Monitor principal indisponível.")?;
    let origin = monitor.position();
    let bounds = monitor.size();
    let size = pet.outer_size().map_err(|error| error.to_string())?;
    let margin = 24i32;
    let left = origin.x.saturating_add(margin);
    let top = origin.y.saturating_add(margin);
    let right = origin
        .x
        .saturating_add(bounds.width as i32)
        .saturating_sub(size.width as i32)
        .saturating_sub(margin);
    let bottom = origin
        .y
        .saturating_add(bounds.height as i32)
        .saturating_sub(size.height as i32)
        .saturating_sub(margin);
    let position = match corner {
        "top-left" => (left, top),
        "top-right" => (right, top),
        "bottom-left" => (left, bottom),
        _ => (right, bottom),
    };
    pet.set_position(tauri::PhysicalPosition::new(position.0, position.1))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn load_pet_settings(app: AppHandle) -> Result<Option<PetSettingsPayload>, String> {
    load_settings_file(&app)
}

fn load_settings_file(app: &AppHandle) -> Result<Option<PetSettingsPayload>, String> {
    let path = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("pet-settings.json");
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(path).map_err(|error| error.to_string())?;
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::PetVisibility;

    fn na_sala(preferencia: bool) -> PetVisibility {
        let mut visibility = PetVisibility::default();
        visibility.set_user_preference(preferencia);
        visibility.set_room_active(true);
        visibility
    }

    #[test]
    fn inicio_sem_sala_nasce_oculto() {
        let visibility = PetVisibility::default();
        assert!(!visibility.effective_visible());
        assert!(!visibility.room_active);
    }

    #[test]
    fn sem_sala_fica_oculto_mesmo_com_preferencia_ligada() {
        let mut visibility = PetVisibility::default();
        visibility.set_user_preference(true);
        assert!(!visibility.effective_visible());
    }

    #[test]
    fn sala_ativa_com_preferencia_ligada_mostra() {
        assert!(na_sala(true).effective_visible());
    }

    #[test]
    fn sala_ativa_com_preferencia_desligada_esconde() {
        assert!(!na_sala(false).effective_visible());
    }

    #[test]
    fn sair_da_sala_esconde_sem_apagar_a_preferencia() {
        let mut visibility = na_sala(true);
        visibility.set_room_active(false);
        assert!(!visibility.effective_visible());
        assert!(visibility.user_preference);
    }

    #[test]
    fn esconder_manualmente_na_sala_mantem_oculto() {
        let mut visibility = na_sala(true);
        visibility.request_hide();
        assert!(!visibility.effective_visible());
    }

    #[test]
    fn atualizacoes_da_sala_nao_desfazem_o_esconde_manual() {
        let mut visibility = na_sala(true);
        visibility.request_hide();
        // Snapshots repetidos da mesma sala e reaplicações da preferência.
        visibility.set_room_active(true);
        visibility.set_user_preference(true);
        assert!(!visibility.effective_visible());
    }

    #[test]
    fn mostrar_explicitamente_na_sala_volta_a_mostrar() {
        let mut visibility = na_sala(true);
        visibility.request_hide();
        visibility.request_show();
        assert!(visibility.effective_visible());
    }

    #[test]
    fn mostrar_explicitamente_fora_da_sala_continua_oculto() {
        let mut visibility = PetVisibility::default();
        visibility.request_show();
        assert!(!visibility.effective_visible());
    }

    #[test]
    fn mostrar_explicitamente_respeita_a_preferencia_desligada() {
        let mut visibility = na_sala(false);
        visibility.request_show();
        assert!(!visibility.effective_visible());
    }

    #[test]
    fn sessao_restaurada_so_mostra_depois_da_sala_confirmada() {
        let mut visibility = PetVisibility::default();
        // Durante a restauração ainda não há sala confirmada.
        visibility.request_show();
        assert!(!visibility.effective_visible());
        visibility.set_room_active(true);
        assert!(visibility.effective_visible());
    }

    #[test]
    fn religar_a_preferencia_e_um_pedido_explicito_de_mostrar() {
        let mut visibility = na_sala(true);
        visibility.request_hide();
        visibility.set_user_preference(false);
        assert!(!visibility.effective_visible());
        visibility.set_user_preference(true);
        assert!(visibility.effective_visible());
    }

    #[test]
    fn esconde_manual_vale_so_para_a_sala_atual() {
        let mut visibility = na_sala(true);
        visibility.request_hide();
        visibility.set_room_active(false);
        assert!(!visibility.effective_visible());
        visibility.set_room_active(true);
        assert!(visibility.effective_visible());
    }
}
