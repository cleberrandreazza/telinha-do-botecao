//! Ritmo da prova de conceito: duração, VBV, caixa 16:9 e fronteiras de 10 s.
//!
//! Cada fronteira alterna dois testes. Nas ímpares o bitrate segue 6 → 3 → 6
//! Mbps sem pedir keyframe. Nas pares só se pede um keyframe, e o bitrate fica.

use std::time::Duration;

pub const TARGET_HEIGHT: u32 = 1080;

/// Altura escolhida no app (720p ou 1080p). Ausente ou desconhecida cai no padrão de 1080.
pub fn target_height_from_choice(height: Option<u32>) -> u32 {
    match height {
        Some(720) => 720,
        _ => TARGET_HEIGHT,
    }
}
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
    /// Captura, converte e codifica só quadro novo; envia pelo str0m a um navegador.
    WebRtc,
    /// Igual à etapa webrtc, numa sala real da Telinha. O espectador é o site.
    Sala,
}

impl Stage {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "captura" => Ok(Self::Capture),
            "conversao" => Ok(Self::Convert),
            "completo" => Ok(Self::Full),
            "webrtc" => Ok(Self::WebRtc),
            "sala" => Ok(Self::Sala),
            other => Err(format!(
                "--etapa aceita captura, conversao, completo, webrtc ou sala, recebeu {other}"
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Capture => "captura",
            Self::Convert => "conversao",
            Self::Full => "completo",
            Self::WebRtc => "webrtc",
            Self::Sala => "sala",
        }
    }

    /// Encode ao vivo pelo str0m: a página local ou a sala da Telinha.
    pub fn media(self) -> bool {
        matches!(self, Self::WebRtc | Self::Sala)
    }
}

/// Porta HTTP padrão da etapa `webrtc`.
pub const DEFAULT_PORT: u16 = 8080;

/// Sinalização da etapa `sala`: o mesmo Render que a Vercel usa.
pub const DEFAULT_SIGNAL: &str = "wss://telinha-do-botecao.onrender.com";

/// Bitrate padrão do Opus em kbps: o teto da Telinha (`maxaveragebitrate=192000`).
pub const DEFAULT_AUDIO_KBPS: u32 = 192;
/// Faixa do libopus para estéreo.
pub const MIN_AUDIO_KBPS: u32 = 6;
pub const MAX_AUDIO_KBPS: u32 = 510;

/// De onde vem o áudio da etapa `webrtc`. Sem `--audio`, não há áudio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioSource {
    /// Loopback do dispositivo de saída padrão do Windows.
    System,
    /// Tela inteira: loopback do sistema, sem o som deste app.
    Monitor,
    /// Janela: só o processo dono da janela escolhida no seletor.
    Window(u32),
    /// Sem captura: o Opus e a linha do tempo seguem mandando silêncio, para o áudio
    /// continuar negociado e uma troca de fonte depois entrar no mesmo fluxo.
    Muted,
}

impl AudioSource {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "sistema" => Ok(Self::System),
            other => Err(format!("--audio aceita sistema, recebeu {other}")),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::System => "sistema",
            Self::Monitor => "tela",
            Self::Window(_) => "janela",
            Self::Muted => "mudo",
        }
    }
}

/// Como a etapa `captura` consome cada quadro do WGC.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureMode {
    /// Padrão: cria o `Gpu` e solta o quadro sem tocar nele.
    Plain,
    /// `--sem-gpu-extra`: não cria o `Gpu` e solta o quadro na hora, sem cópia.
    NoExtraGpu,
    /// `--captura-igual-ao-app`: o caminho do `capture.rs`. Sem `Gpu`, descarte por
    /// ritmo, `frame.buffer()` (staging, `CopyResource`, `Map`) e cópia para um buffer só.
    LikeApp,
}

impl CaptureMode {
    pub fn name(self) -> &'static str {
        match self {
            Self::Plain => "padrao",
            Self::NoExtraGpu => "sem-gpu-extra",
            Self::LikeApp => "igual-ao-app",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunConfig {
    pub seconds: u64,
    /// `--segundos` veio na linha de comando. Sem ele, a etapa `webrtc` roda até o Ctrl+C.
    pub seconds_explicit: bool,
    pub vbv_ms: u64,
    pub stage: Stage,
    pub capture_mode: CaptureMode,
    /// Trecho do título da janela a capturar. `None` captura o monitor primário.
    pub window: Option<String>,
    /// Porta HTTP da etapa `webrtc`.
    pub port: u16,
    /// Áudio da etapa `webrtc`. `None` mantém a etapa só com vídeo.
    pub audio: Option<AudioSource>,
    /// Bitrate do Opus em kbps (`--audio-kbps`). Só vale com `--audio`.
    pub audio_kbps: u32,
    /// `--bitrate-fixo N`: desliga a adaptação e fixa o alvo do encoder (Mbps → bps).
    /// Só vale com `--etapa webrtc` ou `--etapa sala`.
    pub fixed_bitrate_bps: Option<i64>,
    /// `--sinal` da etapa `sala`. O padrão é o Render da produção.
    pub signal: String,
    /// Sala que o app já abriu. `None` cria uma sala nova, como a prova de conceito.
    pub room_code: Option<String>,
    /// Apelido de quem transmite, quando a sala já existe.
    pub nickname: String,
    /// clientId do app que já está na sala. O encode não vira outra pessoa.
    pub client_id: String,
    /// Senha da sala, só quando ela é privada.
    pub password: Option<String>,
    /// O app já está na sala. A sinalização sai pelo socket dele, sem outro participante.
    pub app_bridge: bool,
    /// Quem comprime o vídeo. O áudio e a sinalização não mudam.
    pub encoder: VideoEncoderKind,
    /// `--mft-indice`. `None` escolhe o MFT da GPU que captura.
    pub mft_index: Option<usize>,
    /// `--mft-listar`: lista os MFTs H.264 de hardware e sai.
    pub mft_list: bool,
    /// `--teste-troca-bitrate`: 10 s alternando 4 e 8 Mbps, mais 2 s parados, sem captura.
    pub bitrate_switch_test: bool,
    /// `--mft-modo`. `None` mantém PeakConstrainedVBR com pico em 10 Mbps.
    /// Só no teste de troca, com `--encoder mf`.
    pub mft_mode: Option<u32>,
    /// `--teste-conteudo`. O padrão é o detalhe fino.
    pub test_content: TestContent,
    /// Modo de FPS da transmissão nativa (automático ou fixo).
    pub fps_mode: super::fps_controller::FpsMode,
    /// Teto de altura do vídeo enviado (720 ou 1080).
    pub target_height: u32,
}

/// Conteúdo sintético do `--teste-troca-bitrate`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TestContent {
    /// Listras finas e ruído moderado.
    Detalhe,
    /// Gradiente suave rolando. Precisa de bem menos que 4 Mbps.
    Facil,
}

impl TestContent {
    pub fn name(self) -> &'static str {
        match self {
            Self::Detalhe => "detalhe",
            Self::Facil => "facil",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "detalhe" => Ok(Self::Detalhe),
            "facil" => Ok(Self::Facil),
            _ => Err("--teste-conteudo aceita detalhe ou facil".into()),
        }
    }
}

