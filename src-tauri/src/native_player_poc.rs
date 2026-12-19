//! POC isolado de superfície nativa filha para o player.
//!
//! Não conecta libmpv e não altera o player atual. A superfície é criada atrás
//! do WebView2 e serve apenas para validar a composição HWND/WebView2 no Windows.

use std::sync::Mutex;
use tauri::State;

#[cfg(windows)]
use windows::{
    core::w,
    Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetClientRect, SetWindowPos, HWND_BOTTOM,
            SWP_NOACTIVATE, SWP_SHOWWINDOW, WS_CHILD, WS_VISIBLE,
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

        // with_webview exige callback sem retorno. O resultado das operações
        // Win32 é capturado e propagado depois que o callback termina.
        let mut creation_result: Result<HWND, String> =
            Err("A criação da superfície nativa não foi executada".into());

        window
            .with_webview(|webview| unsafe {
                creation_result = (|| -> Result<HWND, String> {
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
                    let width = (rect.right - rect.left).max(1);
                    let height = (rect.bottom - rect.top).max(1);

                    // STATIC sem estilo SS_* específico: evita depender de
                    // constantes que não são exportadas por todas as versões
                    // da crate windows.
                    let child = CreateWindowExW(
                        Default::default(),
                        w!("STATIC"),
                        w!("TELINHA NATIVE PLAYER POC"),
                        WS_CHILD | WS_VISIBLE,
                        0,
                        0,
                        width,
                        height,
                        Some(parent),
                        None,
                        None,
                        None,
                    )
                    .map_err(|e| format!("CreateWindowExW falhou: {e}"))?;

                    SetWindowPos(
                        child,
                        Some(HWND_BOTTOM),
                        0,
                        0,
                        width,
                        height,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    )
                    .map_err(|e| format!("SetWindowPos falhou: {e}"))?;

                    // A transparência é experimental e restrita a esta janela.
                    if let Ok(controller2) = controller.cast::<ICoreWebView2Controller2>() {
                        let _ = controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                            A: 0,
                            R: 0,
                            G: 0,
                            B: 0,
                        });
                    }

                    Ok(child)
                })();
            })
            .map_err(|e| e.to_string())?;

        let child = creation_result?;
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
