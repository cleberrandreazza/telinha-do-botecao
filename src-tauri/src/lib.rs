mod ai_router;
mod capture;
#[allow(dead_code)]
mod native_stream;
mod deep_link;
mod discord_rpc;
mod external_url;
mod json_export;
mod loopback;
mod packet_buffer;
mod updater;
mod ws_local;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // Primeiro plugin: um segundo `telinha://` cai nesta janela, sem outra cópia.
    #[cfg(windows)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            deep_link::focus_main(&app);
            deep_link::accept_args(&app, &argv);
        }));
        builder = builder.plugin(tauri_plugin_deep_link::init());
    }

    builder
        .manage(capture::CaptureHost::default())
        .manage(ai_router::RouterState::default())
        .manage(packet_buffer::PacketHub::default())
        .manage(deep_link::PendingJoin::default())
        .invoke_handler(tauri::generate_handler![
            updater::check_for_update,
            updater::install_portable_update,
            native_stream::host::start_native_transmission,
            native_stream::host::stop_native_transmission,
            native_stream::host::switch_native_capture,
            native_stream::host::push_native_signal,
            native_stream::host::native_stream_stats,
            native_stream::host::native_pipeline_error,
            capture::list_capture_sources,
            capture::start_native_capture,
            capture::stop_native_capture,
            capture::native_capture_stats,
            capture::set_native_capture_viewers,
            ai_router::update_peer_telemetry,
            ai_router::forget_routing_peer,
            ai_router::compute_routing_plan,
            ai_router::get_local_system_load,
            packet_buffer::fragment_encoded_frame,
            packet_buffer::ingest_p2p_packet,
            packet_buffer::drain_ready_frames,
            discord_rpc::update_discord_presence,
            discord_rpc::get_discord_rpc_status,
            discord_rpc::restart_as_admin,
            external_url::open_external_url,
            deep_link::take_pending_join,
            json_export::save_json_file,
        ])
        .setup(|app| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let title = format!("Telinha do Botecão v{}", env!("CARGO_PKG_VERSION"));
                let _ = window.set_title(&title);
            }
            updater::spawn_startup(app.handle().clone());
            #[cfg(windows)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(err) = app.deep_link().register_all() {
                    eprintln!("[telinha] telinha:// não registrado: {err}");
                }
                deep_link::install(app);
            }
            #[cfg(windows)]
            configure_webview_permissions(app);
            #[cfg(all(not(debug_assertions), windows))]
            disable_release_webview_menus(app);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o Telinha do Botecao");
}

/// Microfone e câmera concedidos sem o popup do WebView2 em dev e release.
#[cfg(windows)]
fn configure_webview_permissions(app: &tauri::App) {
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        ICoreWebView2PermissionRequestedEventArgs2,
        ICoreWebView2PermissionRequestedEventArgs3,
    };
    use webview2_com::PermissionRequestedEventHandler;
    use windows_core::Interface;

    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    let _ = window.with_webview(|webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA
            {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                    let _ = args2.SetHandled(true);
                }
                if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    let _ = args3.SetSavesInProfile(true);
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

/// No .exe, o WebView2 não oferece Back/Refresh/Save/Print/Inspect.
/// O `tauri dev` (`debug_assertions`) continua com DevTools.
#[cfg(all(not(debug_assertions), windows))]
fn disable_release_webview_menus(app: &tauri::App) {
    use tauri::Manager;
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.with_webview(|webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let Ok(settings) = core.Settings() else {
            return;
        };
        let _ = settings.SetAreDefaultContextMenusEnabled(false);
        let _ = settings.SetAreDevToolsEnabled(false);
    });
}