/// Modos de `CODECAPI_AVEncCommonRateControlMode` que o teste de troca aceita.
pub fn parse_mft_mode(value: &str) -> Result<u32, String> {
    let mode: u32 = value
        .parse()
        .map_err(|_| format!("--mft-modo precisa de um inteiro, recebeu {value}"))?;
    match mode {
        0 | 1 | 2 | 4 | 5 | 6 => Ok(mode),
        _ => Err(
            "--mft-modo aceita 0 (CBR), 1 (PeakConstrainedVBR), 2 (UnconstrainedVBR), 4 (LowDelayVBR), 5 (GlobalVBR) ou 6 (GlobalLowDelayVBR)"
                .into(),
        ),
    }
}

/// Encoder de vídeo da etapa webrtc e do teste de troca.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoEncoderKind {
    /// Na etapa webrtc: NVENC direto se a captura for NVIDIA e a DLL abrir; senão Media Foundation.
    Auto,
    Ffmpeg,
    Mf,
    Nvenc,
}

impl VideoEncoderKind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Ffmpeg => "ffmpeg",
            Self::Mf => "mf",
            Self::Nvenc => "nvenc",
        }
    }

    /// Subida a cada 3 s. O FFmpeg continua a cada 10 s porque cada troca solta um IDR.
    pub fn short_rise(self) -> bool {
        matches!(self, Self::Mf | Self::Nvenc)
    }
}

pub fn adapter_is_nvidia(adapter: &str) -> bool {
    adapter.to_ascii_lowercase().contains("nvidia")
}

/// `--encoder auto`. `dll_error` é `None` quando `nvEncodeAPI64.dll` abriu.
pub fn choose_auto_encoder(adapter: &str, dll_error: Option<&str>) -> (VideoEncoderKind, String) {
    if adapter_is_nvidia(adapter) {
        match dll_error {
            None => (
                VideoEncoderKind::Nvenc,
                format!("adaptador \"{adapter}\" é NVIDIA e nvEncodeAPI64.dll abriu"),
            ),
            Some(err) => (
                VideoEncoderKind::Mf,
                format!(
                    "adaptador \"{adapter}\" é NVIDIA, mas nvEncodeAPI64.dll não abriu ({err})"
                ),
            ),
        }
    } else {
        (
            VideoEncoderKind::Mf,
            format!("adaptador \"{adapter}\" não é NVIDIA"),
        )
    }
}

