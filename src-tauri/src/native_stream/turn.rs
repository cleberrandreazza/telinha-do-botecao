//! Cliente TURN (RFC 5766) no mesmo socket UDP da mídia.
//!
//! O espectador que bloqueia UDP (Brave, rede corporativa) não alcança o
//! candidato host nem o srflx. Esta alocação vira o candidato relay. O str0m
//! continua mandando o datagrama; quando a origem é o endereço alocado, o
//! pacote sai como Send indication para o servidor.
//!
//! `openrelay.metered.ca` responde 192.0.2.1 e não fala STUN. O UDP que ainda
//! responde é `a.relay.metered.ca`, com a mesma credencial pública do site.
//! Em dezembro de 2026 esse usuário recebe erro 400: a alocação não sai, e a
//! transmissão segue com host e srflx. Sem canal e sem TCP.

use std::io::ErrorKind;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use md5::{Digest, Md5};
use sha1::Sha1;

const MAGIC: u32 = 0x2112_A442;
const ALLOCATE_REQUEST: u16 = 0x0003;
const ALLOCATE_SUCCESS: u16 = 0x0103;
const ALLOCATE_ERROR: u16 = 0x0113;
const REFRESH_REQUEST: u16 = 0x0004;
const REFRESH_SUCCESS: u16 = 0x0104;
const REFRESH_ERROR: u16 = 0x0114;
const PERMISSION_REQUEST: u16 = 0x0008;
const PERMISSION_SUCCESS: u16 = 0x0108;
const PERMISSION_ERROR: u16 = 0x0118;
const SEND_INDICATION: u16 = 0x0016;
const DATA_INDICATION: u16 = 0x0017;
const USERNAME: u16 = 0x0006;
const MESSAGE_INTEGRITY: u16 = 0x0008;
const ERROR_CODE: u16 = 0x0009;
const LIFETIME: u16 = 0x000D;
const XOR_PEER: u16 = 0x0012;
const DATA: u16 = 0x0013;
const REALM: u16 = 0x0014;
const NONCE: u16 = 0x0015;
const XOR_RELAYED: u16 = 0x0016;
const REQUESTED_TRANSPORT: u16 = 0x0019;
const FINGERPRINT: u16 = 0x8028;
const FINGERPRINT_XOR: u32 = 0x5354_554E;
const UNAUTHORIZED: u16 = 401;
const STALE_NONCE: u16 = 438;
const PERMISSION_SECS: u64 = 240;
const RETRY: Duration = Duration::from_secs(30);
const TURN_HOST: &str = "a.relay.metered.ca";
const TURN_PORT: u16 = 80;
const TURN_USER: &str = "openrelayproject";
const TURN_PASSWORD: &str = "openrelayproject";
const WAIT: Duration = Duration::from_secs(1);

type HmacSha1 = Hmac<Sha1>;

struct Auth {
    username: String,
    password: String,
    realm: String,
    nonce: String,
    key: [u8; 16],
}

struct Permission {
    ip: IpAddr,
    retry_at: Instant,
    good_until: Instant,
}

struct Inflight {
    id: [u8; 12],
    kind: InflightKind,
}

enum InflightKind {
    Refresh,
    Permission(IpAddr),
}

/// Alocação pronta para virar candidato relay e para encapsular o que o str0m manda.
pub struct Allocation {
    server: SocketAddr,
    relayed: SocketAddr,
    auth: Auth,
    lifetime_secs: u32,
    refresh_at: Instant,
    permissions: Vec<Permission>,
    inflight: Vec<Inflight>,
}

pub enum Ingest {
    /// Mídia ou STUN que o servidor encaminhou de um par.
    Data { peer: SocketAddr, payload: Vec<u8> },
    /// Resposta que precisa de outro pedido (nonce vencido).
    Reply(Vec<u8>),
    Ignore,
}

impl Allocation {
    pub fn server(&self) -> SocketAddr {
        self.server
    }

    pub fn relayed(&self) -> SocketAddr {
        self.relayed
    }

