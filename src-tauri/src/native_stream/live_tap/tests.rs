use super::*;
use std::thread;
use std::time::Duration;

#[test]
fn descarta_antes_do_quadro_chave() {
    let queue = LiveQueue::new();
    queue.push(b"p", false, false, 0);
    assert_eq!(queue.queued(), 0);
    assert!(queue.take_wants_key());
    queue.push(b"k", true, false, 0);
    queue.push(b"d", false, false, 0);
    assert_eq!(queue.queued(), 2);
    queue.close();
}

#[test]
fn buraco_espera_quadro_chave_e_pede_outro() {
    let queue = LiveQueue::new();
    queue.push(b"k", true, false, 0);
    assert_eq!(queue.queued(), 1);
    let _ = queue.take_wants_key();
    assert!(!queue.take_wants_key());
    queue.push(b"d", false, true, 0);
    queue.push(b"d2", false, false, 0);
    assert_eq!(queue.queued(), 1);
    assert!(queue.take_wants_key());
    queue.push(b"k2", true, false, 0);
    assert_eq!(queue.queued(), 2);
    queue.close();
}

#[test]
fn estouro_com_quadro_comum_e_com_quadro_chave() {
    let comum = LiveQueue::new();
    for i in 0..MAX_FRAMES {
        comum.push(&[i as u8], true, false, 0);
    }
    assert_eq!(comum.queued(), MAX_FRAMES);
    let _ = comum.take_wants_key();
    comum.push(b"d", false, false, 0);
    assert_eq!(comum.queued(), 0);
    assert!(comum.take_wants_key());
    comum.push(b"d", false, false, 0);
    assert_eq!(comum.queued(), 0);

    let chave = LiveQueue::new();
    for i in 0..MAX_FRAMES {
        chave.push(&[i as u8], true, false, 0);
    }
    assert_eq!(chave.queued(), MAX_FRAMES);
    chave.push(b"k", true, false, 0);
    assert_eq!(chave.queued(), 1);
    let mut buf = [0u8; 16];
    let n = chave.read(&mut buf);
    assert_eq!(&buf[..n], b"k\x00\x00\x00\x01\x09\xf0");
    chave.close();
    comum.close();
}

