//! Áudio da tela inteira sem o som do Discord e do próprio app.
//!
//! Um cliente WASAPI aceita um PID só. Sem o Discord rodando, fica o cliente que EXCLUI a
//! árvore do próprio app (modo simples). Com o Discord rodando, cada programa com sessão de
//! áudio ganha um cliente que INCLUI a sua árvore (modo misto); `screen_mix` soma os blocos.
//! A supervisora reavalia a cada 500 ms e só troca de modo quando um cliente do modo novo já
//! entrega blocos: os dois modos nunca alimentam a saída juntos.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError, TrySendError};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use windows::Win32::Media::Audio::{
    PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
};

use crate::loopback::{audio_sessions, enter_mta, processes, qpc_now, run_process_loopback, PcmSink, TimedPcm};
use crate::screen_mix::{is_discord, mix_targets, Mixer, Proc};

const TICK: Duration = Duration::from_millis(10);
const EVALUATE_EVERY: Duration = Duration::from_millis(500);
const SNAPSHOT_EVERY: Duration = Duration::from_secs(2);
const OPEN_TIMEOUT: Duration = Duration::from_secs(4);
const RETRY_FIRST: Duration = Duration::from_millis(500);
const RETRY_MAX: Duration = Duration::from_secs(10);
/// Blocos de 20 ms em espera por cliente. Cheia, a fila descarta o bloco novo sem travar o WASAPI.
const PCM_QUEUE: usize = 8;

/// `Own` exclui a árvore do próprio app; `Mixed` inclui cada alvo.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Shape {
    Own,
    Mixed,
}

/// Cliente WASAPI com a thread dele. Com `ready` ainda abrindo; sem, entrega blocos.
struct Client {
    key: u32,
    shape: Shape,
    stop: Arc<AtomicBool>,
    thread: JoinHandle<()>,
    pcm: Receiver<TimedPcm>,
    ready: Option<Receiver<Result<(), String>>>,
    since: Instant,
}

fn spawn(key: u32, shape: Shape) -> Result<Client, String> {
    let (ready_tx, ready) = mpsc::channel();
    let (pcm_tx, pcm) = mpsc::sync_channel(PCM_QUEUE);
    let stop = Arc::new(AtomicBool::new(false));
    let child = Arc::clone(&stop);
    let mode = match shape {
        Shape::Own => PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
        Shape::Mixed => PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
    };
    let thread = thread::Builder::new()
        .name("telinha-proc-audio".into())
        .spawn(move || run_process_loopback(key, mode, PcmSink::Timed(pcm_tx), child, ready_tx))
        .map_err(|err| err.to_string())?;
    let ready = Some(ready);
    Ok(Client { key, shape, stop, thread, pcm, ready, since: Instant::now() })
}

/// Abre e espera a ativação. Só no início da sessão; a supervisão nunca espera.
fn open_now(key: u32, shape: Shape) -> Result<Client, String> {
    let mut c = spawn(key, shape)?;
    let ready = c.ready.take().ok_or("sem canal de ativação")?;
    match ready.recv_timeout(OPEN_TIMEOUT) {
        Ok(Ok(())) => Ok(c),
        Ok(Err(err)) => {
            let _ = c.thread.join();
            Err(err)
        }
        Err(_) => {
            c.stop.store(true, Ordering::SeqCst);
            Err("a ativação do loopback não respondeu".into())
        }
    }
}

/// Encerra a thread. Se ela ainda não saiu, `detached` a junta no fim da sessão.
fn retire(c: Client, detached: &mut Vec<JoinHandle<()>>) {
    c.stop.store(true, Ordering::SeqCst);
    if c.thread.is_finished() {
        let _ = c.thread.join();
    } else {
        detached.push(c.thread);
    }
}

struct Supervisor {
    own: u32,
    /// Modo que alimenta a mixagem.
    shape: Shape,
    /// O que deve estar aberto agora: modo e alvos (PIDs).
    plan: (Shape, Vec<u32>),
    clients: Vec<Client>,
    /// Por alvo que não abriu: (próximo atraso, quando tentar de novo).
    retry: HashMap<u32, (Duration, Instant)>,
    detached: Vec<JoinHandle<()>>,
    mixer: Mixer,
    snapshot: Vec<Proc>,
    last_snapshot: Option<Instant>,
    last_sessions: Vec<u32>,
    last_eval: Instant,
    logged: Option<(Shape, usize)>,
    logged_failure: bool,
}

