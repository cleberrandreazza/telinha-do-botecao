//! POC isolado de superfície nativa filha para o player.
//!
//! Não conecta libmpv e não altera o player atual. Cria um retângulo branco
//! Win32 sobre o WebView2 para confirmar visualmente a composição HWND.

use std::sync::Mutex;
use tauri::State;

#[cfg(windows)]
use windows::{
    core::w,
    Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetClientRect, SetWindowPos, HWND_TOP,
            SWP_NOACTIVATE, SWP_SHOWWINDOW, WINDOW_STYLE, WS_CHILD, WS_VISIBLE,
        },
    },
};

#[derive(Default)]
pub struct NativePlayerPocState {
    #[cfg(windows)]
    child: Mutex<Option<isize>>,
}

#[tauri::command]
pub fn native_player_poc_start(
    window: tauri::WebviewWindow,
    state: State<'_, NativePlayerPocState>,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state);
        return Err("POC disponível somente no Windows".into());
    }

    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_COLOR, ICoreWebView2Controller2,
        };
        use windows_core::Interface;

        let mut child_slot = state.child.lock().map_err(|e| e.to_string())?;
        if child_slot.is_some() {
            return Ok(());
        }

        // with_webview exige callback Send + 'static. Somente o valor numérico
        // do HWND sai do callback; o ponteiro permanece no contexto Win32.
        let creation_result = std::sync::Arc::new(Mutex::new(
            Err("A criação da superfície nativa não foi executada".to_string()),
        ));
        let callback_result = std::sync::Arc::clone(&creation_result);

        window
            .with_webview(move |webview| unsafe {
                let result = (|| -> Result<isize, String> {
                    let controller = webview.controller();
                    let mut parent = HWND::default();
                    controller
                        .ParentWindow(&mut parent)
                        .map_err(|e| format!("Falha ao obter a janela pai do WebView2: {e}"))?;

                    if parent.0.is_null() {
                        return Err("O WebView2 retornou uma janela pai nula".into());
                    }

                    let mut rect = RECT::default();
                    GetClientRect(parent, &mut rect)
                        .map_err(|e| format!("GetClientRect falhou: {e}"))?;

                    // STATIC style 0x00000006 = SS_WHITERECT. A constante não
                    // é exportada pela versão de windows usada neste projeto.
                    let white_rect = WINDOW_STYLE(0x0000_0006);
                    let child = CreateWindowExW(
                        Default::default(),
                        w!("STATIC"),
                        w!("TELINHA NATIVE PLAYER POC"),
                        WS_CHILD | WS_VISIBLE | white_rect,
                        0,
                        0,
                        480.min((rect.right - rect.left).max(1)),
                        270.min((rect.bottom - rect.top).max(1)),
                        Some(parent),
                        None,
                        None,
                        None,
                    )
                    .map_err(|e| format!("CreateWindowExW falhou: {e}"))?;

                    let x = ((rect.right - rect.left) - 480).max(0) / 2;
                    let y = ((rect.bottom - rect.top) - 270).max(0) / 2;
                    SetWindowPos(
                        child,
                        Some(HWND_TOP),
                        x,
                        y,
                        480.min((rect.right - rect.left).max(1)),
                        270.min((rect.bottom - rect.top).max(1)),
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    )
                    .map_err(|e| format!("SetWindowPos falhou: {e}"))?;

                    // Mantém o WebView2 transparente durante o teste de
                    // sobreposição. A restauração ocorre em native_player_poc_stop.
                    if let Ok(controller2) = controller.cast::<ICoreWebView2Controller2>() {
                        let _ = controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                            A: 0,
                            R: 0,
                            G: 0,
                            B: 0,
                        });
                    }

                    Ok(child.0 as isize)
                })();

                if let Ok(mut slot) = callback_result.lock() {
                    *slot = result;
                }
            })
            .map_err(|e| e.to_string())?;

        let child = creation_result
            .lock()
            .map_err(|e| e.to_string())?
            .clone()?;
        *child_slot = Some(child);
        Ok(())
    }
}

#[tauri::command]
pub fn native_player_poc_stop(
    window: tauri::WebviewWindow,
    state: State<'_, NativePlayerPocState>,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (window, state);
        return Ok(());
    }

    #[cfg(windows)]
    {
        let mut child_slot = state.child.lock().map_err(|e| e.to_string())?;
        if let Some(raw) = child_slot.take() {
            let child = HWND(raw as *mut _);
            unsafe {
                let _ = DestroyWindow(child);
            }
        }

        let _ = window.with_webview(|webview| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                COREWEBVIEW2_COLOR, ICoreWebView2Controller2,
            };
            use windows_core::Interface;
            if let Ok(controller2) = webview.controller().cast::<ICoreWebView2Controller2>() {
                let _ = controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                    A: 255,
                    R: 15,
                    G: 15,
                    B: 18,
                });
            }
        });
        Ok(())
    }
}
