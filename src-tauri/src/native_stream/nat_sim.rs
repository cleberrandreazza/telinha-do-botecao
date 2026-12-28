//! Roteador NAT simulado para testar o transmissor nativo de verdade (`RtcLoop`), sem
//! internet. Todos os sockets ficam no primeiro IPv4 de rede da máquina. Os candidatos
//! `typ host` são retirados de tudo que cruza entre os lados, então a conexão só pode
//! passar pelas portas públicas do roteador.
//!
//! Modelo: um lado manda pacote para um destino. Se o destino é um socket do simulador (o
//! STUN ou a porta pública de outro lado), o simulador faz a saída do remetente: cria ou
//! renova o mapeamento dele e, quando o destino é uma porta pública, entrega ali conforme o
//! filtro de quem a possui.

use std::collections::HashSet;
use std::io::ErrorKind;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use super::*;
use crate::native_stream::srflx_keeper::SrflxKeeper;
use crate::native_stream::stun::discover_on_host;

/// TTL do mapeamento do transmissor: a porta morre se ninguém sair por ela neste prazo.
const TTL_TRANSMISSOR: Duration = Duration::from_millis(700);
/// TTL do espectador: a porta fica viva durante todo o teste.
const TTL_ESPECTADOR: Duration = Duration::from_secs(60);
/// Teto de cada tentativa de conexão.
const LIMITE: Duration = Duration::from_secs(6);
const MAGIC: u32 = 0x2112_A442;

/// Como o roteador traduz o endereço interno de um lado.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mapping {
    /// Mesma porta pública para qualquer destino.
    Cone,
    /// Uma porta pública por destino.
    Symmetric,
}

/// Quem pode entrar pela porta pública de um lado.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Filter {
    /// Aceita pacote de qualquer origem.
    Open,
    /// Só aceita de endereços para onde o lado já mandou por esta porta.
    AddrPort,
}

struct Lado {
    interno: SocketAddr,
    mapping: Mapping,
    filter: Filter,
    ttl: Duration,
}

/// Uma porta pública do roteador: um socket UDP real do simulador.
struct Porta {
    sock: UdpSocket,
    publica: SocketAddr,
    lado: usize,
    /// Destino que a porta atende. `None` no Cone, que serve a qualquer destino.
    destino: Option<SocketAddr>,
    vence: Instant,
    /// Endereços para onde o lado já mandou por esta porta (base do filtro AddrPort).
    permitidos: HashSet<SocketAddr>,
}

struct Estado {
    stun: UdpSocket,
    stun_addr: SocketAddr,
    lados: Vec<Lado>,
    portas: Vec<Porta>,
    ip: Ipv4Addr,
}

