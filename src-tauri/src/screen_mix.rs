//! Escolha dos programas do som da tela inteira e mixagem das fontes.
//!
//! `mix_targets` é pura: dados os PIDs com sessão de áudio e os processos, diz quais ganham
//! um cliente de INCLUIR. `Mixer` soma as fontes (QPC em 100 ns) num fluxo de blocos de 960
//! quadros, 48 kHz estéreo, com QPC contínuo e atraso fixo de 60 ms.

use std::collections::{HashMap, HashSet, VecDeque};

/// Quadros por bloco de saída (20 ms a 48 kHz), o mesmo que o consumidor espera.
pub const BLOCK_FRAMES: i64 = 960;
const RATE: i64 = 48_000;
/// 100 ns por segundo: a escala do QPC que o WASAPI entrega.
const HNS: i64 = 10_000_000;
/// Atraso da saída além do próprio bloco: 40 ms, mais os 20 ms do bloco, dão 60 ms.
const DELAY_FRAMES: i64 = 1_920;
/// Desvio de até 15 ms é jitter: o bloco segue o anterior sem cortar nem repetir amostra.
const JITTER_FRAMES: i64 = 720;
/// Desvio médio acima de 1 ms é deriva entre o relógio da placa e o QPC: um quadro por bloco
/// a corrige sem estalo, antes de ela chegar ao realinhamento.
const DRIFT_FRAMES: f64 = 48.0;
/// Fila máxima por fonte (1 s) e silêncio máximo que um realinhamento para a frente preenche.
const MAX_QUEUE_FRAMES: i64 = RATE;
/// Blocos por `pop`: uma pausa longa vira recuperação gradual, não rajada.
const MAX_BLOCKS_PER_POP: usize = 25;

/// Processo visto pelo snapshot da lista de processos.
pub struct Proc {
    pub pid: u32,
    pub parent: u32,
    pub name: String,
}

/// Bloco de saída: 960 quadros estéreo intercalados e o QPC do primeiro quadro.
pub struct Block {
    pub samples: Vec<f32>,
    pub qpc_100ns: i64,
}

/// Discord e variantes, pelo nome do executável, sem diferenciar maiúsculas.
pub fn is_discord(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "discord.exe" | "discordptb.exe" | "discordcanary.exe" | "discorddevelopment.exe"
    )
}

/// Ancestrais de `pid`, sem ele mesmo. Para em pai 0, em pai ausente e em ciclo.
fn ancestors(pid: u32, parents: &HashMap<u32, u32>) -> Vec<u32> {
    let mut out = Vec::new();
    let mut cur = pid;
    while let Some(&parent) = parents.get(&cur) {
        if parent == 0 || parent == pid || out.contains(&parent) {
            break;
        }
        out.push(parent);
        cur = parent;
    }
    out
}

/// Programas que entram no som da tela inteira: sem o Discord e sem a Telinha.
pub fn mix_targets(sessions: &[u32], processes: &[Proc], own_pid: u32) -> Vec<u32> {
    let parents: HashMap<u32, u32> = processes.iter().map(|p| (p.pid, p.parent)).collect();
    let discord: HashSet<u32> = processes.iter().filter(|p| is_discord(&p.name)).map(|p| p.pid).collect();
    // Ancestrais da Telinha e do Discord: incluí-los traria o som excluído de volta.
    let forbidden: HashSet<u32> =
        discord.iter().copied().chain([own_pid]).flat_map(|r| ancestors(r, &parents)).collect();
    let mut sessions = sessions.to_vec();
    sessions.sort_unstable();
    sessions.dedup();
    let candidates: Vec<u32> = sessions
        .into_iter()
        .filter(|&pid| {
            pid != 0
                && pid != own_pid
                && !discord.contains(&pid)
                && !forbidden.contains(&pid)
                && !ancestors(pid, &parents).contains(&own_pid)
        })
        .collect();
    // Descendente de outro alvo fica de fora (o ancestral já leva a árvore); num ciclo, ninguém sai.
    let alive: HashSet<u32> = candidates.iter().copied().collect();
    candidates
        .iter()
        .copied()
        .filter(|&pid| {
            !ancestors(pid, &parents)
                .iter()
                .any(|a| alive.contains(a) && !ancestors(*a, &parents).contains(&pid))
        })
        .collect()
}

