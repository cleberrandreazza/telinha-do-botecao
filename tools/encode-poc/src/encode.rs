//! H.264 por hardware no device D3D11 da captura. Sem libx264 e sem encoder de software.

use std::ffi::{CStr, CString};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::os::raw::{c_char, c_void};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use parking_lot::lock_api::RawMutex as RawMutexApi;
use parking_lot::{Mutex, RawMutex};
use windows::core::Interface;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Texture2D, D3D11_BIND_RENDER_TARGET, D3D11_BIND_VIDEO_ENCODER,
};

use crate::convert::Gpu;
use crate::schedule::{extradata_to_annexb, license_is_gpl, vbv_bits};

static RECONFIG_FAILED: AtomicBool = AtomicBool::new(false);
static LOG_PREFIX: Mutex<i32> = Mutex::new(1);

/// Zero pede texturas NV12 individuais. Um pool fixo vira array texture, e a
/// NVIDIA recusa NV12 com ArraySize maior que 1 (E_INVALIDARG).
const POOL: i32 = 0;
const GOP: i32 = 65_535;

pub struct EncodedFrame {
    pub bytes: u64,
    pub key: bool,
    pub encode_ms: f64,
    pub reconfigure_ok: bool,
    pub had_packet: bool,
    /// Annex B dos pacotes deste quadro. Só com `Output::Memory`; vazio com arquivo.
    pub data: Vec<u8>,
    /// QP médio do quadro, quando o encoder põe isso no pacote. `None` se não expôs.
    pub qp: Option<i32>,
    /// Tempo entre o envio do quadro e a saída. O Media Foundation e o NVENC direto preenchem.
    pub mft_delay_ms: Option<f64>,
    /// Quadros dentro do encoder ao devolver este. 2 se o MFT pediu outro antes de sair.
    /// O NVENC direto marca 1.
    pub mft_depth: Option<u32>,
}

enum Input<'a> {
    Slot(usize),
    Texture(&'a ID3D11Texture2D),
}

pub enum FrameAction {
    None,
    /// Escreve o bitrate no contexto já aberto. Não marca o quadro como I.
    Bitrate {
        bps: i64,
        vbv_ms: u64,
    },
    /// Pede um quadro I. Não altera o bitrate.
    Keyframe,
    /// Escreve o bitrate e pede um quadro I no mesmo quadro.
    BitrateKeyframe {
        bps: i64,
        vbv_ms: u64,
    },
}

/// Perfil H.264 pedido ao encoder. Só High: Constrained High continua em High, porque o
/// fluxo já sai sem B-frames e os `constraint_set` são marcados no SPS depois. Um fluxo
/// só serve a quem negociou 64001f e a quem negociou 640c1f.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum H264EncodeProfile {
    High,
}

impl H264EncodeProfile {
    pub fn nvenc_name(self) -> &'static str {
        match self {
            Self::High => "high",
        }
    }

    fn av_profile(self) -> i32 {
        match self {
            Self::High => ffi::AV_PROFILE_H264_HIGH,
        }
    }
}

/// Para onde vão os pacotes.
pub enum Output<'a> {
    /// Grava Annex B no arquivo, com o extradata na frente.
    File(&'a str),
    /// Devolve os pacotes de cada quadro em `EncodedFrame::data`. Sem
    /// `AV_CODEC_FLAG_GLOBAL_HEADER`, o NVENC repete SPS e PPS em cada IDR.
    Memory,
}

enum Sink {
    File(BufWriter<File>),
    Memory(Vec<u8>),
}

impl Sink {
    fn write_all(&mut self, data: &[u8]) -> std::io::Result<()> {
        match self {
            Self::File(file) => file.write_all(data),
            Self::Memory(buffer) => {
                buffer.extend_from_slice(data);
                Ok(())
            }
        }
    }

    fn take(&mut self) -> Vec<u8> {
        match self {
            Self::File(_) => Vec::new(),
            Self::Memory(buffer) => std::mem::take(buffer),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Self::File(file) => file.flush(),
            Self::Memory(_) => Ok(()),
        }
    }
}

pub struct Encoder {
    ctx: *mut ffi::AVCodecContext,
    frames: *mut ffi::AVBufferRef,
    qsv_frames: *mut ffi::AVBufferRef,
    qsv_device: *mut ffi::AVBufferRef,
    /// Segura o device D3D11VA e o mutex. O `Drop` do codec roda antes deste campo.
    #[allow(dead_code)]
    device: HwDevice,
    name: String,
    profile: H264EncodeProfile,
    width: u32,
    height: u32,
    pts: i64,
    sink: Sink,
    wrote_header: bool,
}

struct HwDevice {
    reference: *mut ffi::AVBufferRef,
    _lock: Arc<RawMutex>,
}

