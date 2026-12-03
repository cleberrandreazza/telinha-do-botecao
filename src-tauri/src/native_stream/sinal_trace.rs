//! Correlation id for native-relay signaling (`sinal#N` in logs).

use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};

static NEXT: AtomicU64 = AtomicU64::new(1);

pub fn next() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}

pub fn log(site: &str, sinal: u64, detail: &str) {
    if sinal > 0 {
        eprintln!("[sinal#{sinal}] {site}: {detail}");
    } else {
        eprintln!("[{site}] {detail}");
    }
}

pub fn peek(value: &Value) -> u64 {
    value.get("sinal").and_then(Value::as_u64).unwrap_or(0)
}

/// Assigns `sinal` when absent and returns the id used.
pub fn stamp(value: &mut Value) -> u64 {
    let existing = peek(value);
    if existing > 0 {
        return existing;
    }
    let sinal = next();
    if let Some(obj) = value.as_object_mut() {
        obj.insert("sinal".into(), json!(sinal));
    }
    sinal
}