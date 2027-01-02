//! Modo ponte (Linux, `--electron-bridge`): a interface roda no Electron e este processo
//! executa os mesmos `#[tauri::command]`. Conversa por stdin/stdout, uma linha JSON por mensagem.
//! Sem o argumento, este módulo não roda.

use std::io::{self, BufRead, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc::{self, Sender};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeError, InvokeResponse, InvokeResponseBody};
use tauri::webview::InvokeRequest;
use tauri::{AppHandle, Listener, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};

use crate::native_stream::signal;

pub const FLAG: &str = "--electron-bridge";
const PREFIX: &str = "@telinha ";
pub const MAX_LINE_BYTES: usize = 64 * 1024 * 1024;

/// Eventos repassados ao Electron. `desktop-update-*`, `telinha-invite`, `telinha-join` vêm de
/// updater.rs e deep_link.rs. Os dois últimos são constantes privadas de outros módulos: o nome
/// está repetido aqui (mesmo texto de native_mpv.rs `RUNTIME_PROGRESS_EVENT` e subtitle_translator.rs `PROGRESS_EVENT`).
const EVENTS: [&str; 12] = [
    "desktop-update-available",
    "desktop-update-progress",
    "telinha-invite",
    "telinha-join",
    "native-mpv-runtime-progress",
    "subtitle-translator-progress",
    signal::APP_SIGNAL_EVENT,
    signal::SHARE_ENDED_EVENT,
    signal::STREAM_ERROR_EVENT,
    signal::STREAM_PREVIEW_EVENT,
    signal::STREAM_RUNNING_EVENT,
    "broadcaster-preview",
];

#[derive(Deserialize)]
struct Request {
    id: Value,
    cmd: String,
    #[serde(default)]
    args: Value,
}

/// Resultado de ler uma linha do stdin, com limite de tamanho.
#[derive(Debug, PartialEq)]
pub enum Line {
    Text(Vec<u8>),
    Oversized,
    Eof,
}

pub fn requested() -> bool {
    std::env::args().any(|arg| arg == FLAG)
}

/// Lê até a próxima quebra de linha. Acima de `max` bytes, descarta o excesso sem guardá-lo.
pub fn read_line_bounded<R: BufRead>(reader: &mut R, max: usize) -> io::Result<Line> {
    let mut buf = Vec::new();
    let mut oversized = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(if oversized {
                Line::Oversized
            } else if buf.is_empty() {
                Line::Eof
            } else {
                Line::Text(buf)
            });
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let take = newline.map_or(available.len(), |index| index + 1);
        let content = newline.unwrap_or(take);
        if !oversized {
            if buf.len() + content > max {
                oversized = true;
                buf = Vec::new();
            } else {
                buf.extend_from_slice(&available[..content]);
            }
        }
        reader.consume(take);
        if newline.is_some() {
            if oversized {
                return Ok(Line::Oversized);
            }
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            return Ok(Line::Text(buf));
        }
    }
}

/// Pedido válido tem `id` e `cmd` não vazio. O conteúdo inválido nunca vai para o log.
fn parse_request(line: &[u8]) -> Option<Request> {
    let request: Request = serde_json::from_slice(line).ok()?;
    (!request.cmd.is_empty()).then_some(request)
}

