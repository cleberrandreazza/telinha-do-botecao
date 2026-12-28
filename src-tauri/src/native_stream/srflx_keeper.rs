//! Renovação do endereço público (srflx) do transmissor enquanto a live espera espectador.
//!
//! A porta que o roteador abre para o STUN morre sem tráfego. Perguntar uma vez, ao abrir
//! a live, deixa quem entra depois com uma offer apontando para uma porta morta. Este keeper
//! repete a pergunta sem bloquear o laço de mídia.

use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use super::stun;

/// Intervalo entre perguntas enquanto o endereço público é conhecido.
const INTERVALO: Duration = Duration::from_secs(15);
/// Espera por resposta antes de repetir a pergunta.
const ESPERA: Duration = Duration::from_secs(2);
/// Perguntas seguidas sem resposta até trocar de servidor.
const SEM_RESPOSTA_ATE_TROCA: u32 = 2;

/// O que um datagrama recebido significa para o keeper.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reply {
    /// Não é a resposta esperada: segue o caminho normal de mídia.
    NotMine,
    /// Mesmo endereço de antes.
    Same,
    /// Endereço público novo (ou o primeiro).
    Changed(SocketAddr),
}

struct Pergunta {
    transaction: [u8; 12],
    servidor: SocketAddr,
    enviada: Instant,
}

pub(crate) struct SrflxKeeper {
    /// Servidores IPv4 resolvidos em outra thread, na ordem da lista.
    resolvidos: Option<Receiver<SocketAddr>>,
    servidores: Vec<SocketAddr>,
    intervalo: Duration,
    conhecido: Option<SocketAddr>,
    /// Um servidor por vez: em NAT simétrico, cada um veria uma porta diferente.
    atual: usize,
    pendente: Option<Pergunta>,
    sem_resposta: u32,
    proxima: Instant,
}

impl SrflxKeeper {
    /// Produção: resolve `PUBLIC_STUN_SERVERS` em segundo plano.
    pub(crate) fn start(now: Instant, known: Option<SocketAddr>) -> Self {
        let (tx, rx) = mpsc::channel();
        let _ = thread::Builder::new().name("native-srflx-dns".into()).spawn(move || {
            for host in stun::PUBLIC_STUN_SERVERS {
                if let Some(addr) = host.to_socket_addrs().ok().and_then(|mut all| all.find(SocketAddr::is_ipv4)) {
                    if tx.send(addr).is_err() {
                        break;
                    }
                }
            }
        });
        let mut keeper = Self::with_servers(now, Vec::new(), INTERVALO, known);
        keeper.resolvidos = Some(rx);
        keeper
    }

    /// Servidores e intervalo dados (testes e simulador).
    pub(crate) fn with_servers(
        now: Instant,
        servidores: Vec<SocketAddr>,
        intervalo: Duration,
        known: Option<SocketAddr>,
    ) -> Self {
        // Com endereço conhecido, a primeira pergunta espera um intervalo; sem ele, sai já.
        let proxima = if known.is_some() { now + intervalo } else { now };
        Self {
            resolvidos: None,
            servidores,
            intervalo,
            conhecido: known,
            atual: 0,
            pendente: None,
            sem_resposta: 0,
            proxima,
        }
    }

    /// Não bloqueia: manda a pergunta quando é hora, ou repete/troca após silêncio.
    pub(crate) fn poll(&mut self, socket: &UdpSocket, now: Instant) {
        if let Some(rx) = &self.resolvidos {
            while let Ok(servidor) = rx.try_recv() {
                self.servidores.push(servidor);
            }
        }
        if self.servidores.is_empty() {
            return;
        }
        if let Some(pergunta) = &self.pendente {
            if now.saturating_duration_since(pergunta.enviada) < self.espera() {
                return;
            }
            self.pendente = None;
            self.sem_resposta += 1;
            if self.sem_resposta >= SEM_RESPOSTA_ATE_TROCA {
                self.sem_resposta = 0;
                self.atual = (self.atual + 1) % self.servidores.len();
                eprintln!("[encode-poc] STUN sem resposta; trocando de servidor");
            }
            self.proxima = now;
        }
        if now >= self.proxima {
            self.pergunta(socket, now);
        }
    }

