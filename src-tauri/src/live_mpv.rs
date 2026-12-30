//! Player da live: libmpv numa janela filha atrás do WebView2, alimentado por stream_cb.

use tauri::State;

#[cfg(windows)]
use std::ffi::CString;
#[cfg(windows)]
use std::sync::atomic::Ordering;
#[cfg(windows)]
use std::sync::{Arc, Mutex};

#[cfg(windows)]
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{
        DestroyWindow, SetWindowPos, ShowWindow, HWND_BOTTOM, SW_HIDE, SWP_NOACTIVATE,
        SWP_SHOWWINDOW,
    },
};

#[cfg(windows)]
mod stream;
#[cfg(all(test, windows))]
mod tests;

#[derive(Default)]
pub struct LiveMpvState {
    #[cfg(windows)]
    inner: Arc<Mutex<Option<stream::LiveMpv>>>,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveMpvStatus {
    pub sharer_id: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub bitrate: f64,
    pub dropped: u64,
    pub queued: usize,
    pub hwdec: String,
}

#[tauri::command]
pub fn live_mpv_start(
    window: tauri::WebviewWindow,
    state: State<'_, LiveMpvState>,
    native: State<'_, crate::native_mpv::NativeMpvState>,
    sharer_id: String,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state, native, sharer_id);
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        let sharer_id = sharer_id.trim().to_string();
        if sharer_id.is_empty() {
            return Err("sharer_id é obrigatório".into());
        }
        // Uma superfície nativa por vez: uma janela órfã do player de filmes
        // (ex.: depois de um reload do WebView) ficaria por cima da live.
        crate::native_mpv::stop_instance(&native);
        let mut slot = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return Err("Já existe uma live ativa no libmpv".into());
        }
        let queue = match crate::native_stream::live_tap::open(&sharer_id) {
            Ok(queue) => queue,
            Err(err) => return Err(err),
        };
        let child_hwnd = match crate::native_mpv::create_child(&window) {
            Ok(hwnd) => hwnd,
            Err(err) => {
                crate::native_stream::live_tap::close_active();
                if !crate::native_mpv::is_active(&native) {
                    crate::native_mpv::restore_webview_background(&window);
                }
                return Err(err);
            }
        };
        let setup = (|| -> Result<stream::LiveMpv, String> {
            use tauri::Manager;
            let library_path = crate::native_mpv::dll_path(window.app_handle())?;
            stream::make(
                &library_path,
                Some(child_hwnd),
                "gpu-next",
                Arc::clone(&queue),
                sharer_id.clone(),
            )
        })();
        match setup {
            Ok(instance) => {
                *slot = Some(instance);
                Ok(())
            }
            Err(err) => {
                crate::native_stream::live_tap::close_active();
                // SAFETY: janela filha criada por create_child e ainda sem uso.
                unsafe { let _ = DestroyWindow(HWND(child_hwnd as *mut _)); }
                if !crate::native_mpv::is_active(&native) {
                    crate::native_mpv::restore_webview_background(&window);
                }
                Err(err)
            }
        }
    }
}

#[tauri::command]
pub fn live_mpv_resize(
    window: tauri::WebviewWindow,
    state: State<'_, LiveMpvState>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state, x, y, width, height);
        return Ok(());
    }
    #[cfg(windows)]
    {
        if ![x, y, width, height].iter().all(|value| value.is_finite())
            || width <= 0.0
            || height <= 0.0
        {
            return Err("Os limites da superfície libmpv são inválidos".into());
        }
        let raw = state
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|instance| instance.child_hwnd);
        let Some(raw) = raw else { return Ok(()); };
        let left = x.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32;
        let top = y.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32;
        let width = width.round().clamp(1.0, i32::MAX as f64) as i32;
        let height = height.round().clamp(1.0, i32::MAX as f64) as i32;
        let result = Arc::new(Mutex::new(Ok(())));
        let callback_result = Arc::clone(&result);
        window
            .with_webview(move |webview| unsafe {
                // SAFETY: with_webview roda na thread da janela; HWND veio de create_child.
                let updated = (|| -> Result<(), String> {
                    let mut parent = HWND::default();
                    webview
                        .controller()
                        .ParentWindow(&mut parent)
                        .map_err(|e| format!("Falha ao obter a janela pai do WebView2: {e}"))?;
                    SetWindowPos(
                        HWND(raw as *mut _),
                        Some(HWND_BOTTOM),
                        left,
                        top,
                        width,
                        height,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    )
                    .map_err(|e| format!("Não foi possível posicionar a superfície libmpv: {e}"))?;
                    Ok(())
                })();
                if let Ok(mut slot) = callback_result.lock() {
                    *slot = updated;
                }
            })
            .map_err(|e| e.to_string())?;
        let outcome = result.lock().map_err(|e| e.to_string())?.clone();
        outcome
    }
}