struct Scratch {
    ctx: *mut ffi::AVCodecContext,
    frames: *mut ffi::AVBufferRef,
    qsv_device: *mut ffi::AVBufferRef,
    qsv_frames: *mut ffi::AVBufferRef,
}

pub fn ensure_lgpl() -> Result<String, String> {
    ffmpeg_next::init().map_err(|err| format!("ffmpeg init: {err}"))?;
    install_log();
    unsafe {
        let license = CStr::from_ptr(ffi::avcodec_license())
            .to_string_lossy()
            .into_owned();
        if license_is_gpl(&license) {
            return Err(format!(
                "FFmpeg com licença GPL ({license}). O projeto é MIT: use uma build LGPL, sem x264."
            ));
        }
        let x264 = CString::new("libx264").expect("nome constante");
        if !ffi::avcodec_find_encoder_by_name(x264.as_ptr()).is_null() {
            return Err(
                "esta build do FFmpeg inclui libx264 (GPL). Use uma build LGPL, sem x264.".into(),
            );
        }
        Ok(license)
    }
}

pub fn install_log() {
    unsafe {
        ffi::av_log_set_level(ffi::AV_LOG_VERBOSE);
        ffi::av_log_set_callback(Some(log_callback));
    }
}

impl Encoder {
    pub fn open(
        gpu: &Gpu,
        width: u32,
        height: u32,
        bitrate: i64,
        vbv_ms: u64,
        output: Output<'_>,
        profile: H264EncodeProfile,
    ) -> Result<Self, String> {
        let sink = match output {
            Output::File(path) => Sink::File(BufWriter::new(
                File::create(path).map_err(|err| format!("não abri {path}: {err}"))?,
            )),
            Output::Memory => Sink::Memory(Vec::new()),
        };
        let device = HwDevice::from_gpu(gpu)?;
        let mut sink = Some(sink);
        let mut errors = Vec::new();
        for (name, kind) in [
            ("h264_nvenc", Surface::D3d11),
            ("h264_amf", Surface::D3d11),
            ("h264_qsv", Surface::Qsv),
        ] {
            match open_candidate(
                name,
                kind,
                device.reference,
                width,
                height,
                bitrate,
                vbv_ms,
                profile,
            ) {
                Ok(mut scratch) => {
                    let mut encoder = Self {
                        ctx: std::mem::replace(&mut scratch.ctx, ptr::null_mut()),
                        frames: std::mem::replace(&mut scratch.frames, ptr::null_mut()),
                        qsv_frames: std::mem::replace(&mut scratch.qsv_frames, ptr::null_mut()),
                        qsv_device: std::mem::replace(&mut scratch.qsv_device, ptr::null_mut()),
                        device,
                        name: name.to_string(),
                        profile,
                        width,
                        height,
                        pts: 0,
                        sink: sink.take().expect("o sink só sai no encoder que abriu"),
                        wrote_header: false,
                    };
                    drop(scratch);
                    encoder.write_header()?;
                    return Ok(encoder);
                }
                Err(err) => {
                    eprintln!("[encode-poc] {name}: falhou ({err})");
                    errors.push(format!("{name}: {err}"));
                }
            }
        }
        Err(format!(
            "nenhum encoder de hardware abriu ({})",
            errors.join("; ")
        ))
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn profile(&self) -> H264EncodeProfile {
        self.profile
    }

    pub fn context_ptr(&self) -> usize {
        self.ctx as usize
    }

    pub fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    pub fn encode(
        &mut self,
        gpu: &Gpu,
        slot: usize,
        action: FrameAction,
    ) -> Result<EncodedFrame, String> {
        self.encode_source(gpu, Input::Slot(slot), action)
    }

    /// Codifica uma textura NV12 já pronta, sem slot de captura. O teste de troca de
    /// bitrate usa isto.
    pub fn encode_texture(
        &mut self,
        gpu: &Gpu,
        texture: &ID3D11Texture2D,
        action: FrameAction,
    ) -> Result<EncodedFrame, String> {
        self.encode_source(gpu, Input::Texture(texture), action)
    }

    fn encode_source(
        &mut self,
        gpu: &Gpu,
        input: Input<'_>,
        action: FrameAction,
    ) -> Result<EncodedFrame, String> {
        let started = Instant::now();
        let ask_key = matches!(
            action,
            FrameAction::Keyframe | FrameAction::BitrateKeyframe { .. }
        );
        let rate = match action {
            FrameAction::Bitrate { bps, vbv_ms } | FrameAction::BitrateKeyframe { bps, vbv_ms } => {
                Some((bps, vbv_ms))
            }
            FrameAction::None | FrameAction::Keyframe => None,
        };
        let check_rate = rate.is_some();
        if let Some((bps, vbv_ms)) = rate {
            apply_rate(self.ctx, bps, vbv_ms)?;
            RECONFIG_FAILED.store(false, Ordering::SeqCst);
        }

        let frame = FrameGuard(unsafe { ffi::av_frame_alloc() });
        if frame.0.is_null() {
            return Err("av_frame_alloc falhou".into());
        }
        let err = unsafe { ffi::av_hwframe_get_buffer(self.frames, frame.0, 0) };
        if err < 0 {
            return Err(format!("av_hwframe_get_buffer: {}", ff_err(err)));
        }
        {
            let (texture, subresource) = texture_of(frame.0)?;
            match input {
                Input::Slot(slot) => gpu.copy_slot(slot, &texture, subresource)?,
                Input::Texture(source) => gpu.copy_texture(source, &texture, subresource)?,
            }
        }
        let mapped = if self.qsv_frames.is_null() {
            None
        } else {
            Some(map_to_qsv(self.qsv_frames, frame.0)?)
        };
        let send_ptr = mapped.as_ref().map(|item| item.0).unwrap_or(frame.0);
        prepare_frame(send_ptr, self.pts, ask_key);

        let mut bytes = 0u64;
        let mut key = false;
        let mut had_packet = false;
        let mut qp = None;
        send_and_receive(
            self.ctx,
            send_ptr,
            &mut self.sink,
            &mut self.wrote_header,
            &mut bytes,
            &mut key,
            &mut had_packet,
            &mut qp,
        )?;
        self.pts += 1;
        drop(mapped);
        drop(frame);
        Ok(EncodedFrame {
            bytes,
            key,
            encode_ms: started.elapsed().as_secs_f64() * 1000.0,
            reconfigure_ok: !check_rate || !RECONFIG_FAILED.load(Ordering::SeqCst),
            had_packet,
            data: self.sink.take(),
            qp,
            mft_delay_ms: None,
            mft_depth: None,
        })
    }

    pub fn flush(&mut self) -> Result<EncodedFrame, String> {
        let started = Instant::now();
        let mut bytes = 0u64;
        let mut key = false;
        let mut had_packet = false;
        let mut qp = None;
        send_and_receive(
            self.ctx,
            ptr::null_mut(),
            &mut self.sink,
            &mut self.wrote_header,
            &mut bytes,
            &mut key,
            &mut had_packet,
            &mut qp,
        )?;
        self.sink
            .flush()
            .map_err(|err| format!("flush do arquivo: {err}"))?;
        Ok(EncodedFrame {
            bytes,
            key,
            encode_ms: started.elapsed().as_secs_f64() * 1000.0,
            reconfigure_ok: true,
            had_packet,
            data: self.sink.take(),
            qp,
            mft_delay_ms: None,
            mft_depth: None,
        })
    }

    fn write_header(&mut self) -> Result<(), String> {
        if self.wrote_header || matches!(self.sink, Sink::Memory(_)) {
            return Ok(());
        }
        let extra = unsafe {
            if self.ctx.is_null()
                || (*self.ctx).extradata.is_null()
                || (*self.ctx).extradata_size <= 0
            {
                &[]
            } else {
                std::slice::from_raw_parts(
                    (*self.ctx).extradata,
                    (*self.ctx).extradata_size as usize,
                )
            }
        };
        if !extra.is_empty() {
            let annex = extradata_to_annexb(extra);
            self.sink
                .write_all(&annex)
                .map_err(|err| format!("cabeçalho: {err}"))?;
        }
        self.wrote_header = true;
        Ok(())
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe {
            if !self.ctx.is_null() {
                ffi::avcodec_free_context(&mut self.ctx);
            }
            unref(&mut self.qsv_frames);
            unref(&mut self.frames);
            unref(&mut self.qsv_device);
        }
        let _ = self.sink.flush();
    }
}

impl Drop for HwDevice {
    fn drop(&mut self) {
        unref(&mut self.reference)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        unsafe {
            if !self.ctx.is_null() {
                ffi::avcodec_free_context(&mut self.ctx);
            }
            unref(&mut self.qsv_frames);
            unref(&mut self.qsv_device);
            unref(&mut self.frames);
        }
    }
}

struct FrameGuard(*mut ffi::AVFrame);

impl Drop for FrameGuard {
    fn drop(&mut self) {
        unsafe { ffi::av_frame_free(&mut self.0) }
    }
}

#[derive(Clone, Copy)]
enum Surface {
    D3d11,
    Qsv,
}

impl HwDevice {
    fn from_gpu(gpu: &Gpu) -> Result<Self, String> {
        let lock = gpu.d3d_lock();
        unsafe {
            let reference =
                ffi::av_hwdevice_ctx_alloc(ffi::AVHWDeviceType::AV_HWDEVICE_TYPE_D3D11VA);
            if reference.is_null() {
                return Err("av_hwdevice_ctx_alloc(D3D11VA) falhou".into());
            }
            let hw = (*reference).data as *mut ffi::AVHWDeviceContext;
            let d3d = (*hw).hwctx as *mut ffi::AVD3D11VADeviceContext;
            // O FFmpeg dá Release no device. O clone segura essa referência extra.
            std::mem::forget(gpu.device().clone());
            (*d3d).device = gpu.device().as_raw() as *mut ffi::ID3D11Device;
            (*d3d).lock = Some(d3d_lock);
            (*d3d).unlock = Some(d3d_unlock);
            (*d3d).lock_ctx = Arc::as_ptr(&lock) as *mut c_void;
            let err = ffi::av_hwdevice_ctx_init(reference);
            if err < 0 {
                let mut reference = reference;
                ffi::av_buffer_unref(&mut reference);
                return Err(format!("av_hwdevice_ctx_init: {}", ff_err(err)));
            }
            Ok(Self {
                reference,
                _lock: lock,
            })
        }
    }
}

unsafe extern "C" fn d3d_lock(ctx: *mut c_void) {
    unsafe { RawMutexApi::lock(&*(ctx as *const RawMutex)) }
}

unsafe extern "C" fn d3d_unlock(ctx: *mut c_void) {
    unsafe { RawMutexApi::unlock(&*(ctx as *const RawMutex)) }
}

fn open_candidate(
    name: &str,
    surface: Surface,
    device: *mut ffi::AVBufferRef,
    width: u32,
    height: u32,
    bitrate: i64,
    vbv_ms: u64,
    profile: H264EncodeProfile,
) -> Result<Scratch, String> {
    match surface {
        Surface::D3d11 => open_d3d(name, device, width, height, bitrate, vbv_ms, profile),
        Surface::Qsv => open_qsv(name, device, width, height, bitrate, vbv_ms, profile),
    }
}

fn open_d3d(
    name: &str,
    device: *mut ffi::AVBufferRef,
    width: u32,
    height: u32,
    bitrate: i64,
    vbv_ms: u64,
    profile: H264EncodeProfile,
) -> Result<Scratch, String> {
    let with_encoder = (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_VIDEO_ENCODER.0) as u32;
    let frames = match alloc_frames(
        device,
        width,
        height,
        ffi::AVPixelFormat::AV_PIX_FMT_D3D11,
        with_encoder,
    ) {
        Ok(frames) => frames,
        Err(first) => {
            let render_only = D3D11_BIND_RENDER_TARGET.0 as u32;
            alloc_frames(
                device,
                width,
                height,
                ffi::AVPixelFormat::AV_PIX_FMT_D3D11,
                render_only,
            )
            .map_err(|err| format!("{first}; sem VIDEO_ENCODER também falhou: {err}"))?
        }
    };
    let mut scratch = Scratch {
        ctx: ptr::null_mut(),
        frames,
        qsv_device: ptr::null_mut(),
        qsv_frames: ptr::null_mut(),
    };
    scratch.ctx = open_context(
        name,
        device,
        frames,
        ffi::AVPixelFormat::AV_PIX_FMT_D3D11,
        width,
        height,
        bitrate,
        vbv_ms,
        profile,
    )?;
    Ok(scratch)
}

fn open_qsv(
    name: &str,
    device: *mut ffi::AVBufferRef,
    width: u32,
    height: u32,
    bitrate: i64,
    vbv_ms: u64,
    profile: H264EncodeProfile,
) -> Result<Scratch, String> {
    let frames = alloc_frames(
        device,
        width,
        height,
        ffi::AVPixelFormat::AV_PIX_FMT_D3D11,
        D3D11_BIND_RENDER_TARGET.0 as u32,
    )?;
    let mut scratch = Scratch {
        ctx: ptr::null_mut(),
        frames,
        qsv_device: ptr::null_mut(),
        qsv_frames: ptr::null_mut(),
    };
    let err = unsafe {
        ffi::av_hwdevice_ctx_create_derived(
            &mut scratch.qsv_device,
            ffi::AVHWDeviceType::AV_HWDEVICE_TYPE_QSV,
            device,
            0,
        )
    };
    if err < 0 {
        return Err(format!("derivar QSV do D3D11VA: {}", ff_err(err)));
    }
    let derived = unsafe {
        let mut out = ptr::null_mut();
        let err = ffi::av_hwframe_ctx_create_derived(
            &mut out,
            ffi::AVPixelFormat::AV_PIX_FMT_QSV,
            scratch.qsv_device,
            frames,
            ffi::AV_HWFRAME_MAP_READ as i32,
        );
        if err < 0 {
            ptr::null_mut()
        } else {
            out
        }
    };
    scratch.qsv_frames = if derived.is_null() {
        alloc_frames(
            scratch.qsv_device,
            width,
            height,
            ffi::AVPixelFormat::AV_PIX_FMT_QSV,
            0,
        )?
    } else {
        derived
    };
    scratch.ctx = open_context(
        name,
        scratch.qsv_device,
        scratch.qsv_frames,
        ffi::AVPixelFormat::AV_PIX_FMT_QSV,
        width,
        height,
        bitrate,
        vbv_ms,
        profile,
    )?;
    Ok(scratch)
}

fn alloc_frames(
    device: *mut ffi::AVBufferRef,
    width: u32,
    height: u32,
    format: ffi::AVPixelFormat,
    bind: u32,
) -> Result<*mut ffi::AVBufferRef, String> {
    unsafe {
        let frames = ffi::av_hwframe_ctx_alloc(device);
        if frames.is_null() {
            return Err("av_hwframe_ctx_alloc falhou".into());
        }
        let hw = (*frames).data as *mut ffi::AVHWFramesContext;
        (*hw).format = format;
        (*hw).sw_format = ffi::AVPixelFormat::AV_PIX_FMT_NV12;
        (*hw).width = width as i32;
        (*hw).height = height as i32;
        (*hw).initial_pool_size = POOL;
        if format == ffi::AVPixelFormat::AV_PIX_FMT_D3D11 {
            let d3d = (*hw).hwctx as *mut ffi::AVD3D11VAFramesContext;
            (*d3d).BindFlags = bind;
            (*d3d).MiscFlags = 0;
        }
        let err = ffi::av_hwframe_ctx_init(frames);
        if err < 0 {
            let mut frames = frames;
            ffi::av_buffer_unref(&mut frames);
            return Err(format!("av_hwframe_ctx_init: {}", ff_err(err)));
        }
        Ok(frames)
    }
}

fn open_context(
    name: &str,
    device: *mut ffi::AVBufferRef,
    frames: *mut ffi::AVBufferRef,
    format: ffi::AVPixelFormat,
    width: u32,
    height: u32,
    bitrate: i64,
    vbv_ms: u64,
    profile: H264EncodeProfile,
) -> Result<*mut ffi::AVCodecContext, String> {
    unsafe {
        let codec_name = CString::new(name).map_err(|_| "nome de encoder inválido".to_string())?;
        let codec = ffi::avcodec_find_encoder_by_name(codec_name.as_ptr());
        if codec.is_null() {
            return Err("encoder ausente nesta build".into());
        }
        let ctx = ffi::avcodec_alloc_context3(codec);
        if ctx.is_null() {
            return Err("avcodec_alloc_context3 falhou".into());
        }
        (*ctx).width = width as i32;
        (*ctx).height = height as i32;
        (*ctx).pix_fmt = format;
        (*ctx).time_base = ffi::AVRational { num: 1, den: 30 };
        (*ctx).framerate = ffi::AVRational { num: 30, den: 1 };
        (*ctx).sample_aspect_ratio = ffi::AVRational { num: 1, den: 1 };
        (*ctx).gop_size = GOP;
        (*ctx).max_b_frames = 0;
        (*ctx).profile = profile.av_profile();
        (*ctx).color_primaries = ffi::AVColorPrimaries::AVCOL_PRI_BT709;
        (*ctx).color_trc = ffi::AVColorTransferCharacteristic::AVCOL_TRC_BT709;
        (*ctx).colorspace = ffi::AVColorSpace::AVCOL_SPC_BT709;
        (*ctx).color_range = ffi::AVColorRange::AVCOL_RANGE_MPEG;
        if let Err(err) = apply_rate(ctx, bitrate, vbv_ms) {
            free_context(ctx);
            return Err(err);
        }
        (*ctx).hw_device_ctx = ffi::av_buffer_ref(device);
        (*ctx).hw_frames_ctx = ffi::av_buffer_ref(frames);
        if let Err(err) = encoder_options(ctx, name, profile) {
            free_context(ctx);
            return Err(err);
        }
        let err = ffi::avcodec_open2(ctx, codec, ptr::null_mut());
        if err < 0 {
            free_context(ctx);
            return Err(format!("avcodec_open2: {}", ff_err(err)));
        }
        if name == "h264_nvenc" {
            eprintln!(
                "[encode-poc] nvenc preset=p4 tune=ull rc={} qmin={} qmax={} maxrate={} bufsize={} delay=0 b_ref_mode=disabled forced-idr=1 profile={}",
                rate_control(name),
                (*ctx).qmin,
                (*ctx).qmax,
                (*ctx).rc_max_rate,
                (*ctx).rc_buffer_size,
                profile.nvenc_name(),
            );
            eprintln!(
                "[encode-poc] nvenc qmax={} para o QP poder subir. O qmax padrão do AVCodecContext é 31, e o set_vbr do FFmpeg 9.1 liga enableMaxQP quando qmin e qmax são os dois >= 0. Com o teto em 31, cena difícil ignora o bitrate e 4 e 8 Mbps saem do mesmo tamanho.",
                (*ctx).qmax
            );
        }
        Ok(ctx)
    }
}

fn apply_rate(ctx: *mut ffi::AVCodecContext, bitrate: i64, vbv_ms: u64) -> Result<(), String> {
    let vbv = vbv_bits(bitrate, vbv_ms)?;
    unsafe {
        (*ctx).bit_rate = bitrate;
        (*ctx).rc_max_rate = bitrate;
        (*ctx).rc_buffer_size = vbv as i32;
        (*ctx).rc_initial_buffer_occupancy = vbv as i32;
    }
    Ok(())
}

/// Piso de QP do NVENC, opção do encoder (`qmin`), não o campo do `AVCodecContext`.
/// Medido com a tela parada: sem piso o VBR baixava o QP e o quadro repetido ia a cerca
/// de 6 700 bytes; com 24 fica perto de 140. O teto é 51 (`qmax`). O padrão do
/// `AVCodecContext` é 31, e o `set_vbr` do FFmpeg 9.1 liga `enableMaxQP` nos dois
/// quando ambos são >= 0. Teto 31 impede o QP de subir, e o bitrate pedido se perde
/// numa cena difícil.
pub fn qp_floor(name: &str) -> Option<i32> {
    (name == "h264_nvenc").then_some(NVENC_QMIN)
}

/// Teto de QP do NVENC. 51 é o máximo do H.264, para o controle de taxa alcançar o
/// bitrate mesmo quando a cena não comprime.
pub fn qp_ceiling(name: &str) -> Option<i32> {
    (name == "h264_nvenc").then_some(NVENC_QMAX)
}

const NVENC_QMIN: i32 = 24;
const NVENC_QMAX: i32 = 51;

/// Modo de controle de taxa de cada encoder. VBR com `rc_max_rate` igual ao alvo
/// (ver `apply_rate`): o teto é o mesmo do CBR, mas tela parada não gera dados de
/// enchimento para fechar o bitrate. No QSV o FFmpeg escolhe o modo sozinho pelo
/// `bit_rate` e pelo `rc_max_rate`, então não há opção a trocar.
pub fn rate_control(name: &str) -> &'static str {
    match name {
        "h264_nvenc" => "vbr",
        "h264_amf" | "mf" => "vbr_peak",
        _ => "padrao",
    }
}

