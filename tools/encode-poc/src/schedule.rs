//! Ritmo da prova de conceito: duração, VBV, caixa 16:9 e fronteiras de 10 s.
//!
//! Cada fronteira alterna dois testes. Nas ímpares o bitrate segue 6 → 3 → 6
//! Mbps sem pedir keyframe. Nas pares só se pede um keyframe, e o bitrate fica.

use std::time::Duration;

pub const TARGET_HEIGHT: u32 = 1080;
pub const STEP_SECS: u64 = 10;
pub const MEASURE_SECS: f64 = 2.0;
pub const BITRATE_HIGH: i64 = 6_000_000;
pub const BITRATE_LOW: i64 = 3_000_000;
/// Relativo ao alvo. 3,0 Mbps aceita de 1,65 a 4,35 Mbps.
pub const BITRATE_TOLERANCE: f64 = 0.45;

/// Acima disso a espera pela GPU entra na contagem do log.
pub const WAIT_SLOW_MS: f64 = 2.0;
/// Média de bytes de um quadro repetido (não keyframe) abaixo da qual não há enchimento.
/// 10% do orçamento por quadro a 6 Mbps (25 000 bytes).
pub const REPEATED_SMALL_BYTES: f64 = 2_500.0;

/// Até onde o pipeline roda. Serve para medir no jogo o custo de cada parte.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// Só recebe os quadros do WGC e os descarta.
    Capture,
    /// Captura e converte para NV12 na GPU; descarta o resultado.
    Convert,
    /// Captura, converte, codifica e grava.
    Full,
}

