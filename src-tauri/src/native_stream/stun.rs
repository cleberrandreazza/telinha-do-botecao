//! Binding STUN (RFC 8489) no mesmo socket UDP da mídia.
//!
//! O `connect` de UDP não é usado: ele prenderia o socket no servidor STUN e o
//! espectador não conseguiria mais enviar para cá.

use std::io::ErrorKind;
use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAGIC: u32 = 0x2112_A442;
const BINDING_REQUEST: u16 = 0x0001;
const BINDING_SUCCESS: u16 = 0x0101;
const XOR_MAPPED: u16 = 0x0020;
const MAPPED: u16 = 0x0001;
const STUN_HOST: &str = "stun.l.google.com:19302";
const WAIT: Duration = Duration::from_secs(2);
const ROBUST_WAIT: Duration = Duration::from_millis(350);
const ROBUST_ATTEMPTS: usize = 2;

/// Servidores STUN públicos consultados em ordem (relay atrás de NAT).
pub const PUBLIC_STUN_SERVERS: &[&str] = &[
    "stun.l.google.com:19302",
    "stun1.l.google.com:19302",
    "stun.cloudflare.com:3478",
];

pub fn binding_request(transaction: &[u8; 12]) -> [u8; 20] {
    let mut packet = [0u8; 20];
    packet[0..2].copy_from_slice(&BINDING_REQUEST.to_be_bytes());
    packet[4..8].copy_from_slice(&MAGIC.to_be_bytes());
    packet[8..20].copy_from_slice(transaction);
    packet
}

/// Endereço público de uma resposta Binding Success. `None` se não for a nossa.
pub fn mapped_address(packet: &[u8], transaction: &[u8; 12]) -> Option<SocketAddr> {
    if packet.len() < 20 {
        return None;
    }
    let kind = u16::from_be_bytes([packet[0], packet[1]]);
    if kind != BINDING_SUCCESS {
        return None;
    }
    let magic = u32::from_be_bytes([packet[4], packet[5], packet[6], packet[7]]);
    if magic != MAGIC || packet[8..20] != *transaction {
        return None;
    }
    let mut offset = 20;
    while offset + 4 <= packet.len() {
        let attr = u16::from_be_bytes([packet[offset], packet[offset + 1]]);
        let len = u16::from_be_bytes([packet[offset + 2], packet[offset + 3]]) as usize;
        let value = offset + 4;
        let next = value + len;
        if next > packet.len() {
            return None;
        }
        if attr == XOR_MAPPED || attr == MAPPED {
            if let Some(addr) = decode_address(&packet[value..next], attr == XOR_MAPPED, transaction)
            {
                return Some(addr);
            }
        }
        offset = next + (4 - len % 4) % 4;
    }
    None
}

fn decode_address(value: &[u8], xor: bool, transaction: &[u8; 12]) -> Option<SocketAddr> {
    if value.len() < 4 {
        return None;
    }
    let family = value[1];
    let mut port = u16::from_be_bytes([value[2], value[3]]);
    if xor {
        port ^= (MAGIC >> 16) as u16;
    }
    match family {
        0x01 if value.len() >= 8 => {
            let mut addr = [0u8; 4];
            addr.copy_from_slice(&value[4..8]);
            if xor {
                for (byte, mask) in addr.iter_mut().zip(MAGIC.to_be_bytes()) {
                    *byte ^= mask;
                }
            }
            Some(SocketAddr::from((addr, port)))
        }
        0x02 if value.len() >= 20 => {
            let mut addr = [0u8; 16];
            addr.copy_from_slice(&value[4..20]);
            if xor {
                let mut mask = [0u8; 16];
                mask[..4].copy_from_slice(&MAGIC.to_be_bytes());
                mask[4..].copy_from_slice(transaction);
                for (byte, mask) in addr.iter_mut().zip(mask) {
                    *byte ^= mask;
                }
            }
            Some(SocketAddr::from((addr, port)))
        }
        _ => None,
    }
}

/// Pergunta o endereço público pelo socket que vai carregar a mídia.
pub fn discover(socket: &UdpSocket) -> Result<SocketAddr, String> {
    discover_on_host(socket, STUN_HOST, WAIT)
}