impl Default for RunConfig {
    fn default() -> Self {
        Self {
            seconds: 30,
            seconds_explicit: false,
            vbv_ms: 1000,
            stage: Stage::Full,
            capture_mode: CaptureMode::Plain,
            window: None,
            port: DEFAULT_PORT,
            audio: None,
            audio_kbps: DEFAULT_AUDIO_KBPS,
            fixed_bitrate_bps: None,
            encoder: VideoEncoderKind::Auto,
            mft_index: None,
            mft_list: false,
            bitrate_switch_test: false,
            mft_mode: None,
            test_content: TestContent::Detalhe,
            signal: DEFAULT_SIGNAL.to_string(),
            room_code: None,
            nickname: String::new(),
            client_id: String::new(),
            password: None,
            app_bridge: false,
            fps_mode: super::fps_controller::FpsMode::Auto,
            target_height: TARGET_HEIGHT,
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

#[derive(Debug, Clone, PartialEq, Eq)]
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
    let mut like_app = false;
    let mut no_extra_gpu = false;
    let mut port_given = false;
    let mut audio_kbps_given = false;
    let mut fixed_given = false;
    let mut mft_mode_given = false;
    let mut content_given = false;
    let mut signal_given = false;
    let mut args = args.into_iter().peekable();
    while let Some(arg) = args.next() {
        match arg.as_ref() {
            "--help" | "-h" => return Ok(Cli::Help),
            "--segundos" => {
                config.seconds =
                    parse_positive(next_value(&mut args, "--segundos")?, "--segundos")?;
                config.seconds_explicit = true;
            }
            "--porta" => {
                config.port = parse_port(next_value(&mut args, "--porta")?)?;
                port_given = true;
            }
            "--vbv-ms" => {
                config.vbv_ms = parse_positive(next_value(&mut args, "--vbv-ms")?, "--vbv-ms")?;
            }
            "--audio" => {
                config.audio = Some(AudioSource::parse(&next_value(&mut args, "--audio")?)?);
            }
            "--audio-kbps" => {
                config.audio_kbps = parse_audio_kbps(next_value(&mut args, "--audio-kbps")?)?;
                audio_kbps_given = true;
            }
            "--bitrate-fixo" => {
                config.fixed_bitrate_bps = Some(crate::native_stream::rate::parse_fixed_mbps(&next_value(
                    &mut args,
                    "--bitrate-fixo",
                )?)?);
                fixed_given = true;
            }
            "--encoder" => {
                let value = args
                    .next()
                    .map(|value| value.as_ref().to_string())
                    .ok_or("--encoder precisa de auto, ffmpeg, mf ou nvenc")?;
                config.encoder = match value.as_str() {
                    "auto" => VideoEncoderKind::Auto,
                    "ffmpeg" => VideoEncoderKind::Ffmpeg,
                    "mf" => VideoEncoderKind::Mf,
                    "nvenc" => VideoEncoderKind::Nvenc,
                    _ => return Err("--encoder aceita auto, ffmpeg, mf ou nvenc".into()),
                };
            }
            "--mft-indice" => {
                config.mft_index = Some(
                    next_value(&mut args, "--mft-indice")?
                        .parse()
                        .map_err(|_| "--mft-indice precisa de um inteiro")?,
                );
            }
            "--mft-listar" => config.mft_list = true,
            "--teste-troca-bitrate" => config.bitrate_switch_test = true,
            "--mft-modo" => {
                config.mft_mode = Some(parse_mft_mode(&next_value(&mut args, "--mft-modo")?)?);
                mft_mode_given = true;
            }
            "--teste-conteudo" => {
                config.test_content =
                    TestContent::parse(&next_value(&mut args, "--teste-conteudo")?)?;
                content_given = true;
            }
            "--etapa" => {
                config.stage = Stage::parse(&next_value(&mut args, "--etapa")?)?;
            }
            "--sinal" => {
                config.signal = next_value(&mut args, "--sinal")?;
                signal_given = true;
            }
            "--janela" => {
                let title = next_value(&mut args, "--janela")?;
                if title.trim().is_empty() {
                    return Err("--janela precisa de um trecho de título não vazio".into());
                }
                config.window = Some(title);
            }
            "--captura-igual-ao-app" => like_app = true,
            "--sem-gpu-extra" => no_extra_gpu = true,
            other => {
                return Err(format!(
                    "argumento desconhecido: {other}. Use --segundos N, --vbv-ms N, --etapa captura|conversao|completo|webrtc|sala, --porta N, --sinal URL, --audio sistema, --audio-kbps N, --bitrate-fixo N, --encoder auto|ffmpeg|mf|nvenc, --mft-listar, --mft-indice N, --mft-modo N, --teste-troca-bitrate, --teste-conteudo detalhe|facil, --janela \"trecho\", --captura-igual-ao-app e --sem-gpu-extra."
                ));
            }
        }
    }
    if port_given && config.stage != Stage::WebRtc {
        return Err("--porta só vale com --etapa webrtc".into());
    }
    if signal_given && config.stage != Stage::Sala {
        return Err("--sinal só vale com --etapa sala".into());
    }
    if config.stage == Stage::Sala {
        crate::native_stream::signal::validate_signal_url(&config.signal)?;
    }
    if config.audio.is_some() && !config.stage.media() {
        return Err("--audio só vale com --etapa webrtc ou sala".into());
    }
    if audio_kbps_given && config.audio.is_none() {
        return Err("--audio-kbps só vale com --audio sistema".into());
    }
    if fixed_given && !config.stage.media() {
        return Err("--bitrate-fixo só vale com --etapa webrtc ou sala".into());
    }
    if config.mft_index.is_some() && config.encoder != VideoEncoderKind::Mf && !config.mft_list {
        return Err("--mft-indice só vale com --encoder mf".into());
    }
    if config.encoder == VideoEncoderKind::Mf
        && !config.stage.media()
        && !config.bitrate_switch_test
        && !config.mft_list
    {
        return Err("--encoder mf vale na etapa webrtc, na etapa sala ou com --teste-troca-bitrate".into());
    }
    if config.encoder == VideoEncoderKind::Nvenc
        && !config.stage.media()
        && !config.bitrate_switch_test
    {
        return Err("--encoder nvenc vale na etapa webrtc, na etapa sala ou com --teste-troca-bitrate".into());
    }
    if mft_mode_given && (config.encoder != VideoEncoderKind::Mf || !config.bitrate_switch_test) {
        return Err("--mft-modo só vale com --teste-troca-bitrate --encoder mf".into());
    }
    if content_given && !config.bitrate_switch_test {
        return Err("--teste-conteudo só vale com --teste-troca-bitrate".into());
    }
    if like_app && no_extra_gpu {
        return Err("--captura-igual-ao-app e --sem-gpu-extra não podem ser usadas juntas".into());
    }
    if like_app || no_extra_gpu {
        let flag = if like_app {
            "--captura-igual-ao-app"
        } else {
            "--sem-gpu-extra"
        };
        if config.stage != Stage::Capture {
            return Err(format!("{flag} só vale com --etapa captura"));
        }
        config.capture_mode = if like_app {
            CaptureMode::LikeApp
        } else {
            CaptureMode::NoExtraGpu
        };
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

fn parse_audio_kbps(value: String) -> Result<u32, String> {
    match value.parse::<u32>() {
        Ok(kbps) if (MIN_AUDIO_KBPS..=MAX_AUDIO_KBPS).contains(&kbps) => Ok(kbps),
        _ => Err(format!(
            "--audio-kbps precisa de um inteiro de {MIN_AUDIO_KBPS} a {MAX_AUDIO_KBPS}, recebeu {value}"
        )),
    }
}

fn parse_port(value: String) -> Result<u16, String> {
    match value.parse::<u16>() {
        Ok(0) | Err(_) => Err(format!(
            "--porta precisa de um inteiro de 1 a 65535, recebeu {value}"
        )),
        Ok(port) => Ok(port),
    }
}

pub fn help_text() -> &'static str {
    "encode-poc [--segundos N] [--vbv-ms N] [--etapa captura|conversao|completo|webrtc|sala]\n\
     \x20          [--porta N] [--sinal URL] [--audio sistema [--audio-kbps N]] [--bitrate-fixo N]\n\
     \x20          [--encoder auto|ffmpeg|mf|nvenc] [--mft-listar] [--mft-indice N] [--mft-modo N]\n\
     \x20          [--teste-troca-bitrate] [--teste-conteudo detalhe|facil]\n\
     \x20          [--janela \"trecho\"] [--captura-igual-ao-app | --sem-gpu-extra]\n\
     \n\
     Grava saida.h264 a partir do monitor primário (ou da janela de --janela).\n\
     --segundos N   duração a partir do primeiro quadro (padrão 30). O ciclo de fronteiras se repete.\n\
                    Nas etapas webrtc e sala, conta a partir do primeiro espectador; sem ele, roda até o Ctrl+C.\n\
     --vbv-ms N      buffer VBV em milissegundos (padrão 1000).\n\
     --etapa E      captura: só recebe os quadros do WGC. conversao: converte para NV12 e descarta.\n\
                    completo: converte, codifica e grava (padrão). Só o completo grava arquivo.\n\
                    webrtc: codifica só quadro novo e envia pelo str0m para um navegador.\n\
                    sala: o mesmo envio, numa sala real da Telinha. O espectador é o site.\n\
     --porta N      só com --etapa webrtc. Porta HTTP da página, em 127.0.0.1 e no IP da rede\n\
                    local (padrão 8080).\n\
     --sinal URL    só com --etapa sala. WebSocket de sinalização (padrão\n\
                    wss://telinha-do-botecao.onrender.com). Imprime o link do site.\n\
     --audio sistema\n\
                    só com --etapa webrtc ou sala. Envia o áudio do dispositivo de saída padrão do Windows\n\
                    (loopback, f32 48 kHz estéreo) como Opus (192 kbps por padrão). Sem a opção,\n\
                    só vídeo.\n\
     --audio-kbps N\n\
                    só com --audio. Bitrate do Opus em kbps (6 a 510, padrão 192), para testes A/B.\n\
                    O vídeo desconta esse valor mais uma folga de 2 kbps da estimativa de banda.\n\
     --bitrate-fixo N\n\
                    só com --etapa webrtc ou sala. Desliga a adaptação e fixa o alvo do encoder em N Mbps\n\
                    (2 a 10). Serve para medir se as trocas de bitrate (e os IDRs do FFmpeg) são a\n\
                    causa da queda de FPS em quem assiste.\n\
     --encoder auto|ffmpeg|mf|nvenc\n\
                    quem comprime o vídeo nas etapas webrtc e sala. O padrão é auto: NVENC direto se o\n\
                    adaptador da captura for NVIDIA e a nvEncodeAPI64.dll abrir; Media Foundation\n\
                    nos outros casos (AMD em PeakConstrainedVBR). ffmpeg só quando pedido. mf abre\n\
                    um MFT H.264 de hardware na GPU da captura; no webrtc, NVIDIA abre em CBR.\n\
                    nvenc chama a API do NVENC direto, sem FFmpeg, em VBR com teto. Só NVIDIA.\n\
                    mf e nvenc só nas etapas webrtc e sala, ou com --teste-troca-bitrate. Nas outras etapas\n\
                    o encode continua no FFmpeg.\n\
     --mft-listar   lista os MFTs H.264 de hardware (nome, fabricante, LUID e adaptador) e sai.\n\
     --mft-indice N só com --encoder mf. Força o MFT N da lista, mesmo que a GPU não seja a da\n\
                    captura. No teste de troca o device nasce nessa GPU. No webrtc, um LUID diferente\n\
                    do da captura é erro: a textura NV12 está na GPU que captura.\n\
     --mft-modo N   só com --teste-troca-bitrate --encoder mf. Modo de taxa do MFT:\n\
                    0 CBR, 1 PeakConstrainedVBR, 2 UnconstrainedVBR, 4 LowDelayVBR, 5 GlobalVBR,\n\
                    6 GlobalLowDelayVBR. Sem a opção, PeakConstrainedVBR com pico de 10 Mbps.\n\
     --teste-troca-bitrate\n\
                    10 s de conteúdo (300 quadros a 30 fps, sem esperar o relógio) alternando 4 e 8\n\
                    Mbps a cada 2 s (segundos 2, 4, 6 e 8) e mais 2 s de imagem parada. O keyframe\n\
                    sai nos segundos 1, 3, 5, 7 e 9, longe da troca. Sem captura e sem HTTP. O resumo\n\
                    traz o efetivo de cada faixa com e sem NAL de enchimento, os IDRs, idr_nas_trocas\n\
                    (meta 0) e idr_nos_pedidos (meta 5), o quadro parado, o atraso médio e quantos\n\
                    quadros ficaram no encoder.\n\
     --teste-conteudo detalhe|facil\n\
                    só com --teste-troca-bitrate. detalhe (padrão) é listra fina com ruído moderado.\n\
                    facil é um gradiente suave rolando, que precisa de bem menos que 4 Mbps.\n\
     --janela T     captura a janela visível cujo título contém T (sem diferenciar maiúsculas),\n\
                    em vez do monitor primário. Vale para todas as etapas. Sem achar, lista as\n\
                    janelas visíveis e sai com erro.\n\
     --captura-igual-ao-app\n\
                    só com --etapa captura. Replica o consumo de quadro do capture.rs: sem Gpu,\n\
                    descarte por ritmo (31,333 ms), frame.buffer() (textura staging nova,\n\
                    CopyResource e Map) e cópia a 1080p para um buffer único reaproveitado.\n\
     --sem-gpu-extra\n\
                    só com --etapa captura. Não cria o Gpu e solta o quadro na hora, sem cópia.\n\
                    Não combina com --captura-igual-ao-app.\n"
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

/// Blocos de 16×16 por quadro no H.264 nível 4.2, a 60 fps (`42e02a`, exigido pelos navegadores).
const LEVEL_42_BLOCKS: u32 = 8_704;

/// Ultrawide em 1080p: o maior quadro, na proporção da fonte, que ainda cabe no nível 4.2.
/// 2560×1080 vira 2274×960, 40% mais pontos que os 1920×810 da caixa 16:9.
fn ultrawide_size(src_w: u32, src_h: u32) -> Option<(u32, u32)> {
    let mut height = src_h.min(1080);
    while height >= 2 {
        let width = even_dim((u64::from(src_w) * u64::from(height) / u64::from(src_h)) as u32);
        if width.div_ceil(16) * height.div_ceil(16) <= LEVEL_42_BLOCKS {
            return (width >= 2).then_some((width, height));
        }
        height -= 2;
    }
    None
}

/// Caixa 16:9 de `target_height`, sem esticar: 2560×1080 em 720p vira 1280×540.
/// Em 1080p, tela mais larga que 16:9 usa o limite do nível 4.2 (`ultrawide_size`).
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
    if max_h == 1080 && src_w * 9 > src_h * 16 {
        if let Some(size) = ultrawide_size(src_w, src_h) {
            return size;
        }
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

/// Cabeçalho do pacote do app: largura, altura e sequência, cada um `u32`.
const APP_HEADER_LEN: usize = 12;

/// Mesma cópia de `pack_live_frame` do `capture.rs`: cabeçalho de 12 bytes, depois o BGRA8
/// sem folga, na caixa 16:9 de `target_height`. `dest` é reaproveitado entre os quadros.
pub fn pack_like_app(
    src: &[u8],
    src_width: u32,
    src_height: u32,
    row_pitch: u32,
    target_height: u32,
    dest: &mut Vec<u8>,
) -> Result<(u32, u32), String> {
    if src_width < 2 || src_height < 2 {
        return Err("quadro pequeno demais".into());
    }
    let pitch = row_pitch as usize;
    let tight = src_width as usize * 4;
    if pitch < tight {
        return Err("passo de linha inválido".into());
    }
    let need = (src_height as usize - 1)
        .checked_mul(pitch)
        .and_then(|offset| offset.checked_add(tight))
        .ok_or("quadro grande demais")?;
    if src.len() < need {
        return Err("buffer de vídeo curto".into());
    }
    let (dst_w, dst_h) = output_size(src_width, src_height, target_height);
    let pixels = (dst_w as usize)
        .checked_mul(dst_h as usize)
        .and_then(|count| count.checked_mul(4))
        .ok_or("quadro grande demais")?;
    dest.clear();
    dest.reserve(APP_HEADER_LEN + pixels);
    dest.extend_from_slice(&dst_w.to_le_bytes());
    dest.extend_from_slice(&dst_h.to_le_bytes());
    dest.extend_from_slice(&0u32.to_le_bytes());
    let src_w = even_dim(src_width);
    let src_h = even_dim(src_height);
    if dst_w == src_w && dst_h == src_h {
        let row_bytes = src_w as usize * 4;
        if pitch == row_bytes {
            dest.extend_from_slice(&src[..row_bytes * src_h as usize]);
        } else {
            for y in 0..src_h as usize {
                let start = y * pitch;
                dest.extend_from_slice(&src[start..start + row_bytes]);
            }
        }
    } else {
        let start = dest.len();
        dest.resize(start + pixels, 0);
        let out = &mut dest[start..];
        for y in 0..dst_h {
            let sy = (u64::from(y) * u64::from(src_h) / u64::from(dst_h)) as usize;
            let src_row = &src[sy * pitch..];
            let dst_row = &mut out[(y as usize) * (dst_w as usize) * 4..];
            for x in 0..dst_w {
                let sx = (u64::from(x) * u64::from(src_w) / u64::from(dst_w)) as usize;
                dst_row[(x as usize) * 4..(x as usize) * 4 + 4]
                    .copy_from_slice(&src_row[sx * 4..sx * 4 + 4]);
            }
        }
    }
    Ok((dst_w, dst_h))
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

    fn run(args: &[&str]) -> Result<RunConfig, String> {
        match parse_cli(args.iter().copied())? {
            Cli::Run(config) => Ok(config),
            Cli::Help => Err("ajuda".into()),
        }
    }

    #[test]
    fn capture_flags_default_to_plain_and_the_monitor() {
        let config = run(&["--etapa", "captura"]).unwrap();
        assert_eq!(config.capture_mode, CaptureMode::Plain);
        assert_eq!(config.window, None);
        assert_eq!(run(&[]).unwrap().capture_mode, CaptureMode::Plain);
    }

    #[test]
    fn like_app_and_no_extra_gpu_need_the_capture_stage() {
        let config = run(&["--etapa", "captura", "--captura-igual-ao-app"]).unwrap();
        assert_eq!(config.capture_mode, CaptureMode::LikeApp);
        let config = run(&["--sem-gpu-extra", "--etapa", "captura"]).unwrap();
        assert_eq!(config.capture_mode, CaptureMode::NoExtraGpu);
        for stage in ["conversao", "completo"] {
            assert!(run(&["--etapa", stage, "--captura-igual-ao-app"]).is_err());
            assert!(run(&["--etapa", stage, "--sem-gpu-extra"]).is_err());
        }
        assert!(run(&["--captura-igual-ao-app"]).is_err());
        assert!(run(&["--sem-gpu-extra"]).is_err());
    }

    #[test]
    fn like_app_and_no_extra_gpu_exclude_each_other() {
        let both = [
            "--etapa",
            "captura",
            "--captura-igual-ao-app",
            "--sem-gpu-extra",
        ];
        assert!(run(&both).is_err());
        let reversed = [
            "--sem-gpu-extra",
            "--etapa",
            "captura",
            "--captura-igual-ao-app",
        ];
        assert!(run(&reversed).is_err());
    }

    #[test]
    fn window_works_in_every_stage_and_with_the_capture_flags() {
        for stage in ["captura", "conversao", "completo"] {
            let config = run(&["--etapa", stage, "--janela", "Delta Force"]).unwrap();
            assert_eq!(config.window.as_deref(), Some("Delta Force"));
        }
        let config = run(&[
            "--etapa",
            "captura",
            "--janela",
            "jogo",
            "--captura-igual-ao-app",
        ])
        .unwrap();
        assert_eq!(config.window.as_deref(), Some("jogo"));
        assert_eq!(config.capture_mode, CaptureMode::LikeApp);
        let config = run(&["--etapa", "captura", "--janela", "jogo", "--sem-gpu-extra"]).unwrap();
        assert_eq!(config.capture_mode, CaptureMode::NoExtraGpu);
        assert!(run(&["--janela"]).is_err());
        assert!(run(&["--janela", "  "]).is_err());
    }

    #[test]
    fn help_mentions_the_new_flags() {
        let help = help_text();
        for flag in [
            "--janela",
            "--captura-igual-ao-app",
            "--sem-gpu-extra",
            "--porta",
            "webrtc",
        ] {
            assert!(help.contains(flag), "{flag}");
        }
    }

    #[test]
    fn webrtc_stage_reads_the_port_and_defaults_to_8080() {
        let config = run(&["--etapa", "webrtc"]).unwrap();
        assert_eq!(config.stage, Stage::WebRtc);
        assert_eq!(Stage::WebRtc.name(), "webrtc");
        assert_eq!(config.port, DEFAULT_PORT);
        let config = run(&["--porta", "9000", "--etapa", "webrtc"]).unwrap();
        assert_eq!(config.port, 9000);
        let config = run(&["--etapa", "webrtc", "--porta", "65535"]).unwrap();
        assert_eq!(config.port, 65535);
    }

    #[test]
    fn port_must_be_valid_and_only_with_webrtc() {
        for bad in ["0", "65536", "70000", "abc", "-1"] {
            assert!(
                run(&["--etapa", "webrtc", "--porta", bad]).is_err(),
                "{bad}"
            );
        }
        assert!(run(&["--etapa", "webrtc", "--porta"]).is_err());
        for stage in ["captura", "conversao", "completo"] {
            assert!(
                run(&["--etapa", stage, "--porta", "9000"]).is_err(),
                "{stage}"
            );
        }
        assert!(run(&["--porta", "9000"]).is_err());
    }

    #[test]
    fn webrtc_keeps_window_and_vbv_and_refuses_the_capture_flags() {
        let config = run(&["--etapa", "webrtc", "--janela", "jogo", "--vbv-ms", "300"]).unwrap();
        assert_eq!(config.window.as_deref(), Some("jogo"));
        assert_eq!(config.vbv_ms, 300);
        assert!(run(&["--etapa", "webrtc", "--captura-igual-ao-app"]).is_err());
        assert!(run(&["--etapa", "webrtc", "--sem-gpu-extra"]).is_err());
    }

    #[test]
    fn fixed_bitrate_only_with_webrtc_and_stays_in_range() {
        let config = run(&["--etapa", "webrtc", "--bitrate-fixo", "6"]).unwrap();
        assert_eq!(config.fixed_bitrate_bps, Some(6_000_000));
        assert!(run(&["--etapa", "completo", "--bitrate-fixo", "6"]).is_err());
        assert!(run(&["--bitrate-fixo", "6"]).is_err());
        for bad in ["1", "25", "0", "x"] {
            assert!(
                run(&["--etapa", "webrtc", "--bitrate-fixo", bad]).is_err(),
                "{bad}"
            );
        }
        assert!(help_text().contains("--bitrate-fixo"));
    }

    #[test]
    fn encoder_flags_stay_with_webrtc_or_the_switch_test() {
        let config = run(&["--etapa", "webrtc", "--encoder", "mf"]).unwrap();
        assert_eq!(config.encoder, VideoEncoderKind::Mf);
        let config = run(&["--teste-troca-bitrate", "--encoder", "ffmpeg"]).unwrap();
        assert!(config.bitrate_switch_test);
        assert_eq!(config.encoder, VideoEncoderKind::Ffmpeg);
        let config = run(&["--mft-listar"]).unwrap();
        assert!(config.mft_list);
        let config = run(&[
            "--encoder",
            "mf",
            "--mft-indice",
            "1",
            "--teste-troca-bitrate",
        ])
        .unwrap();
        assert_eq!(config.mft_index, Some(1));
        assert!(run(&["--mft-indice", "0"]).is_err());
        assert!(run(&["--etapa", "completo", "--encoder", "mf"]).is_err());
        let config = run(&["--etapa", "webrtc", "--encoder", "nvenc"]).unwrap();
        assert_eq!(config.encoder, VideoEncoderKind::Nvenc);
        let config = run(&["--teste-troca-bitrate", "--encoder", "nvenc"]).unwrap();
        assert_eq!(config.encoder, VideoEncoderKind::Nvenc);
        assert!(run(&["--etapa", "completo", "--encoder", "nvenc"]).is_err());
        assert!(run(&[
            "--teste-troca-bitrate",
            "--encoder",
            "nvenc",
            "--mft-modo",
            "0"
        ])
        .is_err());
        assert!(run(&["--encoder", "nvenc", "--mft-indice", "0"]).is_err());
        assert!(run(&["--encoder", "x"]).is_err());
        let config = run(&["--etapa", "webrtc"]).unwrap();
        assert_eq!(config.encoder, VideoEncoderKind::Auto);
        let config = run(&["--etapa", "webrtc", "--encoder", "auto"]).unwrap();
        assert_eq!(config.encoder, VideoEncoderKind::Auto);
        let (kind, reason) = choose_auto_encoder("NVIDIA GeForce RTX 3070 Ti", None);
        assert_eq!(kind, VideoEncoderKind::Nvenc);
        assert!(reason.contains("nvEncodeAPI64.dll abriu"), "{reason}");
        let (kind, reason) = choose_auto_encoder("NVIDIA GeForce RTX 3070 Ti", Some("não achei"));
        assert_eq!(kind, VideoEncoderKind::Mf);
        assert!(reason.contains("não abriu"), "{reason}");
        let (kind, reason) = choose_auto_encoder("AMD Radeon(TM) Graphics", None);
        assert_eq!(kind, VideoEncoderKind::Mf);
        assert!(reason.contains("não é NVIDIA"), "{reason}");
        assert!(!adapter_is_nvidia("AMD Radeon(TM) Graphics"));
        assert!(help_text().contains("--teste-troca-bitrate"));
    }

    #[test]
    fn the_switch_test_reads_mft_mode_and_content() {
        let config = run(&[
            "--teste-troca-bitrate",
            "--encoder",
            "mf",
            "--mft-modo",
            "0",
            "--teste-conteudo",
            "facil",
        ])
        .unwrap();
        assert_eq!(config.mft_mode, Some(0));
        assert_eq!(config.test_content, TestContent::Facil);
        let config = run(&["--teste-troca-bitrate", "--teste-conteudo", "detalhe"]).unwrap();
        assert_eq!(config.test_content, TestContent::Detalhe);
        assert_eq!(config.mft_mode, None);
        for bad in ["3", "7", "x"] {
            assert!(
                run(&[
                    "--teste-troca-bitrate",
                    "--encoder",
                    "mf",
                    "--mft-modo",
                    bad
                ])
                .is_err(),
                "{bad}"
            );
        }
        assert!(run(&[
            "--teste-troca-bitrate",
            "--encoder",
            "ffmpeg",
            "--mft-modo",
            "0"
        ])
        .is_err());
        assert!(run(&["--etapa", "webrtc", "--encoder", "mf", "--mft-modo", "0"]).is_err());
        assert!(run(&["--teste-conteudo", "facil"]).is_err());
        assert!(run(&["--teste-troca-bitrate", "--teste-conteudo", "ruido"]).is_err());
        assert!(help_text().contains("--mft-modo"));
        assert!(help_text().contains("--teste-conteudo"));
    }

    #[test]
    fn seconds_explicit_tracks_the_flag() {
        let config = run(&["--etapa", "webrtc"]).unwrap();
        assert!(!config.seconds_explicit);
        assert_eq!(config.seconds, 30);
        let config = run(&["--etapa", "webrtc", "--segundos", "90"]).unwrap();
        assert!(config.seconds_explicit);
        assert_eq!(config.seconds, 90);
    }

    #[test]
    fn pack_like_app_reuses_one_buffer_and_matches_the_app_layout() {
        // 4x4 nativo com folga de linha: 16 bytes úteis, passo 20.
        let mut src = vec![0xEEu8; 20 * 4];
        for y in 0..4usize {
            for x in 0..16usize {
                src[y * 20 + x] = (y * 16 + x) as u8;
            }
        }
        let mut packed = Vec::new();
        let size = pack_like_app(&src, 4, 4, 20, 0, &mut packed).unwrap();
        assert_eq!(size, (4, 4));
        assert_eq!(packed.len(), APP_HEADER_LEN + 4 * 4 * 4);
        assert_eq!(&packed[..4], &4u32.to_le_bytes());
        assert_eq!(&packed[APP_HEADER_LEN..APP_HEADER_LEN + 16], &src[..16]);
        assert_eq!(
            &packed[APP_HEADER_LEN + 16..APP_HEADER_LEN + 32],
            &src[20..36]
        );

        let address = packed.as_ptr();
        let capacity = packed.capacity();
        pack_like_app(&src, 4, 4, 20, 0, &mut packed).unwrap();
        assert_eq!(packed.as_ptr(), address);
        assert_eq!(packed.capacity(), capacity);

        // Reduz 2560x1080 para a tamanho do nível 4.2.
        let wide = vec![7u8; 2560 * 1080 * 4];
        let size = pack_like_app(&wide, 2560, 1080, 2560 * 4, 1080, &mut packed).unwrap();
        assert_eq!(size, (2274, 960));
        assert_eq!(packed.len(), APP_HEADER_LEN + 2274 * 960 * 4);
        assert!(pack_like_app(&src[..10], 4, 4, 20, 0, &mut packed).is_err());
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
        assert_eq!(output_size(2560, 1080, 1080), (2274, 960));
        assert_eq!(output_size(2560, 1080, 720), (1280, 540));
        assert_eq!(output_size(1920, 1080, target_height_from_choice(Some(720))), (1280, 720));
        assert_eq!(output_size(1920, 1080, target_height_from_choice(Some(1080))), (1920, 1080));
        assert_eq!(target_height_from_choice(None), TARGET_HEIGHT);
        assert_eq!(target_height_from_choice(Some(0)), TARGET_HEIGHT);
        assert_eq!(output_size(1920, 1080, 1080), (1920, 1080));
        assert_eq!(output_size(1280, 720, 0), (1280, 720));
        assert_eq!(output_size(3440, 1440, 1080), (2292, 960));
        assert_eq!(output_size(2560, 1440, 1080), (1920, 1080));
        assert_eq!(output_size(3840, 2160, 1080), (1920, 1080));
    }

    #[test]
    fn ultrawide_cabe_no_nivel_42_e_mantem_a_proporcao() {
        for (w, h) in [(2560, 1080), (3440, 1440), (3840, 1600), (3840, 1080), (5120, 1440), (2560, 1400)] {
            let (dw, dh) = output_size(w, h, 1080);
            assert!(dw.div_ceil(16) * dh.div_ceil(16) <= 8_704, "{w}x{h} -> {dw}x{dh}");
            assert!(dw % 2 == 0 && dh % 2 == 0 && dw <= w && dh <= h);
            let error = (f64::from(dw) / f64::from(dh)) / (f64::from(w) / f64::from(h)) - 1.0;
            assert!(error.abs() < 0.002, "{w}x{h} -> {dw}x{dh}");
        }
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

    #[test]
    fn audio_is_off_unless_asked_and_only_reads_sistema() {
        assert_eq!(run(&["--etapa", "webrtc"]).unwrap().audio, None);
        assert_eq!(run(&[]).unwrap().audio, None);
        let config = run(&["--etapa", "webrtc", "--audio", "sistema"]).unwrap();
        assert_eq!(config.audio, Some(AudioSource::System));
        assert_eq!(AudioSource::System.name(), "sistema");
        assert!(run(&["--etapa", "webrtc", "--audio", "microfone"]).is_err());
        assert!(run(&["--etapa", "webrtc", "--audio"]).is_err());
    }

    #[test]
    fn audio_kbps_defaults_to_192_and_needs_audio() {
        assert_eq!(DEFAULT_AUDIO_KBPS, 192);
        assert_eq!(
            run(&["--etapa", "webrtc", "--audio", "sistema"])
                .unwrap()
                .audio_kbps,
            192
        );
        let config = run(&[
            "--etapa",
            "webrtc",
            "--audio",
            "sistema",
            "--audio-kbps",
            "96",
        ])
        .unwrap();
        assert_eq!(config.audio_kbps, 96);
        // Em qualquer ordem.
        let config = run(&[
            "--audio-kbps",
            "128",
            "--etapa",
            "webrtc",
            "--audio",
            "sistema",
        ])
        .unwrap();
        assert_eq!(config.audio_kbps, 128);
        // Sem --audio não há áudio para ajustar.
        assert!(run(&["--etapa", "webrtc", "--audio-kbps", "96"]).is_err());
        for bad in ["0", "5", "511", "abc", "-1", "1.5"] {
            assert!(
                run(&[
                    "--etapa",
                    "webrtc",
                    "--audio",
                    "sistema",
                    "--audio-kbps",
                    bad
                ])
                .is_err(),
                "{bad}"
            );
        }
        assert!(run(&["--etapa", "webrtc", "--audio", "sistema", "--audio-kbps"]).is_err());
        assert!(help_text().contains("--audio-kbps"));
    }

    #[test]
    fn audio_needs_the_webrtc_stage() {
        for stage in ["captura", "conversao", "completo"] {
            assert!(
                run(&["--etapa", stage, "--audio", "sistema"]).is_err(),
                "{stage}"
            );
        }
        assert!(run(&["--audio", "sistema"]).is_err());
        assert!(help_text().contains("--audio sistema"));
    }

    #[test]
    fn sala_uses_the_render_socket_and_keeps_the_webrtc_encoder_flags() {
        let config = run(&["--etapa", "sala"]).unwrap();
        assert_eq!(config.stage, Stage::Sala);
        assert_eq!(config.stage.name(), "sala");
        assert!(config.stage.media());
        assert_eq!(config.signal, DEFAULT_SIGNAL);
        let config = run(&[
            "--etapa",
            "sala",
            "--sinal",
            "ws://127.0.0.1:4000",
            "--audio",
            "sistema",
            "--encoder",
            "nvenc",
            "--bitrate-fixo",
            "4",
        ])
        .unwrap();
        assert_eq!(config.signal, "ws://127.0.0.1:4000");
        assert_eq!(config.encoder, VideoEncoderKind::Nvenc);
        assert_eq!(config.fixed_bitrate_bps, Some(4_000_000));
        assert!(config.audio.is_some());
        assert!(run(&["--etapa", "sala", "--porta", "9000"]).is_err());
        assert!(run(&["--etapa", "webrtc", "--sinal", "wss://exemplo"]).is_err());
        assert!(run(&["--etapa", "sala", "--sinal", "https://exemplo"]).is_err());
        assert!(help_text().contains("--sinal"));
        assert!(help_text().contains("sala"));
    }
}