/// O que a etapa webrtc precisa do encoder: FFmpeg, Media Foundation ou NVENC direto.
pub trait LiveEncode {
    fn encode_frame(
        &mut self,
        gpu: &Gpu,
        slot: usize,
        action: FrameAction,
    ) -> Result<EncodedFrame, String>;
    fn encoder_name(&self) -> &str;
    fn frame_size(&self) -> (u32, u32);
    fn profile_name(&self) -> &'static str;
    /// Modo de taxa na linha de abertura do webrtc.
    fn rate_label(&self) -> &'static str {
        rate_control(self.encoder_name())
    }
}

impl LiveEncode for Encoder {
    fn encode_frame(
        &mut self,
        gpu: &Gpu,
        slot: usize,
        action: FrameAction,
    ) -> Result<EncodedFrame, String> {
        self.encode(gpu, slot, action)
    }

    fn encoder_name(&self) -> &str {
        self.name()
    }

    fn frame_size(&self) -> (u32, u32) {
        self.size()
    }

    fn profile_name(&self) -> &'static str {
        self.profile().nvenc_name()
    }
}

fn encoder_options(
    ctx: *mut ffi::AVCodecContext,
    name: &str,
    profile: H264EncodeProfile,
) -> Result<(), String> {
    let nvenc_profile = profile.nvenc_name();
    let required: &[(&str, &str)] = match name {
        "h264_nvenc" => &[
            ("preset", "p4"),
            ("tune", "ull"),
            ("rc", rate_control(name)),
            ("qmin", "24"),
            ("qmax", "51"),
            ("forced-idr", "1"),
            ("profile", nvenc_profile),
        ],
        "h264_amf" => &[
            ("usage", "ultralowlatency"),
            ("quality", "balanced"),
            ("rc", rate_control(name)),
        ],
        "h264_qsv" => &[
            ("preset", "medium"),
            ("look_ahead", "0"),
            ("low_delay_brc", "1"),
        ],
        _ => &[],
    };
    let optional: &[(&str, &str)] = match name {
        "h264_nvenc" => &[("delay", "0"), ("b_ref_mode", "disabled")],
        "h264_qsv" => &[("async_depth", "1")],
        _ => &[],
    };
    for (key, value) in required {
        set_opt(ctx, key, value)?;
    }
    for (key, value) in optional {
        if let Err(err) = set_opt(ctx, key, value) {
            eprintln!("[encode-poc] {name}: opção {key} ignorada ({err})");
        }
    }
    Ok(())
}