    /// Refresh da alocação e das permissões que estão para vencer.
    pub fn maintenance(&mut self, now: Instant) -> Vec<Vec<u8>> {
        let mut packets = Vec::new();
        if now >= self.refresh_at {
            let id = transaction_id();
            packets.push(refresh_request(&id, self.lifetime_secs, &self.auth));
            self.inflight.push(Inflight {
                id,
                kind: InflightKind::Refresh,
            });
            self.refresh_at = now + RETRY;
        }
        let due: Vec<IpAddr> = self
            .permissions
            .iter()
            .filter(|permission| now >= permission.retry_at)
            .map(|permission| permission.ip)
            .collect();
        for ip in due {
            if let Some(packet) = self.permission_packet(SocketAddr::new(ip, 9), now) {
                packets.push(packet);
            }
        }
        packets
    }

    /// Pacotes para o servidor TURN: permissão, se ainda não vale, e o Send indication.
    pub fn forward(&mut self, peer: SocketAddr, payload: &[u8], now: Instant) -> Vec<Vec<u8>> {
        let mut packets = Vec::new();
        if let Some(packet) = self.permission_packet(peer, now) {
            packets.push(packet);
        }
        let id = transaction_id();
        packets.push(send_indication(&id, peer, payload));
        packets
    }

    pub fn ingest(&mut self, packet: &[u8], now: Instant) -> Ingest {
        if let Some((peer, payload)) = data_indication(packet) {
            return Ingest::Data { peer, payload };
        }
        let Some(parsed) = classify_response(packet) else {
            return Ingest::Ignore;
        };
        let Some(index) = self.inflight.iter().position(|item| item.id == parsed.id) else {
            return Ingest::Ignore;
        };
        let inflight = self.inflight.remove(index);
        if parsed.code == Some(STALE_NONCE) {
            if let Some(nonce) = parsed.nonce {
                self.auth.nonce = nonce;
                self.auth.key = long_term_key(&self.auth.username, &self.auth.realm, &self.auth.password);
                return match inflight.kind {
                    InflightKind::Refresh => {
                        let id = transaction_id();
                        let packet = refresh_request(&id, self.lifetime_secs, &self.auth);
                        self.inflight.push(Inflight {
                            id,
                            kind: InflightKind::Refresh,
                        });
                        self.refresh_at = now + RETRY;
                        Ingest::Reply(packet)
                    }
                    InflightKind::Permission(ip) => {
                        self.clear_permission(ip);
                        let id = transaction_id();
                        let packet = permission_request(&id, SocketAddr::new(ip, 9), &self.auth);
                        self.remember_permission(ip, now);
                        self.inflight.push(Inflight {
                            id,
                            kind: InflightKind::Permission(ip),
                        });
                        Ingest::Reply(packet)
                    }
                };
            }
        }
        match inflight.kind {
            InflightKind::Refresh => {
                if parsed.ok {
                    let lifetime = parsed.lifetime_secs.unwrap_or(self.lifetime_secs).max(60);
                    self.lifetime_secs = lifetime;
                    self.refresh_at = now + Duration::from_secs(u64::from(lifetime) / 2);
                }
            }
            InflightKind::Permission(ip) => {
                if parsed.ok {
                    if let Some(permission) = self.permissions.iter_mut().find(|item| item.ip == ip) {
                        permission.good_until = now + Duration::from_secs(PERMISSION_SECS);
                        permission.retry_at = permission.good_until - Duration::from_secs(60);
                    }
                } else {
                    self.clear_permission(ip);
                }
            }
        }
        Ingest::Ignore
    }

    fn permission_packet(&mut self, peer: SocketAddr, now: Instant) -> Option<Vec<u8>> {
        let ip = peer.ip();
        if let Some(permission) = self.permissions.iter().find(|item| item.ip == ip) {
            if now < permission.retry_at {
                return None;
            }
        }
        let id = transaction_id();
        let packet = permission_request(&id, peer, &self.auth);
        self.remember_permission(ip, now);
        self.inflight.push(Inflight {
            id,
            kind: InflightKind::Permission(ip),
        });
        Some(packet)
    }

    fn remember_permission(&mut self, ip: IpAddr, now: Instant) {
        if let Some(permission) = self.permissions.iter_mut().find(|item| item.ip == ip) {
            permission.retry_at = now + RETRY;
            return;
        }
        self.permissions.push(Permission {
            ip,
            retry_at: now + RETRY,
            good_until: now,
        });
    }

