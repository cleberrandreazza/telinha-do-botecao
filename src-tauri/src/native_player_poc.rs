//! POC isolado de superfície nativa filha para o player.
//!
//! Não conecta libmpv e não altera o player atual. A superfície é criada atrás
//! do WebView2 e serve apenas para validar a composição HWND/WebView2 no Windows.

use std::sync::Mutex;
use tauri::{Manager, State};

#[cfg(windows)]
use windows::{
    core::w,
    Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetClientRect, SetWindowPos, HWND_BOTTOM,
            SS_BLACKRECT, SWP_NOACTIVATE, SWP_SHOWWINDOW, WS_CHILD, WS_VISIBLE,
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

        let mut created: Option<HWND> = None;
        window
            .with_webview(|webview| unsafe {
                let controller = webview.controller();
                let mut parent = HWND::default();
                controller.ParentWindow(&mut parent)?;
                if parent.0.is_null() {
                    return Err(windows_core::Error::from_win32());
                }

                let mut rect = RECT::default();
                GetClientRect(parent, &mut rect)?;
                let width = (rect.right - rect.left).max(1);
                let height = (rect.bottom - rect.top).max(1);

                let child = CreateWindowExW(
                    Default::default(),
                    w!("STATIC"),
                    w!("TELINHA NATIVE PLAYER POC"),
                    WS_CHILD | WS_VISIBLE | SS_BLACKRECT,
                    0,
                    0,
                    width,
                    height,
                    parent,
                    None,
                    None,
                    None,
                )?;
                SetWindowPos(
                    child,
                    HWND_BOTTOM,
                    0,
                    0,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )?;

                // A transparência é experimental e restrita a esta janela.
                // O CSS da aplicação também precisa permitir transparência
                // para que o conteúdo nativo possa ser visto.
                if let Ok(controller2) = controller.cast::<ICoreWebView2Controller2>() {
                    let _ = controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                        A: 0,
                        R: 0,
                        G: 0,
                        B: 0,
                    });
                }

                created = Some(child);
                Ok(())
            })
            .map_err(|e| e.to_string())?;

        let child = created.ok_or_else(|| "Não foi possível criar a superfície nativa".to_string())?;
        *child_slot = Some(child.0 as isize);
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

        // Restaura o fundo opaco padrão do WebView2 ao sair do POC.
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
