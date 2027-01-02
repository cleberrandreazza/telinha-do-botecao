use super::*;
use serde_json::json;
use std::io::Cursor;
use std::sync::mpsc;

#[test]
fn pedido_valido_vira_comando() {
    let req = parse_request(br#"{"id":7,"cmd":"desktop_prefs_get","args":{"a":1}}"#).expect("pedido");
    assert_eq!(req.id, json!(7));
    assert_eq!(req.cmd, "desktop_prefs_get");
    assert_eq!(req.args, json!({"a": 1}));
}

#[test]
fn pedido_sem_id_cmd_ou_json_valido_e_recusado() {
    assert!(parse_request(br#"{"cmd":"x"}"#).is_none());
    assert!(parse_request(br#"{"id":1,"cmd":""}"#).is_none());
    assert!(parse_request(b"nao e json").is_none());
}

#[test]
fn resposta_ok_repete_o_json_sem_reserializar() {
    let line = line_ok(&json!(1), r#"{"a": 1}"#);
    assert_eq!(line, r#"{"type":"response","id":1,"ok":true,"value":{"a": 1}}"#);
}

#[test]
fn resposta_de_erro_vai_em_error() {
    let line = line_err(&json!(2), &json!("falhou"));
    assert_eq!(line, r#"{"type":"response","id":2,"ok":false,"error":"falhou"}"#);
}

#[test]
fn bytes_crus_viram_base64() {
    assert_eq!(body_text(InvokeResponseBody::Raw(vec![1, 2, 3])), r#"{"$bytes":"AQID"}"#);
    assert_eq!(body_text(InvokeResponseBody::Json("null".into())), "null");
}

#[test]
fn evento_com_payload_invalido_vira_null() {
    assert_eq!(
        line_event("desktop-update-progress", r#"{"received":5}"#),
        r#"{"type":"event","event":"desktop-update-progress","payload":{"received":5}}"#
    );
    assert_eq!(
        line_event("x", "{oops"),
        r#"{"type":"event","event":"x","payload":null}"#
    );
}

#[test]
fn linha_grande_e_descartada_e_a_seguinte_sai_certa() {
    let mut input = Vec::new();
    input.extend(std::iter::repeat(b'a').take(1000));
    input.extend_from_slice(b"\n{\"id\":1}\n");
    let mut reader = Cursor::new(input);
    assert_eq!(read_line_bounded(&mut reader, 16).unwrap(), Line::Oversized);
    assert_eq!(read_line_bounded(&mut reader, 16).unwrap(), Line::Text(b"{\"id\":1}".to_vec()));
    assert_eq!(read_line_bounded(&mut reader, 16).unwrap(), Line::Eof);
}

#[test]
fn linha_sem_quebra_final_ainda_vale_e_crlf_sai() {
    let mut reader = Cursor::new(b"x\r\nabc".to_vec());
    assert_eq!(read_line_bounded(&mut reader, 64).unwrap(), Line::Text(b"x".to_vec()));
    assert_eq!(read_line_bounded(&mut reader, 64).unwrap(), Line::Text(b"abc".to_vec()));
    assert_eq!(read_line_bounded(&mut reader, 64).unwrap(), Line::Eof);
}

#[test]
fn linha_de_exatamente_o_limite_passa() {
    let mut reader = Cursor::new(b"12345678\n".to_vec());
    assert_eq!(read_line_bounded(&mut reader, 8).unwrap(), Line::Text(b"12345678".to_vec()));
}

#[test]
fn pedido_sem_resposta_manda_erro_ao_ser_descartado() {
    let (tx, rx) = mpsc::channel();
    drop(Reply { id: json!(9), tx, sent: false });
    let line = rx.recv().expect("erro");
    assert_eq!(line, r#"{"type":"response","id":9,"ok":false,"error":"O comando terminou sem resposta."}"#);
}

#[test]
fn pedido_respondido_nao_manda_erro_extra() {
    let (tx, rx) = mpsc::channel();
    Reply { id: json!(3), tx, sent: false }.finish(line_ok(&json!(3), "null"));
    assert_eq!(rx.recv().unwrap(), r#"{"type":"response","id":3,"ok":true,"value":null}"#);
    assert!(rx.try_recv().is_err());
}