fn frame_of(base: i64, qpc: i64) -> i64 {
    ((qpc - base) as i128 * RATE as i128 + (HNS / 2) as i128).div_euclid(HNS as i128) as i64
}

fn qpc_of(base: i64, frame: i64) -> i64 {
    base + (frame as i128 * HNS as i128 / RATE as i128) as i64
}

/// Fila de uma fonte: `buf` são quadros estéreo a partir do quadro `start` da saída.
struct Source {
    start: i64,
    buf: VecDeque<f32>,
    /// Média do desvio entre o QPC e a sequência, em quadros.
    drift: f64,
}

impl Source {
    fn frames(&self) -> i64 {
        (self.buf.len() / 2) as i64
    }

    fn mix_into(&self, at: i64, out: &mut [f32]) {
        for (f, pair) in out.chunks_exact_mut(2).enumerate() {
            let idx = at + f as i64 - self.start;
            if (0..self.frames()).contains(&idx) {
                let i = idx as usize * 2;
                pair[0] += self.buf[i];
                pair[1] += self.buf[i + 1];
            }
        }
    }

    /// Solta os quadros anteriores a `x`, já emitidos.
    fn drop_before(&mut self, x: i64) {
        let n = (x - self.start).clamp(0, self.frames());
        self.buf.drain(..n as usize * 2);
        self.start = (self.start + n).max(x);
    }
}

/// Soma as fontes num fluxo de blocos. O tempo de saída só anda com `pop`, então um
/// bloco atrasado de uma fonte nunca segura as outras.
#[derive(Default)]
pub struct Mixer {
    base: Option<i64>,
    emitted: i64,
    sources: HashMap<u64, Source>,
}

impl Mixer {
    pub fn new() -> Self {
        Self::default()
    }

    /// Entrega um bloco de uma fonte. `qpc` é o QPC do primeiro quadro; sem ele, vale `now`.
    pub fn push(&mut self, source: u64, qpc: Option<i64>, now: i64, samples: &[f32]) {
        let base = *self.base.get_or_insert(now);
        let frames = (samples.len() / 2) as i64;
        if frames == 0 { return; }
        let n0 = frame_of(base, qpc.unwrap_or(now));
        let emitted = self.emitted;
        let s = self.sources.entry(source).or_insert_with(|| Source { start: n0, buf: VecDeque::new(), drift: 0.0 });
        let next = s.start + s.frames();
        let realign = (n0 - next).abs() > JITTER_FRAMES;
        let mut pos = if realign { n0 } else { next };
        let mut skip = 0;
        if pos < emitted {
            // Atrasado: o que já saiu é descartado e o resto entra no início da saída.
            skip = (emitted - pos).min(frames);
            pos = emitted;
        }
        if realign && pos > next && pos - next <= MAX_QUEUE_FRAMES {
            s.buf.extend(std::iter::repeat(0.0).take(((pos - next) * 2) as usize));
        } else if realign && pos != next {
            s.buf.clear();
        }
        if s.buf.is_empty() {
            s.start = pos;
        }
        s.drift = if realign { 0.0 } else { s.drift + ((n0 - next) as f64 - s.drift) / 64.0 };
        if s.drift < -DRIFT_FRAMES && skip < frames {
            skip += 1;
        }
        s.buf.extend(&samples[skip as usize * 2..]);
        if s.drift > DRIFT_FRAMES {
            s.buf.extend(&samples[samples.len() - 2..]);
        }
        let excess = s.frames() - MAX_QUEUE_FRAMES;
        if excess > 0 {
            s.buf.drain(..excess as usize * 2);
            s.start += excess;
        }
    }

    /// Emite os blocos cujo prazo (fim do bloco + atraso fixo) já passou em `now`.
    pub fn pop(&mut self, now: i64) -> Vec<Block> {
        let base = *self.base.get_or_insert(now);
        let due = frame_of(base, now) - DELAY_FRAMES - BLOCK_FRAMES;
        let mut out = Vec::new();
        if due - self.emitted > MAX_QUEUE_FRAMES {
            // PC suspenso: volta direto ao presente em vez de emitir horas de silêncio.
            self.emitted = due;
        }
        while self.emitted <= due && out.len() < MAX_BLOCKS_PER_POP {
            let at = self.emitted;
            let mut mix = vec![0f32; BLOCK_FRAMES as usize * 2];
            for s in self.sources.values_mut() {
                s.mix_into(at, &mut mix);
                s.drop_before(at + BLOCK_FRAMES);
            }
            for v in &mut mix {
                *v = v.clamp(-1.0, 1.0);
            }
            out.push(Block { samples: mix, qpc_100ns: qpc_of(base, at) });
            self.emitted += BLOCK_FRAMES;
        }
        out
    }