pub(crate) fn set_opt(ctx: *mut ffi::AVCodecContext, key: &str, value: &str) -> Result<(), String> {
    let key_c = CString::new(key).map_err(|_| format!("opção {key}"))?;
    let value_c = CString::new(value).map_err(|_| format!("valor {value}"))?;
    let err = unsafe { ffi::av_opt_set((*ctx).priv_data, key_c.as_ptr(), value_c.as_ptr(), 0) };
    if err < 0 {
        Err(format!("{key}={value}: {}", ff_err(err)))
    } else {
        Ok(())
    }
}

fn map_to_qsv(
    qsv_frames: *mut ffi::AVBufferRef,
    source: *mut ffi::AVFrame,
) -> Result<FrameGuard, String> {
    unsafe {
        let mapped = ffi::av_frame_alloc();
        if mapped.is_null() {
            return Err("av_frame_alloc do QSV falhou".into());
        }
        let err = ffi::av_hwframe_get_buffer(qsv_frames, mapped, 0);
        if err < 0 {
            free_frame(mapped);
            return Err(format!("buffer QSV: {}", ff_err(err)));
        }
        let transferred = ffi::av_hwframe_transfer_data(mapped, source, 0);
        if transferred < 0 {
            let mapped_err = ffi::av_hwframe_map(mapped, source, ffi::AV_HWFRAME_MAP_READ as i32);
            if mapped_err < 0 {
                free_frame(mapped);
                return Err(format!(
                    "transferir D3D11 para QSV: {}; map: {}",
                    ff_err(transferred),
                    ff_err(mapped_err)
                ));
            }
        }
        Ok(FrameGuard(mapped))
    }
}

