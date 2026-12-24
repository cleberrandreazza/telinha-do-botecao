use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const PET_LABEL: &str = "pet";
static PET_BEHAVIOR: OnceLock<Mutex<String>> = OnceLock::new();
static PET_VISIBILITY: OnceLock<Mutex<PetVisibility>> = OnceLock::new();
static PET_SKIN: OnceLock<Mutex<String>> = OnceLock::new();
static PET_TARGET_APP: OnceLock<Mutex<Option<String>>> = OnceLock::new();
static PET_SCALE: OnceLock<Mutex<f64>> = OnceLock::new();
static PET_CORNER: OnceLock<Mutex<String>> = OnceLock::new();
/// Arraste em andamento: a janela não pode virar click-through no meio dele.
static PET_DRAGGING: AtomicBool = AtomicBool::new(false);
/// Dock e menu abertos na página do Pet: só eles, além do bicho, recebem clique.
static PET_PANEL: Mutex<PetPanel> = Mutex::new(PetPanel { dock_open: false, popover_height: 0.0 });
/// Último lugar em que a pessoa soltou o Pet, também gravado em disco.
static PET_PLACE: Mutex<PetPlace> = Mutex::new(PetPlace { free: None, follow: None });
/// Canto escolhido nas configurações: o lugar guardado na janela acompanhada deixa de valer.
static FOLLOW_RESET: AtomicBool = AtomicBool::new(false);

type Rect = (i32, i32, i32, i32);

#[derive(Clone, Copy, Default)]
struct PetPanel {
    dock_open: bool,
    popover_height: f64,
}

/// `free` é a posição da janela do Pet na tela; `follow`, a distância até o canto superior esquerdo
/// da janela acompanhada. Fica fora de `pet-settings.json`, que a janela principal regrava inteiro.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(default)]
struct PetPlace {
    free: Option<(i32, i32)>,
    follow: Option<(i32, i32)>,
}

/// Janela que o Pet acompanha.
#[derive(Clone, Copy)]
struct TargetWindow {
    #[cfg_attr(not(windows), allow(dead_code))]
    hwnd: isize,
    rect: Rect,
    minimized: bool,
}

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
fn target_app_slot() -> &'static Mutex<Option<String>> {
    PET_TARGET_APP.get_or_init(|| Mutex::new(None))
}
fn scale_slot() -> &'static Mutex<f64> {
    PET_SCALE.get_or_init(|| Mutex::new(1.0))
}
fn corner_slot() -> &'static Mutex<String> {
    PET_CORNER.get_or_init(|| Mutex::new(default_pet_position()))
}
fn read_corner() -> String {
    corner_slot().lock().unwrap_or_else(|e| e.into_inner()).clone()
}
fn has_pet() -> bool {
    skin_slot().lock().unwrap_or_else(|e| e.into_inner()).as_str() != "none"
}
fn read_pet_scale() -> f64 {
    *scale_slot().lock().unwrap_or_else(|e| e.into_inner())
}

fn read_behavior() -> String {
    behavior_slot().lock().unwrap_or_else(|e| e.into_inner()).clone()
}
fn read_target_app() -> String {
    target_app_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_else(|| DEFAULT_TARGET_APP.into())
}
fn read_place() -> PetPlace {
    *PET_PLACE.lock().unwrap_or_else(|e| e.into_inner())
}
fn read_visibility() -> PetVisibility {
    *visibility_slot().lock().unwrap_or_else(|e| e.into_inner())
}

/// Há uma sala aberta (o Pet só existe dentro dela).
pub fn room_active() -> bool {
    read_visibility().room_active
}

fn update_visibility(change: impl FnOnce(&mut PetVisibility)) -> PetVisibility {
    let mut visibility = visibility_slot().lock().unwrap_or_else(|e| e.into_inner());
    change(&mut visibility);
    *visibility
}

/// Aplica a decisão central só na janela nativa do Pet: mostra ou esconde,
/// nunca fecha/destrói, não mexe na sala nem na mídia.
fn emit_pet_visibility(app: &AppHandle) {
    let visible = read_visibility().effective_visible();
    let _ = app.emit("telinha-pet-visibility", visible);
}

