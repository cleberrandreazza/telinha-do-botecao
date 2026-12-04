//! Política de saída do gateway da watch party.
//!
//! O player pede um arquivo em 127.0.0.1; este módulo decide se a URL de
//! origem pode ser buscada. Endereço de metadata, link-local e mistura de
//! IP público com privado são sempre recusados. Loopback e rede privada só
//! passam quando quem abriu a fonte pediu isso de propósito (`allow_local`).

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};

use reqwest::Url;

pub const MAX_REDIRECTS: u8 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostClass {
    Public,
    /// Loopback, RFC1918 ou ULA. Só com `allow_local`.
    Local,
    /// Metadata, link-local, multicast, não especificado, CGNAT.
    Forbidden,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PinnedUrl {
    pub url: String,
    pub host: String,
    pub addr: SocketAddr,
}

pub fn classify_ip(ip: IpAddr) -> HostClass {
    match ip {
        IpAddr::V4(v4) => classify_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = ipv4_mapped(v6) {
                return classify_v4(v4);
            }
            classify_v6(v6)
        }
    }
}

fn classify_v4(ip: Ipv4Addr) -> HostClass {
    let [a, b, _, _] = ip.octets();
    if ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() || ip.is_broadcast() {
        return if ip.is_loopback() { HostClass::Local } else { HostClass::Forbidden };
    }
    if a == 0 || a == 169 && b == 254 || is_cgnat(ip) || is_metadata_v4(ip) {
        return HostClass::Forbidden;
    }
    if is_private_v4(ip) {
        return HostClass::Local;
    }
    HostClass::Public
}

fn classify_v6(ip: Ipv6Addr) -> HostClass {
    if ip.is_unspecified() || ip.is_multicast() {
        return HostClass::Forbidden;
    }
    if ip.is_loopback() {
        return HostClass::Local;
    }
    let head = ip.segments()[0];
    if head & 0xffc0 == 0xfe80 {
        return HostClass::Forbidden;
    }
    if is_metadata_v6(ip) {
        return HostClass::Forbidden;
    }
    if head & 0xfe00 == 0xfc00 {
        return HostClass::Local;
    }
    HostClass::Public
}

fn is_private_v4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168)
}

fn is_cgnat(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 100 && (64..=127).contains(&b)
}

fn is_metadata_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, d] = ip.octets();
    (a == 169 && b == 254 && c == 169 && d == 254)
        || (a == 169 && b == 254 && c == 170 && d == 2)
        || (a == 100 && b == 100 && c == 100 && d == 200)
}

fn is_metadata_v6(ip: Ipv6Addr) -> bool {
    ip == Ipv6Addr::new(0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254)
}

fn ipv4_mapped(ip: Ipv6Addr) -> Option<Ipv4Addr> {
    let seg = ip.segments();
    if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && seg[5] == 0xffff {
        Some(Ipv4Addr::new((seg[6] >> 8) as u8, seg[6] as u8, (seg[7] >> 8) as u8, seg[7] as u8))
    } else {
        None
    }
}

fn is_metadata_name(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    matches!(
        host.as_str(),
        "metadata.google.internal"
            | "metadata.google.com"
            | "metadata"
            | "instance-data"
            | "instance-data.ec2.internal"
    ) || host.ends_with(".metadata.google.internal")
}

pub fn is_hls_playlist(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .map(|parsed| parsed.path().to_ascii_lowercase().ends_with(".m3u8"))
        .unwrap_or(false)
}

/// Junta um `Location` à URL atual. Recusa esquema que não seja http(s) e credencial.
pub fn next_url(current: &str, location: &str) -> Result<String, String> {
    let base = Url::parse(current).map_err(|_| "redirecionamento inválido".to_string())?;
    let next = base.join(location.trim()).map_err(|_| "redirecionamento inválido".to_string())?;
    if next.scheme() != "http" && next.scheme() != "https" {
        return Err("redirecionamento para um esquema inseguro".into());
    }
    if !next.username().is_empty() || next.password().is_some() {
        return Err("A URL não pode trazer usuário ou senha.".into());
    }
    Ok(next.to_string())
}

/// Escolhe um IP para fixar a conexão. Qualquer IP proibido, ou mistura de
/// público com privado, recusa o nome inteiro.
pub fn decide_addresses(addrs: &[IpAddr], allow_local: bool) -> Result<IpAddr, String> {
    if addrs.is_empty() {
        return Err("não resolvi o endereço da fonte".into());
    }
    let classes: Vec<HostClass> = addrs.iter().copied().map(classify_ip).collect();
    if classes.iter().any(|class| *class == HostClass::Forbidden) {
        return Err("Esse endereço não pode ser buscado.".into());
    }
    let has_local = classes.iter().any(|class| *class == HostClass::Local);
    let has_public = classes.iter().any(|class| *class == HostClass::Public);
    if has_local && has_public {
        return Err("Esse endereço não pode ser buscado.".into());
    }
    if has_local && !allow_local {
        return Err("Essa fonte aponta para a rede local. O app não busca esse endereço.".into());
    }
    let wanted = if has_local { HostClass::Local } else { HostClass::Public };
    addrs
        .iter()
        .copied()
        .find(|ip| classify_ip(*ip) == wanted)
        .ok_or_else(|| "Esse endereço não pode ser buscado.".into())
}

