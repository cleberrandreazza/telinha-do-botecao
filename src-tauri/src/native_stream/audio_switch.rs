//! Troca da fonte de áudio da transmissão sem parar o Opus nem a linha do tempo.
//!
//! Uma thread é dona da captura: o stream do cpal não é `Send`, então a captura é aberta,
//! trocada e finalizada sempre aqui. Cada captura escreve num canal próprio, e uma ponte
//! só repassa à thread `run` os blocos da geração atual. A captura nova abre antes de a
//! antiga fechar; se a abertura falhar, a antiga segue e o erro volta a quem pediu. A
//! geração muda só depois da abertura, e a antiga é finalizada depois disso: dois sinais
//! nunca se misturam na linha do tempo.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use super::audio::AudioCounters;
use super::loopback::{PcmChunk, PCM_QUEUE};
use super::schedule::AudioSource;

/// Descrição do estado sem captura (fonte `Muted`).
const MUTED_DESCRIPTION: &str = "silêncio, sem captura";

/// Uma captura aberta. A thread dona dela a finaliza ao trocar ou ao parar.
pub(crate) trait Capture {
    fn description(&self) -> String;
    fn finish(self);
}

pub(crate) enum Command {
    /// Abre a fonte nova; a resposta traz a descrição dela ou o erro da abertura.
    Switch {
        source: AudioSource,
        reply: Sender<Result<String, String>>,
    },
    Stop,
}

/// A thread dona da captura e o canal que pede trocas.
pub(crate) struct SwitchThread {
    pub(crate) commands: Sender<Command>,
    thread: JoinHandle<()>,
}

impl SwitchThread {
    /// Pede o fim, finaliza a captura atual e espera a thread sair.
    pub(crate) fn finish(self) {
        let _ = self.commands.send(Command::Stop);
        let _ = self.thread.join();
    }
}

/// Uma captura viva, com a flag de stop dela e a ponte que a liga à thread `run`.
struct Live<C> {
    capture: C,
    description: String,
    stop: Arc<AtomicBool>,
    bridge: JoinHandle<()>,
}

impl<C: Capture> Live<C> {
    fn finish(self) {
        self.stop.store(true, Ordering::SeqCst);
        self.capture.finish();
        let _ = self.bridge.join();
    }
}

struct Switcher<C, F> {
    open: F,
    /// Clone sempre vivo para a thread `run` não ver `Disconnected` quando não há fonte.
    out: SyncSender<PcmChunk>,
    /// Geração que a ponte aceita. Só avança depois que a captura nova abriu.
    current: Arc<AtomicU64>,
    counters: Arc<AudioCounters>,
    generation: u64,
    live: Option<Live<C>>,
}

impl<C, F> Switcher<C, F>
where
    C: Capture,
    F: FnMut(AudioSource, SyncSender<PcmChunk>, Arc<AtomicBool>) -> Result<C, String>,
{
    /// Troca para `source`. Devolve a descrição da fonte nova. Erro na abertura deixa a antiga.
    fn switch(&mut self, source: AudioSource) -> Result<String, String> {
        let generation = self.generation + 1;
        let next = match source {
            AudioSource::Muted => None,
            _ => Some(self.open_live(source, generation)?),
        };
        let description = next
            .as_ref()
            .map_or_else(|| MUTED_DESCRIPTION.to_string(), |live| live.description.clone());
        self.generation = generation;
        self.current.store(generation, Ordering::SeqCst);
        if let Some(old) = self.live.take() {
            old.finish();
        }
        self.live = next;
        Ok(description)
    }

    fn open_live(&mut self, source: AudioSource, generation: u64) -> Result<Live<C>, String> {
        let (pcm_tx, pcm_rx) = mpsc::sync_channel::<PcmChunk>(PCM_QUEUE);
        let stop = Arc::new(AtomicBool::new(false));
        let bridge = {
            let out = self.out.clone();
            let current = Arc::clone(&self.current);
            let counters = Arc::clone(&self.counters);
            let stop = Arc::clone(&stop);
            thread::Builder::new()
                .name("encode-poc-audio-ponte".into())
                .spawn(move || bridge(pcm_rx, out, current, generation, counters, stop))
                .map_err(|err| format!("thread da ponte de áudio: {err}"))?
        };
        match (self.open)(source, pcm_tx, Arc::clone(&stop)) {
            Ok(capture) => {
                let description = capture.description();
                Ok(Live {
                    capture,
                    description,
                    stop,
                    bridge,
                })
            }
            Err(err) => {
                stop.store(true, Ordering::SeqCst);
                let _ = bridge.join();
                Err(err)
            }
        }
    }

    fn finish(mut self) {
        if let Some(live) = self.live.take() {
            live.finish();
        }
    }
}

