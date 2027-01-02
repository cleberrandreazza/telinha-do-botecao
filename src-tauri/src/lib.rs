mod ai_router;
// Modo ponte (Electron no Linux): só com `--electron-bridge`; fora disso nada muda.
#[cfg(target_os = "linux")]
mod electron_bridge;
#[cfg(windows)]
mod capture;
#[cfg(not(windows))]
#[path = "capture_stub.rs"]
mod capture;
#[allow(dead_code)]
mod native_stream;
#[cfg(windows)]
mod native_player_poc;
mod native_mpv;
mod webview_memory;
mod live_mpv;
mod youtube_mpv;
mod deep_link;
mod desktop_prefs;
mod discord_rpc;
mod chat_file;
mod external_url;
mod json_export;
#[cfg(windows)]
mod loopback;
mod mkv_subs;
mod packet_buffer;
mod party_audio;
mod party_guard;
mod party_local;
mod party_storage;
mod pet_overlay;
mod subtitle_translator;
#[cfg(windows)]
mod screen_audio;
#[cfg(windows)]
mod screen_mix;
mod system_idle;
mod window_border;
mod updater;
mod updater_linux;
mod youtube_storyboard;

#[cfg(target_os = "linux")]
fn bridge_requested() -> bool {
    electron_bridge::requested()
}

#[cfg(not(target_os = "linux"))]
fn bridge_requested() -> bool {
    false
}

#[cfg(target_os = "linux")]
fn bridge_setup(app: &tauri::App) -> tauri::Result<()> {
    electron_bridge::setup(app)
}