#[test]
fn leitura_parcial_e_buf_vazio() {
    let queue = LiveQueue::new();
    let mut empty = [];
    assert_eq!(queue.read(&mut empty), 0);
    queue.push(&[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true, false, 0);
    let mut first = [0u8; 4];
    assert_eq!(queue.read(&mut first), 4);
    assert_eq!(&first, &[1, 2, 3, 4]);
    let mut rest = Vec::new();
    let mut buf = [0u8; 16];
    while rest.len() < 12 {
        let n = queue.read(&mut buf);
        rest.extend_from_slice(&buf[..n]);
    }
    assert_eq!(&rest[..6], &[5, 6, 7, 8, 9, 10]);
    queue.close();
    assert_eq!(queue.read(&mut buf), 0);
}

#[test]
fn close_acorda_leitor_bloqueado() {
    let queue = Arc::new(LiveQueue::new());
    let (tx, rx) = std::sync::mpsc::channel();
    let reader = Arc::clone(&queue);
    let handle = thread::spawn(move || {
        let _ = tx.send(());
        let mut buf = [0u8; 8];
        reader.read(&mut buf)
    });
    rx.recv().unwrap();
    thread::sleep(Duration::from_millis(50));
    queue.close();
    assert_eq!(handle.join().unwrap(), 0);
}

#[test]
fn close_acorda_quem_espera_liberacao_em_menos_de_50ms() {
    let queue = LiveQueue::new();
    let mut buf = [0u8; 64];
    // Ancora a mídia e adianta 100 ms para o atraso mínimo ficar bem baixo.
    queue.push(b"f0", true, false, 0);
    assert!(queue.read(&mut buf) > 0);
    queue.push(b"f1", false, false, 9_000);
    // 70 ms de chegada acima do mínimo: jitter alto, alvo de folga em 60 ms.
    thread::sleep(Duration::from_millis(70));
    queue.push(b"f2", false, false, 9_000);
    for _ in 0..60 {
        queue.push(b"f3", false, false, 9_000);
    }
    while queue.queued() > 0 {
        assert!(queue.read(&mut buf) > 0);
    }
    // Mídia salta 500 ms sem relógio: vira o novo mínimo e a folga de 60 ms espera.
    queue.push(b"f4", false, false, 9_000 + 45_000);
    let started = Arc::new(queue);
    let waiter = Arc::clone(&started);
    let handle = thread::spawn(move || {
        let mut b = [0u8; 64];
        waiter.read(&mut b)
    });
    thread::sleep(Duration::from_millis(5));
    let t0 = Instant::now();
    started.close();
    let n = handle.join().unwrap();
    let elapsed = t0.elapsed();
    println!("close acordou em {:.2}ms", elapsed.as_secs_f64() * 1000.0);
    assert_eq!(n, 0);
    assert!(elapsed < Duration::from_millis(50), "close levou {:?}", elapsed);
}

#[test]
fn delimitador_no_fim() {
    let queue = LiveQueue::new();
    queue.push(b"abc", true, false, 0);
    let mut buf = [0u8; 9];
    let mut got = 0;
    while got < buf.len() {
        got += queue.read(&mut buf[got..]);
    }
    assert_eq!(&buf, b"abc\x00\x00\x00\x01\x09\xf0");
    queue.close();
}

#[test]
fn ordem_e_bytes_preservados() {
    let queue = LiveQueue::new();
    let parts: [&[u8]; 3] = [b"um", b"dois", b"tres"];
    let mut expected = Vec::new();
    let mut ticks = 0u32;
    for part in parts {
        queue.push(part, true, false, ticks);
        ticks += 1_500;
        expected.extend_from_slice(part);
        expected.extend_from_slice(&AUD);
    }
    let mut got = Vec::new();
    let mut buf = [0u8; 3];
    while queue.queued() > 0 {
        let n = queue.read(&mut buf);
        assert!(n > 0);
        got.extend_from_slice(&buf[..n]);
    }
    assert_eq!(got, expected, "ordem ou bytes mudaram");
    queue.close();
}

#[test]
fn shown_so_liga_quando_marcado() {
    let queue = LiveQueue::new();
    assert!(!queue.is_shown());
    queue.set_shown();
    assert!(queue.is_shown());
    queue.close();
}

#[test]
fn segundo_open_recusado_e_aceito_depois_de_close_active() {
    assert!(open("a").is_ok());
    assert!(open("b").is_err());
    assert!(active("a").is_some());
    assert!(active("b").is_none());
    close_active();
    assert!(active("a").is_none());
    let again = open("b").unwrap();
    assert!(active("b").is_some());
    close_active();
    drop(again);
}

#[test]
fn taxa_medida_segue_a_cadencia_real_e_nao_60() {
    let queue = LiveQueue::new();
    let mut buf = [0u8; 256];
    // ~24 quadros por segundo durante a janela inteira.
    for i in 0..60u32 {
        queue.push(&[0, 0, 0, 1, 0x65, 1], i == 0, false, i * 3750);
        while queue.queued() > 0 { queue.read(&mut buf); }
        std::thread::sleep(std::time::Duration::from_millis(41));
    }
    let (fps, bps) = queue.delivered_rate();
    assert!((18.0..27.0).contains(&fps), "medido {fps}");
    // 6 bytes do quadro + 6 do delimitador.
    assert!((bps - fps * 12.0 * 8.0).abs() < 1.0, "medido {bps}");
    std::thread::sleep(std::time::Duration::from_millis(2_100));
    assert_eq!(queue.delivered_rate(), (0.0, 0.0));
}
