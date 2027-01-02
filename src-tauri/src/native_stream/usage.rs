//! CPU do próprio processo (`GetProcessTimes`), em % de um núcleo e em % da máquina.

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Instant;

#[cfg(windows)]
use windows::Win32::Foundation::FILETIME;
#[cfg(windows)]
use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};

/// CPU consumida pelo processo (kernel + usuário), em unidades de 100 ns. `None` se o
/// Windows recusar a consulta.
#[cfg(windows)]
pub fn process_cpu_100ns() -> Option<u64> {
    let (mut created, mut exited, mut kernel, mut user) =
        (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    // SAFETY: o pseudo-handle do processo atual é sempre válido e os quatro ponteiros
    // apontam para variáveis locais vivas.
    unsafe {
        GetProcessTimes(GetCurrentProcess(), &mut created, &mut exited, &mut kernel, &mut user).ok()?;
    }
    let ticks = |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    Some(ticks(kernel) + ticks(user))
}

/// CPU consumida pelo processo no Linux (usuário + sistema), em unidades de 100 ns.
/// `None` se `getrusage` recusar a consulta.
#[cfg(not(windows))]
pub fn process_cpu_100ns() -> Option<u64> {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: `usage` tem o tamanho de `rusage` e é escrito pelo kernel só se a chamada der 0.
    if unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: a chamada anterior devolveu 0, então a struct foi preenchida.
    let usage = unsafe { usage.assume_init() };
    let to_100ns = |time: libc::timeval| {
        (time.tv_sec.max(0) as u64) * 10_000_000 + (time.tv_usec.max(0) as u64) * 10
    };
    Some(to_100ns(usage.ru_utime) + to_100ns(usage.ru_stime))
}

/// Volta mais lenta dos laços de vídeo desta máquina, em ms. Zero: nenhum laço rodou.
static LOOP_GAP_MS: AtomicU32 = AtomicU32::new(0);

/// Lê e recomeça a medida. `None` sem laço rodando.
pub fn take_loop_gap_ms() -> Option<f64> {
    match LOOP_GAP_MS.swap(0, Ordering::Relaxed) {
        0 => None,
        ms => Some(f64::from(ms)),
    }
}

/// Mede quanto cada volta do laço (host ou nó relay) demora. A CPU média da máquina não mostra
/// um laço atrasado, e é o atraso que descarta quadros.
pub struct LoopPulse(Instant);

impl LoopPulse {
    pub fn start() -> Self {
        Self(Instant::now())
    }

    pub fn beat(&mut self) {
        let now = Instant::now();
        let ms = now.duration_since(self.0).as_millis().clamp(1, 60_000) as u32;
        LOOP_GAP_MS.fetch_max(ms, Ordering::Relaxed);
        self.0 = now;
    }
}

/// Núcleos lógicos da máquina, o divisor de "% da máquina".
pub fn logical_cores() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get())
}

/// CPU em % de um núcleo e em % da máquina para `cpu_100ns` gastos em `wall_secs`.
/// 100% de um núcleo é um núcleo cheio; 100% da máquina é todos os núcleos cheios.
pub fn cpu_percent(cpu_100ns: u64, wall_secs: f64, cores: usize) -> Option<(f64, f64)> {
    if wall_secs <= 0.0 || cores == 0 {
        return None;
    }
    let core = cpu_100ns as f64 / 1e7 / wall_secs * 100.0;
    Some((core, core / cores as f64))
}

/// CPU da máquina e upload da rede, para o anúncio `peer-telemetry`.
/// A primeira leitura de upload fica em zero: ainda não há intervalo para medir.
pub struct MachineLoad {
    system: sysinfo::System,
    networks: sysinfo::Networks,
    last_transmitted: u64,
    last_at: Instant,
    cpu_percent: f64,
    upload_kbps: f64,
}