fn prepare_frame(frame: *mut ffi::AVFrame, pts: i64, keyframe: bool) {
    unsafe {
        (*frame).pts = pts;
        (*frame).color_primaries = ffi::AVColorPrimaries::AVCOL_PRI_BT709;
        (*frame).color_trc = ffi::AVColorTransferCharacteristic::AVCOL_TRC_BT709;
        (*frame).colorspace = ffi::AVColorSpace::AVCOL_SPC_BT709;
        (*frame).color_range = ffi::AVColorRange::AVCOL_RANGE_MPEG;
        (*frame).pict_type = if keyframe {
            ffi::AVPictureType::AV_PICTURE_TYPE_I
        } else {
            ffi::AVPictureType::AV_PICTURE_TYPE_NONE
        };
    }
}

fn texture_of(frame: *mut ffi::AVFrame) -> Result<(ID3D11Texture2D, u32), String> {
    unsafe {
        let data = (*frame).data[0];
        if data.is_null() {
            return Err("o frame D3D11 não tem textura".into());
        }
        let stolen = ID3D11Texture2D::from_raw(data.cast());
        let texture = stolen.clone();
        std::mem::forget(stolen);
        let index = (*frame).data[1] as usize as u32;
        Ok((texture, index))
    }
}

fn send_and_receive(
    ctx: *mut ffi::AVCodecContext,
    frame: *mut ffi::AVFrame,
    sink: &mut Sink,
    wrote_header: &mut bool,
    bytes: &mut u64,
    key: &mut bool,
    had_packet: &mut bool,
    qp: &mut Option<i32>,
) -> Result<(), String> {
    unsafe {
        loop {
            let err = ffi::avcodec_send_frame(ctx, frame);
            if err == 0 {
                break;
            }
            if is_again(err) {
                let drained = receive_packets(ctx, sink, wrote_header, bytes, key, had_packet, qp)?;
                if drained == 0 {
                    return Err("o encoder não aceitou o quadro nem devolveu pacote".into());
                }
                continue;
            }
            return Err(format!("avcodec_send_frame: {}", ff_err(err)));
        }
        receive_packets(ctx, sink, wrote_header, bytes, key, had_packet, qp)?;
    }
    Ok(())
}