impl Stage {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "captura" => Ok(Self::Capture),
            "conversao" => Ok(Self::Convert),
            "completo" => Ok(Self::Full),
            other => Err(format!(
                "--etapa aceita captura, conversao ou completo, recebeu {other}"
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Capture => "captura",
            Self::Convert => "conversao",
            Self::Full => "completo",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunConfig {
    pub seconds: u64,
    pub vbv_ms: u64,
    pub stage: Stage,
}

impl Default for RunConfig {
    fn default() -> Self {
        Self {
            seconds: 30,
            vbv_ms: 1000,
            stage: Stage::Full,
        }
    }
}

/// Bytes por quadro, separando quadro novo de repetido. Keyframes ficam de fora:
/// o primeiro IDR pesa muito mais que qualquer P e esconderia o enchimento.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct BytesStats {
    pub fresh_count: u64,
    pub fresh_bytes: u64,
    pub repeated_count: u64,
    pub repeated_bytes: u64,
    pub repeated_max: u64,
    pub keyframes: u64,
}

impl BytesStats {
    pub fn record(&mut self, fresh: bool, key: bool, bytes: u64) {
        if key {
            self.keyframes += 1;
        } else if fresh {
            self.fresh_count += 1;
            self.fresh_bytes += bytes;
        } else {
            self.repeated_count += 1;
            self.repeated_bytes += bytes;
            self.repeated_max = self.repeated_max.max(bytes);
        }
    }

    pub fn fresh_mean(&self) -> Option<f64> {
        mean(self.fresh_bytes, self.fresh_count)
    }

    pub fn repeated_mean(&self) -> Option<f64> {
        mean(self.repeated_bytes, self.repeated_count)
    }
}

fn mean(sum: u64, count: u64) -> Option<f64> {
    (count > 0).then(|| sum as f64 / count as f64)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cli {
    Help,
    Run(RunConfig),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoundaryKind {
    /// Troca o bitrate e não pede keyframe.
    Bitrate { from_bps: i64, to_bps: i64 },
    /// Pede um keyframe e não mexe no bitrate.
    Keyframe,
}

pub fn parse_cli<I, S>(args: I) -> Result<Cli, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut config = RunConfig::default();
    let mut args = args.into_iter().peekable();
    while let Some(arg) = args.next() {
        match arg.as_ref() {
            "--help" | "-h" => return Ok(Cli::Help),
            "--segundos" => {
                config.seconds =
                    parse_positive(next_value(&mut args, "--segundos")?, "--segundos")?;
            }
            "--vbv-ms" => {
                config.vbv_ms = parse_positive(next_value(&mut args, "--vbv-ms")?, "--vbv-ms")?;
            }
            "--etapa" => {
                config.stage = Stage::parse(&next_value(&mut args, "--etapa")?)?;
            }
            other => {
                return Err(format!(
                    "argumento desconhecido: {other}. Use --segundos N, --vbv-ms N e --etapa captura|conversao|completo."
                ));
            }
        }
    }
    Ok(Cli::Run(config))
}

fn next_value<I, S>(args: &mut std::iter::Peekable<I>, flag: &str) -> Result<String, String>
where
    I: Iterator<Item = S>,
    S: AsRef<str>,
{
    args.next()
        .map(|value| value.as_ref().to_string())
        .ok_or_else(|| format!("{flag} precisa de um número"))
}

fn parse_positive(value: String, flag: &str) -> Result<u64, String> {
    let parsed: u64 = value
        .parse()
        .map_err(|_| format!("{flag} precisa de um inteiro, recebeu {value}"))?;
    if parsed == 0 {
        return Err(format!("{flag} precisa ser maior que zero"));
    }
    Ok(parsed)
}

pub fn help_text() -> &'static str {
    "encode-poc [--segundos N] [--vbv-ms N] [--etapa captura|conversao|completo]\n\
     \n\
     Grava saida.h264 a partir do monitor primário.\n\
     --segundos N   duração a partir do primeiro quadro (padrão 30). O ciclo de fronteiras se repete.\n\
     --vbv-ms N      buffer VBV em milissegundos (padrão 1000).\n\
     --etapa E      captura: só recebe os quadros do WGC. conversao: converte para NV12 e descarta.\n\
                    completo: converte, codifica e grava (padrão). Só o completo grava arquivo.\n"
}

/// Bits do VBV. O `AVCodecContext.rc_buffer_size` do FFmpeg é em bits.
pub fn vbv_bits(bitrate_bps: i64, vbv_ms: u64) -> Result<i64, String> {
    if bitrate_bps <= 0 || vbv_ms == 0 {
        return Err("bitrate e VBV precisam ser maiores que zero".into());
    }
    bitrate_bps
        .checked_mul(i64::try_from(vbv_ms).map_err(|_| "vbv-ms grande demais".to_string())?)
        .and_then(|bits| bits.checked_div(1000))
        .ok_or_else(|| "o VBV estourou o cálculo".to_string())
}

pub fn bitrate_after_changes(changes: u64) -> i64 {
    if changes % 2 == 0 {
        BITRATE_HIGH
    } else {
        BITRATE_LOW
    }
}

pub fn kind_for_step(step: u64) -> BoundaryKind {
    if step % 2 == 1 {
        let done = (step - 1) / 2;
        BoundaryKind::Bitrate {
            from_bps: bitrate_after_changes(done),
            to_bps: bitrate_after_changes(done + 1),
        }
    } else {
        BoundaryKind::Keyframe
    }
}

/// A fronteira `handled + 1`, se o relógio já passou dela e ainda cabe na gravação.
/// `handled` é quantas fronteiras já foram aplicadas (0 no início).
pub fn next_boundary(
    elapsed: Duration,
    duration: Duration,
    handled: u64,
) -> Option<(u64, BoundaryKind)> {
    let duration_s = duration.as_secs();
    if duration_s == 0 {
        return None;
    }
    let due = elapsed.as_secs() / STEP_SECS;
    let step = handled + 1;
    if step == 0 || step > due {
        return None;
    }
    let at = step * STEP_SECS;
    if at >= duration_s {
        return None;
    }
    Some((step, kind_for_step(step)))
}

pub fn bitrate_close_enough(measured_bps: f64, target_bps: i64) -> bool {
    if !(measured_bps.is_finite()) || target_bps <= 0 {
        return false;
    }
    let target = target_bps as f64;
    (measured_bps - target).abs() / target <= BITRATE_TOLERANCE
}

pub fn license_is_gpl(license: &str) -> bool {
    license.trim().starts_with("GPL")
}

/// Mesma caixa do `output_size` em `src-tauri/src/capture.rs`.
/// 2560×1080 com altura 1080 vira 1920×810, sem esticar.
pub fn output_size(src_width: u32, src_height: u32, target_height: u32) -> (u32, u32) {
    let src_w = even_dim(src_width).max(2);
    let src_h = even_dim(src_height).max(2);
    if target_height == 0 {
        return (src_w, src_h);
    }
    let max_h = even_dim(target_height).max(2);
    let max_w = even_dim(max_h.saturating_mul(16) / 9).max(2);
    if src_w <= max_w && src_h <= max_h {
        return (src_w, src_h);
    }
    let width_bound = u64::from(max_w) * u64::from(src_h);
    let height_bound = u64::from(max_h) * u64::from(src_w);
    if width_bound <= height_bound {
        let dst_h =
            even_dim(((u64::from(src_h) * u64::from(max_w)) / u64::from(src_w)) as u32).max(2);
        (max_w, dst_h)
    } else {
        let dst_w =
            even_dim(((u64::from(src_w) * u64::from(max_h)) / u64::from(src_h)) as u32).max(2);
        (dst_w, max_h)
    }
}

pub fn even_dim(value: u32) -> u32 {
    value - (value % 2)
}

pub fn extradata_to_annexb(data: &[u8]) -> Vec<u8> {
    if data.is_empty() || starts_with_start_code(data) {
        return data.to_vec();
    }
    avcc_to_annexb(data).unwrap_or_else(|| data.to_vec())
}

fn starts_with_start_code(data: &[u8]) -> bool {
    data.starts_with(&[0, 0, 1]) || data.starts_with(&[0, 0, 0, 1])
}

fn avcc_to_annexb(data: &[u8]) -> Option<Vec<u8>> {
    if data.len() < 7 || data[0] != 1 {
        return None;
    }
    let mut i = 5;
    let sps_count = data[i] & 0x1f;
    i += 1;
    let mut out = Vec::new();
    for _ in 0..sps_count {
        i = append_nal(data, i, &mut out)?;
    }
    if i >= data.len() {
        return None;
    }
    let pps_count = data[i];
    i += 1;
    for _ in 0..pps_count {
        i = append_nal(data, i, &mut out)?;
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn append_nal(data: &[u8], i: usize, out: &mut Vec<u8>) -> Option<usize> {
    if i + 2 > data.len() {
        return None;
    }
    let len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
    let start = i + 2;
    let end = start.checked_add(len)?;
    if end > data.len() || len == 0 {
        return None;
    }
    out.extend_from_slice(&[0, 0, 0, 1]);
    out.extend_from_slice(&data[start..end]);
    Some(end)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_thirty_seconds_and_one_second_of_vbv() {
        let Cli::Run(config) = parse_cli(std::iter::empty::<&str>()).unwrap() else {
            panic!("sem argumentos grava");
        };
        assert_eq!(config.seconds, 30);
        assert_eq!(config.vbv_ms, 1000);
    }

    #[test]
    fn cli_reads_duration_and_vbv() {
        let Cli::Run(config) = parse_cli(["--segundos", "150", "--vbv-ms", "200"]).unwrap() else {
            panic!("deveria gravar");
        };
        assert_eq!(config.seconds, 150);
        assert_eq!(config.vbv_ms, 200);
        assert!(parse_cli(["--segundos", "0"]).is_err());
        assert!(parse_cli(["--vbv-ms"]).is_err());
        assert!(matches!(parse_cli(["--help"]), Ok(Cli::Help)));
    }

    #[test]
    fn stage_defaults_to_full_and_reads_the_three_names() {
        let Cli::Run(config) = parse_cli(std::iter::empty::<&str>()).unwrap() else {
            panic!("sem argumentos grava");
        };
        assert_eq!(config.stage, Stage::Full);
        for (text, stage) in [
            ("captura", Stage::Capture),
            ("conversao", Stage::Convert),
            ("completo", Stage::Full),
        ] {
            let Cli::Run(config) = parse_cli(["--etapa", text]).unwrap() else {
                panic!("deveria rodar");
            };
            assert_eq!(config.stage, stage);
            assert_eq!(stage.name(), text);
        }
        assert!(parse_cli(["--etapa", "encode"]).is_err());
        assert!(parse_cli(["--etapa"]).is_err());
    }

    #[test]
    fn bytes_stats_split_fresh_repeated_and_skip_keyframes() {
        let mut stats = BytesStats::default();
        assert_eq!(stats.repeated_mean(), None);
        stats.record(true, true, 90_000);
        stats.record(true, false, 20_000);
        stats.record(true, false, 10_000);
        stats.record(false, false, 300);
        stats.record(false, false, 100);
        assert_eq!(stats.keyframes, 1);
        assert_eq!(stats.fresh_mean(), Some(15_000.0));
        assert_eq!(stats.repeated_mean(), Some(200.0));
        assert_eq!(stats.repeated_max, 300);
    }

    #[test]
    fn vbv_scales_with_the_window() {
        assert_eq!(vbv_bits(BITRATE_HIGH, 1000).unwrap(), 6_000_000);
        assert_eq!(vbv_bits(BITRATE_HIGH, 100).unwrap(), 600_000);
        assert_eq!(vbv_bits(BITRATE_LOW, 200).unwrap(), 600_000);
    }

    #[test]
    fn boundaries_alternate_and_the_bitrate_cycle_repeats() {
        let short = Duration::from_secs(30);
        assert!(next_boundary(Duration::from_secs(9), short, 0).is_none());

        let (step, kind) = next_boundary(Duration::from_secs(10), short, 0).unwrap();
        assert_eq!(step, 1);
        assert_eq!(
            kind,
            BoundaryKind::Bitrate {
                from_bps: BITRATE_HIGH,
                to_bps: BITRATE_LOW,
            }
        );

        let (step, kind) = next_boundary(Duration::from_secs(20), short, 1).unwrap();
        assert_eq!(step, 2);
        assert_eq!(kind, BoundaryKind::Keyframe);
        assert!(next_boundary(Duration::from_secs(30), short, 2).is_none());

        let long = Duration::from_secs(150);
        let (step, kind) = next_boundary(Duration::from_secs(30), long, 2).unwrap();
        assert_eq!(step, 3);
        assert_eq!(
            kind,
            BoundaryKind::Bitrate {
                from_bps: BITRATE_LOW,
                to_bps: BITRATE_HIGH,
            }
        );
        let (step, kind) = next_boundary(Duration::from_secs(50), long, 4).unwrap();
        assert_eq!(step, 5);
        assert_eq!(
            kind,
            BoundaryKind::Bitrate {
                from_bps: BITRATE_HIGH,
                to_bps: BITRATE_LOW,
            }
        );
        let (step, kind) = next_boundary(Duration::from_secs(140), long, 13).unwrap();
        assert_eq!(step, 14);
        assert_eq!(kind, BoundaryKind::Keyframe);
        assert!(next_boundary(Duration::from_secs(150), long, 14).is_none());
    }

    #[test]
    fn a_late_clock_does_not_skip_a_boundary() {
        let (step, _) =
            next_boundary(Duration::from_secs(25), Duration::from_secs(150), 0).unwrap();
        assert_eq!(step, 1);
    }

    #[test]
    fn measured_bitrate_must_land_within_forty_five_percent() {
        assert!(bitrate_close_enough(3_000_000.0, BITRATE_LOW));
        assert!(bitrate_close_enough(4_350_000.0, BITRATE_LOW));
        assert!(!bitrate_close_enough(4_400_000.0, BITRATE_LOW));
        assert!(!bitrate_close_enough(f64::NAN, BITRATE_LOW));
    }

    #[test]
    fn gpl_license_text_is_refused_and_lgpl_is_not() {
        assert!(license_is_gpl("GPL version 2 or later"));
        assert!(license_is_gpl("  GPL version 3 or later"));
        assert!(!license_is_gpl("LGPL version 2.1 or later"));
        assert!(!license_is_gpl("LGPL version 3 or later"));
    }

    #[test]
    fn output_fits_inside_the_16_by_9_box() {
        assert_eq!(output_size(2560, 1080, 1080), (1920, 810));
        assert_eq!(output_size(2560, 1080, 720), (1280, 540));
        assert_eq!(output_size(1920, 1080, 1080), (1920, 1080));
        assert_eq!(output_size(1280, 720, 0), (1280, 720));
        assert_eq!(output_size(3440, 1440, 1080), (1920, 802));
    }

    #[test]
    fn avcc_extradata_becomes_annex_b() {
        let avcc = [
            1, 0x64, 0, 0x1f, 0xff, 0xe1, 0x00, 0x03, 0x67, 0x64, 0x00, 0x01, 0x00, 0x02, 0x68,
            0xce,
        ];
        let annex = extradata_to_annexb(&avcc);
        assert_eq!(&annex[..4], &[0, 0, 0, 1]);
        assert_eq!(&annex[4..7], &[0x67, 0x64, 0x00]);
        assert!(annex.windows(4).any(|start| start == [0, 0, 0, 1]));
        assert_eq!(
            extradata_to_annexb(&[0, 0, 0, 1, 0x67]),
            vec![0, 0, 0, 1, 0x67]
        );
    }
}