impl MachineLoad {
    pub fn start() -> Self {
        Self {
            system: sysinfo::System::new(),
            networks: sysinfo::Networks::new_with_refreshed_list(),
            last_transmitted: 0,
            last_at: Instant::now(),
            cpu_percent: 0.0,
            upload_kbps: 0.0,
        }
    }

    /// (% de CPU da máquina, upload em kbps) desde a leitura anterior.
    pub fn sample(&mut self) -> (f64, f64) {
        self.system.refresh_cpu_usage();
        let cpu = self.system.global_cpu_usage();
        if cpu.is_finite() {
            self.cpu_percent = f64::from(cpu);
        }
        self.networks.refresh(false);
        let transmitted: u64 = self.networks.iter().map(|(_, data)| data.total_transmitted()).sum();
        let now = Instant::now();
        let elapsed = now.saturating_duration_since(self.last_at).as_secs_f64();
        if self.last_transmitted > 0 && elapsed >= 0.05 && transmitted >= self.last_transmitted {
            let bits = (transmitted - self.last_transmitted) as f64 * 8.0;
            self.upload_kbps = bits / elapsed / 1000.0;
        }
        self.last_transmitted = transmitted;
        self.last_at = now;
        (self.cpu_percent, self.upload_kbps)
    }
}

/// Medidor com duas leituras: a do último `lap` (para o log por segundo) e a do início
/// (para o resumo).
#[derive(Debug, Clone, Copy)]
pub struct CpuMeter {
    start: (Instant, u64),
    last: (Instant, u64),
    cores: usize,
}

impl CpuMeter {
    pub fn start(now: Instant) -> Option<Self> {
        let cpu = process_cpu_100ns()?;
        Some(Self {
            start: (now, cpu),
            last: (now, cpu),
            cores: logical_cores(),
        })
    }

    /// (% de um núcleo, % da máquina) desde o `lap` anterior.
    pub fn lap(&mut self, now: Instant) -> Option<(f64, f64)> {
        let cpu = process_cpu_100ns()?;
        let result = cpu_percent(
            cpu.saturating_sub(self.last.1),
            now.saturating_duration_since(self.last.0).as_secs_f64(),
            self.cores,
        );
        self.last = (now, cpu);
        result
    }

    /// (% de um núcleo, % da máquina, núcleos) desde o início.
    pub fn total(&self, now: Instant) -> Option<(f64, f64, usize)> {
        let cpu = process_cpu_100ns()?;
        let (core, machine) = cpu_percent(
            cpu.saturating_sub(self.start.1),
            now.saturating_duration_since(self.start.0).as_secs_f64(),
            self.cores,
        )?;
        Some((core, machine, self.cores))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_of_one_core_and_of_the_machine() {
        // 2 s de CPU em 4 s de relógio: 50% de um núcleo; em 8 núcleos, 6,25% da máquina.
        let (core, machine) = cpu_percent(20_000_000, 4.0, 8).expect("percentual");
        assert!((core - 50.0).abs() < 1e-9 && (machine - 6.25).abs() < 1e-9);
        // Mais de um núcleo ocupado passa de 100% do núcleo.
        let (core, machine) = cpu_percent(30_000_000, 1.0, 4).expect("percentual");
        assert!((core - 300.0).abs() < 1e-9 && (machine - 75.0).abs() < 1e-9);
        assert_eq!(cpu_percent(1, 0.0, 4), None);
        assert_eq!(cpu_percent(1, 1.0, 0), None);
    }

    #[test]
    fn the_process_clock_moves_with_work() {
        let mut meter = CpuMeter::start(Instant::now()).expect("GetProcessTimes");
        let end = Instant::now() + std::time::Duration::from_millis(300);
        let mut x = 0u64;
        while Instant::now() < end {
            x = x.wrapping_add(std::hint::black_box(1));
        }
        assert!(x > 0);
        let (core, machine) = meter.lap(Instant::now()).expect("lap");
        assert!(core > 20.0, "um laço ocupado gasta CPU: {core}");
        assert!(machine <= core);
    }
}