unsafe fn receive_packets(
    ctx: *mut ffi::AVCodecContext,
    sink: &mut Sink,
    wrote_header: &mut bool,
    bytes: &mut u64,
    key: &mut bool,
    had_packet: &mut bool,
    qp: &mut Option<i32>,
) -> Result<u32, String> {
    let mut packet = unsafe { ffi::av_packet_alloc() };
    if packet.is_null() {
        return Err("av_packet_alloc falhou".into());
    }
    let mut count = 0u32;
    let result = loop {
        let err = unsafe { ffi::avcodec_receive_packet(ctx, packet) };
        if is_again(err) || is_eof(err) {
            break Ok(count);
        }
        if err < 0 {
            break Err(format!("avcodec_receive_packet: {}", ff_err(err)));
        }
        if !*wrote_header {
            // O extradata pode aparecer só depois do primeiro pacote.
            *wrote_header = true;
        }
        let size = unsafe { (*packet).size };
        if size > 0 {
            let data = unsafe { std::slice::from_raw_parts((*packet).data, size as usize) };
            if let Err(err) = sink.write_all(data) {
                free_packet(packet);
                packet = ptr::null_mut();
                break Err(format!("gravar pacote: {err}"));
            }
            *bytes += size as u64;
            let flags = unsafe { (*packet).flags };
            if flags & ffi::AV_PKT_FLAG_KEY as i32 != 0 {
                *key = true;
            }
            if let Some(frame_qp) = packet_qp(packet) {
                *qp = Some(frame_qp);
            }
            *had_packet = true;
            count += 1;
        }
        unsafe { ffi::av_packet_unref(packet) };
    };
    free_packet(packet);
    result
}