/// Várias STUNs curtas no mesmo socket (relay_node antes do modo não bloqueante).
pub fn discover_robust(socket: &UdpSocket) -> Result<SocketAddr, String> {
    let previous = socket
        .read_timeout()
        .map_err(|err| format!("timeout do UDP: {err}"))?;
    socket
        .set_nonblocking(false)
        .map_err(|err| format!("modo do UDP: {err}"))?;
    let mut last_err = String::from("STUN: nenhum servidor respondeu");
    let result = (|| {
        for host in PUBLIC_STUN_SERVERS {
            for _ in 0..ROBUST_ATTEMPTS {
                match discover_on_host(socket, host, ROBUST_WAIT) {
                    Ok(addr) => return Ok(addr),
                    Err(err) => last_err = err,
                }
            }
        }
        Err(last_err)
    })();
    let _ = socket.set_nonblocking(true);
    let _ = socket.set_read_timeout(previous);
    result
}

fn discover_on_host(socket: &UdpSocket, host: &str, wait: Duration) -> Result<SocketAddr, String> {
    let server = host
        .to_socket_addrs()
        .map_err(|err| format!("STUN {host}: {err}"))?
        .find(|addr| addr.is_ipv4())
        .ok_or_else(|| format!("STUN {host} sem endereço IPv4"))?;
    let transaction = transaction_id();
    let request = binding_request(&transaction);
    let previous = socket
        .read_timeout()
        .map_err(|err| format!("timeout do UDP: {err}"))?;
    socket
        .set_read_timeout(Some(wait))
        .map_err(|err| format!("timeout do UDP: {err}"))?;
    let found = read_mapped(socket, server, &request, &transaction, host, wait);
    let _ = socket.set_read_timeout(previous);
    found
}

fn read_mapped(
    socket: &UdpSocket,
    server: SocketAddr,
    request: &[u8],
    transaction: &[u8; 12],
    host: &str,
    wait: Duration,
) -> Result<SocketAddr, String> {
    socket
        .send_to(request, server)
        .map_err(|err| format!("STUN send: {err}"))?;
    let started = Instant::now();
    let mut buf = [0u8; 512];
    loop {
        if started.elapsed() > wait {
            return Err(format!("STUN {host} não respondeu"));
        }
        match socket.recv_from(&mut buf) {
            Ok((size, _)) => {
                if let Some(addr) = mapped_address(&buf[..size], transaction) {
                    return Ok(addr);
                }
            }
            Err(err) if timed_out(&err) => return Err(format!("STUN {host} não respondeu")),
            Err(err) => return Err(format!("STUN recv: {err}")),
        }
    }
}

fn timed_out(err: &std::io::Error) -> bool {
    matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)
}

fn transaction_id() -> [u8; 12] {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let bytes = nanos.to_le_bytes();
    let mut id = [0u8; 12];
    id.copy_from_slice(&bytes[..12]);
    id
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_binding_success_returns_the_xor_mapped_address() {
        let transaction = [9u8; 12];
        let request = binding_request(&transaction);
        assert_eq!(&request[0..2], &BINDING_REQUEST.to_be_bytes());
        assert_eq!(&request[4..8], &MAGIC.to_be_bytes());
        assert_eq!(&request[8..20], &transaction);

        let ip = [203, 0, 113, 5];
        let port = 32853u16;
        let xored_port = port ^ ((MAGIC >> 16) as u16);
        let xored_ip = [
            ip[0] ^ 0x21,
            ip[1] ^ 0x12,
            ip[2] ^ 0xa4,
            ip[3] ^ 0x42,
        ];
        let mut response = vec![0u8; 32];
        response[0..2].copy_from_slice(&BINDING_SUCCESS.to_be_bytes());
        response[2..4].copy_from_slice(&8u16.to_be_bytes());
        response[4..8].copy_from_slice(&MAGIC.to_be_bytes());
        response[8..20].copy_from_slice(&transaction);
        response[20..22].copy_from_slice(&XOR_MAPPED.to_be_bytes());
        response[22..24].copy_from_slice(&8u16.to_be_bytes());
        response[25] = 0x01;
        response[26..28].copy_from_slice(&xored_port.to_be_bytes());
        response[28..32].copy_from_slice(&xored_ip);

        let mapped = mapped_address(&response, &transaction).expect("endereço");
        assert_eq!(mapped, SocketAddr::from((ip, port)));
        assert!(mapped_address(&response, &[0u8; 12]).is_none());
        assert!(mapped_address(&request, &transaction).is_none());
    }
}
