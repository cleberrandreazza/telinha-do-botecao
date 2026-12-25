use super::*;
use std::time::Duration;

fn at(base: Instant, ms: f64) -> Instant {
    base + Duration::from_secs_f64(ms / 1000.0)
}

fn std_dev_ms(values: &[f64]) -> f64 {
    let mean = values.iter().sum::<f64>() / values.len() as f64;
    let var = values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / values.len() as f64;
    var.sqrt()
}

fn intervals_ms(releases: &[Instant]) -> Vec<f64> {
    releases
        .windows(2)
        .map(|w| w[1].duration_since(w[0]).as_secs_f64() * 1000.0)
        .collect()
}

#[test]
fn jitter_de_8ms_vira_ritmo_regular() {
    let base = Instant::now();
    let mut pacer = Pacer::new();
    let frame_ms = 1000.0 / 60.0;
    let mut arrivals = Vec::new();
    let mut releases = Vec::new();
    for i in 0..120u32 {
        let media = f64::from(i) * frame_ms;
        // Chegada alterna ±8 ms em volta do instante nominal.
        let arrival = 100.0 + media + if i % 2 == 0 { -8.0 } else { 8.0 };
        let now = at(base, arrival);
        releases.push(pacer.release_at(i * 1_500, now));
        arrivals.push(now);
    }
    // Descarta os primeiros quadros (aquecimento da folga e da janela).
    let arrival_iv = intervals_ms(&arrivals[30..]);
    let release_iv = intervals_ms(&releases[30..]);
    let arrival_dev = std_dev_ms(&arrival_iv);
    let release_dev = std_dev_ms(&release_iv);
    println!("jitter: chegada={arrival_dev:.2}ms liberacao={release_dev:.3}ms");
    assert!(
        arrival_dev > 10.0,
        "chegada deveria oscilar; desvio {arrival_dev:.2} ms"
    );
    assert!(
        release_dev < 0.5,
        "liberação deveria ser regular; desvio {release_dev:.2} ms (chegada {arrival_dev:.2} ms)"
    );
}

#[test]
fn rede_perfeita_usa_folga_pequena() {
    let base = Instant::now();
    let mut pacer = Pacer::new();
    let mut last_wait = 0.0;
    for i in 0..90u32 {
        let media = f64::from(i) * (1000.0 / 60.0);
        let now = at(base, media + 5.0);
        let release = pacer.release_at(i * 1_500, now);
        let wait = release.saturating_duration_since(now).as_secs_f64() * 1000.0;
        if i > 3 {
            assert!(wait <= 6.0, "quadro {i} esperou {wait:.2} ms");
        }
        last_wait = wait;
    }
    println!("rede perfeita: folga final={last_wait:.2}ms");
    assert!(last_wait <= 6.0, "folga final {last_wait:.2} ms");
}

#[test]
fn deriva_de_100ppm_por_10min_nao_acumula_atraso() {
    let base = Instant::now();
    let mut pacer = Pacer::new();
    let frame_ms = 1000.0 / 60.0;
    // Relógio local 100 ppm mais lento que o da mídia: 60 ms em 10 min.
    let drift = 1.0001;
    let frames = 36_000u32;
    let mut worst_tail: f64 = 0.0;
    let mut last_release = base;
    for i in 0..frames {
        let media = f64::from(i) * frame_ms;
        let now = at(base, media * drift);
        let release = pacer.release_at(i.wrapping_mul(1_500), now);
        let wait = release.saturating_duration_since(now).as_secs_f64() * 1000.0;
        if i > 3_600 {
            worst_tail = worst_tail.max(wait);
        }
        last_release = release;
    }
    let expected = at(base, f64::from(frames - 1) * frame_ms * drift);
    let lag = expected.saturating_duration_since(last_release);
    println!(
        "deriva 100ppm/10min: pior espera={worst_tail:.2}ms atraso final={:.2}ms",
        lag.as_secs_f64() * 1000.0
    );
    assert!(
        worst_tail < 6.0,
        "espera no fim deveria ficar limitada; pior {worst_tail:.2} ms"
    );
    assert!(
        lag < Duration::from_millis(10),
        "atraso acumulado em 10 min: {:.2} ms",
        lag.as_secs_f64() * 1000.0
    );
}

#[test]
fn salto_de_ticks_reinicia_e_libera_ja() {
    let base = Instant::now();
    let mut pacer = Pacer::new();
    for i in 0..20u32 {
        let _ = pacer.release_at(i * 1_500, at(base, f64::from(i) * 16.67));
    }
    let now = at(base, 400.0);
    assert_eq!(pacer.release_at(0, now), now, "ticks para trás libera já");
    // Após o reset o primeiro quadro seguinte também ancora e sai já.
    let later = at(base, 450.0);
    assert_eq!(pacer.release_at(1_500, later), later);

    // Salto de mídia acima de 1 s contra o relógio também reinicia.
    let big = at(base, 500.0);
    assert_eq!(pacer.release_at(1_500 + 180_000, big), big);
}

#[test]
fn volta_do_contador_u32_nao_reinicia() {
    let base = Instant::now();
    let mut pacer = Pacer::new();
    let start = u32::MAX - 10_500;
    let mut releases = Vec::new();
    for i in 0..60u32 {
        let media = f64::from(i) * (1000.0 / 60.0);
        let ticks = start.wrapping_add(i.wrapping_mul(1_500));
        releases.push(pacer.release_at(ticks, at(base, media)));
    }
    let iv = intervals_ms(&releases[20..]);
    let dev = std_dev_ms(&iv);
    for w in &iv {
        assert!((w - 1000.0 / 60.0).abs() < 0.5, "intervalo {w:.2} ms");
    }
    assert!(dev < 0.5, "desvio após volta {dev:.2} ms");
}

#[test]
fn primeiro_quadro_sai_ja_e_reset_limpa_estado() {
    let base = Instant::now();
    let mut pacer = Pacer::new();
    let now = at(base, 10.0);
    assert_eq!(pacer.release_at(0, now), now);
    pacer.reset();
    let next = at(base, 200.0);
    assert_eq!(pacer.release_at(100, next), next);
}