/// Roteador simulado com thread própria. Para ao ser descartado.
pub(super) struct NatSim {
    estado: Arc<Mutex<Estado>>,
    parar: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl NatSim {
    fn iniciar(ip: Ipv4Addr) -> Self {
        let stun = UdpSocket::bind(SocketAddr::new(IpAddr::V4(ip), 0)).expect("socket do STUN");
        stun.set_nonblocking(true).expect("modo do socket do STUN");
        let stun_addr = stun.local_addr().expect("endereço do STUN");
        let estado = Arc::new(Mutex::new(Estado {
            stun,
            stun_addr,
            lados: Vec::new(),
            portas: Vec::new(),
            ip,
        }));
        let parar = Arc::new(AtomicBool::new(false));
        let (e, p) = (Arc::clone(&estado), Arc::clone(&parar));
        let thread = thread::spawn(move || laco(e, p));
        Self {
            estado,
            parar,
            thread: Some(thread),
        }
    }

    fn stun(&self) -> String {
        self.estado.lock().expect("estado do roteador").stun_addr.to_string()
    }

    fn registra(&self, interno: SocketAddr, mapping: Mapping, filter: Filter, ttl: Duration) {
        self.estado.lock().expect("estado do roteador").lados.push(Lado {
            interno,
            mapping,
            filter,
            ttl,
        });
    }
}

impl Drop for NatSim {
    fn drop(&mut self) {
        self.parar.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Socket `k` do roteador: 0 é o STUN; depois, uma entrada por porta pública.
fn sock_de(e: &Estado, k: usize) -> &UdpSocket {
    if k == 0 {
        &e.stun
    } else {
        &e.portas[k - 1].sock
    }
}

fn laco(estado: Arc<Mutex<Estado>>, parar: Arc<AtomicBool>) {
    let mut buf = vec![0u8; 2048];
    while !parar.load(Ordering::Relaxed) {
        {
            let mut e = estado.lock().expect("estado do roteador");
            let mut k = 0;
            while k <= e.portas.len() {
                while let Some((n, de)) = le(sock_de(&e, k), &mut buf) {
                    let destino = if k == 0 { e.stun_addr } else { e.portas[k - 1].publica };
                    e.recebe(destino, k == 0, de, &buf[..n], Instant::now());
                }
                k += 1;
            }
        }
        thread::sleep(Duration::from_millis(1));
    }
}

/// Próximo datagrama, ou `None` quando não há mais nada. O ConnectionReset do Windows
/// (ICMP de porta fechada) é ignorado e a leitura segue.
fn le(sock: &UdpSocket, buf: &mut [u8]) -> Option<(usize, SocketAddr)> {
    loop {
        match sock.recv_from(buf) {
            Ok(recebido) => return Some(recebido),
            Err(err) if err.kind() == ErrorKind::ConnectionReset => continue,
            Err(_) => return None,
        }
    }
}

impl Estado {
    /// Um pacote chegou ao socket de `destino` (STUN se `stun`, senão porta pública) vindo
    /// de `de`, que é o endereço interno de um lado.
    fn recebe(&mut self, destino: SocketAddr, stun: bool, de: SocketAddr, bytes: &[u8], agora: Instant) {
        let Some(s) = self.lados.iter().position(|lado| lado.interno == de) else {
            return;
        };
        // A saída do remetente acontece sempre, mesmo que o destino esteja morto.
        let Some(i) = self.saida(s, destino, agora) else {
            return;
        };
        if stun {
            if let Some(resposta) = resposta_binding(bytes, self.portas[i].publica) {
                let _ = self.stun.send_to(&resposta, de);
            }
            return;
        }
        let src = self.portas[i].publica;
        let Some(j) = self.portas.iter().position(|porta| porta.publica == destino) else {
            return;
        };
        let dono = self.portas[j].lado;
        let vivo = self.portas[j].vence > agora;
        let aceita = match self.lados[dono].filter {
            Filter::Open => true,
            Filter::AddrPort => self.portas[j].permitidos.contains(&src),
        };
        if vivo && aceita {
            let _ = self.portas[i].sock.send_to(bytes, self.lados[dono].interno);
        }
    }

    /// Saída do lado `s` para `destino`: usa o mapeamento vivo ou abre uma porta nova (com
    /// número novo) se o anterior venceu. Renova o prazo e anota o destino.
    fn saida(&mut self, s: usize, destino: SocketAddr, agora: Instant) -> Option<usize> {
        let (mapping, ttl) = (self.lados[s].mapping, self.lados[s].ttl);
        let chave = match mapping {
            Mapping::Cone => None,
            Mapping::Symmetric => Some(destino),
        };
        let existente = self
            .portas
            .iter()
            .rposition(|porta| porta.lado == s && porta.destino == chave && porta.vence > agora);
        let i = match existente {
            Some(i) => i,
            None => {
                let sock = UdpSocket::bind(SocketAddr::new(IpAddr::V4(self.ip), 0)).ok()?;
                sock.set_nonblocking(true).ok()?;
                let publica = sock.local_addr().ok()?;
                self.portas.push(Porta {
                    sock,
                    publica,
                    lado: s,
                    destino: chave,
                    vence: agora,
                    permitidos: HashSet::new(),
                });
                self.portas.len() - 1
            }
        };
        let porta = &mut self.portas[i];
        porta.vence = agora + ttl;
        porta.permitidos.insert(destino);
        Some(i)
    }
}

/// Binding Success com o endereço público de quem perguntou. `None` se não for Binding Request.
fn resposta_binding(pedido: &[u8], publico: SocketAddr) -> Option<[u8; 32]> {
    if pedido.len() < 20 || pedido[0] != 0 || pedido[1] != 1 {
        return None;
    }
    let IpAddr::V4(ip) = publico.ip() else {
        return None;
    };
    let mut r = [0u8; 32];
    r[0..2].copy_from_slice(&0x0101u16.to_be_bytes());
    r[2..4].copy_from_slice(&12u16.to_be_bytes());
    r[4..8].copy_from_slice(&MAGIC.to_be_bytes());
    r[8..20].copy_from_slice(&pedido[8..20]);
    r[20..22].copy_from_slice(&0x0020u16.to_be_bytes());
    r[22..24].copy_from_slice(&8u16.to_be_bytes());
    r[25] = 0x01;
    let porta = publico.port() ^ (MAGIC >> 16) as u16;
    r[26..28].copy_from_slice(&porta.to_be_bytes());
    let mascara = MAGIC.to_be_bytes();
    for (k, byte) in ip.octets().iter().enumerate() {
        r[28 + k] = byte ^ mascara[k];
    }
    Some(r)
}

/// Tira as linhas `typ host` do SDP ou da trickle: o host não pode atravessar o roteador.
fn sem_host(texto: &str) -> String {
    texto
        .split_inclusive('\n')
        .filter(|linha| !linha.contains("typ host"))
        .collect()
}

/// Sinais do transmissor já prontos: a offer e os candidatos que não são host.
fn drena(sinais: &Receiver<FromRtc>) -> (Option<String>, Vec<String>) {
    let mut oferta = None;
    let mut candidatos = Vec::new();
    while let Ok(sinal) = sinais.try_recv() {
        match sinal {
            FromRtc::Offer { sdp, .. } => oferta = Some(sem_host(&sdp)),
            FromRtc::Ice { candidate, .. } if !candidate.contains("typ host") => {
                candidatos.push(candidate)
            }
            _ => {}
        }
    }
    (oferta, candidatos)
}

fn ip_da_lan() -> Ipv4Addr {
    prefer_lan(interface_ipv4s())
        .into_iter()
        .next()
        .expect("um IPv4 de rede para os sockets do simulador")
}

/// Espectador de teste: um `Rtc` atrás do próprio NAT simulado.
struct Espectador {
    rtc: Rtc,
    sock: UdpSocket,
    local: SocketAddr,
    timeout: Instant,
    conectou: bool,
}

impl Espectador {
    fn ingere(&mut self, bytes: &[u8], origem: SocketAddr) {
        let Ok(contents) = bytes.try_into() else {
            return;
        };
        let input = Input::Receive(
            Instant::now(),
            Receive {
                proto: Protocol::Udp,
                source: origem,
                destination: self.local,
                contents,
            },
        );
        if let Err(err) = self.rtc.handle_input(input) {
            eprintln!("[nat-sim] espectador: {err}");
        }
    }

    fn remoto(&mut self, linha: &str) {
        match Candidate::from_sdp_string(linha) {
            Ok(candidato) => self.rtc.add_remote_candidate(candidato),
            Err(err) => eprintln!("[nat-sim] candidato do transmissor recusado: {err}"),
        }
    }

    fn pump(&mut self) {
        let mut buf = vec![0u8; 2000];
        loop {
            match self.sock.recv_from(&mut buf) {
                Ok((n, origem)) => self.ingere(&buf[..n], origem),
                Err(err) if err.kind() == ErrorKind::ConnectionReset => continue,
                Err(_) => break,
            }
        }
        let agora = Instant::now();
        if self.timeout <= agora {
            let _ = self.rtc.handle_input(Input::Timeout(agora));
        }
        self.poll();
    }

    fn poll(&mut self) {
        loop {
            match self.rtc.poll_output() {
                Ok(Output::Timeout(at)) => {
                    self.timeout = at;
                    return;
                }
                Ok(Output::Transmit(transmit)) => {
                    let _ = self.sock.send_to(&transmit.contents, transmit.destination);
                }
                Ok(Output::Event(Event::Connected)) => self.conectou = true,
                Ok(Output::Event(_)) => {}
                Err(err) => {
                    eprintln!("[nat-sim] espectador: {err}");
                    self.timeout = Instant::now() + Duration::from_secs(1);
                    return;
                }
            }
        }
    }
}

/// Entra na sala: socket atrás de um lado registrado, srflx pelo simulador e um `Rtc` com
/// host (não anunciado) e srflx (anunciado).
fn espectador_entra(ip: Ipv4Addr, sim: &NatSim, stun: &str, mapping: Mapping, filter: Filter) -> Espectador {
    let sock = UdpSocket::bind(SocketAddr::new(IpAddr::V4(ip), 0)).expect("UDP do espectador");
    let local = sock.local_addr().expect("endereço do espectador");
    sim.registra(local, mapping, filter, TTL_ESPECTADOR);
    let publico = discover_on_host(&sock, stun, Duration::from_secs(1)).expect("srflx do espectador");
    sock.set_nonblocking(true).expect("modo do UDP do espectador");
    let mut config = RtcConfig::new().clear_codecs();
    config
        .codec_config()
        .add_h264(118u8.into(), Some(119u8.into()), true, 0x42e02a);
    let mut rtc = config.build(Instant::now());
    rtc.add_local_candidate(Candidate::host(local, "udp").expect("candidato host"));
    rtc.add_local_candidate(Candidate::server_reflexive(publico, local, "udp").expect("candidato srflx"));
    Espectador {
        rtc,
        sock,
        local,
        timeout: Instant::now(),
        conectou: false,
    }
}

/// Um cenário: como cada lado está atrás do roteador e quanto o transmissor fica parado
/// antes de o espectador entrar.
#[derive(Clone, Copy)]
struct Cenario {
    tx: (Mapping, Filter),
    espec: (Mapping, Filter),
    espera: Duration,
    /// Intervalo em que o transmissor renova o srflx; `None` deixa a porta envelhecer.
    renova: Option<Duration>,
}

/// Roda uma tentativa completa e diz se o espectador recebeu `Connected` dentro do limite.
fn conecta(cenario: Cenario) -> bool {
    let ip = ip_da_lan();
    let sim = NatSim::iniciar(ip);
    let stun = sim.stun();
    // O transmissor descobre o endereço público uma vez, ao abrir a live, como a produção.
    let tx_sock = UdpSocket::bind(SocketAddr::new(IpAddr::V4(ip), 0)).expect("UDP do transmissor");
    let tx_local = tx_sock.local_addr().expect("endereço do transmissor");
    sim.registra(tx_local, cenario.tx.0, cenario.tx.1, TTL_TRANSMISSOR);
    let srflx = discover_on_host(&tx_sock, &stun, Duration::from_secs(1)).expect("srflx do transmissor");
    let (wake, _acorda) = mpsc::channel();
    let (trickle, sinais) = mpsc::channel();
    let audio = AudioLink {
        enabled: false,
        reserve_bps: rate::audio_reserve(192_000),
        ..AudioLink::default()
    };
    let mut estado = RtcLoop::new(
        wake,
        Arc::new(Counters::default()),
        audio,
        tx_sock,
        Some(srflx),
        Some(trickle),
        None,
        rate::RISE_INTERVAL,
        FpsMode::Auto,
        crate::native_stream::session::test_session_arc(),
    )
    .expect("RtcLoop");
    if let Some(intervalo) = cenario.renova {
        let stun_addr: SocketAddr = stun.parse().expect("endereço do STUN do simulador");
        estado.srflx_keeper = Some(SrflxKeeper::with_servers(Instant::now(), vec![stun_addr], intervalo, Some(srflx)));
    }
    let mut viewers: Vec<Viewer> = Vec::new();
    let fim_espera = Instant::now() + cenario.espera;
    while Instant::now() < fim_espera {
        estado.step(&mut viewers);
    }
    estado
        .originate(&mut viewers, "p1", Instant::now())
        .expect("offer do transmissor");
    let (oferta, mut remotos) = drena(&sinais);
    let oferta = oferta.expect("offer chegou ao canal");
    let mut espec = espectador_entra(ip, &sim, &stun, cenario.espec.0, cenario.espec.1);
    let offer = SdpOffer::from_sdp_string(&oferta).expect("offer válida");
    let answer = espec.rtc.sdp_api().accept_offer(offer).expect("answer do espectador");
    estado.accept_remote_answer(&mut viewers, "p1", &sem_host(&answer.to_sdp_string()), 0);
    let fim = Instant::now() + LIMITE;
    while Instant::now() < fim && !espec.conectou {
        for linha in remotos.drain(..) {
            espec.remoto(&linha);
        }
        estado.step(&mut viewers);
        let (_, novos) = drena(&sinais);
        remotos.extend(novos);
        espec.pump();
    }
    eprintln!(
        "[nat-sim] tx={:?}/{:?} espec={:?}/{:?} espera={:?} conectou={}",
        cenario.tx.0, cenario.tx.1, cenario.espec.0, cenario.espec.1, cenario.espera, espec.conectou
    );
    espec.conectou
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conecta_quando_a_porta_ainda_vale() {
        let conectou = conecta(Cenario {
            tx: (Mapping::Cone, Filter::AddrPort),
            espec: (Mapping::Cone, Filter::AddrPort),
            espera: Duration::ZERO,
            renova: None,
        });
        assert!(conectou, "controle: sem espera, o simulador deveria deixar conectar");
    }

    #[test]
    fn sem_renovar_a_porta_vence_e_ninguem_conecta() {
        let conectou = conecta(Cenario {
            tx: (Mapping::Cone, Filter::AddrPort),
            espec: (Mapping::Cone, Filter::AddrPort),
            espera: Duration::from_millis(1500),
            renova: None,
        });
        assert!(!conectou, "prova da causa: sem renovação, a porta do STUN venceu e a offer ficou morta");
    }

    #[test]
    fn renovar_mantem_a_porta_aberta_ate_o_espectador_chegar() {
        let conectou = conecta(Cenario {
            tx: (Mapping::Cone, Filter::AddrPort),
            espec: (Mapping::Cone, Filter::AddrPort),
            espera: Duration::from_millis(1500),
            renova: Some(Duration::from_millis(200)),
        });
        assert!(conectou, "renovando a cada 200 ms, a porta do transmissor deveria continuar viva");
    }

    #[test]
    fn porta_trocada_e_descoberta_antes_de_oferecer() {
        let conectou = conecta(Cenario {
            tx: (Mapping::Cone, Filter::AddrPort),
            espec: (Mapping::Cone, Filter::AddrPort),
            espera: Duration::from_millis(1200),
            renova: Some(Duration::from_millis(1000)),
        });
        assert!(conectou, "a porta morreu e voltou com outro número; a offer deveria anunciar a nova");
    }

    #[test]
    fn porta_vencida_com_espectador_aberto() {
        let conectou = conecta(Cenario {
            tx: (Mapping::Cone, Filter::AddrPort),
            espec: (Mapping::Cone, Filter::Open),
            espera: Duration::from_millis(1500),
            renova: None,
        });
        assert!(conectou, "medido: com filtro aberto do espectador");
    }

    #[test]
    fn nat_simetrico_dos_dois_lados_precisa_de_repasse() {
        let conectou = conecta(Cenario {
            tx: (Mapping::Symmetric, Filter::AddrPort),
            espec: (Mapping::Symmetric, Filter::AddrPort),
            espera: Duration::ZERO,
            renova: None,
        });
        assert!(!conectou, "simétrico dos dois lados não deveria furar sem repasse");
    }
}