/// Resposta Raw vira `{"$bytes":"<base64>"}`; Json já é texto JSON e não é serializado de novo.
fn body_text(body: InvokeResponseBody) -> String {
    match body {
        InvokeResponseBody::Json(text) => text,
        InvokeResponseBody::Raw(bytes) => {
            use base64::Engine;
            let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
            format!(r#"{{"$bytes":"{encoded}"}}"#)
        }
    }
}

fn line_ok(id: &Value, value_json: &str) -> String {
    format!(r#"{{"type":"response","id":{id},"ok":true,"value":{value_json}}}"#)
}

fn line_err(id: &Value, error: &Value) -> String {
    format!(r#"{{"type":"response","id":{id},"ok":false,"error":{error}}}"#)
}

fn line_event(name: &str, payload_json: &str) -> String {
    let name = Value::from(name);
    let payload = if serde_json::from_str::<serde::de::IgnoredAny>(payload_json).is_ok() {
        payload_json
    } else {
        "null"
    };
    format!(r#"{{"type":"event","event":{name},"payload":{payload}}}"#)
}

/// Garante uma única resposta por pedido: se o comando morrer (pânico), manda erro no lugar.
struct Reply {
    id: Value,
    tx: Sender<String>,
    sent: bool,
}

impl Reply {
    fn finish(mut self, line: String) {
        self.sent = true;
        let _ = self.tx.send(line);
    }
}

impl Drop for Reply {
    fn drop(&mut self) {
        if !self.sent {
            let error = json!("O comando terminou sem resposta.");
            let _ = self.tx.send(line_err(&self.id, &error));
        }
    }
}

fn dispatch(window: &WebviewWindow, invoke_key: &str, request: Request, tx: Sender<String>) {
    let reply = Reply { id: request.id.clone(), tx, sent: false };
    let args = if request.args.is_null() { json!({}) } else { request.args };
    let invoke = InvokeRequest {
        cmd: request.cmd,
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: Url::parse("tauri://localhost").expect("url fixa"),
        body: InvokeBody::Json(args),
        headers: tauri::http::HeaderMap::new(),
        invoke_key: invoke_key.to_string(),
    };
    let responder = Box::new(
        move |_: tauri::Webview<Wry>, _: String, response: InvokeResponse, _: CallbackFn, _: CallbackFn| {
            let line = match response {
                InvokeResponse::Ok(body) => line_ok(&reply.id, &body_text(body)),
                InvokeResponse::Err(InvokeError(error)) => line_err(&reply.id, &error),
            };
            reply.finish(line);
        },
    );
    window.as_ref().clone().on_message(invoke, responder);
}

/// Uma única thread escreve no stdout, uma linha por vez, com flush.
fn spawn_writer() -> Sender<String> {
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        let mut out = io::stdout().lock();
        for line in rx {
            let frame = format!("{PREFIX}{line}\n");
            if out.write_all(frame.as_bytes()).and_then(|()| out.flush()).is_err() {
                break;
            }
        }
    });
    tx
}

/// Comandos entram em ordem na thread principal, como na janela do Tauri: os síncronos não trocam
/// de ordem entre si e os `async` seguem em paralelo no runtime.
fn spawn_reader(app: AppHandle, window: WebviewWindow, invoke_key: String, tx: Sender<String>) {
    std::thread::spawn(move || {
        let stdin = io::stdin();
        let mut input = stdin.lock();
        loop {
            match read_line_bounded(&mut input, MAX_LINE_BYTES) {
                Ok(Line::Text(bytes)) if bytes.iter().all(u8::is_ascii_whitespace) => {}
                Ok(Line::Text(bytes)) => match parse_request(&bytes) {
                    Some(request) => {
                        let (window, key, tx) = (window.clone(), invoke_key.clone(), tx.clone());
                        let run = move || dispatch(&window, &key, request, tx);
                        let _ = app.run_on_main_thread(move || {
                            let _ = catch_unwind(AssertUnwindSafe(run));
                        });
                    }
                    None => eprintln!("[electron-bridge] linha inválida ignorada"),
                },
                Ok(Line::Oversized) => eprintln!("[electron-bridge] linha acima de 64 MiB descartada"),
                // stdin fechado (ou erro de leitura): encerra pelo caminho normal (RunEvent::Exit).
                Ok(Line::Eof) | Err(_) => {
                    app.exit(0);
                    return;
                }
            }
        }
    });
}

/// Cria a janela "main" escondida (sem web/dist), liga eventos, stdin e avisa `ready`.
pub fn setup(app: &tauri::App) -> tauri::Result<()> {
    let handle = app.handle().clone();
    let window = WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::External("about:blank".parse::<Url>().expect("url fixa")),
    )
    .visible(false)
    .build()?;
    // Fechar a janela escondida não encerra o processo: só o stdin fechado encerra.
    window.on_window_event(|event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
        }
    });
    let tx = spawn_writer();
    for name in EVENTS {
        let tx = tx.clone();
        handle.listen_any(name, move |event| {
            let _ = tx.send(line_event(name, event.payload()));
        });
    }
    let invoke_key = handle.invoke_key().to_string();
    spawn_reader(handle, window, invoke_key, tx.clone());
    let _ = tx.send(r#"{"type":"ready"}"#.to_string());
    Ok(())
}

#[cfg(test)]
mod tests;