    /// Resposta ao pedido pendente do servidor atual? Senão, é tráfego normal.
    pub(crate) fn on_datagram(&mut self, source: SocketAddr, bytes: &[u8], now: Instant) -> Reply {
        let (servidor, transaction) = match &self.pendente {
            Some(pergunta) => (pergunta.servidor, pergunta.transaction),
            None => return Reply::NotMine,
        };
        if source != servidor {
            return Reply::NotMine;
        }
        let Some(publico) = stun::mapped_address(bytes, &transaction) else {
            return Reply::NotMine;
        };
        self.pendente = None;
        self.sem_resposta = 0;
        self.proxima = now + self.intervalo;
        if self.conhecido == Some(publico) {
            return Reply::Same;
        }
        self.conhecido = Some(publico);
        Reply::Changed(publico)
    }

    fn espera(&self) -> Duration {
        self.intervalo.min(ESPERA)
    }

    fn pergunta(&mut self, socket: &UdpSocket, now: Instant) {
        let servidor = self.servidores[self.atual];
        let transaction = stun::transaction_id();
        // Erro de envio não derruba nada: a pergunta fica pendente e repete após a espera.
        let _ = socket.send_to(&stun::binding_request(&transaction), servidor);
        self.pendente = Some(Pergunta { transaction, servidor, enviada: now });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    fn local() -> UdpSocket {
        let sock = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).expect("UDP local");
        sock.set_nonblocking(true).expect("modo do UDP");
        sock
    }

    /// Pedido que chegou ao servidor de teste: transaction e origem.
    fn pedido(servidor: &UdpSocket) -> Option<([u8; 12], SocketAddr)> {
        let mut buf = [0u8; 64];
        let (n, origem) = servidor.recv_from(&mut buf).ok()?;
        assert_eq!(n, 20, "pedido Binding tem 20 bytes");
        let mut transaction = [0u8; 12];
        transaction.copy_from_slice(&buf[8..20]);
        Some((transaction, origem))
    }

    /// Datagrama que chegou ao keeper: origem e bytes.
    fn recebe(cliente: &UdpSocket) -> Option<(SocketAddr, Vec<u8>)> {
        let mut buf = [0u8; 512];
        let (n, origem) = cliente.recv_from(&mut buf).ok()?;
        Some((origem, buf[..n].to_vec()))
    }

    /// Binding Success com XOR-MAPPED-ADDRESS do endereço público dado (IPv4).
    fn resposta(transaction: &[u8; 12], publico: SocketAddr) -> Vec<u8> {
        let SocketAddr::V4(v4) = publico else { panic!("teste usa IPv4") };
        let magia = 0x2112_A442u32.to_be_bytes();
        let mut r = vec![0x01, 0x01, 0x00, 0x0c];
        r.extend_from_slice(&magia);
        r.extend_from_slice(transaction);
        r.extend_from_slice(&[0x00, 0x20, 0x00, 0x08, 0x00, 0x01]);
        r.extend_from_slice(&(v4.port() ^ 0x2112).to_be_bytes());
        for (byte, mascara) in v4.ip().octets().iter().zip(magia) {
            r.push(byte ^ mascara);
        }
        r
    }

    fn publico(porta: u16) -> SocketAddr {
        SocketAddr::from(([203, 0, 113, 7], porta))
    }

    #[test]
    fn com_endereco_conhecido_a_primeira_pergunta_espera_um_intervalo() {
        let servidor = local();
        let cliente = local();
        let base = Instant::now();
        let mut keeper = SrflxKeeper::with_servers(base, vec![servidor.local_addr().unwrap()], INTERVALO, Some(publico(1)));
        keeper.poll(&cliente, base);
        assert!(pedido(&servidor).is_none(), "não deveria perguntar antes do intervalo");
        keeper.poll(&cliente, base + INTERVALO);
        assert!(pedido(&servidor).is_some(), "a pergunta sai depois de um intervalo");
    }

    #[test]
    fn sem_endereco_conhecido_pergunta_ja() {
        let servidor = local();
        let cliente = local();
        let base = Instant::now();
        let mut keeper = SrflxKeeper::with_servers(base, vec![servidor.local_addr().unwrap()], INTERVALO, None);
        keeper.poll(&cliente, base);
        assert!(pedido(&servidor).is_some());
    }