#[cfg(not(target_os = "linux"))]
fn bridge_setup(_app: &tauri::App) -> tauri::Result<()> {
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let profile = std::env::var("TELINHA_PROFILE")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    let profile_for_setup = profile.clone();
    let bridge = bridge_requested();
    // Na ponte a janela "main" não vem do tauri.conf.json: ela é criada escondida no setup.
    let mut context = tauri::generate_context!();
    if bridge {
        context.config_mut().app.windows.clear();
    }

    let mut builder = tauri::Builder::default().plugin(tauri_plugin_os::init());

    // Primeiro plugin: um segundo `telinha://` cai nesta janela, sem outra cópia.
    // Em build de debug (`npm run tauri:dev`) não vale: senão o dev entrega o comando ao app
    // instalado que já está aberto e fecha na hora, sem nunca mostrar a janela de dev.
    #[cfg(windows)]
    {
        if profile.is_none() && !cfg!(debug_assertions) {
            builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
                deep_link::focus_main(&app);
                deep_link::accept_args(&app, &argv);
            }));
        }
        builder = builder.plugin(tauri_plugin_deep_link::init());
        // Push-to-talk global: só vale com a janela fora de foco (ver `web/src/lib/globalPtt.ts`).
        builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    }

    let builder = builder
        .on_window_event(|window, event| {
            pet_overlay::on_window_event(window, event);
            webview_memory::on_window_event(window, event);
        })
        .manage(ai_router::RouterState::default())
        .manage(chat_file::SavedChatFiles::default())
        .manage(packet_buffer::PacketHub::default())
        .manage(deep_link::PendingJoin::default())
        .manage(party_local::PartyGateway::default());
    #[cfg(windows)]
    let builder = builder.manage(native_player_poc::NativePlayerPocState::default());
    builder
        .manage(native_mpv::NativeMpvState::default())
        .manage(live_mpv::LiveMpvState::default())
        .invoke_handler(tauri::generate_handler![
            system_idle::system_idle_ms,
            updater::check_for_update,
            updater::install_portable_update,
            #[cfg(target_os = "linux")]
            native_stream::capture_linux::pick_native_source,
            native_stream::host::start_native_transmission,
            native_stream::host::stop_native_transmission,
            native_stream::host::switch_native_capture,
            native_stream::host::set_native_resolution,
            native_stream::host::push_native_signal,
            native_stream::host::sync_native_relay_node,
            native_stream::host::stop_native_relay_node,
            native_stream::host::push_native_relay_signal,
            native_stream::host::native_stream_stats,
            native_stream::host::native_viewer_paths,
            native_stream::host::native_pipeline_error,
            native_stream::host::set_native_broadcast_preview,
            native_stream::host::open_local_preview,
            native_stream::host::close_local_preview,
            capture::list_capture_sources,
            capture::list_open_apps,
            ai_router::update_peer_telemetry,
            ai_router::forget_routing_peer,
            ai_router::compute_routing_plan,
            ai_router::get_local_system_load,
            packet_buffer::fragment_encoded_frame,
            packet_buffer::ingest_p2p_packet,
            packet_buffer::drain_ready_frames,
            discord_rpc::update_discord_presence,
            discord_rpc::get_discord_rpc_status,
            discord_rpc::get_discord_rpc_voice_state,
            discord_rpc::restart_as_admin,
            chat_file::save_chat_file,
            chat_file::reveal_chat_file,
            external_url::open_external_url,
            deep_link::take_pending_join,
            deep_link::take_pending_invite,
            #[cfg(target_os = "linux")]
            deep_link::accept_deep_link,
            json_export::save_json_file,
            json_export::save_zip_file,
            desktop_prefs::desktop_prefs_get,
            desktop_prefs::desktop_prefs_set,
            party_local::party_local_start,
            party_local::party_local_subtitle,
            party_local::party_local_torrent_files,
            party_local::party_torrent_warmup,
            party_local::party_local_status,
            party_local::party_local_audio_flags,
            party_local::party_local_stop,
            party_local::party_local_clear,
            party_audio::party_audio_convert_available,
            #[cfg(windows)]
            native_player_poc::native_player_poc_start,
            #[cfg(windows)]
            native_player_poc::native_player_poc_stop,
            #[cfg(windows)]
            native_mpv::native_mpv_start,
            #[cfg(windows)]
            native_mpv::native_mpv_ensure_runtime,
            #[cfg(windows)]
            native_mpv::native_mpv_stop,
            #[cfg(windows)]
            native_mpv::native_mpv_resize,
            #[cfg(windows)]
            native_mpv::native_mpv_get_status,
            #[cfg(windows)]
            native_mpv::native_mpv_set_pause,
            #[cfg(windows)]
            native_mpv::native_mpv_seek,
            #[cfg(windows)]
            native_mpv::native_mpv_set_speed,
            native_mpv::stable_volume::native_mpv_set_stable_volume,
            native_mpv::native_mpv_set_sub_delay,
            native_mpv::native_mpv_set_sub_margin,
            native_mpv::native_mpv_set_sub_raise,
            native_mpv::native_mpv_set_sub_visible,
            native_mpv::native_mpv_set_sub_style,
            native_mpv::native_mpv_set_sub_speed,
            native_mpv::native_mpv_level_tap,
            native_mpv::native_mpv_audio_levels,
            native_mpv::native_mpv_scan_start,
            native_mpv::native_mpv_scan_poll,
            native_mpv::native_mpv_scan_stop,
            #[cfg(windows)]
            native_mpv::native_mpv_set_fit,
            #[cfg(windows)]
            native_mpv::native_mpv_set_volume,
            native_mpv::native_mpv_cycle_track,
            #[cfg(windows)]
            native_mpv::native_mpv_tracks,
            #[cfg(windows)]
            native_mpv::native_mpv_select_track,
            #[cfg(windows)]
            native_mpv::native_mpv_add_subtitle,
            #[cfg(windows)]
            native_mpv::native_mpv_set_generated_subtitle,
            #[cfg(windows)]
            live_mpv::live_mpv_start,
            #[cfg(windows)]
            live_mpv::live_mpv_resize,
            #[cfg(windows)]
            live_mpv::live_mpv_stop,
            #[cfg(windows)]
            live_mpv::live_mpv_status,
            live_mpv::live_mpv_set_fit,
            #[cfg(windows)]
            youtube_mpv::youtube_mpv_resolve,
            youtube_mpv::captions::youtube_mpv_caption,
            subtitle_translator::subtitle_translator_ensure,
            subtitle_translator::subtitle_translate,
            subtitle_translator::subtitle_translator_stop,
            subtitle_translator::embedded_subtitles_open,
            subtitle_translator::embedded_subtitles_timeline,
            subtitle_translator::embedded_subtitles_read,
            party_local::party_pick_torrent_dir,
            party_local::party_open_torrent_dir,
            party_local::party_clear_torrent_cache,
            youtube_storyboard::youtube_storyboard_spec,
            pet_overlay::show_main_window,
            pet_overlay::hide_main_window,
            pet_overlay::open_pet_tool_window,
            pet_overlay::set_main_window_mode,
            pet_overlay::show_pet_window,
            pet_overlay::get_pet_visible,
            pet_overlay::hide_pet_window,
            pet_overlay::set_pet_room_active,
            pet_overlay::apply_pet_settings,
            pet_overlay::move_pet_to_corner,
            pet_overlay::drag_pet_window,
            pet_overlay::set_pet_panel,
            pet_overlay::load_pet_settings,
            pet_overlay::save_pet_sprite,
            pet_overlay::remove_pet_sprite,
            pet_overlay::exit_application,
            desktop_mock_mode,
            window_border::set_window_border_color,
            window_border::set_native_titlebar,
        ])
        .setup(move |app| {
            use tauri::Manager;
            if bridge {
                // Sem UI nativa: nada de bandeja, overlay do Pet nem mostrar a janela.
                bridge_setup(app)?;
                subtitle_translator::sweep_generated(app.handle());
                return Ok(());
            }
            #[cfg(windows)]
            if let Some(ref profile_name) = profile_for_setup {
                if let Err(err) = recreate_main_for_profile(app, profile_name) {
                    eprintln!("[telinha] perfil {profile_name}: {err}");
                }
            }
            // Logon do Windows com "Iniciar com o Windows": a janela fica só na bandeja.
            // Fora disso o Desktop abre visível; o Pet é companheiro opcional.
            let start_hidden = desktop_prefs::init(app);
            desktop_prefs::install_overlay_tray(app.handle());
            pet_overlay::init(app)?;
            if let Some(window) = app.get_webview_window("main").or_else(|| app.webview_windows().values().next().cloned()) {
                let title = match &profile_for_setup {
                    Some(profile_name) => {
                        format!("Telinha [{profile_name}] v{}", env!("CARGO_PKG_VERSION"))
                    }
                    None => format!("Telinha do Botecão v{}", env!("CARGO_PKG_VERSION")),
                };
                let _ = window.set_title(&title);
                // Barra escolhida nas Configurações: padrão é a do app (sem decorações do Windows).
                let _ = window.set_decorations(desktop_prefs::native_titlebar(app.handle()));
                if !start_hidden {
                    let _ = window.show();
                }
                #[cfg(windows)]
                configure_webview_permissions(&window);
                #[cfg(all(not(debug_assertions), windows))]
                disable_release_webview_menus(&window);
            }
            native_stream::bind_signal_app(app.handle().clone());
            updater::spawn_startup(app.handle().clone());
            subtitle_translator::sweep_generated(app.handle());
            #[cfg(windows)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(err) = app.deep_link().register_all() {
                    eprintln!("[telinha] telinha:// não registrado: {err}");
                }
                deep_link::install(app);
            }
            Ok(())
        })
        .build(context)
        .expect("erro ao iniciar o Telinha do Botecao")
        .run(|app, event| {
            // Motor BitTorrent compartilhado: para com calma ao fechar (no máximo 3 s).
            if let tauri::RunEvent::Exit = event {
                // Sair com a placa em uso trava no encerramento do driver da NVIDIA.
                #[cfg(target_os = "linux")]
                native_stream::host::stop();
                subtitle_translator::remove_generated(app);
                tauri::async_runtime::block_on(async {
                    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), party_local::shutdown_shared_torrent()).await;
                });
            }
        });
}

