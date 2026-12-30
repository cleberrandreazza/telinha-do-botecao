//! Preferências do app desktop que o Windows precisa conhecer antes da interface carregar:
//! "Iniciar com o Windows" (abre oculto, só na bandeja) e "Minimizar para a bandeja ao fechar".
//!
//! Só valem no app instalado (release). No `tauri dev` ficam desligadas, senão o dev mexeria na
//! inicialização do Windows com o caminho do executável de debug.
//!
//! - Iniciar com o Windows: ligado por padrão na primeira execução; valor em `HKCU\...\Run` com `--minimizado` (sem plugin nem admin).
//! - Bandeja: o ícone existe sempre (o Pet depende dele). Iniciar oculto exige o ícone, senão a
//!   janela ficaria inalcançável.
//! - Fechar para a bandeja: ligado, o X só esconde a janela e "Sair" no menu da bandeja encerra;
//!   desligado, o X encerra o app inteiro (Pet incluído).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Argumento que o Windows passa ao abrir o app no logon.
pub const START_HIDDEN_ARG: &str = "--minimizado";
#[cfg(windows)]
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const RUN_VALUE: &str = "TelinhaDoBotecao";
const TRAY_ID: &str = "main-tray";

static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(false);
static TRAY_READY: AtomicBool = AtomicBool::new(false);
/// O último clique na bandeja foi duplo: o próximo soltar do botão já foi atendido.
static TRAY_DOUBLE_CLICKED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct StoredPrefs {
    close_to_tray: bool,
    /// A escolha de "Iniciar com o Windows" já foi feita (padrão aplicado na primeira execução
    /// ou alterada pela pessoa). Depois disso o app nunca religa sozinho.
    autostart_decided: bool,
    native_titlebar: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrefs {
    /// Falso no `tauri dev` e fora do Windows: a interface mostra a opção desativada.
    pub supported: bool,
    pub autostart: bool,
    pub close_to_tray: bool,
}

pub fn supported() -> bool {
    cfg!(all(windows, not(debug_assertions)))
}

/// Valor gravado no registro: caminho entre aspas + argumento de início oculto.
pub fn autostart_value(exe: &str) -> String {
    format!("\"{exe}\" {START_HIDDEN_ARG}")
}

pub fn args_request_hidden<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|arg| arg.as_ref() == START_HIDDEN_ARG)
}

fn prefs_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("desktop-prefs.json"))
}

fn parse_stored(raw: &str) -> StoredPrefs {
    serde_json::from_str(raw).unwrap_or_default()
}

fn load_stored(app: &AppHandle) -> StoredPrefs {
    prefs_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|raw| parse_stored(&raw))
        .unwrap_or_default()
}

fn save_stored(app: &AppHandle, prefs: &StoredPrefs) -> Result<(), String> {
    let path = prefs_path(app).ok_or("Sem pasta de configuração.")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    let raw = serde_json::to_string(prefs).map_err(|error| error.to_string())?;
    std::fs::write(path, raw).map_err(|error| error.to_string())
}

pub fn native_titlebar(app: &AppHandle) -> bool {
    load_stored(app).native_titlebar
}

pub fn set_native_titlebar(app: &AppHandle, native: bool) -> Result<(), String> {
    let mut stored = load_stored(app);
    if stored.native_titlebar == native {
        return Ok(());
    }
    stored.native_titlebar = native;
    save_stored(app, &stored)
}

#[cfg(windows)]
fn reg(args: &[&str]) -> Option<std::process::Output> {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: sem piscar um console.
    std::process::Command::new("reg")
        .args(args)
        .creation_flags(0x0800_0000)
        .output()
        .ok()
}

#[cfg(windows)]
fn autostart_enabled() -> bool {
    reg(&["query", RUN_KEY, "/v", RUN_VALUE])
        .map(|out| out.status.success())
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn autostart_enabled() -> bool {
    false
}

#[cfg(windows)]
fn set_autostart(enabled: bool) -> Result<(), String> {
    if enabled {
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        let data = autostart_value(&exe.to_string_lossy());
        let out = reg(&["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", data.as_str(), "/f"])
            .ok_or("Não consegui falar com o registro do Windows.")?;
        if out.status.success() {
            Ok(())
        } else {
            Err("O Windows recusou gravar a inicialização automática.".into())
        }
    } else if !autostart_enabled() {
        Ok(())
    } else {
        let out = reg(&["delete", RUN_KEY, "/v", RUN_VALUE, "/f"])
            .ok_or("Não consegui falar com o registro do Windows.")?;
        if out.status.success() {
            Ok(())
        } else {
            Err("O Windows recusou remover a inicialização automática.".into())
        }
    }
}

#[cfg(not(windows))]
fn set_autostart(_enabled: bool) -> Result<(), String> {
    Err("Disponível só no Windows.".into())
}

fn show_main(app: &AppHandle) {
    crate::deep_link::focus_main(app);
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let open = MenuItem::with_id(app, "tray-open", "Mostrar Pet", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "tray-settings", "Configurações", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "Sair", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &settings, &quit])?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Telinha do Botecão")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-open" => crate::pet_overlay::show_pet(app),
            "tray-settings" => show_main(app),
            "tray-quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                    TRAY_DOUBLE_CLICKED.store(true, Ordering::SeqCst);
                    show_main(app);
                }
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => {
                    // O soltar do clique duplo chega depois dele e daria o foco ao Pet.
                    if TRAY_DOUBLE_CLICKED.swap(false, Ordering::SeqCst) {
                        return;
                    }
                    // Sem Pet na tela (fora de sala ou desligado), o clique traz a janela principal.
                    crate::pet_overlay::show_pet(app);
                    if !crate::pet_overlay::pet_visible() {
                        show_main(app);
                    }
                }
                _ => {}
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// A janela do Pet e a bandeja são o ponto de entrada da experiência desktop.
pub fn install_overlay_tray(app: &AppHandle) {
    ensure_tray(app);
}