    pub fn remove(&mut self, source: u64) {
        self.sources.remove(&source);
    }

    pub fn clear(&mut self) {
        self.sources.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, parent: u32, name: &str) -> Proc {
        Proc { pid, parent, name: name.to_string() }
    }

    fn q(frame: i64) -> i64 {
        frame * HNS / RATE
    }

    fn bloco(v: f32, blocos: usize) -> Vec<f32> {
        vec![v; BLOCK_FRAMES as usize * 2 * blocos]
    }

    #[test]
    fn discord_fica_fora_em_qualquer_caixa() {
        let procs = [p(1, 0, "explorer.exe"), p(100, 1, "Discord.exe"), p(101, 1, "DISCORDPTB.EXE"),
            p(102, 1, "discordCanary.exe"), p(103, 1, "discorddevelopment.exe")];
        assert!(mix_targets(&[100, 101, 102, 103], &procs, 10).is_empty());
    }

    #[test]
    fn deriva_do_relogio_nao_abre_buraco() {
        for ppm in [-100.0, 100.0] {
            let mut m = Mixer::new();
            m.pop(0);
            // 20 min: sem correção a deriva passaria de 100 ms.
            for i in 0..60_000i64 {
                let qpc = (q(i * BLOCK_FRAMES) as f64 * (1.0 + ppm * 1e-6)) as i64;
                m.push(1, Some(qpc), qpc, &bloco(0.5, 1));
                for b in m.pop(qpc + 200_000) {
                    if b.qpc_100ns > HNS && i > 100 {
                        assert!(b.samples.iter().all(|v| *v == 0.5), "buraco no bloco {i} a {ppm} ppm");
                    }
                }
            }
        }
    }

    #[test]
    fn suspensao_volta_direto_ao_presente() {
        let mut m = Mixer::new();
        m.pop(0);
        let agora = 3_600 * HNS;
        let blocos = m.pop(agora);
        assert!(agora - blocos.last().unwrap().qpc_100ns < HNS / 10);
    }

    #[test]
    fn jogo_filho_do_discord_fica() {
        let procs = [p(1, 0, "explorer.exe"), p(100, 1, "Discord.exe"), p(200, 100, "jogo.exe")];
        assert_eq!(mix_targets(&[100, 200], &procs, 10), vec![200]);
    }

    #[test]
    fn webview2_da_telinha_fica_fora() {
        let procs = [p(1, 0, "explorer.exe"), p(10, 1, "telinha.exe"),
            p(11, 10, "msedgewebview2.exe"), p(300, 1, "spotify.exe")];
        assert_eq!(mix_targets(&[11, 300], &procs, 10), vec![300]);
    }

    #[test]
    fn explorer_ancestral_do_discord_fora_e_outros_filhos_ficam() {
        let procs = [p(1, 0, "explorer.exe"), p(10, 1, "telinha.exe"),
            p(100, 1, "Discord.exe"), p(300, 1, "spotify.exe")];
        assert_eq!(mix_targets(&[1, 100, 300], &procs, 10), vec![300]);
    }

    #[test]
    fn descendente_de_alvo_nao_duplica() {
        let procs = [p(1, 0, "explorer.exe"), p(400, 1, "jogo.exe"), p(401, 400, "filho.exe")];
        assert_eq!(mix_targets(&[400, 401], &procs, 10), vec![400]);
    }

    #[test]
    fn ciclo_de_pais_nao_trava() {
        let procs = [p(500, 501, "a.exe"), p(501, 500, "b.exe")];
        assert_eq!(mix_targets(&[500, 501], &procs, 10), vec![500, 501]);
    }

