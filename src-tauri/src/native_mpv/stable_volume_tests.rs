//! Testes do volume estável.
use super::*;

#[test]
fn filtro_comeca_com_a_etiqueta_e_a_remocao_usa_a_mesma() {
    assert!(FILTER.starts_with(&format!("@{LABEL}:lavfi=[")));
    assert_eq!(filter_for(true), FILTER);
    assert_eq!(filter_for(false), format!("@{LABEL}"));
}

#[cfg(windows)]
#[test]
#[ignore]
fn compressor_entra_depois_do_medidor_e_sai_sem_parar_o_video() {
    use std::ffi::{c_char, c_void, CStr, CString};
    use std::time::{Duration, Instant};

    fn command(api: &super::super::MpvApi, handle: *mut c_void, args: &[&str]) -> i32 {
        let args: Vec<CString> = args.iter().map(|arg| CString::new(*arg).unwrap()).collect();
        let mut argv: Vec<*const c_char> = args.iter().map(|arg| arg.as_ptr()).collect();
        argv.push(std::ptr::null());
        unsafe { (api.command)(handle, argv.as_ptr()) }
    }

    fn property(api: &super::super::MpvApi, handle: *mut c_void, name: &str) -> Option<String> {
        let name = CString::new(name).unwrap();
        let raw = unsafe { (api.get_property_string)(handle, name.as_ptr()) };
        if raw.is_null() { return None; }
        let value = unsafe { CStr::from_ptr(raw) }.to_string_lossy().into_owned();
        unsafe { (api.free)(raw.cast()) };
        Some(value)
    }

    fn position(api: &super::super::MpvApi, handle: *mut c_void) -> Option<f64> {
        property(api, handle, "time-pos").and_then(|value| value.parse::<f64>().ok())
    }

    let began = Instant::now();
    let dll = std::path::PathBuf::from(std::env::var("TELINHA_LIBMPV_PATH").expect("TELINHA_LIBMPV_PATH"));
    let library = unsafe { libloading::Library::new(&dll) }.expect("carregar libmpv");
    let api = unsafe { super::super::load_api(&library) }.expect("símbolos do libmpv");
    let handle = unsafe { (api.create)() };
    assert!(!handle.is_null(), "mpv_create");
    for (name, value) in [("vo", "null"), ("ao", "null")] {
        let (Ok(n), Ok(v)) = (CString::new(name), CString::new(value)) else { panic!("opção inválida") };
        let code = unsafe { (api.set_option_string)(handle, n.as_ptr(), v.as_ptr()) };
        assert!(code >= 0, "opção {name}: {code}");
    }
    let code = unsafe { (api.initialize)(handle) };
    assert!(code >= 0, "initialize: {code}");
    let code = command(&api, handle, &["loadfile", "av://lavfi:sine=frequency=440:duration=20"]);
    assert!(code >= 0, "loadfile: {code}");

    let limit = Instant::now();
    let mut started = None;
    while limit.elapsed() < Duration::from_secs(5) {
        if let Some(pos) = position(&api, handle).filter(|pos| *pos > 0.3) {
            started = Some(pos);
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(started.is_some(), "time-pos não passou de 0,3 s em 5 s");

    let code = command(&api, handle, &["af", "add", FILTER]);
    assert!(code >= 0, "af add: {code}");
    let code = command(&api, handle, &["af", "pre", "@medidor:lavfi=[anull]"]);
    assert!(code >= 0, "af pre: {code}");
    let af = property(&api, handle, "af").unwrap_or_default();
    let medidor = af.find("medidor").unwrap_or_else(|| panic!("af sem medidor: {af}"));
    let stable = af.find(LABEL).unwrap_or_else(|| panic!("af sem {LABEL}: {af}"));
    assert!(medidor < stable, "medidor deveria vir antes: {af}");

    let before = position(&api, handle).expect("time-pos antes de 1 s");
    std::thread::sleep(Duration::from_secs(1));
    let after = position(&api, handle).expect("time-pos depois de 1 s");
    let delta = after - before;
    assert!((0.6..=1.6).contains(&delta), "avanço em 1 s: {delta:.3}");

    let code = command(&api, handle, &["af", "remove", &format!("@{LABEL}")]);
    assert!(code >= 0, "af remove: {code}");
    let af = property(&api, handle, "af").unwrap_or_default();
    assert!(!af.contains(LABEL), "filtro continuou em af: {af}");
    let before = position(&api, handle).expect("time-pos antes de remover");
    std::thread::sleep(Duration::from_millis(600));
    let after = position(&api, handle).expect("time-pos depois de remover");
    assert!(after > before + 0.3, "tempo não avançou: {before:.3} -> {after:.3}");

    unsafe { (api.terminate_destroy)(handle) };
    assert!(began.elapsed() < Duration::from_secs(10), "teste demorou {:?}", began.elapsed());
}