/// Há uma live ativa no libmpv? O filme só restaura o fundo do WebView se não houver.
pub(crate) fn is_active(state: &LiveMpvState) -> bool {
    #[cfg(windows)]
    {
        match state.inner.try_lock() {
            Ok(inner) => inner.is_some(),
            Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner().is_some(),
            Err(std::sync::TryLockError::WouldBlock) => true,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        false
    }
}

/// Fecha a janela da live, se houver. Esconde antes de esperar o mpv terminar.
#[cfg(windows)]
pub(crate) fn stop_active(
    window: &tauri::WebviewWindow,
    state: &LiveMpvState,
    native: &crate::native_mpv::NativeMpvState,
) -> bool {
    let instance = state.inner.lock().unwrap_or_else(|e| e.into_inner()).take();
    crate::native_stream::live_tap::close_active();
    let stopped = instance.is_some();
    if let Some(instance) = instance {
        instance.queue.close();
        let child_hwnd = instance.child_hwnd;
        if let Some(hwnd) = child_hwnd {
            // SAFETY: janela filha desta live, escondida na thread da janela.
            unsafe { let _ = ShowWindow(HWND(hwnd as *mut _), SW_HIDE); }
        }
        // A thread antiga só toca no player e na janela dela; o start seguinte cria outros.
        let player = Arc::clone(&instance.player);
        let stop_window = window.clone();
        let worker = std::thread::Builder::new()
            .name("live-mpv-stop".into())
            .spawn(move || {
                let taken = player.lock().unwrap_or_else(|e| e.into_inner()).take();
                if let Some(player) = taken {
                    player.terminate();
                }
                let _ = stop_window.run_on_main_thread(move || {
                    if let Some(hwnd) = child_hwnd {
                        // SAFETY: o mpv já terminou; só a janela filha resta.
                        unsafe { let _ = DestroyWindow(HWND(hwnd as *mut _)); }
                    }
                });
            });
        match worker {
            Ok(_) => {} // destacada: a janela não espera o mpv
            Err(err) => {
                eprintln!("[live-mpv] thread de parada não abriu: {err}");
                // Vaza de propósito: terminar o mpv aqui travaria a thread da janela.
                std::mem::forget(instance);
            }
        }
    }
    if !crate::native_mpv::is_active(native) {
        crate::native_mpv::restore_webview_background(window);
    }
    stopped
}

#[cfg(not(windows))]
pub(crate) fn stop_active(
    _window: &tauri::WebviewWindow,
    _state: &LiveMpvState,
    _native: &crate::native_mpv::NativeMpvState,
) -> bool {
    false
}

#[tauri::command]
pub fn live_mpv_stop(
    window: tauri::WebviewWindow,
    state: State<'_, LiveMpvState>,
    native: State<'_, crate::native_mpv::NativeMpvState>,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state, native);
        return Ok(());
    }
    #[cfg(windows)]
    {
        stop_active(&window, &state, &native);
        Ok(())
    }
}

#[tauri::command]
pub async fn live_mpv_status(state: State<'_, LiveMpvState>) -> Result<Option<LiveMpvStatus>, String> {
    #[cfg(not(windows))]
    {
        let _ = state;
        return Err("O player libmpv está disponível somente no Windows".into());
    }
    #[cfg(windows)]
    {
        // Pega só o necessário e solta a trava do estado: o status não segura start/resize/stop.
        let view = {
            let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.as_ref().map(|instance| {
                (
                    Arc::clone(&instance.player),
                    Arc::clone(&instance.queue),
                    instance.sharer_id.clone(),
                    Arc::clone(&instance.shown_hits),
                )
            })
        };
        let Some((player, queue, sharer_id, shown_hits)) = view else {
            return Ok(None);
        };
        tauri::async_runtime::spawn_blocking(move || -> Result<Option<LiveMpvStatus>, String> {
            let guard = player.lock().unwrap_or_else(|e| e.into_inner());
            let Some(player) = guard.as_ref() else {
                return Ok(None);
            };
            let api = &player.api;
            let handle = player.handle;
            let dim = |name: &str| {
                stream::property(api, handle, name)
                    .and_then(|v| v.trim().parse::<f64>().ok())
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .map(|v| v.round().min(f64::from(u32::MAX)) as u32)
                    .unwrap_or(0)
            };
            let width = dim("video-params/w");
            let height = dim("video-params/h");
            if width > 0 && height > 0 {
                let hits = shown_hits.fetch_add(1, Ordering::AcqRel).saturating_add(1);
                if hits >= 2 {
                    queue.set_shown();
                }
            } else {
                shown_hits.store(0, Ordering::Release);
            }
            let (fps, bitrate) = queue.delivered_rate();
            let dropped = ["frame-drop-count", "decoder-frame-drop-count"]
                .iter()
                .filter_map(|name| stream::property(api, handle, name))
                .filter_map(|v| v.trim().parse::<i64>().ok())
                .map(|v| v.max(0) as u64)
                .fold(0u64, |sum, v| sum.saturating_add(v));
            let hwdec = stream::property(api, handle, "hwdec-current").unwrap_or_default();
            Ok(Some(LiveMpvStatus {
                sharer_id,
                width,
                height,
                fps,
                bitrate,
                dropped,
                queued: queue.queued(),
                hwdec,
            }))
        })
        .await
        .map_err(|e| format!("chamada ao mpv interrompida: {e}"))?
    }
}

#[tauri::command]
pub async fn live_mpv_set_fit(state: State<'_, LiveMpvState>, mode: String) -> Result<(), String> {
    let properties = crate::native_mpv::fit_properties(&mode)
        .ok_or_else(|| "Enquadramento inválido".to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (state, properties);
        return Ok(());
    }
    #[cfg(windows)]
    {
        // Pega só o player e solta a trava do estado: o mpv não é chamado com o estado travado.
        let player = {
            let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.as_ref().map(|instance| Arc::clone(&instance.player))
        };
        let Some(player) = player else {
            return Ok(());
        };
        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            let guard = player.lock().unwrap_or_else(|e| e.into_inner());
            let Some(player) = guard.as_ref() else {
                return Ok(());
            };
            for (name, value) in properties {
                let name = CString::new(name).map_err(|e| e.to_string())?;
                let value = CString::new(value).map_err(|e| e.to_string())?;
                // SAFETY: o handle é do Player segurado pela trava acima; name e value são CString terminadas em NUL.
                let code = unsafe {
                    (player.api.set_property_string)(player.handle, name.as_ptr(), value.as_ptr())
                };
                if code < 0 {
                    return Err(format!("Não foi possível aplicar o enquadramento no mpv (código {code})"));
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("chamada ao mpv interrompida: {e}"))?
    }
}