/// Confere a URL e devolve o endereço que a conexão deve usar, sem seguir DNS de novo.
pub fn pin_upstream(raw: &str, allow_local: bool) -> Result<PinnedUrl, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "A URL da fonte não é http(s).".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("A URL da fonte não é http(s).".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("A URL não pode trazer usuário ou senha.".into());
    }
    let host = parsed.host_str().ok_or_else(|| "A URL da fonte não é http(s).".to_string())?;
    if host.is_empty() || is_metadata_name(host) {
        return Err("Esse endereço não pode ser buscado.".into());
    }
    let port = parsed.port_or_known_default().unwrap_or(80);
    let ip = if let Ok(literal) = host.parse::<IpAddr>() {
        decide_addresses(&[literal], allow_local)?
    } else {
        let mut seen = Vec::new();
        let socket_host = (host, port);
        for socket in socket_host.to_socket_addrs().map_err(|_| "não resolvi o endereço da fonte".to_string())? {
            let ip = socket.ip();
            if !seen.contains(&ip) {
                seen.push(ip);
            }
        }
        decide_addresses(&seen, allow_local)?
    };
    Ok(PinnedUrl {
        url: parsed.to_string(),
        host: host.trim_end_matches('.').to_string(),
        addr: SocketAddr::new(ip, port),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_link_local_e_cgnat_nunca_passam() {
        for raw in ["169.254.169.254", "169.254.170.2", "169.254.1.1", "100.100.100.200", "100.64.0.1", "0.0.0.0", "255.255.255.255", "224.0.0.1"] {
            let ip: IpAddr = raw.parse().unwrap();
            assert_eq!(classify_ip(ip), HostClass::Forbidden, "{raw}");
            assert!(decide_addresses(&[ip], true).is_err(), "{raw}");
        }
        let fe80: IpAddr = "fe80::1".parse().unwrap();
        assert_eq!(classify_ip(fe80), HostClass::Forbidden);
        assert!(pin_upstream("http://metadata.google.internal/computeMetadata/v1/", true).is_err());
    }

    #[test]
    fn loopback_e_rede_privada_so_com_pedido_explicito() {
        let local = ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.16.0.4", "::1"];
        for raw in local {
            let ip: IpAddr = raw.parse().unwrap();
            assert_eq!(classify_ip(ip), HostClass::Local, "{raw}");
            assert!(decide_addresses(&[ip], false).is_err(), "{raw}");
            assert!(decide_addresses(&[ip], true).is_ok(), "{raw}");
        }
        assert!(pin_upstream("http://192.168.0.5/filme.mp4", false).is_err());
        let pinned = pin_upstream("http://192.168.0.5/filme.mp4", true).unwrap();
        assert_eq!(pinned.addr.ip(), "192.168.0.5".parse::<IpAddr>().unwrap());
    }

    #[test]
    fn ip_publico_passa_e_credencial_nao() {
        let ip: IpAddr = "8.8.8.8".parse().unwrap();
        assert_eq!(classify_ip(ip), HostClass::Public);
        assert!(pin_upstream("https://8.8.8.8/a.mp4", false).is_ok());
        assert!(pin_upstream("https://user:secret@cdn.example/a.mp4", false).is_err());
        assert!(pin_upstream("file:///C:/video.mp4", false).is_err());
    }

    #[test]
    fn mistura_de_publico_e_privado_recusa_o_nome() {
        let addrs = ["8.8.8.8".parse().unwrap(), "127.0.0.1".parse().unwrap()];
        assert!(decide_addresses(&addrs, true).is_err());
    }

    #[test]
    fn redirecionamento_relativo_nao_troca_de_esquema_nem_ganha_senha() {
        assert_eq!(
            next_url("https://cdn.example/a/filme.mp4", "../b.mp4").unwrap(),
            "https://cdn.example/b.mp4"
        );
        assert!(next_url("https://cdn.example/a.mp4", "file:///etc/passwd").is_err());
        assert!(next_url("https://cdn.example/a.mp4", "https://user:pw@cdn.example/b.mp4").is_err());
        assert!(next_url("https://cdn.example/a.mp4", "http://127.0.0.1/admin").is_ok());
        assert!(pin_upstream(&next_url("https://cdn.example/a.mp4", "http://127.0.0.1/admin").unwrap(), false).is_err());
    }

    #[test]
    fn playlist_hls_e_reconhecida_sem_virar_arquivo() {
        assert!(is_hls_playlist("https://cdn.example/live/master.m3u8?token=1"));
        assert!(!is_hls_playlist("https://cdn.example/filme.mp4"));
        assert!(!is_hls_playlist("https://cdn.example/filme.webm"));
    }
}