/// QA local: `TELINHA_MOCK=1` abre a sala mock (`?mock`) no app, com lives e watch parties
/// falsas e sem servidor. `TELINHA_MOCK=share` também simula que você está transmitindo.
/// A página pergunta ao iniciar e recarrega com a query; trocar a URL pelo Rust durante o
/// setup deixava a janela em branco.
#[tauri::command]
fn desktop_mock_mode() -> Option<String> {
    let mode = std::env::var("TELINHA_MOCK").ok()?.trim().to_ascii_lowercase();
    match mode.as_str() {
        "" | "0" | "false" => None,
        "share" => Some("mock&share".into()),
        _ => Some("mock".into()),
    }
}

/// QA local: perfil próprio do WebView2 (`TELINHA_PROFILE`) e sem instância única.
#[cfg(windows)]
fn recreate_main_for_profile(app: &tauri::App, profile: &str) -> tauri::Result<()> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    use tauri::Manager;

    let label = format!("main-{profile}");
    let old_main = app.get_webview_window("main");

    let data_directory = std::env::temp_dir().join(format!("telinha-profile-{profile}"));
    let url = if tauri::is_dev() {
        app.config()
            .build
            .dev_url
            .as_ref()
            .map(|dev| WebviewUrl::External(dev.clone()))
            .unwrap_or_else(|| WebviewUrl::App("index.html".into()))
    } else {
        WebviewUrl::App("index.html".into())
    };
    let additional_args = app
        .config()
        .app
        .windows
        .iter()
        .find(|win| win.label == "main")
        .and_then(|win| win.additional_browser_args.as_deref())
        .unwrap_or(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,ThirdPartyStoragePartitioning,TrackingPrevention \
             --enable-blink-features=AudioVideoTracks \
             --autoplay-policy=no-user-gesture-required \
             --disable-background-timer-throttling \
             --disable-backgrounding-occluded-windows \
             --disable-renderer-backgrounding",
        );
    let mut browser_args = additional_args.to_string();
    if let Ok(port) = std::env::var("TELINHA_CDP_PORT") {
        let port = port.trim();
        if !port.chars().all(|ch| ch.is_ascii_digit()) || port.is_empty() {
            eprintln!("[telinha] TELINHA_CDP_PORT inválido: {port}");
        } else {
            browser_args = format!("{browser_args} --remote-debugging-port={port}");
        }
    }
    let title = format!("Telinha [{profile}]");

    WebviewWindowBuilder::new(app, &label, url)
        .title(title)
        .inner_size(1280.0, 800.0)
        // Como a janela `main`: a barra do app já é desenhada, a do Windows duplicava.
        .decorations(false)
        .data_directory(data_directory)
        .additional_browser_args(&browser_args)
        .build()?;

    if let Some(old) = old_main {
        old.destroy()?;
    }
    Ok(())
}

/// Microfone e câmera concedidos sem o popup do WebView2 em dev e release.
#[cfg(windows)]
fn configure_webview_permissions(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        ICoreWebView2PermissionRequestedEventArgs2,
        ICoreWebView2PermissionRequestedEventArgs3,
    };
    use webview2_com::PermissionRequestedEventHandler;
    use windows_core::Interface;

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
fn disable_release_webview_menus(window: &tauri::WebviewWindow) {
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
