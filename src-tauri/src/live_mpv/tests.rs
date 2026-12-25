use std::sync::Arc;
use std::time::{Duration, Instant};

use super::stream;
use crate::native_stream::live_tap;

/// Manual: `TELINHA_LIBMPV_PATH=... cargo test --lib --locked live_mpv -- --ignored --nocapture`.
#[test]
#[ignore]
fn toca_quadros_sinteticos_e_encerra_rapido() {
    let dll = std::path::PathBuf::from(
        std::env::var("TELINHA_LIBMPV_PATH").expect("TELINHA_LIBMPV_PATH"),
    );
    let queue = live_tap::open("teste-live-mpv").expect("tap");
    let instance = match stream::make(&dll, None, "null", Arc::clone(&queue), "teste-live-mpv".into()) {
        Ok(instance) => instance,
        Err(err) => {
            live_tap::close_active();
            panic!("mpv de teste: {err}");
        }
    };
    let units = crate::native_stream::synthetic_host::video_access_units();
    assert!(!units.is_empty(), "sem quadros sintéticos");
    let began = Instant::now();
    let mut width = 0u32;
    let mut ticks = 0u32;
    while began.elapsed() < Duration::from_secs(3) {
        for (data, key) in &units {
            queue.push(data, *key, false, ticks);
            ticks = ticks.wrapping_add(1_500);
            std::thread::sleep(Duration::from_millis(16));
            if width == 0 {
                let guard = instance.player.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(player) = guard.as_ref() {
                    width = stream::property(&player.api, player.handle, "video-params/w")
                        .and_then(|v| v.trim().parse::<f64>().ok())
                        .map(|v| v.round() as u32)
                        .unwrap_or(0);
                }
            }
        }
    }
    let closing = Instant::now();
    queue.close();
    live_tap::close_active();
    if let Some(player) = instance.player.lock().unwrap_or_else(|e| e.into_inner()).take() {
        player.terminate();
    }
    let elapsed = closing.elapsed();
    let _ = std::fs::remove_file(std::env::temp_dir().join("telinha-live-mpv.log"));
    assert!(width > 0, "mpv não decodificou os quadros sintéticos (width=0)");
    assert!(elapsed < Duration::from_secs(2), "parada demorou {elapsed:?}");
    println!("width={width} parada={elapsed:?}");
}
