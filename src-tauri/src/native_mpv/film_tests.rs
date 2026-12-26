//! Testes do QualityGuard e das opções do filme.
use super::*;

fn sample(playing: bool, pos: f64, drops: u64) -> Sample {
    Sample { playing, time_pos: Some(pos), drops, delayed: 0, fps: 24.0 }
}

/// Reprodução de 0,5 s por passo, começando em `from`. `bad_every` = 0 não perde quadros;
/// n perde 1 quadro a cada n passos. A posição do filme é o relógio + `shift`.
fn play(g: &mut QualityGuard, from: f64, steps: u32, bad_every: u32, drops: &mut u64, shift: f64) -> Vec<(f64, Step)> {
    let mut out = Vec::new();
    for i in 0..steps {
        let now = from + i as f64 * 0.5;
        if bad_every > 0 && i % bad_every == 0 {
            *drops += 1;
        }
        let at = now + 0.5;
        if let Some(step) = g.observe(at, &sample(true, at + shift, *drops)) {
            out.push((at, step));
        }
    }
    out
}

#[test]
fn janela_ruim_pede_mais_leve_uma_unica_vez() {
    let mut g = QualityGuard::new();
    let mut drops = 0;
    // Silêncio inicial de 5 s, depois a janela começa.
    assert!(play(&mut g, 0.0, 10, 1, &mut drops, 0.0).is_empty());
    let steps = play(&mut g, 5.0, 60, 1, &mut drops, 0.0);
    let kinds: Vec<Step> = steps.iter().map(|(_, s)| *s).collect();
    assert_eq!(kinds, vec![Step::Lighter]);
    assert!(play(&mut g, 35.0, 60, 1, &mut drops, 0.0).is_empty());
}

#[test]
fn perda_abaixo_de_cinco_por_cento_nao_faz_nada() {
    let mut g = QualityGuard::new();
    let mut drops = 0;
    // 1 quadro a cada 4 passos de 12 quadros: ~2%.
    assert!(play(&mut g, 0.0, 120, 4, &mut drops, 0.0).is_empty());
}

#[test]
fn so_pede_mais_leve_depois_de_dez_segundos() {
    let mut g = QualityGuard::new();
    let mut drops = 0;
    // Silêncio até 5,5 s; a primeira janela fecha em 15,5 s.
    let steps = play(&mut g, 0.0, 50, 1, &mut drops, 0.0);
    assert_eq!(steps.len(), 1, "{steps:?}");
    assert_eq!(steps[0].1, Step::Lighter);
    assert!(steps[0].0 >= 15.0, "{steps:?}");
}

#[test]
fn pausa_zera_a_janela_e_ignora_cinco_segundos() {
    let mut g = QualityGuard::new();
    let mut drops = 0;
    play(&mut g, 0.0, 8, 0, &mut drops, 0.0);
    assert!(g.observe(4.0, &sample(false, 4.0, 0)).is_none());
    // Pausado 20 s com quadros perdidos: não conta.
    for i in 0..40 {
        let now = 4.5 + i as f64 * 0.5;
        drops += 1;
        assert!(g.observe(now, &sample(false, 4.0, drops)).is_none());
    }
    // Retoma de onde parou (posição 4,0 em 24,0 s): 5 s de silêncio, depois janela limpa.
    let steps = play(&mut g, 24.0, 30, 0, &mut drops, -20.0);
    assert!(steps.is_empty());
}

#[test]
fn salto_de_posicao_zera_a_janela() {
    let mut g = QualityGuard::new();
    let mut drops = 0;
    play(&mut g, 0.0, 16, 0, &mut drops, 0.0);
    // Salto de 60 s na posição: não conta como janela e o silêncio de 5 s vale de novo.
    assert!(g.observe(8.5, &sample(true, 68.5, drops)).is_none());
    let steps = play(&mut g, 9.0, 40, 1, &mut drops, 60.0);
    assert!(!steps.is_empty());
    assert!(steps.iter().all(|(t, _)| *t >= 14.5 + 10.0 - 0.001), "{steps:?}");
}

#[test]
fn contador_que_volta_a_zero_recomeca_a_janela() {
    let mut g = QualityGuard::new();
    g.observe(0.0, &sample(true, 0.0, 500));
    g.observe(5.5, &sample(true, 5.5, 500));
    // Novo arquivo: contador zerado não pode virar número negativo.
    assert!(g.observe(16.0, &sample(true, 16.0, 0)).is_none());
}

#[test]
fn fps_invalido_usa_o_padrao() {
    let mut g = QualityGuard::new();
    let bad = Sample { playing: true, time_pos: None, drops: 0, delayed: 0, fps: f64::NAN };
    g.observe(0.0, &bad);
    g.observe(5.0, &Sample { drops: 0, ..bad });
    // 10 s a 24 fps = 240 quadros; 13 perdidos passam de 5%.
    let step = g.observe(15.0, &Sample { playing: true, time_pos: None, drops: 13, delayed: 0, fps: f64::NAN });
    assert_eq!(step, Some(Step::Lighter));
}

#[test]
fn nenhuma_opcao_liga_interpolacao() {
    let mut ligadas = Vec::new();
    apply_options(|name, value| {
        if name == "tscale" || (name == "interpolation" && value != "no") {
            ligadas.push(format!("{name}={value}"));
        }
        0
    });
    assert!(ligadas.is_empty(), "{ligadas:?}");
    assert!(FILM_OPTIONS.iter().any(|(n, v)| *n == "interpolation" && *v == "no"));
}

#[test]
fn opcao_recusada_nao_interrompe_as_demais() {
    let mut chamadas = 0;
    apply_options(|name, _| {
        chamadas += 1;
        if name == "vo" { -1 } else { 0 }
    });
    assert_eq!(chamadas, FILM_OPTIONS.len());
}

#[cfg(windows)]
#[test]
#[ignore]
fn opcoes_do_filme_sao_aceitas_pelo_libmpv() {
    let dll = std::path::PathBuf::from(std::env::var("TELINHA_LIBMPV_PATH").expect("TELINHA_LIBMPV_PATH"));
    let library = unsafe { libloading::Library::new(&dll) }.expect("carregar libmpv");
    let api = unsafe { super::super::load_api(&library) }.expect("símbolos do libmpv");
    let handle = unsafe { (api.create)() };
    assert!(!handle.is_null(), "mpv_create");
    let mut recusadas = Vec::new();
    apply_options(|name, value| {
        let (Ok(n), Ok(v)) = (std::ffi::CString::new(name), std::ffi::CString::new(value)) else { return -1 };
        let code = unsafe { (api.set_option_string)(handle, n.as_ptr(), v.as_ptr()) };
        if code < 0 {
            recusadas.push(format!("{name}={value}: {code}"));
        }
        code
    });
    unsafe { (api.terminate_destroy)(handle) };
    assert!(recusadas.is_empty(), "opções recusadas: {recusadas:?}");
}