fn apply_pet_visibility(app: &AppHandle) -> Result<(), String> {
    let Some(pet) = app.get_webview_window(PET_LABEL) else {
        return Ok(());
    };
    if read_visibility().effective_visible() {
        pet.show().map_err(|error| error.to_string())?;
    } else {
        pet.hide().map_err(|error| error.to_string())?;
    }
    emit_pet_visibility(app);
    Ok(())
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
            .inner_size(PET_WINDOW_WIDTH, PET_WINDOW_HEIGHT)
            // Perfil próprio do WebView2 não herda as flags da janela principal. Sem o autoplay
            // liberado, o AudioContext do Pet nasce suspenso e os sons só tocam depois de um clique,
            // que a janela click-through quase nunca recebe.
            .additional_browser_args(PET_BROWSER_ARGS)
            .data_directory(pet_data_directory(&handle))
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
        let _ = place_on_monitor_corner(&pet, &default_pet_position());
        if let Ok(saved) = load_settings_file(&handle) {
            if let Some(settings) = saved {
                *behavior_slot().lock().unwrap_or_else(|e| e.into_inner()) =
                    settings.behavior.clone();
                update_visibility(|visibility| visibility.set_user_preference(settings.visible));
                *skin_slot().lock().unwrap_or_else(|e| e.into_inner()) = settings.skin.clone();
                *target_app_slot()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = settings.followed_app();
                *scale_slot().lock().unwrap_or_else(|e| e.into_inner()) =
                    if settings.scale.is_finite() {
                        settings.scale.clamp(0.7, 1.5)
                    } else {
                        1.0
                    };
                *corner_slot().lock().unwrap_or_else(|e| e.into_inner()) = settings.position.clone();
                let _ = place_on_monitor_corner(&pet, &settings.position);
                let _ = pet.set_always_on_top(settings.behavior == "free");
            }
        }
        *PET_PLACE.lock().unwrap_or_else(|e| e.into_inner()) = load_place_file(&handle);
        restore_free_place(&pet);
        let _ = pet.set_ignore_cursor_events(true);
        // Criada escondida e reconciliada pela política: sem sala ativa continua oculta.
        let _ = apply_pet_visibility(&handle);
        let pet = pet.clone();
        thread::spawn(move || {
            let mut ignoring = true;
            let mut outside_since: Option<Instant> = None;
            // A janela nasce escondida: a primeira volta reconcilia com a política.
            let mut was_hidden_for_anchor = true;
            let mut follow = FollowState::restored(read_place().follow);
            let mut last_facing: Option<&'static str> = None;
            let mut opens_below = false;
            let mut layer = PetLayer::new(&pet);
            loop {
                let behavior = read_behavior();
                let policy_visible = read_visibility().effective_visible();
                let mut target_hwnd = None;
                if FOLLOW_RESET.swap(false, Ordering::Relaxed) {
                    follow = FollowState::default();
                }
                if !policy_visible {
                    let _ = pet.hide();
                    was_hidden_for_anchor = true;
                    follow = FollowState::restored(read_place().follow);
                } else if behavior == "discord" {
                    match find_target_window(&read_target_app()) {
                        Some(window) if !window.minimized => {
                            target_hwnd = Some(window.hwnd);
                            let content = pet_content_box(read_pet_scale(), pet.scale_factor().unwrap_or(1.0), has_pet());
                            let current = pet.outer_position().ok().map(|p| (p.x, p.y));
                            let target = follow.next(
                                window.rect,
                                &read_corner(),
                                content,
                                current,
                            );
                            if current != Some(target) {
                                let _ = pet
                                    .set_position(tauri::PhysicalPosition::new(target.0, target.1));
                            }
                            let _ = pet.show();
                            was_hidden_for_anchor = false;
                        }
                        _ => {
                            let _ = pet.hide();
                            was_hidden_for_anchor = true;
                            follow = FollowState::restored(read_place().follow);
                        }
                    }
                } else {
                    follow = FollowState::restored(read_place().follow);
                    if was_hidden_for_anchor {
                        let _ = pet.show();
                        was_hidden_for_anchor = false;
                    }
                }
                if policy_visible {
                    layer.enforce(&pet, &behavior, target_hwnd);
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
                    let panel = *PET_PANEL.lock().unwrap_or_else(|e| e.into_inner());
                    let hit = hit_regions(read_pet_scale(), has_pet(), panel, opens_below)
                        .iter()
                        .any(|area| {
                            x >= area.0 * scale && x < area.2 * scale && y >= area.1 * scale && y < area.3 * scale
                        });
                    Some((hit, facing))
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
                if interactive || PET_DRAGGING.load(Ordering::Relaxed) {
                    outside_since = None;
                    if ignoring {
                        opens_below = popover_opens_below(&pet);
                        let _ = pet.emit("telinha-pet-popover-below", opens_below);
                        let _ = pet.set_ignore_cursor_events(false);
                        ignoring = false;
                    }
                } else if !ignoring {
                    let since = outside_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= Duration::from_millis(180) {
                        let _ = pet.set_ignore_cursor_events(true);
                        // Sem eventos do mouse a página pode não ver a saída: ela fecha a dock por aqui.
                        let _ = pet.emit("telinha-pet-pointer-left", ());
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

/// Acha a janela do app acompanhado e continua nela enquanto existir. Entre várias, vale a usada por
/// último que esteja aberta na tela.
#[cfg(windows)]
fn find_target_window(app: &str) -> Option<TargetWindow> {
    use crate::capture::{enum_hwnds, executable_name, is_cloaked, is_tool_window, window_pid, window_title};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindowVisible};
    struct Search {
        app: String,
        hwnd: Option<isize>,
        at: Instant,
    }
    static LAST: Mutex<Option<Search>> = Mutex::new(None);
    let visible = |hwnd: HWND| unsafe { IsWindowVisible(hwnd) }.as_bool();
    let minimized = |hwnd: HWND| unsafe { IsIconic(hwnd) }.as_bool();
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let known = last.as_ref().filter(|search| search.app == app).and_then(|search| match search.hwnd {
        Some(hwnd) if visible(HWND(hwnd as *mut _)) => Some(Some(hwnd)),
        // App fechado: abrir cada processo a cada volta do loop custaria CPU à toa.
        None if search.at.elapsed() < Duration::from_millis(500) => Some(None),
        _ => None,
    });
    let hwnd = known.unwrap_or_else(|| {
        // EnumWindows vem da frente para o fundo.
        let windows: Vec<HWND> = enum_hwnds()
            .unwrap_or_default()
            .into_iter()
            .filter(|hwnd| {
                visible(*hwnd)
                    && !is_cloaked(*hwnd)
                    && !is_tool_window(*hwnd)
                    && !window_title(*hwnd).trim().is_empty()
                    && is_followed_app(&executable_name(window_pid(*hwnd)), app)
            })
            .collect();
        let found = windows.iter().find(|hwnd| !minimized(**hwnd)).or(windows.first());
        let hwnd = found.map(|hwnd| hwnd.0 as isize);
        *last = Some(Search { app: app.to_string(), hwnd, at: Instant::now() });
        hwnd
    })?;
    let handle = HWND(hwnd as *mut _);
    Some(TargetWindow { hwnd, rect: window_rect(handle)?, minimized: minimized(handle) })
}

/// Mantém o Pet na camada escolhida. O "sempre no topo" do Windows é só uma faixa: outra janela da
/// mesma faixa aberta em tela cheia passa por cima, e uma janela comum sobe quando recebe um clique.
/// Por isso a camada é conferida sempre, e só é corrigida quando está errada.
#[cfg(windows)]
struct PetLayer {
    hwnd: isize,
    /// "Mostrar área de trabalho" (Win+D) põe a área de trabalho por cima de tudo; o Pet sobe junto.
    raised_with_desktop: bool,
}

#[cfg(windows)]
impl PetLayer {
    fn new(pet: &tauri::WebviewWindow) -> Self {
        Self {
            hwnd: pet.hwnd().map(|hwnd| hwnd.0 as isize).unwrap_or(0),
            raised_with_desktop: false,
        }
    }

    fn enforce(&mut self, pet: &tauri::WebviewWindow, behavior: &str, target: Option<isize>) {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GW_HWNDNEXT, GW_HWNDPREV, HWND_BOTTOM, HWND_TOPMOST,
        };
        if self.hwnd == 0 {
            return;
        }
        let hwnd = HWND(self.hwnd as *mut _);
        if behavior == "discord" {
            self.raised_with_desktop = false;
            if let Some(target) = target {
                stack_above(hwnd, HWND(target as *mut _));
            }
            return;
        }
        if behavior != "desktop" {
            self.raised_with_desktop = false;
            // Só disputa com tela cheia: menus e avisos do Windows continuam por cima do Pet.
            let foreground = unsafe { GetForegroundWindow() };
            let covered = || {
                any_window(hwnd, GW_HWNDPREV, |other| other == foreground)
                    && window_rect(foreground).is_some_and(|rect| fills_a_monitor(pet, rect))
            };
            if !is_topmost(hwnd) || covered() {
                set_layer(hwnd, HWND_TOPMOST);
            }
            return;
        }
        let Some(own) = window_rect(hwnd) else { return };
        if self.raised_with_desktop {
            let foreground = unsafe { GetForegroundWindow() };
            if foreground.is_invalid() || foreground == hwnd || is_shell_window(foreground) {
                return;
            }
            self.raised_with_desktop = false;
            set_layer(hwnd, HWND_BOTTOM);
            return;
        }
        let overlaps = |other: HWND| window_rect(other).is_some_and(|rect| intersects(own, rect));
        if any_window(hwnd, GW_HWNDPREV, |other| is_desktop_window(other) && overlaps(other)) {
            self.raised_with_desktop = true;
            set_layer(hwnd, HWND_TOPMOST);
        } else if any_window(hwnd, GW_HWNDNEXT, |other| !is_desktop_window(other) && overlaps(other)) {
            set_layer(hwnd, HWND_BOTTOM);
        }
    }
}

#[cfg(not(windows))]
struct PetLayer;

#[cfg(not(windows))]
impl PetLayer {
    fn new(_pet: &tauri::WebviewWindow) -> Self {
        Self
    }
    fn enforce(&mut self, _pet: &tauri::WebviewWindow, _behavior: &str, _target: Option<isize>) {}
}

#[cfg(windows)]
fn is_topmost(hwnd: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongPtrW, GWL_EXSTYLE, WS_EX_TOPMOST};
    let style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
    style & WS_EX_TOPMOST.0 != 0
}

/// Põe o Pet logo acima da janela acompanhada: o que cobre a janela cobre o Pet também.
#[cfg(windows)]
fn stack_above(
    pet: windows::Win32::Foundation::HWND,
    target: windows::Win32::Foundation::HWND,
) {
    use windows::Win32::UI::WindowsAndMessaging::{GW_HWNDPREV, HWND_NOTOPMOST, HWND_TOPMOST};
    let Some(own) = window_rect(pet) else { return };
    let topmost = is_topmost(target);
    // Só conta o que está entre os dois e encosta no Pet; o resto não muda o que se vê.
    let next = std::cell::Cell::new(None);
    let above = find_window(target, GW_HWNDPREV, |other| {
        if next.get().is_none() {
            next.set(Some(other));
        }
        other == pet || window_rect(other).is_some_and(|rect| intersects(own, rect))
    });
    if above == Some(pet) && is_topmost(pet) == topmost {
        return;
    }
    match next.get().filter(|other| *other != pet) {
        Some(other) if is_topmost(other) == topmost => set_layer(pet, other),
        _ if topmost => set_layer(pet, HWND_TOPMOST),
        // Nada comum por cima da janela. Entrar logo depois de uma janela "sempre no topo" deixaria o
        // Pet no topo também, e HWND_TOP é ignorado com outro programa em foco: sobe e desce de faixa.
        _ => {
            if !is_topmost(pet) {
                set_layer(pet, HWND_TOPMOST);
            }
            set_layer(pet, HWND_NOTOPMOST);
        }
    }
}

/// Percorre as janelas visíveis acima ou abaixo de `from` na ordem de empilhamento.
#[cfg(windows)]
fn find_window(
    from: windows::Win32::Foundation::HWND,
    direction: windows::Win32::UI::WindowsAndMessaging::GET_WINDOW_CMD,
    test: impl Fn(windows::Win32::Foundation::HWND) -> bool,
) -> Option<windows::Win32::Foundation::HWND> {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindow, IsWindowVisible};
    let mut current = from;
    // A ordem pode mudar durante a volta; o limite evita andar em círculo.
    for _ in 0..4096 {
        current = match unsafe { GetWindow(current, direction) } {
            Ok(next) if !next.is_invalid() => next,
            _ => return None,
        };
        if unsafe { IsWindowVisible(current) }.as_bool() && test(current) {
            return Some(current);
        }
    }
    None
}

#[cfg(windows)]
fn any_window(
    from: windows::Win32::Foundation::HWND,
    direction: windows::Win32::UI::WindowsAndMessaging::GET_WINDOW_CMD,
    test: impl Fn(windows::Win32::Foundation::HWND) -> bool,
) -> bool {
    find_window(from, direction, test).is_some()
}

#[cfg(windows)]
fn window_rect(hwnd: windows::Win32::Foundation::HWND) -> Option<(i32, i32, i32, i32)> {
    let mut rect = windows::Win32::Foundation::RECT::default();
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut rect) }.ok()?;
    Some((rect.left, rect.top, rect.right, rect.bottom))
}

#[cfg(windows)]
fn window_class(hwnd: windows::Win32::Foundation::HWND) -> String {
    let mut name = [0u16; 64];
    let len = unsafe { windows::Win32::UI::WindowsAndMessaging::GetClassNameW(hwnd, &mut name) };
    String::from_utf16_lossy(&name[..len.max(0) as usize])
}

#[cfg(windows)]
fn is_desktop_window(hwnd: windows::Win32::Foundation::HWND) -> bool {
    matches!(window_class(hwnd).as_str(), "Progman" | "WorkerW")
}

#[cfg(windows)]
fn is_shell_window(hwnd: windows::Win32::Foundation::HWND) -> bool {
    is_desktop_window(hwnd)
        || matches!(window_class(hwnd).as_str(), "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

#[cfg(windows)]
fn set_layer(
    hwnd: windows::Win32::Foundation::HWND,
    after: windows::Win32::Foundation::HWND,
) {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let _ = unsafe {
        SetWindowPos(
            hwnd,
            Some(after),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
        )
    };
}

#[cfg(windows)]
fn fills_a_monitor(pet: &tauri::WebviewWindow, rect: (i32, i32, i32, i32)) -> bool {
    pet.available_monitors().unwrap_or_default().iter().any(|monitor| {
        let (origin, size) = (monitor.position(), monitor.size());
        rect.0 <= origin.x
            && rect.1 <= origin.y
            && rect.2 >= origin.x + size.width as i32
            && rect.3 >= origin.y + size.height as i32
    })
}

fn intersects(a: (i32, i32, i32, i32), b: (i32, i32, i32, i32)) -> bool {
    a.0 < b.2 && b.0 < a.2 && a.1 < b.3 && b.1 < a.3
}

fn work_area(monitor: &tauri::Monitor) -> (i32, i32, i32, i32) {
    let work = monitor.work_area();
    (
        work.position.x,
        work.position.y,
        work.position.x.saturating_add(work.size.width as i32),
        work.position.y.saturating_add(work.size.height as i32),
    )
}

/// Perto do topo o menu do Pet não cabe para cima: abre para baixo da dock.
fn popover_opens_below(pet: &tauri::WebviewWindow) -> bool {
    let (Ok(position), Ok(Some(monitor))) = (pet.outer_position(), pet.current_monitor()) else {
        return false;
    };
    menu_cut_at_top(work_area(&monitor).1, position.y, monitor.scale_factor())
}

fn menu_cut_at_top(area_top: i32, window_y: i32, dpi: f64) -> bool {
    f64::from(window_y) + POPOVER_TOP * dpi < f64::from(area_top)
}

/// Arrasta o Pet até o botão do mouse soltar. O arraste do sistema mede a janela inteira, que é quase
/// toda transparente, e não deixava o bicho chegar ao topo. Aqui o limite é a área visível dele.
#[cfg(windows)]
#[tauri::command]
pub async fn drag_pet_window(app: AppHandle) -> Result<(), String> {
    let pet = app
        .get_webview_window(PET_LABEL)
        .ok_or("Janela do Pet indisponível.")?;
    if PET_DRAGGING.swap(true, Ordering::Relaxed) {
        return Ok(());
    }
    let result = tauri::async_runtime::spawn_blocking(move || drag_until_release(&pet)).await;
    PET_DRAGGING.store(false, Ordering::Relaxed);
    remember_place(&app);
    result.map_err(|error| error.to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn drag_pet_window(app: AppHandle) -> Result<(), String> {
    app.get_webview_window(PET_LABEL)
        .ok_or("Janela do Pet indisponível.")?
        .start_dragging()
        .map_err(|error| error.to_string())
}

#[cfg(windows)]
fn drag_until_release(pet: &tauri::WebviewWindow) -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetSystemMetrics, SM_SWAPBUTTON};
    let cursor = || {
        let mut point = windows::Win32::Foundation::POINT::default();
        unsafe { GetCursorPos(&mut point) }.ok().map(|_| (point.x, point.y))
    };
    // GetAsyncKeyState lê o botão físico: com os botões trocados, o principal é o direito.
    let button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 { VK_RBUTTON } else { VK_LBUTTON };
    let monitors: Vec<_> = pet
        .available_monitors()
        .map_err(|error| error.to_string())?
        .iter()
        .map(|monitor| {
            let (origin, size) = (monitor.position(), monitor.size());
            let full = (origin.x, origin.y, origin.x + size.width as i32, origin.y + size.height as i32);
            (full, work_area(monitor), monitor.scale_factor())
        })
        .collect();
    let origin = pet.outer_position().map_err(|error| error.to_string())?;
    let start = cursor().ok_or("Cursor indisponível.")?;
    let mut last = (origin.x, origin.y);
    while unsafe { GetAsyncKeyState(i32::from(button.0)) } < 0 {
        if let Some(now) = cursor() {
            let mut target = (origin.x + now.0 - start.0, origin.y + now.1 - start.1);
            if let Some((_, work, dpi)) = monitors.iter().find(|(full, _, _)| {
                now.0 >= full.0 && now.0 < full.2 && now.1 >= full.1 && now.1 < full.3
            }) {
                target = clamp_inside(*work, target, pet_content_box(read_pet_scale(), *dpi, has_pet()));
            }
            if target != last {
                pet.set_position(tauri::PhysicalPosition::new(target.0, target.1))
                    .map_err(|error| error.to_string())?;
                last = target;
            }
        }
        thread::sleep(Duration::from_millis(8));
    }
    Ok(())
}

/// Guarda onde o Pet foi solto, para voltar ao mesmo lugar depois de esconder ou reabrir o app.
#[cfg(windows)]
fn remember_place(app: &AppHandle) {
    let Some(position) = app.get_webview_window(PET_LABEL).and_then(|pet| pet.outer_position().ok()) else {
        return;
    };
    let mut place = read_place();
    if read_behavior() == "discord" {
        let Some(window) = find_target_window(&read_target_app()).filter(|window| !window.minimized) else {
            return;
        };
        place.follow = Some((position.x - window.rect.0, position.y - window.rect.1));
    } else {
        place.free = Some((position.x, position.y));
    }
    store_place(app, place);
}

fn store_place(app: &AppHandle, place: PetPlace) {
    *PET_PLACE.lock().unwrap_or_else(|e| e.into_inner()) = place;
    let saved = place_file(app).and_then(|path| {
        if let Some(directory) = path.parent() {
            std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        }
        let json = serde_json::to_vec(&place).map_err(|error| error.to_string())?;
        std::fs::write(path, json).map_err(|error| error.to_string())
    });
    if let Err(error) = saved {
        eprintln!("[telinha] posição do Pet não gravada: {error}");
    }
}

fn place_file(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join("pet-position.json"))
        .map_err(|error| error.to_string())
}

fn load_place_file(app: &AppHandle) -> PetPlace {
    place_file(app)
        .ok()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Volta ao último lugar solto na tela. Sem lugar guardado, ou com o monitor dele desligado, fica onde está.
fn restore_free_place(pet: &tauri::WebviewWindow) {
    let Some(place) = read_place().free else { return };
    let areas: Vec<_> = pet
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| (work_area(monitor), pet_content_box(read_pet_scale(), monitor.scale_factor(), has_pet())))
        .collect();
    if let Some((x, y)) = restored_position(&areas, place) {
        let _ = pet.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

/// Posição guardada, presa à área útil do monitor onde está o centro do Pet.
fn restored_position(areas: &[(Rect, Rect)], place: (i32, i32)) -> Option<(i32, i32)> {
    areas
        .iter()
        .find(|(area, content)| {
            let x = place.0 + (content.0 + content.2) / 2;
            let y = place.1 + (content.1 + content.3) / 2;
            x >= area.0 && x < area.2 && y >= area.1 && y < area.3
        })
        .map(|(area, content)| clamp_inside(*area, place, *content))
}

/// Áreas da janela do Pet que recebem clique, em px lógicos: o bicho, a dock aberta e o menu aberto.
/// Mesmas medidas de `pet_content_box`; os vãos entre elas entram para o mouse passar de uma à outra.
fn hit_regions(pet_scale: f64, has_pet: bool, panel: PetPanel, below: bool) -> Vec<(f64, f64, f64, f64)> {
    let centered = |width: f64, top: f64, bottom: f64| {
        ((PET_WINDOW_WIDTH - width) / 2.0, top, (PET_WINDOW_WIDTH + width) / 2.0, bottom)
    };
    let dock_bottom = PET_STAGE_HEIGHT - 16.0;
    let dock_top = dock_bottom - 40.0;
    let mut regions = Vec::with_capacity(3);
    if has_pet {
        let button = (72.0 * pet_scale.clamp(0.7, 1.5)).round() + 12.0;
        let bottom = dock_top - 6.0;
        regions.push(centered(button, bottom - button, if panel.dock_open { dock_top } else { bottom }));
    }
    if panel.dock_open {
        regions.push(centered(252.0, dock_top, dock_bottom));
        if panel.popover_height > 0.0 {
            regions.push(if below {
                centered(230.0, dock_bottom, dock_bottom + 8.0 + panel.popover_height)
            } else {
                centered(230.0, dock_top - 8.0 - panel.popover_height, dock_top)
            });
        }
    }
    regions
}

/// A página do Pet avisa o que está aberto; sem isso a área clicável é só o bicho.
#[tauri::command]
pub fn set_pet_panel(dock_open: bool, popover_height: f64) {
    *PET_PANEL.lock().unwrap_or_else(|e| e.into_inner()) = PetPanel { dock_open, popover_height };
}

/// Área visível da janela do Pet (bicho + dock que abre no hover), em px físicos a partir do canto
/// da janela. Espelha o `PetOverlay`: coluna centralizada em `bottom-4`, botão `72 × escala + 12`,
/// `gap-1.5` e dock `h-10 w-[252px]`. O resto da janela é transparente. Sem bicho, só a dock conta.
fn pet_content_box(pet_scale: f64, dpi: f64, has_pet: bool) -> (i32, i32, i32, i32) {
    let button = if has_pet { (72.0 * pet_scale.clamp(0.7, 1.5)).round() + 12.0 } else { 0.0 };
    let width = button.max(252.0);
    let bottom = PET_STAGE_HEIGHT - 16.0;
    let top = bottom - 40.0 - if has_pet { 6.0 + button } else { 0.0 };
    let left = (PET_WINDOW_WIDTH - width) / 2.0;
    let px = |value: f64| (value * dpi).round() as i32;
    (px(left), px(top), px(left + width), px(bottom))
}

const PET_MARGIN: i32 = 16;

const PET_WINDOW_WIDTH: f64 = 380.0;
/// Parte de cima da janela: menu que abre para cima, bicho e dock (`h-[440px]` no `PetOverlay`).
const PET_STAGE_HEIGHT: f64 = 440.0;
/// O resto, embaixo, é o espaço do menu quando ele abre para baixo.
const PET_WINDOW_HEIGHT: f64 = PET_STAGE_HEIGHT + 260.0;
/// Altura em que começa o menu mais alto quando ele abre para cima.
const POPOVER_TOP: f64 = 110.0;

/// Prévia da transmissão: o vídeo é composto junto com a página. Numa camada própria da GPU ele
/// pode cobrir a barra da janela. As demais opções são as que o Tauri usa por padrão.
const PREVIEW_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
     --autoplay-policy=no-user-gesture-required \
     --disable-direct-composition-video-overlays";

const PET_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
     --autoplay-policy=no-user-gesture-required \
     --disable-background-timer-throttling \
     --disable-backgrounding-occluded-windows \
     --disable-renderer-backgrounding";

/// Pasta do WebView2 do Pet. Com `TELINHA_PROFILE` (QA com várias instâncias na mesma máquina),
/// cada perfil tem a sua: uma pasta compartilhada junta os Pets de todas as instâncias num só
/// processo do navegador.
fn pet_data_directory(app: &AppHandle) -> std::path::PathBuf {
    let profile = std::env::var("TELINHA_PROFILE")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    match profile {
        Some(profile) => std::env::temp_dir().join(format!("telinha-profile-{profile}-pet")),
        None => app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir())
            .join("pet-webview"),
    }
}

/// Posição da janela do Pet que põe o bicho no canto pedido da área, a `PET_MARGIN` das bordas.
fn corner_position(area: (i32, i32, i32, i32), corner: &str, content: (i32, i32, i32, i32)) -> (i32, i32) {
    let (left, top, right, bottom) = area;
    let x_left = left + PET_MARGIN - content.0;
    let x_right = right - PET_MARGIN - content.2;
    let y_top = top + PET_MARGIN - content.1;
    let y_bottom = bottom - PET_MARGIN - content.3;
    match corner {
        "top-left" => (x_left, y_top),
        "top-right" => (x_right, y_top),
        "bottom-left" => (x_left, y_bottom),
        _ => (x_right, y_bottom),
    }
}

/// Mantém a área visível do Pet dentro da área. Área menor que o Pet encosta no topo/esquerda.
fn clamp_inside(area: (i32, i32, i32, i32), position: (i32, i32), content: (i32, i32, i32, i32)) -> (i32, i32) {
    let (left, top, right, bottom) = area;
    let min_x = left - content.0;
    let max_x = (right - content.2).max(min_x);
    let min_y = top - content.1;
    let max_y = (bottom - content.3).max(min_y);
    (position.0.clamp(min_x, max_x), position.1.clamp(min_y, max_y))
}

/// Modo "seguir programa": o Pet guarda onde está em relação à janela acompanhada. Mover a janela leva
/// o Pet junto no mesmo lugar; arrastar o Pet muda esse lugar; trocar o canto nas configurações volta
/// ao canto escolhido.
#[derive(Default)]
struct FollowState {
    offset: Option<(i32, i32)>,
    last_rect: Option<(i32, i32, i32, i32)>,
    last_set: Option<(i32, i32)>,
    corner: Option<String>,
}

impl FollowState {
    /// Começa no lugar guardado, se houver; senão, no canto escolhido.
    fn restored(offset: Option<(i32, i32)>) -> Self {
        Self { offset, ..Self::default() }
    }

    fn next(
        &mut self,
        rect: (i32, i32, i32, i32),
        corner: &str,
        content: (i32, i32, i32, i32),
        current: Option<(i32, i32)>,
    ) -> (i32, i32) {
        let origin = (rect.0, rect.1);
        if self.corner.as_deref() != Some(corner) {
            // A primeira volta não é troca de canto: mantém o lugar guardado.
            if self.corner.is_some() {
                self.offset = None;
            }
            self.corner = Some(corner.to_string());
        }
        let dragged = self.last_rect == Some(rect)
            && self.last_set.is_some()
            && current.is_some()
            && current != self.last_set;
        let target = match (self.offset, dragged, current) {
            // Arrasto com a janela parada: o Pet fica onde a pessoa soltou (sem brigar com o arrasto).
            (Some(_), true, Some(position)) => position,
            (Some(offset), _, _) => clamp_inside(rect, (origin.0 + offset.0, origin.1 + offset.1), content),
            (None, _, _) => clamp_inside(rect, corner_position(rect, corner, content), content),
        };
        self.offset = Some((target.0 - origin.0, target.1 - origin.1));
        self.last_rect = Some(rect);
        self.last_set = Some(target);
        target
    }
}

fn place_on_monitor_corner(pet: &tauri::WebviewWindow, corner: &str) -> Result<(), String> {
    let monitor = pet
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| pet.primary_monitor().ok().flatten())
        .ok_or("Monitor indisponível.")?;
    // Área de trabalho: a barra de tarefas não cobre o Pet.
    let area = work_area(&monitor);
    let dpi = pet.scale_factor().unwrap_or(1.0);
    let position = corner_position(area, corner, pet_content_box(read_pet_scale(), dpi, has_pet()));
    pet.set_position(tauri::PhysicalPosition::new(position.0, position.1))
        .map_err(|error| error.to_string())
}

#[cfg(not(windows))]
fn find_target_window(_app: &str) -> Option<TargetWindow> {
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
        if window.label() == "main" && !crate::desktop_prefs::main_close_hides() {
            // "Minimizar para a bandeja ao fechar" desligado (sempre assim no `tauri dev`):
            // encerra o processo. Só fechar a janela deixaria o app vivo pela janela do Pet.
            window.app_handle().exit(0);
        } else if window.label() == "main" || window.label() == PET_LABEL {
            api.prevent_close();
            if window.label() == "main" {
                let _ = window.emit("telinha-main-close", ());
            } else if window.label() == PET_LABEL {
                // Fechar o Pet é escondê-lo na bandeja, nunca destruir a janela.
                // Janelas `pet-tool-*` não passam por aqui.
                update_visibility(|visibility| visibility.request_hide());
                emit_pet_visibility(window.app_handle());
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
            // 16:9 mais os 36 px da barra: sem tarja preta na abertura.
            960.0,
            576.0,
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

    let mut builder = WebviewWindowBuilder::new(&app, label, url);
    let mut min_size = (360.0, 420.0);
    if tool == "preview" {
        builder = builder.additional_browser_args(PREVIEW_BROWSER_ARGS);
        min_size = (360.0, 240.0);
    }
    builder
        .title(title)
        .inner_size(width, height)
        .min_inner_size(min_size.0, min_size.1)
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

/// Desfaz o esconde manual da sala atual (como o "Mostrar Pet" da bandeja).
/// Sala ativa e preferência salva continuam valendo na decisão final.
#[tauri::command]
pub fn show_pet_window(app: AppHandle) -> Result<(), String> {
    show_pet(&app);
    Ok(())
}

#[tauri::command]
pub fn get_pet_visible(_app: AppHandle) -> bool {
    read_visibility().effective_visible()
}

#[tauri::command]
pub fn hide_pet_window(app: AppHandle) -> Result<(), String> {
    // Esconde manual da sala atual: não altera a preferência salva.
    update_visibility(|visibility| visibility.request_hide());
    let window = app
        .get_webview_window(PET_LABEL)
        .ok_or("Janela do Pet indisponível.")?;
    window.hide().map_err(|error| error.to_string())?;
    emit_pet_visibility(&app);
    Ok(())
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
    /// Executável do app acompanhado. Vazio = Discord.
    #[serde(default)]
    target_app: Option<String>,
    /// Só leitura de arquivos antigos, que guardavam o título da janela.
    #[serde(default, skip_serializing)]
    target_window_title: Option<String>,
    #[serde(default = "default_pet_scale")]
    scale: f64,
    #[serde(default = "default_pet_position")]
    position: String,
}

const DEFAULT_TARGET_APP: &str = "discord.exe";

impl PetSettingsPayload {
    fn followed_app(&self) -> Option<String> {
        let app = self.target_app.as_deref().map(str::trim).filter(|app| !app.is_empty());
        app.map(str::to_lowercase).or_else(|| {
            // "#geral | Sala - Discord" → "discord.exe"
            let (_, name) = self.target_window_title.as_deref()?.rsplit_once(" - ")?;
            Some(format!("{}.exe", name.trim().to_lowercase()))
        })
    }
}

/// O Discord PTB e o Canary têm executável próprio e valem como Discord.
fn is_followed_app(executable: &str, app: &str) -> bool {
    let executable = executable.to_lowercase();
    executable == app
        || app == DEFAULT_TARGET_APP && matches!(executable.as_str(), "discordptb.exe" | "discordcanary.exe")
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
    let stopped_following = read_behavior() == "discord" && settings.behavior != "discord";
    *behavior_slot().lock().unwrap_or_else(|e| e.into_inner()) = settings.behavior.clone();
    if let Some(pet) = app.get_webview_window(PET_LABEL) {
        // Acompanhando uma janela, o Pet fica na altura dela, e não por cima de tudo.
        pet.set_always_on_top(settings.behavior == "free")
            .map_err(|error| error.to_string())?;
        if stopped_following {
            restore_free_place(&pet);
        }
    }
    update_visibility(|visibility| visibility.set_user_preference(settings.visible));
    *skin_slot().lock().unwrap_or_else(|e| e.into_inner()) = settings.skin.clone();
    *target_app_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = settings.followed_app();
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
        "top-left" | "top-right" | "bottom-left" | "bottom-right" => corner,
        _ => return Err("Posição do Pet inválida.".into()),
    };
    *corner_slot().lock().unwrap_or_else(|e| e.into_inner()) = corner.clone();
    // O canto escolhido substitui o lugar guardado.
    let mut place = read_place();
    // No modo "seguir programa" o canto vale dentro da janela acompanhada; o loop reposiciona.
    if read_behavior() == "discord" {
        place.follow = None;
        store_place(&app, place);
        FOLLOW_RESET.store(true, Ordering::Relaxed);
        return Ok(());
    }
    place.free = None;
    store_place(&app, place);
    place_on_monitor_corner(&pet, &corner)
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
    use super::{
        clamp_inside, corner_position, hit_regions, is_followed_app, menu_cut_at_top, pet_content_box, restored_position,
        FollowState, PetPanel, PetPlace, PetSettingsPayload, PetVisibility, PET_MARGIN,
    };

    const WINDOW: (i32, i32, i32, i32) = (100, 50, 1300, 850);

    fn visible(position: (i32, i32), content: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
        (position.0 + content.0, position.1 + content.1, position.0 + content.2, position.1 + content.3)
    }

    #[test]
    fn canto_superior_poe_o_bicho_no_topo_e_nao_no_centro() {
        for dpi in [1.0, 1.5] {
            let content = pet_content_box(1.0, dpi, true);
            let shown = visible(corner_position((0, 0, 1920, 1040), "top-right", content), content);
            assert_eq!(shown.1, PET_MARGIN);
            assert_eq!(shown.2, 1920 - PET_MARGIN);
        }
    }

    #[test]
    fn arrastar_ate_o_topo_encosta_o_bicho_na_borda() {
        for (dpi, has_pet) in [(1.0, true), (1.5, true), (1.0, false)] {
            let content = pet_content_box(1.0, dpi, has_pet);
            let shown = visible(clamp_inside((0, 0, 1920, 1040), (500, -5000), content), content);
            assert_eq!(shown.1, 0);
        }
    }

    #[test]
    fn menu_abre_para_baixo_so_quando_nao_cabe_em_cima() {
        let content = pet_content_box(1.0, 1.0, true);
        assert!(menu_cut_at_top(0, corner_position((0, 0, 1920, 1040), "top-left", content).1, 1.0));
        assert!(!menu_cut_at_top(0, corner_position((0, 0, 1920, 1040), "bottom-left", content).1, 1.0));
        assert!(!menu_cut_at_top(0, 0, 1.5));
    }

    #[test]
    fn canto_inferior_fica_acima_da_borda() {
        let content = pet_content_box(1.3, 1.25, true);
        let shown = visible(corner_position((0, 0, 1920, 1040), "bottom-left", content), content);
        assert_eq!((shown.0, shown.3), (PET_MARGIN, 1040 - PET_MARGIN));
    }

    #[test]
    fn seguir_programa_comeca_no_canto_dentro_da_janela() {
        let content = pet_content_box(1.0, 1.0, true);
        let mut follow = FollowState::default();
        let shown = visible(follow.next(WINDOW, "top-right", content, None), content);
        assert_eq!((shown.1, shown.2), (50 + PET_MARGIN, 1300 - PET_MARGIN));
    }

    #[test]
    fn mover_a_janela_leva_o_pet_no_mesmo_lugar() {
        let content = pet_content_box(1.0, 1.0, true);
        let mut follow = FollowState::default();
        let first = follow.next(WINDOW, "top-right", content, None);
        let moved = (400, 300, 1600, 1100);
        let second = follow.next(moved, "top-right", content, Some(first));
        assert_eq!((second.0 - first.0, second.1 - first.1), (300, 250));
    }

    #[test]
    fn arrastar_o_pet_muda_o_lugar_guardado() {
        let content = pet_content_box(1.0, 1.0, true);
        let mut follow = FollowState::default();
        let first = follow.next(WINDOW, "top-right", content, None);
        let dropped = (first.0 - 200, first.1 + 120);
        assert_eq!(follow.next(WINDOW, "top-right", content, Some(dropped)), dropped);
        let moved = follow.next((150, 50, 1350, 850), "top-right", content, Some(dropped));
        assert_eq!(moved, (dropped.0 + 50, dropped.1));
    }

    #[test]
    fn trocar_o_canto_volta_ao_canto_escolhido() {
        let content = pet_content_box(1.0, 1.0, true);
        let mut follow = FollowState::default();
        let first = follow.next(WINDOW, "top-right", content, None);
        let shown = visible(follow.next(WINDOW, "bottom-left", content, Some(first)), content);
        assert_eq!((shown.0, shown.3), (100 + PET_MARGIN, 850 - PET_MARGIN));
    }

    #[test]
    fn janela_menor_que_o_pet_nao_joga_o_pet_para_fora_pelo_topo() {
        let content = pet_content_box(1.0, 1.0, true);
        let small = (100, 50, 300, 150);
        let shown = visible(clamp_inside(small, (0, 0), content), content);
        assert_eq!((shown.0, shown.1), (100, 50));
    }

    fn clicavel(scale: f64, panel: PetPanel, below: bool, x: f64, y: f64) -> bool {
        hit_regions(scale, true, panel, below)
            .iter()
            .any(|area| x >= area.0 && x < area.2 && y >= area.1 && y < area.3)
    }

    #[test]
    fn area_clicavel_acompanha_o_bicho_em_qualquer_tamanho() {
        for scale in [0.7, 0.95, 1.0, 1.5] {
            let size = (72.0_f64 * scale).round() + 12.0;
            let (top, bottom) = (378.0 - size, 378.0);
            let hit = |x, y| clicavel(scale, PetPanel::default(), false, x, y);
            assert!(hit(190.0, (top + bottom) / 2.0));
            assert!(hit(190.0, top + 1.0) && hit(190.0, bottom - 1.0));
            assert!(!hit(190.0, top - 1.0) && !hit(190.0, bottom + 1.0));
            assert!(!hit(190.0 - size / 2.0 - 1.0, 350.0) && !hit(190.0 + size / 2.0 + 1.0, 350.0));
        }
    }

    #[test]
    fn dock_e_menu_so_recebem_clique_abertos_e_sem_os_vazios_ao_lado_do_bicho() {
        let dock = PetPanel { dock_open: true, popover_height: 0.0 };
        assert!(!clicavel(1.0, PetPanel::default(), false, 80.0, 400.0));
        assert!(clicavel(1.0, dock, false, 80.0, 400.0));
        assert!(clicavel(1.0, dock, false, 190.0, 381.0), "vão entre o bicho e a dock");
        assert!(!clicavel(1.0, dock, false, 100.0, 340.0), "vazio ao lado do bicho");
        let menu = PetPanel { dock_open: true, popover_height: 150.0 };
        assert!(clicavel(1.0, menu, false, 100.0, 300.0) && !clicavel(1.0, menu, false, 100.0, 220.0));
        assert!(clicavel(1.0, menu, true, 100.0, 500.0) && !clicavel(1.0, menu, true, 100.0, 300.0));
    }

    #[test]
    fn lugar_guardado_volta_igual_e_ignora_monitor_desligado() {
        let content = pet_content_box(1.0, 1.0, true);
        let left = ((-1920, 0, 0, 1040), content);
        let main = ((0, 0, 1920, 1040), content);
        assert_eq!(restored_position(&[main, left], (-1200, 200)), Some((-1200, 200)));
        assert_eq!(restored_position(&[main], (-1200, 200)), None);
        // A barra de tarefas cresceu: o Pet encosta na área útil, sem ficar atrás dela.
        let shown = visible(restored_position(&[main], (500, 640)).unwrap(), content);
        assert_eq!(shown.3, 1040);
    }

    #[test]
    fn app_acompanhado_vem_do_arquivo_novo_ou_do_titulo_antigo() {
        let app = |json: &str| {
            serde_json::from_str::<PetSettingsPayload>(json).unwrap().followed_app()
        };
        let old = r##"{"visible":true,"behavior":"discord","targetWindowTitle":"#a - b | Sala - Discord"}"##;
        assert_eq!(app(old).as_deref(), Some("discord.exe"));
        let new = r#"{"visible":true,"behavior":"discord","targetApp":"Brave.exe"}"#;
        assert_eq!(app(new).as_deref(), Some("brave.exe"));
        assert_eq!(app(r#"{"visible":true,"behavior":"discord"}"#), None);
    }

    #[test]
    fn discord_ptb_vale_como_discord_mas_navegador_nao() {
        assert!(is_followed_app("Discord.exe", "discord.exe") && is_followed_app("DiscordPTB.exe", "discord.exe"));
        assert!(!is_followed_app("brave.exe", "discord.exe") && !is_followed_app("", "discord.exe"));
    }

    #[test]
    fn arquivo_de_posicao_incompleto_ainda_serve() {
        let place: PetPlace = serde_json::from_str(r#"{"free":[10,-20]}"#).unwrap();
        assert_eq!(place, PetPlace { free: Some((10, -20)), follow: None });
    }

    #[test]
    fn seguir_programa_volta_ao_lugar_guardado_e_o_canto_novo_o_substitui() {
        let content = pet_content_box(1.0, 1.0, true);
        let mut follow = FollowState::restored(Some((300, 100)));
        let first = follow.next(WINDOW, "top-right", content, Some((0, 0)));
        assert_eq!(first, (WINDOW.0 + 300, WINDOW.1 + 100));
        let shown = visible(follow.next(WINDOW, "bottom-left", content, Some(first)), content);
        assert_eq!((shown.0, shown.3), (100 + PET_MARGIN, 850 - PET_MARGIN));
    }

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