impl Supervisor {
    fn new(own: u32) -> Self {
        Self {
            own,
            shape: Shape::Own,
            plan: (Shape::Own, vec![own]),
            clients: Vec::new(),
            retry: HashMap::new(),
            detached: Vec::new(),
            mixer: Mixer::new(),
            snapshot: Vec::new(),
            last_snapshot: None,
            last_sessions: Vec::new(),
            last_eval: Instant::now(),
            logged: None,
            logged_failure: false,
        }
    }

    fn wanted(&self, key: u32, shape: Shape) -> bool {
        self.plan.0 == shape && self.plan.1.contains(&key)
    }

    /// Alvo que não abriu: pula só ele e tenta de novo com intervalo crescente, até 10 s.
    fn failed(&mut self, key: u32, now: Instant) {
        let (delay, _) = self.retry.get(&key).copied().unwrap_or((RETRY_FIRST, now));
        self.retry.insert(key, ((delay * 2).min(RETRY_MAX), now + delay));
        if !self.logged_failure {
            self.logged_failure = true;
            eprintln!("[captura] um alvo de áudio não abriu; nova tentativa com intervalo crescente.");
        }
    }

    /// Lê as sessões e, quando mudaram ou passaram 2 s, os processos. Falha mantém o estado.
    fn evaluate(&mut self, now: Instant) {
        let Ok(sessions) = audio_sessions() else { return };
        let stale = self.last_snapshot.map_or(true, |t| now.duration_since(t) >= SNAPSHOT_EVERY);
        if stale || sessions != self.last_sessions {
            let Ok(procs) = processes() else { return };
            self.snapshot = procs;
            self.last_snapshot = Some(now);
            self.last_sessions = sessions.clone();
        }
        let plan = if self.snapshot.iter().any(|p| is_discord(&p.name)) {
            (Shape::Mixed, mix_targets(&sessions, &self.snapshot, self.own))
        } else {
            (Shape::Own, vec![self.own])
        };
        let tag = (plan.0, plan.1.len());
        if self.logged != Some(tag) {
            self.logged = Some(tag);
            let modo = if plan.0 == Shape::Mixed { "misto, sem o Discord" } else { "exclusão do próprio app" };
            eprintln!("[captura] tela inteira: {modo}, {} alvo(s) de áudio.", plan.1.len());
        }
        self.plan = plan;
    }

    fn tick(&mut self, now: Instant, out: &SyncSender<TimedPcm>) -> bool {
        self.poll(now);
        let qpc = qpc_now();
        self.feed_mixer(qpc);
        if now.duration_since(self.last_eval) >= EVALUATE_EVERY {
            self.last_eval = now;
            self.evaluate(now);
        }
        self.open_missing(now);
        self.close_stale();
        self.commit_switch();
        for block in self.mixer.pop(qpc) {
            let sent = out.try_send(TimedPcm { samples: block.samples, qpc_100ns: Some(block.qpc_100ns) });
            if let Err(TrySendError::Disconnected(_)) = sent {
                return false;
            }
        }
        true
    }

    /// Aberturas que ficaram prontas ou caíram, e clientes vivos que morreram.
    fn poll(&mut self, now: Instant) {
        for mut c in std::mem::take(&mut self.clients) {
            let outcome = match &c.ready {
                Some(ready) => match ready.try_recv() {
                    Ok(result) => Some(result.is_ok()),
                    Err(TryRecvError::Disconnected) => Some(false),
                    Err(TryRecvError::Empty) if c.since.elapsed() >= OPEN_TIMEOUT => Some(false),
                    Err(TryRecvError::Empty) => None,
                },
                None if c.thread.is_finished() => Some(false),
                None => None,
            };
            let Some(ok) = outcome else {
                self.clients.push(c);
                continue;
            };
            let wanted = self.wanted(c.key, c.shape);
            if ok && wanted {
                c.ready = None;
                self.retry.remove(&c.key);
                self.logged_failure = false;
                self.clients.push(c);
                continue;
            }
            if c.shape == self.shape {
                self.mixer.remove(c.key as u64);
            }
            if !ok && wanted {
                self.failed(c.key, now);
            }
            retire(c, &mut self.detached);
        }
    }