/// O NVENC grava `(frameAvgQP - 1) * FF_QP2LAMBDA` no side data de qualidade.
fn packet_qp(packet: *const ffi::AVPacket) -> Option<i32> {
    unsafe {
        let mut size = 0usize;
        let data = ffi::av_packet_get_side_data(
            packet,
            ffi::AVPacketSideDataType::AV_PKT_DATA_QUALITY_STATS,
            &mut size,
        );
        if data.is_null() || size < 4 {
            return None;
        }
        let quality = i32::from_le_bytes([*data, *data.add(1), *data.add(2), *data.add(3)]);
        if ffi::FF_QP2LAMBDA == 0 {
            return None;
        }
        Some(quality / ffi::FF_QP2LAMBDA + 1)
    }
}

fn free_context(ctx: *mut ffi::AVCodecContext) {
    if !ctx.is_null() {
        let mut ctx = ctx;
        unsafe { ffi::avcodec_free_context(&mut ctx) };
    }
}

fn free_frame(frame: *mut ffi::AVFrame) {
    if !frame.is_null() {
        let mut frame = frame;
        unsafe { ffi::av_frame_free(&mut frame) };
    }
}

fn free_packet(packet: *mut ffi::AVPacket) {
    if !packet.is_null() {
        let mut packet = packet;
        unsafe { ffi::av_packet_free(&mut packet) };
    }
}