    #[test]
    fn dois_silencios_trocam_de_servidor() {
        let (s1, s2) = (local(), local());
        let cliente = local();
        let base = Instant::now();
        let servidores = vec![s1.local_addr().unwrap(), s2.local_addr().unwrap()];
        let mut keeper = SrflxKeeper::with_servers(base, servidores, INTERVALO, None);
        keeper.poll(&cliente, base);
        assert!(pedido(&s1).is_some(), "primeira pergunta vai ao primeiro servidor");
        // Primeiro silêncio: repete no mesmo servidor.
        keeper.poll(&cliente, base + ESPERA);
        assert!(pedido(&s1).is_some(), "repete no mesmo servidor");
        assert!(pedido(&s2).is_none());
        // Segundo silêncio: troca para o próximo.
        keeper.poll(&cliente, base + ESPERA * 2);
        assert!(pedido(&s2).is_some(), "após dois silêncios, o próximo servidor");
        assert!(pedido(&s1).is_none());
    }

    #[test]
    fn resposta_de_outro_endereco_ou_transaction_errado_nao_e_minha() {
        let servidor = local();
        let outro = local();
        let cliente = local();
        let base = Instant::now();
        let mut keeper = SrflxKeeper::with_servers(base, vec![servidor.local_addr().unwrap()], INTERVALO, None);
        keeper.poll(&cliente, base);
        let (transaction, origem) = pedido(&servidor).expect("pedido");

        outro.send_to(&resposta(&transaction, publico(9)), origem).unwrap();
        let (fonte, bytes) = recebe(&cliente).expect("datagrama de outro endereço");
        assert_eq!(keeper.on_datagram(fonte, &bytes, base), Reply::NotMine);

        let mut errado = transaction;
        errado[0] ^= 0xff;
        servidor.send_to(&resposta(&errado, publico(9)), origem).unwrap();
        let (fonte, bytes) = recebe(&cliente).expect("datagrama de transaction errado");
        assert_eq!(keeper.on_datagram(fonte, &bytes, base), Reply::NotMine);

        servidor.send_to(&resposta(&transaction, publico(9)), origem).unwrap();
        let (fonte, bytes) = recebe(&cliente).expect("resposta certa");
        assert_eq!(keeper.on_datagram(fonte, &bytes, base), Reply::Changed(publico(9)));
    }

    #[test]
    fn mesmo_endereco_e_same_e_outro_e_changed() {
        let servidor = local();
        let cliente = local();
        let base = Instant::now();
        let mut keeper = SrflxKeeper::with_servers(base, vec![servidor.local_addr().unwrap()], INTERVALO, Some(publico(1)));
        let origem_servidor = servidor.local_addr().unwrap();

        let t1 = base + INTERVALO;
        keeper.poll(&cliente, t1);
        let (transaction, origem) = pedido(&servidor).expect("pedido do intervalo");
        servidor.send_to(&resposta(&transaction, publico(1)), origem).unwrap();
        let (fonte, bytes) = recebe(&cliente).expect("resposta");
        assert_eq!(fonte, origem_servidor);
        assert_eq!(keeper.on_datagram(fonte, &bytes, t1), Reply::Same);

        let t2 = t1 + INTERVALO;
        keeper.poll(&cliente, t2);
        let (transaction, origem) = pedido(&servidor).expect("pedido do segundo intervalo");
        servidor.send_to(&resposta(&transaction, publico(2)), origem).unwrap();
        let (fonte, bytes) = recebe(&cliente).expect("resposta nova");
        assert_eq!(keeper.on_datagram(fonte, &bytes, t2), Reply::Changed(publico(2)));
    }

    /// Usa a internet: `cargo test --lib stun_publico -- --ignored`.
    #[test]
    #[ignore = "consulta os servidores STUN públicos"]
    fn stun_publico_responde_e_a_renovacao_mantem_o_endereco() {
        let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).expect("UDP");
        sock.set_nonblocking(true).expect("modo do UDP");
        let mut keeper = SrflxKeeper::start(Instant::now(), None);
        keeper.intervalo = Duration::from_secs(1);
        let fim = Instant::now() + Duration::from_secs(10);
        let (mut novos, mut iguais) = (0, 0);
        while iguais < 2 && Instant::now() < fim {
            keeper.poll(&sock, Instant::now());
            while let Some((fonte, bytes)) = recebe(&sock) {
                match keeper.on_datagram(fonte, &bytes, Instant::now()) {
                    Reply::Changed(_) => novos += 1,
                    Reply::Same => iguais += 1,
                    Reply::NotMine => {}
                }
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!((novos, iguais), (1, 2));
    }
}