/// Cria o ícone da bandeja se ainda não existe. Ele nunca sai: o Pet escondido só volta por ele.
fn ensure_tray(app: &AppHandle) {
    if TRAY_READY.load(Ordering::SeqCst) {
        return;
    }
    match build_tray(app) {
        Ok(()) => TRAY_READY.store(true, Ordering::SeqCst),
        Err(error) => eprintln!("[telinha] bandeja não criada: {error}"),
    }
}

/// Primeira execução do app instalado: "Iniciar com o Windows" nasce ligado.
fn autostart_default_pending(stored: &StoredPrefs) -> bool {
    !stored.autostart_decided
}

/// Chamado no `setup`. Devolve true quando a janela deve ficar oculta (logon do Windows).
pub fn init(app: &tauri::App) -> bool {
    if !supported() {
        return false;
    }
    let handle = app.handle();
    let mut stored = load_stored(handle);
    CLOSE_TO_TRAY.store(stored.close_to_tray, Ordering::SeqCst);
    if autostart_default_pending(&stored) {
        // Padrão ligado. Se o Windows recusar, não marca como decidido e tenta de novo na próxima.
        if set_autostart(true).is_ok() {
            stored.autostart_decided = true;
            let _ = save_stored(handle, &stored);
        }
    }
    let autostart = autostart_enabled();
    if autostart {
        // O exe pode ter mudado de pasta: regrava o caminho atual.
        let _ = set_autostart(true);
    }
    ensure_tray(handle);
    TRAY_READY.load(Ordering::SeqCst) && autostart && args_request_hidden(std::env::args())
}

/// O X só esconde a janela com a opção ligada e o ícone de pé; senão o app encerra.
fn hides_on_close(close_to_tray: bool, tray_ready: bool) -> bool {
    close_to_tray && tray_ready
}

/// Decisão do X da janela principal, usada por `pet_overlay::on_window_event`.
pub fn main_close_hides() -> bool {
    hides_on_close(
        CLOSE_TO_TRAY.load(Ordering::SeqCst),
        TRAY_READY.load(Ordering::SeqCst),
    )
}

fn snapshot() -> DesktopPrefs {
    DesktopPrefs {
        supported: supported(),
        autostart: supported() && autostart_enabled(),
        close_to_tray: supported() && CLOSE_TO_TRAY.load(Ordering::SeqCst),
    }
}

#[tauri::command]
pub fn desktop_prefs_get() -> DesktopPrefs {
    snapshot()
}

#[tauri::command]
pub fn desktop_prefs_set(
    app: AppHandle,
    autostart: Option<bool>,
    close_to_tray: Option<bool>,
) -> Result<DesktopPrefs, String> {
    if !supported() {
        return Err("Disponível só no app instalado.".into());
    }
    let mut stored = load_stored(&app);
    if let Some(enabled) = close_to_tray {
        CLOSE_TO_TRAY.store(enabled, Ordering::SeqCst);
        stored.close_to_tray = enabled;
        save_stored(&app, &stored)?;
    }
    if let Some(enabled) = autostart {
        set_autostart(enabled)?;
        // Quem desliga continua desligado: a escolha vira definitiva.
        stored.autostart_decided = true;
        save_stored(&app, &stored)?;
    }
    Ok(snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o_x_so_esconde_com_a_opcao_ligada_e_a_bandeja_de_pe() {
        assert!(hides_on_close(true, true));
        assert!(!hides_on_close(false, true));
        assert!(!hides_on_close(true, false));
    }

    #[test]
    fn valor_do_registro_leva_aspas_e_o_argumento_oculto() {
        assert_eq!(
            autostart_value(r"C:\Users\Ana Maria\Telinha do Botecão.exe"),
            "\"C:\\Users\\Ana Maria\\Telinha do Botecão.exe\" --minimizado"
        );
    }

    #[test]
    fn reconhece_o_argumento_de_inicio_oculto() {
        assert!(args_request_hidden(["app.exe", "--minimizado"]));
        assert!(!args_request_hidden(["app.exe", "telinha://sala/ABC234"]));
        assert!(!args_request_hidden(Vec::<String>::new()));
    }

    #[test]
    fn autostart_nasce_ligado_so_ate_a_primeira_escolha() {
        assert!(autostart_default_pending(&StoredPrefs::default()));
        assert!(autostart_default_pending(&parse_stored("{\"closeToTray\":true}")));
        assert!(!autostart_default_pending(&parse_stored("{\"autostartDecided\":true}")));
    }

    #[test]
    fn preferencias_salvas_toleram_arquivo_vazio_ou_quebrado() {
        assert_eq!(
            parse_stored("{\"closeToTray\":true}"),
            StoredPrefs { close_to_tray: true, autostart_decided: false, native_titlebar: false }
        );
        assert_eq!(parse_stored("{}"), StoredPrefs::default());
        assert_eq!(parse_stored("lixo"), StoredPrefs::default());
    }

    #[test]
    fn barra_nativa_fica_guardada_no_arquivo() {
        assert!(parse_stored("{\"nativeTitlebar\":true}").native_titlebar);
        assert!(!parse_stored("{}").native_titlebar);
    }
}