/// Repassa à thread `run` só os blocos da geração atual. Os da captura antiga são descartados.
fn bridge(
    rx: Receiver<PcmChunk>,
    out: SyncSender<PcmChunk>,
    current: Arc<AtomicU64>,
    generation: u64,
    counters: Arc<AudioCounters>,
    stop: Arc<AtomicBool>,
) {
    loop {
        match rx.recv_timeout(Duration::from_millis(20)) {
            Ok(chunk) => {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                if current.load(Ordering::SeqCst) != generation {
                    continue;
                }
                let frames = (chunk.samples.len() / 2) as u64;
                match out.try_send(chunk) {
                    Ok(()) => {}
                    Err(TrySendError::Full(_)) => {
                        counters.queue_dropped.fetch_add(frames, Ordering::Relaxed);
                    }
                    Err(TrySendError::Disconnected(_)) => break,
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
}

/// Abre a captura inicial na thread dela. Devolve o canal de troca e a descrição inicial;
/// falha ao abrir volta como erro.
pub(crate) fn spawn<C, F>(
    initial: AudioSource,
    open: F,
    out: SyncSender<PcmChunk>,
    counters: Arc<AudioCounters>,
) -> Result<(SwitchThread, String), String>
where
    C: Capture + 'static,
    F: FnMut(AudioSource, SyncSender<PcmChunk>, Arc<AtomicBool>) -> Result<C, String> + Send + 'static,
{
    let (commands, rx) = mpsc::channel::<Command>();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<String, String>>();
    let thread = thread::Builder::new()
        .name("encode-poc-audio-captura".into())
        .spawn(move || {
            let mut switcher = Switcher {
                open,
                out,
                current: Arc::new(AtomicU64::new(0)),
                counters,
                generation: 0,
                live: None,
            };
            let first = switcher.switch(initial);
            let opened = first.is_ok();
            let _ = ready_tx.send(first);
            if !opened {
                return;
            }
            while let Ok(command) = rx.recv() {
                match command {
                    Command::Switch { source, reply } => {
                        let _ = reply.send(switcher.switch(source));
                    }
                    Command::Stop => break,
                }
            }
            switcher.finish();
        })
        .map_err(|err| format!("thread de captura de áudio: {err}"))?;
    match ready_rx.recv() {
        Ok(Ok(description)) => Ok((SwitchThread { commands, thread }, description)),
        Ok(Err(err)) => {
            let _ = thread.join();
            Err(err)
        }
        Err(_) => {
            let _ = thread.join();
            Err("a thread de captura de áudio parou ao abrir".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    type Log = Arc<Mutex<Vec<String>>>;

    /// Captura de mentira: ao finalizar, anota o nome no log.
    struct Fake {
        name: String,
        log: Log,
    }

    impl Capture for Fake {
        fn description(&self) -> String {
            self.name.clone()
        }

        fn finish(self) {
            self.log.lock().unwrap().push(self.name);
        }
    }

    /// Abre `Fake`s; a fonte `fail` falha como um dispositivo ausente.
    fn fake_open(
        fail: Option<AudioSource>,
        log: &Log,
    ) -> impl FnMut(AudioSource, SyncSender<PcmChunk>, Arc<AtomicBool>) -> Result<Fake, String> + Send + 'static
    {
        let log = Arc::clone(log);
        move |source, _tx, _stop| {
            if Some(source) == fail {
                return Err(format!("sem dispositivo para {source:?}"));
            }
            Ok(Fake {
                name: format!("{source:?}"),
                log: Arc::clone(&log),
            })
        }
    }

    fn new_switcher<F>(open: F) -> Switcher<Fake, F>
    where
        F: FnMut(AudioSource, SyncSender<PcmChunk>, Arc<AtomicBool>) -> Result<Fake, String>,
    {
        let (out, _rx) = mpsc::sync_channel(PCM_QUEUE);
        Switcher {
            open,
            out,
            current: Arc::new(AtomicU64::new(0)),
            counters: Arc::new(AudioCounters::default()),
            generation: 0,
            live: None,
        }
    }

    fn chunk() -> PcmChunk {
        PcmChunk {
            capture_100ns: 0,
            samples: vec![0.0; 4],
        }
    }

    #[test]
    fn portao_descarta_blocos_da_geracao_antiga() {
        // Geração da ponte (1) diferente da atual (2): nada passa.
        let (out, rx) = mpsc::sync_channel(PCM_QUEUE);
        let (pcm_tx, pcm_rx) = mpsc::sync_channel(PCM_QUEUE);
        let current = Arc::new(AtomicU64::new(2));
        let bridge_thread = {
            let current = Arc::clone(&current);
            thread::spawn(move || {
                bridge(
                    pcm_rx,
                    out,
                    current,
                    1,
                    Arc::new(AudioCounters::default()),
                    Arc::new(AtomicBool::new(false)),
                )
            })
        };
        pcm_tx.send(chunk()).unwrap();
        pcm_tx.send(chunk()).unwrap();
        drop(pcm_tx);
        bridge_thread.join().unwrap();
        assert!(rx.try_recv().is_err(), "blocos da geração antiga não podem passar");

        // Mesma geração da atual: os blocos passam.
        let (out, rx) = mpsc::sync_channel(PCM_QUEUE);
        let (pcm_tx, pcm_rx) = mpsc::sync_channel(PCM_QUEUE);
        let bridge_thread = thread::spawn(move || {
            bridge(
                pcm_rx,
                out,
                Arc::new(AtomicU64::new(2)),
                2,
                Arc::new(AudioCounters::default()),
                Arc::new(AtomicBool::new(false)),
            )
        });
        pcm_tx.send(chunk()).unwrap();
        drop(pcm_tx);
        bridge_thread.join().unwrap();
        assert!(rx.try_recv().is_ok(), "bloco da geração atual deve passar");
    }

    #[test]
    fn falha_ao_abrir_a_nova_mantem_a_antiga() {
        let log: Log = Arc::default();
        let mut switcher = new_switcher(fake_open(Some(AudioSource::Window(9)), &log));
        assert_eq!(switcher.switch(AudioSource::Monitor), Ok("Monitor".to_string()));

        let err = switcher.switch(AudioSource::Window(9)).unwrap_err();
        assert!(err.contains("Window(9)"), "{err}");
        assert!(log.lock().unwrap().is_empty(), "a antiga não pode fechar");
        assert_eq!(switcher.generation, 1);
        assert_eq!(switcher.current.load(Ordering::SeqCst), 1);
        assert_eq!(switcher.live.as_ref().map(|live| live.description.as_str()), Some("Monitor"));

        switcher.finish();
        assert_eq!(*log.lock().unwrap(), vec!["Monitor".to_string()]);
    }

    #[test]
    fn muted_fecha_a_antiga_sem_abrir_nada() {
        let log: Log = Arc::default();
        let mut switcher = new_switcher(fake_open(None, &log));
        switcher.switch(AudioSource::Window(1)).unwrap();

        let description = switcher.switch(AudioSource::Muted).unwrap();
        assert_eq!(description, MUTED_DESCRIPTION);
        assert_eq!(*log.lock().unwrap(), vec!["Window(1)".to_string()]);
        assert!(switcher.live.is_none());
        assert_eq!(switcher.current.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn parar_encerra_a_thread_e_finaliza_a_captura() {
        let log: Log = Arc::default();
        let (out, _rx) = mpsc::sync_channel(PCM_QUEUE);
        let (switch, description) = spawn(
            AudioSource::System,
            fake_open(None, &log),
            out,
            Arc::new(AudioCounters::default()),
        )
        .unwrap();
        assert_eq!(description, "System");
        switch.finish();
        assert_eq!(*log.lock().unwrap(), vec!["System".to_string()]);
    }

    #[test]
    fn falha_na_abertura_inicial_vira_erro() {
        let log: Log = Arc::default();
        let (out, _rx) = mpsc::sync_channel(PCM_QUEUE);
        let result = spawn(
            AudioSource::Monitor,
            fake_open(Some(AudioSource::Monitor), &log),
            out,
            Arc::new(AudioCounters::default()),
        );
        assert!(result.is_err());
        assert!(log.lock().unwrap().is_empty());
    }
}