    /// Só o modo ativo entra na saída; o modo em preparação é lido e descartado.
    fn feed_mixer(&mut self, qpc: i64) {
        let active = self.shape;
        for c in &self.clients {
            while let Ok(block) = c.pcm.try_recv() {
                if c.shape == active {
                    self.mixer.push(c.key as u64, block.qpc_100ns, qpc, &block.samples);
                }
            }
        }
    }

    fn open_missing(&mut self, now: Instant) {
        let (shape, keys) = self.plan.clone();
        for key in keys {
            let busy = self.clients.iter().any(|c| c.key == key && c.shape == shape);
            let due = self.retry.get(&key).map_or(true, |&(_, due)| now >= due);
            if busy || !due {
                continue;
            }
            match spawn(key, shape) {
                Ok(c) => self.clients.push(c),
                Err(_) => self.failed(key, now),
            }
        }
    }

    /// Fecha os clientes que `sai` aceita. Só os do modo ativo estão na mixagem.
    fn close_where(&mut self, sai: impl Fn(&Client) -> bool) {
        for c in std::mem::take(&mut self.clients) {
            if !sai(&c) {
                self.clients.push(c);
            } else {
                if c.shape == self.shape {
                    self.mixer.remove(c.key as u64);
                }
                retire(c, &mut self.detached);
            }
        }
    }

    /// Clientes que deixaram de ser pedidos saem. Os do modo ativo ficam até a troca.
    fn close_stale(&mut self) {
        let (plan, active) = (self.plan.clone(), self.shape);
        self.close_where(|c| {
            (c.shape == plan.0 && !plan.1.contains(&c.key)) || (c.shape != active && c.shape != plan.0)
        });
    }

    /// Troca o modo quando o novo tem cliente vivo (ou não tem alvo). Antes disso o antigo segue:
    /// falha ao abrir o modo novo não deixa o Discord voltar para a live.
    fn commit_switch(&mut self) {
        let next = self.plan.0;
        if next == self.shape {
            return;
        }
        if !self.plan.1.is_empty() {
            let pending = self.clients.iter().any(|c| c.shape == next && c.ready.is_some());
            let live = self.clients.iter().any(|c| c.shape == next && c.ready.is_none());
            if pending || !live {
                return;
            }
        }
        let old = self.shape;
        self.close_where(|c| c.shape == old);
        self.mixer.clear();
        self.shape = next;
    }

    fn shutdown(self) {
        for c in &self.clients {
            c.stop.store(true, Ordering::SeqCst);
        }
        let Supervisor { clients, detached, .. } = self;
        for c in clients {
            let _ = c.thread.join();
        }
        for t in detached {
            let _ = t.join();
        }
    }
}

/// Abre o áudio da tela inteira. Erro só quando nem o modo simples abre, como antes.
pub fn start(out: SyncSender<TimedPcm>, stop: Arc<AtomicBool>) -> Result<JoinHandle<()>, String> {
    let own = std::process::id();
    let mut sup = Supervisor::new(own);
    let _com = enter_mta()?;
    sup.evaluate(Instant::now());
    let now = Instant::now();
    let mut started = false;
    if sup.plan.0 == Shape::Mixed {
        for key in sup.plan.1.clone() {
            match open_now(key, Shape::Mixed) {
                Ok(c) => sup.clients.push(c),
                Err(_) => sup.failed(key, now),
            }
        }
        started = sup.plan.1.is_empty() || !sup.clients.is_empty();
        if started {
            sup.shape = Shape::Mixed;
        } else {
            eprintln!("[captura] o modo misto não começou; segue com a exclusão do próprio app.");
        }
    }
    if !started {
        sup.plan = (Shape::Own, vec![own]);
        sup.clients.push(open_now(own, Shape::Own)?);
    }
    thread::Builder::new()
        .name("telinha-captura-tela".into())
        .spawn(move || supervise(sup, stop, out))
        .map_err(|err| err.to_string())
}

fn supervise(mut sup: Supervisor, stop: Arc<AtomicBool>, out: SyncSender<TimedPcm>) {
    let _com = enter_mta().ok();
    while !stop.load(Ordering::SeqCst) && sup.tick(Instant::now(), &out) {
        thread::sleep(TICK);
    }
    sup.shutdown();
}