    fn clear_permission(&mut self, ip: IpAddr) {
        if let Some(permission) = self.permissions.iter_mut().find(|item| item.ip == ip) {
            permission.retry_at = Instant::now();
            permission.good_until = Instant::now();
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnEndpoint {
    /// `true` quando as três variáveis de ambiente estão definidas.
    pub configured: bool,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    /// `udp`, `tcp` ou `tls`.
    pub transport: String,
}

/// `TURN_URL`, `TURN_USER`, `TURN_PASSWORD` e, se houver, `TURN_TRANSPORT`.
/// Sem as três primeiras, usa o relay público (que hoje recusa a credencial).
pub fn endpoint() -> TurnEndpoint {
    let url = std::env::var("TURN_URL").ok().filter(|value| !value.trim().is_empty());
    let username = std::env::var("TURN_USER").ok().filter(|value| !value.is_empty());
    let password = std::env::var("TURN_PASSWORD").ok().filter(|value| !value.is_empty());
    match (url, username, password) {
        (Some(url), Some(username), Some(password)) => {
            let parsed = parse_turn_url(&url);
            let transport = std::env::var("TURN_TRANSPORT")
                .ok()
                .filter(|value| !value.trim().is_empty())
                .map(|value| value.trim().to_ascii_lowercase())
                .unwrap_or_else(|| parsed.transport);
            TurnEndpoint {
                configured: true,
                host: parsed.host,
                port: parsed.port,
                username,
                password,
                transport,
            }
        }
        _ => TurnEndpoint {
            configured: false,
            host: TURN_HOST.to_string(),
            port: TURN_PORT,
            username: TURN_USER.to_string(),
            password: TURN_PASSWORD.to_string(),
            transport: "udp".to_string(),
        },
    }
}

pub struct ParsedTurnUrl {
    pub host: String,
    pub port: u16,
    pub transport: String,
}

pub fn parse_turn_url(url: &str) -> ParsedTurnUrl {
    let raw = url.trim();
    let (scheme, rest) = if let Some(rest) = raw.strip_prefix("turns:") {
        ("tls", rest)
    } else if let Some(rest) = raw.strip_prefix("turn:") {
        ("udp", rest)
    } else {
        ("udp", raw)
    };
    let (authority, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() && port.parse::<u16>().is_ok() => {
            (host.to_string(), port.parse().unwrap_or(80))
        }
        _ => (
            authority.to_string(),
            if scheme == "tls" { 443 } else { 80 },
        ),
    };
    let mut transport = scheme.to_string();
    for part in query.split('&') {
        if let Some(value) = part.strip_prefix("transport=") {
            transport = value.to_ascii_lowercase();
        }
    }
    if scheme == "tls" && transport == "udp" {
        transport = "tls".to_string();
    }
    ParsedTurnUrl { host, port, transport }
}

/// Aloca no TURN. Se o servidor recusar a credencial ou não responder, o chamador
/// segue sem o candidato relay.
pub fn allocate(socket: &UdpSocket) -> Result<Allocation, String> {
    let endpoint = endpoint();
    if endpoint.transport != "udp" {
        return Err(format!(
            "turn: unavailable (transporte {})",
            endpoint.transport
        ));
    }
    let server = format!("{}:{}", endpoint.host, endpoint.port);
    let address = server
        .to_socket_addrs()
        .map_err(|err| format!("TURN {server}: {err}"))?
        .find(|addr| addr.is_ipv4())
        .ok_or_else(|| format!("TURN {server} sem endereço IPv4"))?;
    allocate_at(socket, address, &endpoint.username, &endpoint.password)
        .map_err(|err| format!("TURN {server}: {err}"))
}

fn allocate_at(
    socket: &UdpSocket,
    server: SocketAddr,
    username: &str,
    password: &str,
) -> Result<Allocation, String> {
    let previous = socket
        .read_timeout()
        .map_err(|err| format!("timeout do UDP: {err}"))?;
    socket
        .set_read_timeout(Some(WAIT))
        .map_err(|err| format!("timeout do UDP: {err}"))?;
    let result = allocate_exchange(socket, server, username, password);
    let _ = socket.set_read_timeout(previous);
    result
}

fn allocate_exchange(
    socket: &UdpSocket,
    server: SocketAddr,
    username: &str,
    password: &str,
) -> Result<Allocation, String> {
    let id = transaction_id();
    let request = allocate_request(&id, None);
    let reply = roundtrip(socket, server, &request, &id)?;
    let AuthMaterial { realm, nonce } = match reply {
        Exchange::Challenge(material) => material,
        Exchange::Allocated { .. } => {
            return Err("o TURN alocou sem pedir credencial".into());
        }
        Exchange::Failed(err) => return Err(err),
    };
    let mut auth = Auth {
        username: username.to_string(),
        password: password.to_string(),
        realm,
        nonce,
        key: [0; 16],
    };
    auth.key = long_term_key(&auth.username, &auth.realm, &auth.password);
    for _ in 0..2 {
        let id = transaction_id();
        let request = allocate_request(&id, Some(&auth));
        match roundtrip(socket, server, &request, &id)? {
            Exchange::Allocated {
                relayed,
                lifetime_secs,
            } => {
                let lifetime_secs = lifetime_secs.max(60);
                return Ok(Allocation {
                    server,
                    relayed,
                    auth,
                    lifetime_secs,
                    refresh_at: Instant::now() + Duration::from_secs(u64::from(lifetime_secs) / 2),
                    permissions: Vec::new(),
                    inflight: Vec::new(),
                });
            }
            Exchange::Challenge(material) => {
                auth.realm = material.realm;
                auth.nonce = material.nonce;
                auth.key = long_term_key(&auth.username, &auth.realm, &auth.password);
            }
            Exchange::Failed(err) => return Err(err),
        }
    }
    Err("o TURN recusou a credencial".into())
}

struct AuthMaterial {
    realm: String,
    nonce: String,
}

enum Exchange {
    Challenge(AuthMaterial),
    Allocated { relayed: SocketAddr, lifetime_secs: u32 },
    Failed(String),
}

fn roundtrip(
    socket: &UdpSocket,
    server: SocketAddr,
    request: &[u8],
    id: &[u8; 12],
) -> Result<Exchange, String> {
    socket
        .send_to(request, server)
        .map_err(|err| format!("TURN send: {err}"))?;
    let started = Instant::now();
    let mut buf = [0u8; 1500];
    loop {
        if started.elapsed() > WAIT {
            return Err("não respondeu".into());
        }
        match socket.recv_from(&mut buf) {
            Ok((size, _)) => {
                if let Some(exchange) = interpret_allocate(&buf[..size], id) {
                    return Ok(exchange);
                }
            }
            Err(err) if timed_out(&err) => return Err("não respondeu".into()),
            Err(err) => return Err(format!("TURN recv: {err}")),
        }
    }
}

fn interpret_allocate(packet: &[u8], id: &[u8; 12]) -> Option<Exchange> {
    let parsed = classify_response(packet)?;
    if parsed.id != *id {
        return None;
    }
    if parsed.kind == ALLOCATE_ERROR {
        if parsed.code == Some(UNAUTHORIZED) || parsed.code == Some(STALE_NONCE) {
            if let (Some(realm), Some(nonce)) = (parsed.realm.clone(), parsed.nonce.clone()) {
                return Some(Exchange::Challenge(AuthMaterial { realm, nonce }));
            }
            if parsed.code == Some(STALE_NONCE) {
                if let Some(nonce) = parsed.nonce.clone() {
                    return Some(Exchange::Challenge(AuthMaterial {
                        realm: parsed.realm.unwrap_or_default(),
                        nonce,
                    }));
                }
            }
        }
        return Some(Exchange::Failed(format!(
            "erro {}",
            parsed.code.unwrap_or(0)
        )));
    }
    if parsed.kind == ALLOCATE_SUCCESS {
        let relayed = parsed.relayed?;
        return Some(Exchange::Allocated {
            relayed,
            lifetime_secs: parsed.lifetime_secs.unwrap_or(600),
        });
    }
    None
}

struct Parsed {
    kind: u16,
    id: [u8; 12],
    ok: bool,
    code: Option<u16>,
    realm: Option<String>,
    nonce: Option<String>,
    relayed: Option<SocketAddr>,
    lifetime_secs: Option<u32>,
}

fn classify_response(packet: &[u8]) -> Option<Parsed> {
    if packet.len() < 20 {
        return None;
    }
    let kind = u16::from_be_bytes([packet[0], packet[1]]);
    let magic = u32::from_be_bytes([packet[4], packet[5], packet[6], packet[7]]);
    if magic != MAGIC {
        return None;
    }
    let mut id = [0u8; 12];
    id.copy_from_slice(&packet[8..20]);
    let mut parsed = Parsed {
        kind,
        id,
        ok: matches!(kind, ALLOCATE_SUCCESS | REFRESH_SUCCESS | PERMISSION_SUCCESS),
        code: None,
        realm: None,
        nonce: None,
        relayed: None,
        lifetime_secs: None,
    };
    for attribute in attributes(packet) {
        match attribute.kind {
            ERROR_CODE => parsed.code = error_code(attribute.value),
            REALM => parsed.realm = Some(text(attribute.value)),
            NONCE => parsed.nonce = Some(text(attribute.value)),
            XOR_RELAYED => parsed.relayed = xor_address(attribute.value, &id),
            LIFETIME if attribute.value.len() >= 4 => {
                parsed.lifetime_secs = Some(u32::from_be_bytes([
                    attribute.value[0],
                    attribute.value[1],
                    attribute.value[2],
                    attribute.value[3],
                ]));
            }
            _ => {}
        }
    }
    if !matches!(
        kind,
        ALLOCATE_SUCCESS
            | ALLOCATE_ERROR
            | REFRESH_SUCCESS
            | REFRESH_ERROR
            | PERMISSION_SUCCESS
            | PERMISSION_ERROR
            | DATA_INDICATION
    ) {
        return None;
    }
    Some(parsed)
}

fn data_indication(packet: &[u8]) -> Option<(SocketAddr, Vec<u8>)> {
    if packet.len() < 20 {
        return None;
    }
    let kind = u16::from_be_bytes([packet[0], packet[1]]);
    if kind != DATA_INDICATION {
        return None;
    }
    let mut id = [0u8; 12];
    id.copy_from_slice(&packet[8..20]);
    let mut peer = None;
    let mut payload = None;
    for attribute in attributes(packet) {
        if attribute.kind == XOR_PEER {
            peer = xor_address(attribute.value, &id);
        } else if attribute.kind == DATA {
            payload = Some(attribute.value.to_vec());
        }
    }
    Some((peer?, payload?))
}

struct Attribute<'a> {
    kind: u16,
    value: &'a [u8],
}

fn attributes(packet: &[u8]) -> impl Iterator<Item = Attribute<'_>> {
    let mut offset = 20;
    std::iter::from_fn(move || {
        if offset + 4 > packet.len() {
            return None;
        }
        let kind = u16::from_be_bytes([packet[offset], packet[offset + 1]]);
        let len = u16::from_be_bytes([packet[offset + 2], packet[offset + 3]]) as usize;
        let value = offset + 4;
        let next = value + len;
        if next > packet.len() {
            offset = packet.len();
            return None;
        }
        offset = next + (4 - len % 4) % 4;
        Some(Attribute {
            kind,
            value: &packet[value..next],
        })
    })
}

fn allocate_request(id: &[u8; 12], auth: Option<&Auth>) -> Vec<u8> {
    let mut body = Vec::new();
    attr(&mut body, REQUESTED_TRANSPORT, &[17, 0, 0, 0]);
    sign(ALLOCATE_REQUEST, id, body, auth)
}

fn refresh_request(id: &[u8; 12], lifetime: u32, auth: &Auth) -> Vec<u8> {
    let mut body = Vec::new();
    attr(&mut body, LIFETIME, &lifetime.to_be_bytes());
    sign(REFRESH_REQUEST, id, body, Some(auth))
}

fn permission_request(id: &[u8; 12], peer: SocketAddr, auth: &Auth) -> Vec<u8> {
    let mut body = Vec::new();
    attr(&mut body, XOR_PEER, &encode_xor(peer, id));
    sign(PERMISSION_REQUEST, id, body, Some(auth))
}

fn send_indication(id: &[u8; 12], peer: SocketAddr, payload: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    attr(&mut body, XOR_PEER, &encode_xor(peer, id));
    attr(&mut body, DATA, payload);
    sign(SEND_INDICATION, id, body, None)
}

fn sign(kind: u16, id: &[u8; 12], mut body: Vec<u8>, auth: Option<&Auth>) -> Vec<u8> {
    if let Some(auth) = auth {
        attr(&mut body, USERNAME, auth.username.as_bytes());
        attr(&mut body, REALM, auth.realm.as_bytes());
        attr(&mut body, NONCE, auth.nonce.as_bytes());
    }
    let mut msg = Vec::with_capacity(20 + body.len() + 36);
    msg.extend_from_slice(&kind.to_be_bytes());
    msg.extend_from_slice(&0u16.to_be_bytes());
    msg.extend_from_slice(&MAGIC.to_be_bytes());
    msg.extend_from_slice(id);
    msg.extend_from_slice(&body);
    if let Some(auth) = auth {
        let len = (msg.len() - 20 + 24) as u16;
        msg[2..4].copy_from_slice(&len.to_be_bytes());
        let mac = hmac_sha1(&auth.key, &msg);
        attr(&mut msg, MESSAGE_INTEGRITY, &mac);
    }
    let len = (msg.len() - 20 + 8) as u16;
    msg[2..4].copy_from_slice(&len.to_be_bytes());
    let crc = crc32(&msg) ^ FINGERPRINT_XOR;
    attr(&mut msg, FINGERPRINT, &crc.to_be_bytes());
    msg
}

fn attr(buf: &mut Vec<u8>, kind: u16, value: &[u8]) {
    buf.extend_from_slice(&kind.to_be_bytes());
    buf.extend_from_slice(&(value.len() as u16).to_be_bytes());
    buf.extend_from_slice(value);
    let pad = (4 - value.len() % 4) % 4;
    buf.extend(std::iter::repeat(0).take(pad));
}

fn encode_xor(addr: SocketAddr, transaction: &[u8; 12]) -> Vec<u8> {
    match addr {
        SocketAddr::V4(v4) => {
            let port = v4.port() ^ ((MAGIC >> 16) as u16);
            let ip = v4.ip().octets();
            let magic = MAGIC.to_be_bytes();
            vec![
                0,
                0x01,
                (port >> 8) as u8,
                port as u8,
                ip[0] ^ magic[0],
                ip[1] ^ magic[1],
                ip[2] ^ magic[2],
                ip[3] ^ magic[3],
            ]
        }
        SocketAddr::V6(v6) => {
            let port = v6.port() ^ ((MAGIC >> 16) as u16);
            let mut mask = [0u8; 16];
            mask[..4].copy_from_slice(&MAGIC.to_be_bytes());
            mask[4..].copy_from_slice(transaction);
            let ip = v6.ip().octets();
            let mut out = Vec::with_capacity(20);
            out.extend_from_slice(&[0, 0x02, (port >> 8) as u8, port as u8]);
            for (byte, mask) in ip.into_iter().zip(mask) {
                out.push(byte ^ mask);
            }
            out
        }
    }
}

fn xor_address(value: &[u8], transaction: &[u8; 12]) -> Option<SocketAddr> {
    if value.len() < 4 {
        return None;
    }
    let family = value[1];
    let mut port = u16::from_be_bytes([value[2], value[3]]);
    port ^= (MAGIC >> 16) as u16;
    match family {
        0x01 if value.len() >= 8 => {
            let magic = MAGIC.to_be_bytes();
            let ip = Ipv4Addr::new(
                value[4] ^ magic[0],
                value[5] ^ magic[1],
                value[6] ^ magic[2],
                value[7] ^ magic[3],
            );
            Some(SocketAddr::from((ip, port)))
        }
        0x02 if value.len() >= 20 => {
            let mut mask = [0u8; 16];
            mask[..4].copy_from_slice(&MAGIC.to_be_bytes());
            mask[4..].copy_from_slice(transaction);
            let mut ip = [0u8; 16];
            for (slot, (byte, mask)) in ip.iter_mut().zip(value[4..20].iter().zip(mask)) {
                *slot = byte ^ mask;
            }
            Some(SocketAddr::from((Ipv6Addr::from(ip), port)))
        }
        _ => None,
    }
}

fn error_code(value: &[u8]) -> Option<u16> {
    if value.len() < 4 {
        return None;
    }
    let class = u16::from(value[2] & 0x07);
    let number = u16::from(value[3]);
    Some(class * 100 + number)
}

fn text(value: &[u8]) -> String {
    String::from_utf8_lossy(value).into_owned()
}

fn long_term_key(username: &str, realm: &str, password: &str) -> [u8; 16] {
    let mut hasher = Md5::new();
    hasher.update(format!("{username}:{realm}:{password}").as_bytes());
    hasher.finalize().into()
}

fn hmac_sha1(key: &[u8], data: &[u8]) -> [u8; 20] {
    let mut mac = HmacSha1::new_from_slice(key).expect("chave HMAC");
    mac.update(data);
    let bytes = mac.finalize().into_bytes();
    let mut out = [0u8; 20];
    out.copy_from_slice(&bytes);
    out
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for byte in data {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn transaction_id() -> [u8; 12] {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut id = [0u8; 12];
    id[..8].copy_from_slice(&n.to_le_bytes());
    id[8..].copy_from_slice(&nanos.to_le_bytes()[..4]);
    id
}

fn timed_out(err: &std::io::Error) -> bool {
    matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auth() -> Auth {
        let realm = "example.org".to_string();
        let nonce = "nonce".to_string();
        Auth {
            username: "user".to_string(),
            password: "pass".to_string(),
            realm: realm.clone(),
            nonce,
            key: long_term_key("user", &realm, "pass"),
        }
    }

    #[test]
    fn long_term_key_matches_md5_of_user_realm_password() {
        let key = long_term_key("user", "example.org", "pass");
        assert_eq!(hex_of(&key), "abca35356f4b00fbc33e2d8c2c43b9d6");
    }

    fn hex_of(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn hmac_sha1_matches_the_known_vector() {
        let mac = hmac_sha1(b"key", b"The quick brown fox jumps over the lazy dog");
        assert_eq!(hex_of(&mac), "de7c9b85b8b78aa6bc8a7a36f70a90701c9db4d9");
    }

    #[test]
    fn crc32_of_the_standard_string() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn a_send_indication_carries_the_peer_and_the_payload() {
        let id = [7u8; 12];
        let peer: SocketAddr = "198.51.100.8:40000".parse().unwrap();
        let packet = send_indication(&id, peer, b"rtp-bytes");
        assert_eq!(u16::from_be_bytes([packet[0], packet[1]]), SEND_INDICATION);
        let (found, payload) = data_indication(&rewrite_as_data(&packet)).expect("data");
        assert_eq!(found, peer);
        assert_eq!(payload, b"rtp-bytes");
    }

    fn rewrite_as_data(packet: &[u8]) -> Vec<u8> {
        let mut owned = packet.to_vec();
        owned[0..2].copy_from_slice(&DATA_INDICATION.to_be_bytes());
        owned
    }

    #[test]
    fn an_unauthorized_allocate_asks_again_with_realm_and_nonce() {
        let id = [3u8; 12];
        let challenge = error_response(ALLOCATE_ERROR, &id, 4, 1, "example.org", "fresh-nonce");
        match interpret_allocate(&challenge, &id).expect("401") {
            Exchange::Challenge(material) => {
                assert_eq!(material.realm, "example.org");
                assert_eq!(material.nonce, "fresh-nonce");
            }
            other => panic!("esperava desafio, veio outra resposta: {other:?}"),
        }
        let auth = Auth {
            username: "user".to_string(),
            password: "pass".to_string(),
            realm: "example.org".into(),
            nonce: "fresh-nonce".into(),
            key: long_term_key("user", "example.org", "pass"),
        };
        let request = allocate_request(&id, Some(&auth));
        assert!(request.windows(11).any(|window| window == b"example.org"));
        assert!(request.windows(11).any(|window| window == b"fresh-nonce"));
        assert!(request.windows(4).any(|window| window == b"user"));
        assert!(attributes(&request).any(|attribute| attribute.kind == MESSAGE_INTEGRITY));
    }

    #[test]
    fn a_success_response_returns_the_relayed_address() {
        let id = [9u8; 12];
        let relayed: SocketAddr = "203.0.113.9:50000".parse().unwrap();
        let mut body = Vec::new();
        attr(&mut body, XOR_RELAYED, &encode_xor(relayed, &id));
        attr(&mut body, LIFETIME, &600u32.to_be_bytes());
        let packet = sign(ALLOCATE_SUCCESS, &id, body, None);
        match interpret_allocate(&packet, &id).expect("sucesso") {
            Exchange::Allocated {
                relayed: found,
                lifetime_secs,
            } => {
                assert_eq!(found, relayed);
                assert_eq!(lifetime_secs, 600);
            }
            other => panic!("esperava alocação: {other:?}"),
        }
    }

    #[test]
    fn the_same_peer_ip_asks_for_permission_once_until_the_retry() {
        let mut allocation = Allocation {
            server: "1.2.3.4:80".parse().unwrap(),
            relayed: "203.0.113.9:50000".parse().unwrap(),
            auth: auth(),
            lifetime_secs: 600,
            refresh_at: Instant::now() + Duration::from_secs(300),
            permissions: Vec::new(),
            inflight: Vec::new(),
        };
        let now = Instant::now();
        let first = allocation.forward("198.51.100.4:9".parse().unwrap(), b"a", now);
        assert_eq!(message_type(&first[0]), PERMISSION_REQUEST);
        assert_eq!(message_type(&first[1]), SEND_INDICATION);
        let second = allocation.forward("198.51.100.4:10".parse().unwrap(), b"b", now);
        assert_eq!(second.len(), 1);
        assert_eq!(message_type(&second[0]), SEND_INDICATION);
    }

    #[test]
    fn a_turn_url_keeps_scheme_port_and_transport() {
        let udp = parse_turn_url("turn:turn.example:3478");
        assert_eq!(udp.host, "turn.example");
        assert_eq!(udp.port, 3478);
        assert_eq!(udp.transport, "udp");
        let tls = parse_turn_url("turns:turn.example:443");
        assert_eq!(tls.transport, "tls");
        assert_eq!(tls.port, 443);
        let tcp = parse_turn_url("turn:turn.example:443?transport=tcp");
        assert_eq!(tcp.transport, "tcp");
        assert!(!endpoint().configured);
    }

    #[test]
    #[ignore]
    fn open_relay_answers_the_allocate() {
        let socket = UdpSocket::bind("0.0.0.0:0").unwrap();
        match allocate(&socket) {
            Ok(allocation) => assert_ne!(allocation.relayed().port(), 0),
            // A credencial pública recebe 400. O pedido em si chegou.
            Err(err) => assert!(err.contains("erro 400") || err.contains("recusou"), "{err}"),
        }
    }

    fn message_type(packet: &[u8]) -> u16 {
        u16::from_be_bytes([packet[0], packet[1]])
    }

    fn error_response(
        kind: u16,
        id: &[u8; 12],
        class: u8,
        number: u8,
        realm: &str,
        nonce: &str,
    ) -> Vec<u8> {
        let mut body = Vec::new();
        attr(&mut body, ERROR_CODE, &[0, 0, class, number]);
        attr(&mut body, REALM, realm.as_bytes());
        attr(&mut body, NONCE, nonce.as_bytes());
        sign(kind, id, body, None)
    }

    impl std::fmt::Debug for Exchange {
        fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            match self {
                Exchange::Challenge(material) => write!(
                    formatter,
                    "Challenge realm={} nonce={}",
                    material.realm, material.nonce
                ),
                Exchange::Allocated {
                    relayed,
                    lifetime_secs,
                } => write!(formatter, "Allocated {relayed} {lifetime_secs}s"),
                Exchange::Failed(err) => write!(formatter, "Failed {err}"),
            }
        }
    }
}