    #[test]
    fn soma_alinhada_das_fontes() {
        let mut m = Mixer::new();
        m.push(1, Some(0), 0, &bloco(0.25, 1));
        m.push(2, Some(0), 0, &bloco(0.5, 1));
        let out = m.pop(q(2880));
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].qpc_100ns, 0);
        assert!(out[0].samples.iter().all(|v| (v - 0.75).abs() < 1e-6));
    }

    #[test]
    fn jitter_de_5_ms_nao_corta_nem_repete_amostra() {
        for desvio in [50_000i64, -50_000] {
            let mut m = Mixer::new();
            let a: Vec<f32> = (0..1920).map(|i| i as f32 / 10_000.0).collect();
            let b: Vec<f32> = (1920..3840).map(|i| i as f32 / 10_000.0).collect();
            m.push(1, Some(q(0)), 0, &a);
            m.push(1, Some(q(960) + desvio), 0, &b);
            let todas: Vec<f32> = m.pop(q(3840)).iter().flat_map(|bl| bl.samples.clone()).collect();
            assert_eq!(todas, [a.clone(), b.clone()].concat());
        }
    }

    #[test]
    fn fonte_calada_nao_segura_as_outras() {
        let mut m = Mixer::new();
        m.push(1, Some(0), 0, &bloco(0.0, 1));
        m.push(2, Some(0), 0, &bloco(0.5, 2));
        let out = m.pop(q(3840));
        assert_eq!(out.len(), 2);
        assert!(out.iter().all(|bl| bl.samples.iter().all(|v| (v - 0.5).abs() < 1e-6)));
    }

    #[test]
    fn soma_limitada_a_menos_um_e_um() {
        let mut m = Mixer::new();
        m.push(1, Some(0), 0, &bloco(0.9, 1));
        m.push(2, Some(0), 0, &bloco(0.8, 1));
        assert!(m.pop(q(2880))[0].samples.iter().all(|&v| v == 1.0));
        let mut n = Mixer::new();
        n.push(1, Some(0), 0, &bloco(-0.9, 1));
        n.push(2, Some(0), 0, &bloco(-0.8, 1));
        assert!(n.pop(q(2880))[0].samples.iter().all(|&v| v == -1.0));
    }

    #[test]
    fn qpc_continuo_entre_blocos() {
        let mut m = Mixer::new();
        m.push(1, Some(0), 0, &bloco(0.1, 5));
        let mut qpcs = Vec::new();
        for frame in [2880, 3840, 4800, 5760, 6720] {
            qpcs.extend(m.pop(q(frame)).into_iter().map(|bl| bl.qpc_100ns));
        }
        assert_eq!(qpcs, vec![0, 200_000, 400_000, 600_000, 800_000]);
    }

    #[test]
    fn fonte_que_entra_no_meio() {
        let mut m = Mixer::new();
        m.push(1, Some(0), 0, &bloco(0.25, 4));
        m.push(2, Some(q(1920)), q(1920), &bloco(0.5, 2));
        let out = m.pop(q(6720));
        assert_eq!(out.len(), 5);
        assert!(out[0].samples.iter().chain(&out[1].samples).all(|v| (v - 0.25).abs() < 1e-6));
        assert!(out[2].samples.iter().chain(&out[3].samples).all(|v| (v - 0.75).abs() < 1e-6));
        assert!(out[4].samples.iter().all(|&v| v == 0.0));
    }

    #[test]
    fn sem_fontes_emite_silencio() {
        let mut m = Mixer::new();
        // A primeira chamada fixa o relógio da saída; o primeiro bloco sai 60 ms depois.
        assert!(m.pop(0).is_empty());
        let out = m.pop(q(2880));
        assert_eq!(out.len(), 1);
        assert!(out[0].samples.iter().all(|&v| v == 0.0));
    }

    #[test]
    fn fonte_atrasada_nao_derruba_o_fluxo() {
        let mut m = Mixer::new();
        m.push(1, Some(0), 0, &bloco(0.25, 1));
        assert_eq!(m.pop(q(4800)).len(), 3);
        m.push(2, Some(0), q(4800), &bloco(0.5, 1));
        let depois = m.pop(q(6720));
        assert_eq!(depois.len(), 2);
        assert!(depois.iter().all(|bl| bl.samples.iter().all(|&v| v == 0.0)));
    }
}