fn unref(reference: &mut *mut ffi::AVBufferRef) {
    if !reference.is_null() {
        unsafe { ffi::av_buffer_unref(reference) }
    }
}

pub(crate) fn ff_err(code: i32) -> String {
    let mut buf = [0i8; 256];
    unsafe {
        ffi::av_strerror(code, buf.as_mut_ptr(), buf.len());
        CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned()
    }
}

pub(crate) fn is_again(code: i32) -> bool {
    // O binding não exporta AVERROR_EAGAIN. No CRT do Windows, EAGAIN é 11.
    code == ffi::AVERROR(11)
}

pub(crate) fn is_eof(code: i32) -> bool {
    code == ffi::AVERROR_EOF
}

unsafe extern "C" fn log_callback(
    ptr: *mut c_void,
    level: i32,
    fmt: *const c_char,
    args: ffi::va_list,
) {
    let mut prefix = LOG_PREFIX.lock();
    let mut line = [0i8; 1024];
    unsafe {
        ffi::av_log_format_line(
            ptr,
            level,
            fmt,
            args,
            line.as_mut_ptr(),
            line.len() as i32,
            &mut *prefix,
        );
    }
    let text = unsafe { CStr::from_ptr(line.as_ptr()) }.to_string_lossy();
    let lower = text.to_ascii_lowercase();
    if lower.contains("failed to reconfigure")
        || lower.contains("reconfigureencoder failed")
        || lower.contains("dynamic encode bitrate change not supported")
    {
        RECONFIG_FAILED.store(true, Ordering::SeqCst);
    }
    let interesting =
        level <= ffi::AV_LOG_INFO || lower.contains("bitrate") || lower.contains("reconfig");
    if interesting {
        eprint!("[ffmpeg] {}", text);
    }
}

use ffmpeg_next::ffi;
