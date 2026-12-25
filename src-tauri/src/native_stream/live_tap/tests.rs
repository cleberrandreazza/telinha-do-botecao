use super::*;
use std::thread;
use std::time::Duration;

#[test]
fn descarta_antes_do_quadro_chave() {
    let queue = LiveQueue::new();
    queue.push(b"p", false, false);
    assert_eq!(queue.queued(), 0);
    assert!(queue.take_wants_key());
    queue.push(b"k", true, false);
    queue.push(b"d", false, false);
    assert_eq!(queue.queued(), 2);
    queue.close();
}

#[test]
fn buraco_espera_quadro_chave_e_pede_outro() {
    let queue = LiveQueue::new();
    queue.push(b"k", true, false);
    assert_eq!(queue.queued(), 1);
    let _ = queue.take_wants_key();
    assert!(!queue.take_wants_key());
    queue.push(b"d", false, true);
    queue.push(b"d2", false, false);
    assert_eq!(queue.queued(), 1);
    assert!(queue.take_wants_key());
    queue.push(b"k2", true, false);
    assert_eq!(queue.queued(), 2);
    queue.close();
}

#[test]
fn estouro_com_quadro_comum_e_com_quadro_chave() {
    let comum = LiveQueue::new();
    for i in 0..MAX_FRAMES {
        comum.push(&[i as u8], true, false);
    }
    assert_eq!(comum.queued(), MAX_FRAMES);
    let _ = comum.take_wants_key();
    comum.push(b"d", false, false);
    assert_eq!(comum.queued(), 0);
    assert!(comum.take_wants_key());
    comum.push(b"d", false, false);
    assert_eq!(comum.queued(), 0);

    let chave = LiveQueue::new();
    for i in 0..MAX_FRAMES {
        chave.push(&[i as u8], true, false);
    }
    assert_eq!(chave.queued(), MAX_FRAMES);
    chave.push(b"k", true, false);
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
    queue.push(&[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true, false);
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
fn delimitador_no_fim() {
    let queue = LiveQueue::new();
    queue.push(b"abc", true, false);
    let mut buf = [0u8; 9];
    let mut got = 0;
    while got < buf.len() {
        got += queue.read(&mut buf[got..]);
    }
    assert_eq!(&buf, b"abc\x00\x00\x00\x01\x09\xf0");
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
