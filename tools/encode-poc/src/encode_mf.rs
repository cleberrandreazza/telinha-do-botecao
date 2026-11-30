//! H.264 por um MFT de hardware (Media Foundation), na GPU do device D3D11.
//!
//! Prova de conceito para trocar o bitrate com `ICodecAPI` sem o IDR que o FFmpeg força.
//! A entrada é a textura NV12, via `IMFDXGIDeviceManager`, sem cópia para a CPU.

use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use windows::core::{Interface, GUID};
use windows::Win32::Foundation::{HMODULE, LUID};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Texture2D,
    ID3D11VideoDevice, D3D11_BIND_RENDER_TARGET, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
    D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC,
    D3D11_USAGE_DEFAULT,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_NV12, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter1, IDXGIDevice, IDXGIFactory1,
};
use windows::Win32::Media::MediaFoundation::{
    eAVEncCommonRateControlMode_PeakConstrainedVBR, eAVEncCommonRateControlMode_UnconstrainedVBR,
    eAVEncH264PictureType_IDR, eAVEncH264VProfile_High, CODECAPI_AVEncCommonMaxBitRate,
    CODECAPI_AVEncCommonMeanBitRate, CODECAPI_AVEncCommonRateControlMode,
    CODECAPI_AVEncMPVDefaultBPictureCount, CODECAPI_AVEncMPVGOPSize, CODECAPI_AVEncMPVProfile,
    CODECAPI_AVEncVideoForceKeyFrame, CODECAPI_AVLowLatencyMode, ICodecAPI, IMFActivate,
    IMFAttributes, IMFMediaBuffer, IMFMediaEventGenerator, IMFMediaType, IMFTransform,
    METransformDrainComplete, METransformHaveOutput, METransformNeedInput, MFCreateAttributes,
    MFCreateDXGIDeviceManager, MFCreateDXGISurfaceBuffer, MFCreateMediaType, MFCreateMemoryBuffer,
    MFCreateSample, MFMediaType_Video, MFSampleExtension_VideoEncodePictureType, MFStartup,
    MFTEnum2, MFT_ENUM_HARDWARE_VENDOR_ID_Attribute, MFT_FRIENDLY_NAME_Attribute,
    MFVideoFormat_H264, MFVideoFormat_NV12, MFVideoInterlace_Progressive, MFSTARTUP_LITE,
    MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_ADAPTER_LUID, MFT_ENUM_FLAG, MFT_ENUM_FLAG_ASYNCMFT,
    MFT_ENUM_FLAG_HARDWARE, MFT_ENUM_FLAG_SORTANDFILTER, MFT_ENUM_FLAG_SYNCMFT,
    MFT_MESSAGE_COMMAND_DRAIN, MFT_MESSAGE_NOTIFY_BEGIN_STREAMING,
    MFT_MESSAGE_NOTIFY_START_OF_STREAM, MFT_MESSAGE_SET_D3D_MANAGER, MFT_OUTPUT_DATA_BUFFER,
    MFT_OUTPUT_STREAM_PROVIDES_SAMPLES, MFT_REGISTER_TYPE_INFO, MF_EVENT_FLAG_NO_WAIT,
    MF_E_NO_EVENTS_AVAILABLE, MF_E_TRANSFORM_NEED_MORE_INPUT, MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE,
    MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE, MF_MT_MAX_KEYFRAME_SPACING,
    MF_MT_MPEG2_PROFILE, MF_MT_MPEG_SEQUENCE_HEADER, MF_MT_SUBTYPE, MF_TRANSFORM_ASYNC,
    MF_TRANSFORM_ASYNC_UNLOCK, MF_VERSION,
};
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED};
use windows::Win32::System::Variant::{VARIANT, VT_BOOL, VT_I4, VT_UI4};

use crate::convert::Gpu;
use crate::encode::{EncodedFrame, FrameAction, LiveEncode};
use crate::schedule::{TestContent, VideoEncoderKind};
use crate::webrtc::{
    annexb_has_idr, annexb_has_nal_type, mark_constrained_high_sps, supply_idr_parameter_sets,
    IdrParameters, ParameterSets,
};

const TEST_WIDTH: u32 = 1280;
const TEST_HEIGHT: u32 = 720;
const TEST_FPS: u32 = 30;
const TEST_FRAMES: u32 = TEST_FPS * 10;
const BAND_FRAMES: u32 = TEST_FPS * 2;
const STILL_FRAMES: u32 = TEST_FPS * 2;

static MF_STARTED: AtomicBool = AtomicBool::new(false);

struct ListedMft {
    name: String,
    vendor: String,
    /// Adaptador com que o `MFTEnum2` foi chamado. O activate não devolve esse LUID.
    luid: LUID,
    adapter: String,
    activate: IMFActivate,
}

pub struct MfEncoder {
    transform: IMFTransform,
    events: IMFMediaEventGenerator,
    codec: ICodecAPI,
    /// Textura NV12 deste encoder. A etapa webrtc copia o slot para cá.
    texture: ID3D11Texture2D,
    device: ID3D11Device,
    name: String,
    /// O que a linha `rc=` do webrtc mostra.
    rate_label: &'static str,
    width: u32,
    height: u32,
    /// Índice na lista, para recriar o mesmo MFT.
    chosen_index: usize,
    /// Modo de taxa já resolvido. `None` é o caminho de prova do teste de troca.
    mode: Option<u32>,
    current_bps: i64,
    pts: u64,
    provides_samples: bool,
    output_size: u32,
    /// A troca pede o NAL do quadro seguinte, não só o do quadro em que o SetValue rodou.
    check_next: bool,
    logged_delay: bool,
    /// Método que já produziu um IDR depois do quadro inicial.
    key_method: Option<KeyMethod>,
    /// Por onde retomar se o método anterior falhou.
    key_resume: Option<KeyMethod>,
    /// O que `submit` aplica neste `ProcessInput`. Tudo na thread do encode.
    key_prep: KeyPrep,
    /// Último SPS e PPS, do fluxo ou do tipo de saída.
    sets: ParameterSets,
}

impl MfEncoder {
    /// `index`: `--mft-indice`. Sem ele, o MFT cujo LUID é o do `device`.
    /// `mode`: `--mft-modo`. `None` no teste de troca pede PeakConstrainedVBR.
    /// `vendor_default`: no webrtc, NVIDIA abre em CBR e AMD em PeakConstrainedVBR.
    pub fn open(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        bitrate: i64,
        index: Option<usize>,
        mode: Option<u32>,
        vendor_default: bool,
    ) -> Result<Self, String> {
        startup()?;
        prepare_mft_device(device)?;
        let capture_luid = device_luid(device)?;
        let list = list_mfts()?;
        if list.is_empty() {
            return Err("nenhum MFT H.264 de hardware".into());
        }
        let chosen_index = match index {
            Some(index) => {
                if index >= list.len() {
                    return Err(format!(
                        "--mft-indice {index} está fora da lista (0..{})",
                        list.len()
                    ));
                }
                index
            }
            None => {
                let keys: Vec<MftKey> = list.iter().map(MftKey::from).collect();
                let picked = default_mft_index(&keys, capture_luid.LowPart, capture_luid.HighPart)
                    .ok_or_else(|| {
                        format!(
                            "nenhum MFT H.264 do fabricante no adaptador {} da captura (o DX12 foi descartado: recusa a troca de bitrate). Use --mft-listar.",
                            format_luid(capture_luid)
                        )
                    })?;
                for (row_index, item) in list.iter().enumerate() {
                    if row_index != picked
                        && same_luid(item.luid, capture_luid)
                        && is_dx12(&item.name)
                    {
                        eprintln!(
                            "[encode-poc] mft \"{}\" descartado: recusa a troca de bitrate",
                            item.name
                        );
                    }
                }
                picked
            }
        };
        let chosen = &list[chosen_index];
        if !same_luid(chosen.luid, capture_luid) {
            return Err(format!(
                "o MFT {} está em \"{}\" ({}) e o device está em {}",
                chosen.name,
                chosen.adapter,
                format_luid(chosen.luid),
                format_luid(capture_luid)
            ));
        }
        eprintln!(
            "[encode-poc] mft nome=\"{}\" fabricante=\"{}\" luid={} adaptador=\"{}\"",
            chosen.name,
            chosen.vendor,
            format_luid(chosen.luid),
            chosen.adapter
        );
        let (mode, vendor_reason) = if mode.is_none() && vendor_default {
            let (picked, reason) = default_rate_mode(&chosen.name, &chosen.vendor);
            (Some(picked), Some(reason))
        } else {
            (mode, None)
        };
        if let Some(reason) = vendor_reason {
            eprintln!(
                "[encode-poc] mft rc escolhido={} motivo={reason}",
                rc_name(mode)
            );
        }

        let transform: IMFTransform = unsafe { chosen.activate.ActivateObject() }
            .map_err(|err| format!("ActivateObject: {err}"))?;
        let attrs = unsafe { transform.GetAttributes() }
            .map_err(|err| format!("atributos do MFT: {err}"))?;
        unsafe { attrs.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1) }
            .map_err(|err| format!("MF_TRANSFORM_ASYNC_UNLOCK: {err}"))?;
        let async_mode = unsafe { attrs.GetUINT32(&MF_TRANSFORM_ASYNC) }.unwrap_or(0);
        if async_mode != 1 {
            return Err(format!(
                "o MFT {} não ficou assíncrono (MF_TRANSFORM_ASYNC={async_mode})",
                chosen.name
            ));
        }

        let mut token = 0u32;
        let mut manager = None;
        unsafe { MFCreateDXGIDeviceManager(&mut token, &mut manager) }
            .map_err(|err| format!("MFCreateDXGIDeviceManager: {err}"))?;
        let manager = manager.ok_or("MFCreateDXGIDeviceManager devolveu vazio")?;
        unsafe { manager.ResetDevice(device, token) }
            .map_err(|err| format!("ResetDevice: {err}"))?;
        unsafe { transform.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, manager.as_raw() as usize) }
            .map_err(|err| format!("SET_D3D_MANAGER: {err}"))?;

        let codec: ICodecAPI = transform
            .cast()
            .map_err(|err| format!("ICodecAPI: {err}"))?;
        // Tudo isto antes do tipo. O NVIDIA recusa perfil, GOP e o modo de taxa depois, com 0x80070057,
        // e o modo lido fica CBR (rc=0).
        set_low_latency(&codec);
        try_set_u32(&codec, &CODECAPI_AVEncMPVGOPSize, 0, "gop");
        try_set_u32(
            &codec,
            &CODECAPI_AVEncMPVProfile,
            eAVEncH264VProfile_High.0 as u32,
            "perfil",
        );
        try_set_u32(&codec, &CODECAPI_AVEncMPVDefaultBPictureCount, 0, "bframes");
        set_rate_before_type(&codec, bitrate, mode)?;
        set_types(&transform, width, height, bitrate)?;
        log_output_type(&transform);
        log_applied(&codec);

        unsafe { transform.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0) }
            .map_err(|err| format!("BEGIN_STREAMING: {err}"))?;
        unsafe { transform.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0) }
            .map_err(|err| format!("START_OF_STREAM: {err}"))?;
        let events: IMFMediaEventGenerator = transform
            .cast()
            .map_err(|err| format!("IMFMediaEventGenerator: {err}"))?;
        let info = unsafe { transform.GetOutputStreamInfo(0) }
            .map_err(|err| format!("GetOutputStreamInfo: {err}"))?;
        let provides_samples = info.dwFlags & MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 as u32 != 0;
        let sets = sequence_sets(&transform);
        Ok(Self {
            transform,
            events,
            codec,
            texture: nv12_texture(device, width, height)?,
            device: device.clone(),
            name: chosen.name.clone(),
            rate_label: rate_label_for(mode),
            width,
            height,
            chosen_index,
            mode,
            current_bps: bitrate,
            pts: 0,
            provides_samples,
            output_size: info.cbSize.max(256 * 1024),
            check_next: false,
            logged_delay: false,
            key_method: None,
            key_resume: None,
            key_prep: KeyPrep::default(),
            sets,
        })
    }

    pub fn encode_texture(
        &mut self,
        texture: &ID3D11Texture2D,
        action: FrameAction,
    ) -> Result<EncodedFrame, String> {
        let started = Instant::now();
        let ask_key = matches!(
            action,
            FrameAction::Keyframe | FrameAction::BitrateKeyframe { .. }
        );
        let rate = match action {
            FrameAction::Bitrate { bps, .. } | FrameAction::BitrateKeyframe { bps, .. } => {
                Some(bps)
            }
            FrameAction::None | FrameAction::Keyframe => None,
        };
        if let Some(bps) = rate {
            log_bitrate_support(&self.codec);
            set_mean(&self.codec, bps)?;
            self.current_bps = bps;
        }
        // O primeiro quadro do fluxo já é IDR. Contá-lo como prova do ForceKeyFrame
        // travaria o método errado: o iPhone entra aí, e o Chrome pede o seguinte.
        let opening = self.pts == 0;
        let (mut data, timing) = if ask_key && !opening {
            self.force_idr(texture)?
        } else {
            self.key_prep = KeyPrep::default();
            self.push_frame(texture)?
        };
        if ask_key && opening && annexb_has_idr(&data) {
            eprintln!("[encode-poc] mft keyframe idr inicial");
        }
        self.sets.observe(&data);
        match supply_idr_parameter_sets(&mut data, &self.sets) {
            IdrParameters::Inserted => {
                eprintln!("[encode-poc] mft sps/pps inseridos antes do IDR")
            }
            IdrParameters::Missing => {
                eprintln!(
                    "[encode-poc] mft sps/pps ausentes: não há cópia para inserir antes do IDR"
                )
            }
            IdrParameters::Present | IdrParameters::NotIdr => {}
        }
        let depth = if timing.asked_more { 2 } else { timing.inside };
        let delay_ms = timing.delay.as_secs_f64() * 1000.0;
        if !self.logged_delay || depth != 1 || delay_ms >= 10.0 {
            eprintln!(
                "[encode-poc] mft atraso_ms={delay_ms:.2} quadros_dentro={depth} pediu_outro={}",
                crate::sim(timing.asked_more)
            );
            self.logged_delay = true;
        }
        let key = annexb_has_idr(&data);
        if rate.is_some() {
            eprintln!(
                "[encode-poc] mft troca neste_quadro idr={}",
                crate::sim(key)
            );
            self.check_next = true;
        } else if self.check_next {
            eprintln!(
                "[encode-poc] mft troca quadro_seguinte idr={}",
                crate::sim(key)
            );
            self.check_next = false;
        }
        let bytes = data.len() as u64;
        Ok(EncodedFrame {
            bytes,
            key,
            encode_ms: started.elapsed().as_secs_f64() * 1000.0,
            reconfigure_ok: rate.is_some(),
            had_packet: bytes > 0,
            data,
            qp: None,
            mft_delay_ms: Some(delay_ms),
            mft_depth: Some(depth),
        })
    }

    fn push_frame(&mut self, texture: &ID3D11Texture2D) -> Result<(Vec<u8>, FrameTiming), String> {
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut sent_at: Option<Instant> = None;
        let mut asked_more = false;
        let mut inside = 0u32;
        let mut output = Vec::new();
        while Instant::now() < deadline {
            let event = match unsafe { self.events.GetEvent(MF_EVENT_FLAG_NO_WAIT) } {
                Ok(event) => event,
                Err(err) if err.code() == MF_E_NO_EVENTS_AVAILABLE => {
                    let pause = if sent_at.is_some() {
                        Duration::from_micros(200)
                    } else {
                        Duration::from_millis(2)
                    };
                    thread::sleep(pause);
                    continue;
                }
                Err(err) => return Err(format!("GetEvent: {err}")),
            };
            let kind =
                unsafe { event.GetType() }.map_err(|err| format!("tipo do evento: {err}"))?;
            if kind == METransformNeedInput.0 as u32 {
                if sent_at.is_some() {
                    asked_more = true;
                    continue;
                }
                self.submit(texture)?;
                sent_at = Some(Instant::now());
                inside = 1;
            } else if kind == METransformHaveOutput.0 as u32 {
                match self.drain_output() {
                    Ok(chunk) => output.extend(chunk),
                    Err(err) if err == "precisa de mais entrada" && sent_at.is_none() => continue,
                    Err(err) => return Err(err),
                }
                if let Some(sent_at) = sent_at {
                    if !output.is_empty() {
                        return Ok((
                            to_annexb(&output),
                            FrameTiming {
                                delay: sent_at.elapsed(),
                                inside,
                                asked_more,
                            },
                        ));
                    }
                }
            }
        }
        Err("o MFT não devolveu o quadro em 3 s".into())
    }

    /// Pede um IDR na thread do encode. Cada tentativa escreve o pedido imediatamente
    /// antes do `ProcessInput` daquele quadro. A primeira que devolver IDR neste quadro
    /// ou no seguinte fica sendo a usada.
    fn force_idr(&mut self, texture: &ID3D11Texture2D) -> Result<(Vec<u8>, FrameTiming), String> {
        let mut method = self
            .key_method
            .unwrap_or(self.key_resume.unwrap_or(KeyMethod::Force));
        let mut last_data = Vec::new();
        let mut last_timing = FrameTiming {
            delay: Duration::ZERO,
            inside: 0,
            asked_more: false,
        };
        loop {
            match self.try_key_method(texture, method) {
                Ok(KeyTry::Hit {
                    data,
                    timing,
                    when,
                    extra_ms,
                }) => {
                    self.key_method = Some(method);
                    self.key_resume = None;
                    eprintln!(
                        "[encode-poc] mft keyframe via={} quadro={when}{}",
                        method.name(),
                        extra_text(extra_ms)
                    );
                    return Ok((data, timing));
                }
                Ok(KeyTry::Miss {
                    data,
                    timing,
                    extra_ms,
                }) => {
                    eprintln!(
                        "[encode-poc] mft keyframe {} sem IDR neste quadro nem no seguinte{}",
                        method.name(),
                        extra_text(extra_ms)
                    );
                    if !data.is_empty() {
                        last_data = data;
                        last_timing = timing;
                    }
                    self.key_method = None;
                    self.key_resume = method.next();
                }
                Err(err) => {
                    eprintln!("[encode-poc] mft keyframe {} falhou: {err}", method.name());
                    self.key_method = None;
                    self.key_resume = method.next();
                    if method == KeyMethod::Recreate {
                        return Err(err);
                    }
                }
            }
            match self.key_resume {
                Some(next) => method = next,
                None => {
                    eprintln!("[encode-poc] mft keyframe nenhum método gerou IDR");
                    if last_data.is_empty() {
                        return Err("nenhum método de keyframe chegou a codificar um quadro".into());
                    }
                    return Ok((last_data, last_timing));
                }
            }
        }
    }

    fn try_key_method(
        &mut self,
        texture: &ID3D11Texture2D,
        method: KeyMethod,
    ) -> Result<KeyTry, String> {
        let started = Instant::now();
        self.key_prep = KeyPrep::default();
        match method {
            KeyMethod::Force => {
                let support = supported(&self.codec, &CODECAPI_AVEncVideoForceKeyFrame);
                let change = modifiable(&self.codec, &CODECAPI_AVEncVideoForceKeyFrame);
                eprintln!(
                    "[encode-poc] mft keyframe ForceKeyFrame suportado={} hr={support} modificavel={} hr={change}",
                    yes(support),
                    yes(change)
                );
                if support != 0 || change != 0 {
                    eprintln!(
                        "[encode-poc] mft keyframe ForceKeyFrame pulando: não aceita VT_UI4=1"
                    );
                    return Ok(KeyTry::Miss {
                        data: Vec::new(),
                        timing: FrameTiming {
                            delay: Duration::ZERO,
                            inside: 0,
                            asked_more: false,
                        },
                        extra_ms: None,
                    });
                }
                self.key_prep.force = true;
            }
            KeyMethod::Picture => {
                self.key_prep.picture = true;
            }
            KeyMethod::Gop => {
                let support = supported(&self.codec, &CODECAPI_AVEncMPVGOPSize);
                let change = modifiable(&self.codec, &CODECAPI_AVEncMPVGOPSize);
                eprintln!(
                    "[encode-poc] mft keyframe gop suportado={} hr={support} modificavel={} hr={change}",
                    yes(support),
                    yes(change)
                );
                if support != 0 || change != 0 {
                    eprintln!("[encode-poc] mft keyframe gop pulando: não é modificável");
                    return Ok(KeyTry::Miss {
                        data: Vec::new(),
                        timing: FrameTiming {
                            delay: Duration::ZERO,
                            inside: 0,
                            asked_more: false,
                        },
                        extra_ms: None,
                    });
                }
                self.key_prep.gop = true;
            }
            KeyMethod::Drain => {
                self.drain_restart()?;
            }
            KeyMethod::Recreate => {
                self.recreate()?;
            }
        }
        let extra_ms = matches!(method, KeyMethod::Drain | KeyMethod::Recreate)
            .then(|| started.elapsed().as_secs_f64() * 1000.0);
        let (first, timing) = self.push_frame(texture)?;
        if annexb_has_idr(&first) {
            return Ok(KeyTry::Hit {
                data: first,
                timing,
                when: "este",
                extra_ms,
            });
        }
        self.key_prep = KeyPrep::default();
        let (second, timing) = self.push_frame(texture)?;
        if annexb_has_idr(&second) {
            return Ok(KeyTry::Hit {
                data: second,
                timing,
                when: "seguinte",
                extra_ms,
            });
        }
        Ok(KeyTry::Miss {
            data: second,
            timing,
            extra_ms,
        })
    }

    fn drain_restart(&mut self) -> Result<(), String> {
        unsafe { self.transform.ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0) }
            .map_err(|err| format!("DRAIN: {err}"))?;
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if Instant::now() >= deadline {
                return Err("o MFT não terminou o drain em 3 s".into());
            }
            let event = match unsafe { self.events.GetEvent(MF_EVENT_FLAG_NO_WAIT) } {
                Ok(event) => event,
                Err(err) if err.code() == MF_E_NO_EVENTS_AVAILABLE => {
                    thread::sleep(Duration::from_millis(1));
                    continue;
                }
                Err(err) => return Err(format!("GetEvent no drain: {err}")),
            };
            let kind = unsafe { event.GetType() }
                .map_err(|err| format!("tipo do evento no drain: {err}"))?;
            if kind == METransformDrainComplete.0 as u32 {
                break;
            }
            if kind == METransformHaveOutput.0 as u32 {
                let _ = self.drain_output();
            }
        }
        unsafe {
            self.transform
                .ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)
        }
        .map_err(|err| format!("START_OF_STREAM depois do drain: {err}"))
    }

    fn recreate(&mut self) -> Result<(), String> {
        let fresh = MfEncoder::open(
            &self.device,
            self.width,
            self.height,
            self.current_bps,
            Some(self.chosen_index),
            self.mode,
            false,
        )?;
        self.transform = fresh.transform;
        self.events = fresh.events;
        self.codec = fresh.codec;
        self.provides_samples = fresh.provides_samples;
        self.output_size = fresh.output_size;
        self.pts = 0;
        if !fresh.sets.sps.is_empty() {
            self.sets.sps = fresh.sets.sps;
        }
        if !fresh.sets.pps.is_empty() {
            self.sets.pps = fresh.sets.pps;
        }
        Ok(())
    }

    fn submit(&mut self, texture: &ID3D11Texture2D) -> Result<(), String> {
        let prep = self.key_prep;
        if prep.force {
            let value = var_u32(1);
            unsafe {
                self.codec
                    .SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &value)
            }
            .map_err(|err| format!("ForceKeyFrame: {err}"))?;
            eprintln!(
                "[encode-poc] mft keyframe ForceKeyFrame SetValue VT_UI4=1 imediatamente antes do ProcessInput"
            );
        }
        if prep.gop {
            set_u32(&self.codec, &CODECAPI_AVEncMPVGOPSize, 1)
                .map_err(|err| format!("GOP 1: {err}"))?;
            eprintln!("[encode-poc] mft keyframe gop=1 imediatamente antes do ProcessInput");
        }
        let buffer = unsafe { MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, texture, 0, false) }
            .map_err(|err| format!("MFCreateDXGISurfaceBuffer: {err}"))?;
        let sample = unsafe { MFCreateSample() }.map_err(|err| format!("MFCreateSample: {err}"))?;
        unsafe { sample.AddBuffer(&buffer) }.map_err(|err| format!("AddBuffer: {err}"))?;
        if prep.picture {
            unsafe {
                sample.SetUINT32(
                    &MFSampleExtension_VideoEncodePictureType,
                    eAVEncH264PictureType_IDR.0 as u32,
                )
            }
            .map_err(|err| format!("picture type: {err}"))?;
            eprintln!(
                "[encode-poc] mft keyframe picture_type=IDR(0) na amostra, imediatamente antes do ProcessInput"
            );
        }
        let duration = 10_000_000 / i64::from(TEST_FPS);
        let ticks = self.pts as i64 * duration;
        unsafe { sample.SetSampleTime(ticks) }.map_err(|err| format!("SetSampleTime: {err}"))?;
        unsafe { sample.SetSampleDuration(duration) }
            .map_err(|err| format!("SetSampleDuration: {err}"))?;
        let sent = unsafe { self.transform.ProcessInput(0, &sample, 0) };
        if prep.gop {
            match set_u32(&self.codec, &CODECAPI_AVEncMPVGOPSize, 0) {
                Ok(()) => eprintln!("[encode-poc] mft keyframe gop voltou a 0"),
                Err(err) => eprintln!("[encode-poc] mft keyframe gop voltar a 0 falhou: {err}"),
            }
        }
        self.key_prep = KeyPrep::default();
        sent.map_err(|err| format!("ProcessInput: {err}"))?;
        self.pts += 1;
        Ok(())
    }

    fn drain_output(&self) -> Result<Vec<u8>, String> {
        let sample = if self.provides_samples {
            None
        } else {
            let buffer = unsafe { MFCreateMemoryBuffer(self.output_size) }
                .map_err(|err| format!("MFCreateMemoryBuffer: {err}"))?;
            let sample =
                unsafe { MFCreateSample() }.map_err(|err| format!("amostra de saída: {err}"))?;
            unsafe { sample.AddBuffer(&buffer) }
                .map_err(|err| format!("AddBuffer de saída: {err}"))?;
            Some(sample)
        };
        let mut data = MFT_OUTPUT_DATA_BUFFER {
            dwStreamID: 0,
            pSample: std::mem::ManuallyDrop::new(sample),
            dwStatus: 0,
            pEvents: std::mem::ManuallyDrop::new(None),
        };
        let mut status = 0u32;
        let result = unsafe {
            self.transform
                .ProcessOutput(0, std::slice::from_mut(&mut data), &mut status)
        };
        let sample = unsafe { std::mem::ManuallyDrop::take(&mut data.pSample) };
        let _events = unsafe { std::mem::ManuallyDrop::take(&mut data.pEvents) };
        if let Err(err) = result {
            if err.code() == MF_E_TRANSFORM_NEED_MORE_INPUT {
                return Err("precisa de mais entrada".into());
            }
            return Err(format!("ProcessOutput: {err}"));
        }
        let sample = sample.ok_or("o MFT não devolveu amostra")?;
        let buffer = unsafe { sample.ConvertToContiguousBuffer() }
            .map_err(|err| format!("ConvertToContiguousBuffer: {err}"))?;
        buffer_bytes(&buffer)
    }
}

impl LiveEncode for MfEncoder {
    fn encode_frame(
        &mut self,
        gpu: &Gpu,
        slot: usize,
        action: FrameAction,
    ) -> Result<EncodedFrame, String> {
        let texture = self.texture.clone();
        gpu.copy_slot(slot, &texture, 0)?;
        self.encode_texture(&texture, action)
    }

    fn encoder_name(&self) -> &str {
        "mf"
    }

    fn frame_size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn profile_name(&self) -> &'static str {
        "high"
    }

    fn rate_label(&self) -> &'static str {
        self.rate_label
    }
}

/// Lista os MFTs H.264 de hardware, um por adaptador em que o `MFTEnum2` os devolveu.
pub fn print_mfts() -> Result<(), String> {
    startup()?;
    let list = list_mfts()?;
    if list.is_empty() {
        eprintln!("[encode-poc] nenhum MFT H.264 de hardware");
        return Ok(());
    }
    for (index, item) in list.iter().enumerate() {
        eprintln!(
            "[encode-poc] mft indice={index} nome=\"{}\" fabricante=\"{}\" luid={} adaptador=\"{}\"",
            item.name,
            item.vendor,
            format_luid(item.luid),
            item.adapter
        );
    }
    Ok(())
}

/// 10 s de conteúdo a 30 fps, 4→8→4 Mbps a cada 2 s. A textura muda a cada quadro.
pub fn run_switch_test(
    kind: VideoEncoderKind,
    index: Option<usize>,
    vbv_ms: u64,
    mode: Option<u32>,
    content: TestContent,
) -> Result<(), String> {
    startup()?;
    let kind = resolve_switch_encoder(kind)?;
    let luid = match (kind, index) {
        (VideoEncoderKind::Mf, Some(index)) => list_mfts()?
            .get(index)
            .map(|item| item.luid)
            .ok_or_else(|| format!("--mft-indice {index} está fora da lista. Use --mft-listar."))?,
        (VideoEncoderKind::Mf, None) => {
            let capture = default_luid()?;
            let list = list_mfts()?;
            let keys: Vec<MftKey> = list.iter().map(MftKey::from).collect();
            let picked = default_mft_index(&keys, capture.LowPart, capture.HighPart).ok_or_else(|| {
                format!(
                    "nenhum MFT H.264 do fabricante no adaptador {} da captura (o DX12 foi descartado). Use --mft-listar.",
                    format_luid(capture)
                )
            })?;
            list[picked].luid
        }
        (VideoEncoderKind::Ffmpeg | VideoEncoderKind::Nvenc, _) => default_luid()?,
        (VideoEncoderKind::Auto, _) => {
            return Err("encoder auto não foi resolvido".into());
        }
    };
    let (device, context) = create_device(luid)?;
    let gpu = Gpu::new(&device, &context)?;
    let texture = nv12_texture(&device, TEST_WIDTH, TEST_HEIGHT)?;
    match kind {
        VideoEncoderKind::Ffmpeg => {
            let mut encoder = crate::encode::Encoder::open(
                &gpu,
                TEST_WIDTH,
                TEST_HEIGHT,
                4_000_000,
                vbv_ms,
                crate::encode::Output::Memory,
                crate::encode::H264EncodeProfile::High,
            )?;
            run_bands(
                &gpu,
                &texture,
                vbv_ms,
                encoder.encoder_name().to_string(),
                content,
                |action| encoder.encode_texture(&gpu, &texture, action),
            )
        }
        VideoEncoderKind::Mf => {
            let mut encoder = MfEncoder::open(
                &device,
                TEST_WIDTH,
                TEST_HEIGHT,
                4_000_000,
                index,
                mode,
                false,
            )?;
            let name = encoder.name.clone();
            run_bands(&gpu, &texture, vbv_ms, name, content, |action| {
                encoder.encode_texture(&texture, action)
            })
        }
        VideoEncoderKind::Auto => return Err("encoder auto não foi resolvido".into()),
        VideoEncoderKind::Nvenc => {
            let mut encoder = crate::encode_nvenc::NvencEncoder::open(
                &device,
                TEST_WIDTH,
                TEST_HEIGHT,
                4_000_000,
                vbv_ms,
            )?;
            run_bands(
                &gpu,
                &texture,
                vbv_ms,
                "nvenc".to_string(),
                content,
                |action| encoder.encode_texture(&texture, action),
            )
        }
    }
}

fn run_bands(
    gpu: &Gpu,
    texture: &ID3D11Texture2D,
    vbv_ms: u64,
    name: String,
    content: TestContent,
    mut encode: impl FnMut(FrameAction) -> Result<EncodedFrame, String>,
) -> Result<(), String> {
    eprintln!(
        "[encode-poc] teste-troca encoder={name} quadros={TEST_FRAMES} parado={STILL_FRAMES} fps={TEST_FPS} tamanho={TEST_WIDTH}x{TEST_HEIGHT} conteudo={}",
        content.name()
    );
    let mut bands: Vec<Band> = Vec::new();
    let mut marked = false;
    let mut delay_sum = 0.0f64;
    let mut delay_max = 0.0f64;
    let mut delay_count = 0u64;
    let mut depth_max = 0u32;
    let mut keys = KeyStats::default();
    let mut still_bytes = 0u64;
    let mut still_filler = 0u64;
    let frozen = fill(
        content,
        TEST_FRAMES - 1,
        TEST_WIDTH,
        TEST_HEIGHT,
        TEST_WIDTH,
    );
    for frame in 0..TEST_FRAMES + STILL_FRAMES {
        let still = frame >= TEST_FRAMES;
        let bps = if still {
            4_000_000
        } else if (frame / BAND_FRAMES) % 2 == 0 {
            4_000_000
        } else {
            8_000_000
        };
        if !still && bands.last().is_none_or(|band: &Band| band.bps != bps) {
            bands.push(Band {
                bps,
                frames: 0,
                bytes: 0,
                filler: 0,
                idr: 0,
                qp_sum: 0,
                qp_count: 0,
            });
        }
        let pitch = TEST_WIDTH;
        let owned;
        let scene: &[u8] = if still {
            &frozen
        } else {
            owned = fill(content, frame, TEST_WIDTH, TEST_HEIGHT, pitch);
            &owned
        };
        gpu.upload_nv12(texture, scene, pitch)?;
        let action = switch_action(frame, bps, vbv_ms);
        let mut encoded = encode(action)?;
        if encoded.key && !marked {
            match mark_constrained_high_sps(&mut encoded.data) {
                Some(true) => {
                    eprintln!("[encode-poc] teste-troca SPS: constraint_set4/5 marcados (0x0c)")
                }
                Some(false) => eprintln!("[encode-poc] teste-troca SPS já era Constrained High"),
                None => eprintln!("[encode-poc] teste-troca SPS sem marca Constrained High"),
            }
            marked = true;
        }
        let rate_now = !still && frame > 0 && frame % BAND_FRAMES == 0;
        let key_now = frame % TEST_FPS == 0 && matches!(frame / TEST_FPS, 1 | 3 | 5 | 7 | 9);
        note_switch(rate_now, key_now, &encoded.data, &mut keys);
        if still {
            still_bytes += encoded.bytes;
            still_filler += crate::webrtc::filler_nal_bytes(&encoded.data);
        } else {
            let band = bands.last_mut().expect("a faixa acabou de ser criada");
            band.frames += 1;
            band.bytes += encoded.bytes;
            band.filler += crate::webrtc::filler_nal_bytes(&encoded.data);
            if annexb_has_idr(&encoded.data) {
                band.idr += 1;
            }
            if let Some(qp) = encoded.qp {
                band.qp_sum += i64::from(qp);
                band.qp_count += 1;
            }
        }
        note_delay(
            &encoded,
            &mut delay_sum,
            &mut delay_max,
            &mut delay_count,
            &mut depth_max,
        );
    }
    let still_seconds = f64::from(STILL_FRAMES) / f64::from(TEST_FPS);
    let still_mean = still_bytes / u64::from(STILL_FRAMES);
    let still_effective = still_bytes as f64 * 8.0 / still_seconds / 1_000_000.0;
    let still_without =
        still_bytes.saturating_sub(still_filler) as f64 * 8.0 / still_seconds / 1_000_000.0;
    let mut idr_total = 0u64;
    for (index, band) in bands.iter().enumerate() {
        let seconds = band.frames as f64 / f64::from(TEST_FPS);
        let mean = if band.frames > 0 {
            band.bytes / band.frames
        } else {
            0
        };
        let effective = if seconds > 0.0 {
            band.bytes as f64 * 8.0 / seconds / 1_000_000.0
        } else {
            0.0
        };
        let without = if seconds > 0.0 {
            band.bytes.saturating_sub(band.filler) as f64 * 8.0 / seconds / 1_000_000.0
        } else {
            0.0
        };
        idr_total += band.idr;
        let qp = if band.qp_count > 0 {
            format!("{:.1}", band.qp_sum as f64 / band.qp_count as f64)
        } else {
            "-".to_string()
        };
        eprintln!(
            "[encode-poc] teste-troca faixa={index} alvo={}Mbps quadros={} bytes_medio={mean} bitrate_efetivo={effective:.2}Mbps bitrate_sem_filler={without:.2}Mbps filler_bytes={} idr={} qp_medio={qp}",
            band.bps / 1_000_000,
            band.frames,
            band.filler,
            band.idr
        );
    }
    let delay = if delay_count > 0 {
        format!("{:.2}", delay_sum / delay_count as f64)
    } else {
        "-".to_string()
    };
    let depth = if delay_count > 0 {
        depth_max.to_string()
    } else {
        "-".to_string()
    };
    eprintln!(
        "[encode-poc] teste-troca resumo encoder={name} conteudo={} idr_total={idr_total} idr_pedidos={} idr_com_sps_pps={} idr_nos_pedidos={} idr_nas_trocas={} parado_bytes_medio={still_mean} parado_efetivo={still_effective:.2}Mbps parado_sem_filler={still_without:.2}Mbps filler_parado={still_filler} atraso_medio_ms={delay} quadros_dentro_max={depth}",
        content.name(),
        keys.requests,
        keys.with_sets,
        keys.on_request,
        keys.on_change
    );
    Ok(())
}

struct Band {
    bps: i64,
    frames: u64,
    bytes: u64,
    filler: u64,
    idr: u64,
    qp_sum: i64,
    qp_count: u64,
}

fn fill(content: TestContent, frame: u32, width: u32, height: u32, pitch: u32) -> Vec<u8> {
    match content {
        TestContent::Detalhe => fill_scene(frame, width, height, pitch),
        TestContent::Facil => fill_easy(frame, width, height, pitch),
    }
}

/// Listras finas em movimento e ruído moderado, novo a cada quadro. O gradiente
/// liso comprimia a ~3 Mbps mesmo com alvo de 8.
fn fill_scene(frame: u32, width: u32, height: u32, pitch: u32) -> Vec<u8> {
    let y_rows = height as usize;
    let uv_rows = height as usize / 2;
    let mut data = vec![0u8; pitch as usize * (y_rows + uv_rows)];
    let shift = frame.wrapping_mul(3);
    for y in 0..height {
        for x in 0..width {
            let sx = x.wrapping_add(shift);
            let stripes = if (sx / 2) & 1 == 0 { 48u8 } else { 208 };
            let band = if (sx.wrapping_add(y) / 6) & 1 == 0 {
                0
            } else {
                36
            };
            let noise = (mix(x, y, frame) & 47) as u8;
            data[y as usize * pitch as usize + x as usize] =
                stripes.saturating_sub(band).saturating_add(noise);
        }
    }
    let uv_base = pitch as usize * y_rows;
    for y in 0..height / 2 {
        for x in 0..width / 2 {
            let sx = x.wrapping_mul(2).wrapping_add(shift);
            let n = mix(sx, y, frame);
            let i = uv_base + y as usize * pitch as usize + x as usize * 2;
            data[i] = 96u8.wrapping_add((n & 63) as u8);
            data[i + 1] = 96u8.wrapping_add(((n >> 8) & 63) as u8);
        }
    }
    data
}

/// Rampa de um em um, rolando dois pixels por quadro. Croma liso. Cabe bem abaixo de 4 Mbps.
fn fill_easy(frame: u32, width: u32, height: u32, pitch: u32) -> Vec<u8> {
    let y_rows = height as usize;
    let uv_rows = height as usize / 2;
    let mut data = vec![128u8; pitch as usize * (y_rows + uv_rows)];
    let shift = frame.wrapping_mul(2);
    for y in 0..height {
        for x in 0..width {
            let sx = x.wrapping_add(shift);
            data[y as usize * pitch as usize + x as usize] = (sx.wrapping_add(y) & 255) as u8;
        }
    }
    data
}

fn mix(x: u32, y: u32, frame: u32) -> u32 {
    let mut state =
        x.wrapping_mul(0x9E37_79B9) ^ y.wrapping_mul(0x85EB_CA6B) ^ frame.wrapping_mul(0xC2B2_AE35);
    state ^= state >> 16;
    state = state.wrapping_mul(0x7FEB_352D);
    state ^ (state >> 15)
}

/// Comprimento de 4 bytes (AVCC) vira start code. Annex B passa direto.
pub fn to_annexb(data: &[u8]) -> Vec<u8> {
    if data.starts_with(&[0, 0, 0, 1]) || data.starts_with(&[0, 0, 1]) {
        return data.to_vec();
    }
    let mut out = Vec::with_capacity(data.len() + 16);
    let mut i = 0;
    while i + 4 <= data.len() {
        let len = u32::from_be_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]) as usize;
        i += 4;
        if len == 0 || i + len > data.len() {
            return data.to_vec();
        }
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(&data[i..i + len]);
        i += len;
    }
    if out.is_empty() {
        data.to_vec()
    } else {
        out
    }
}

fn startup() -> Result<(), String> {
    if MF_STARTED.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if hr.is_err() && hr.0 != 0x8001_0106u32 as i32 {
        MF_STARTED.store(false, Ordering::SeqCst);
        return Err(format!("CoInitializeEx: {hr:?}"));
    }
    unsafe { MFStartup(MF_VERSION, MFSTARTUP_LITE) }.map_err(|err| {
        MF_STARTED.store(false, Ordering::SeqCst);
        format!("MFStartup: {err}")
    })
}

fn list_mfts() -> Result<Vec<ListedMft>, String> {
    let mut rows = Vec::new();
    for adapter in adapters()? {
        for activate in enum_mfts(adapter.luid)? {
            let name = attr_string(&activate, &MFT_FRIENDLY_NAME_Attribute)
                .unwrap_or_else(|| "sem nome".into());
            let vendor = attr_string(&activate, &MFT_ENUM_HARDWARE_VENDOR_ID_Attribute)
                .unwrap_or_else(|| "-".into());
            rows.push(ListedMft {
                name,
                vendor,
                luid: adapter.luid,
                adapter: adapter.name.clone(),
                activate,
            });
        }
    }
    Ok(keep_matching_adapter(rows))
}

fn enum_mfts(luid: LUID) -> Result<Vec<IMFActivate>, String> {
    let input = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: MFVideoFormat_NV12,
    };
    let output = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: MFVideoFormat_H264,
    };
    let flags = MFT_ENUM_FLAG(
        MFT_ENUM_FLAG_HARDWARE.0
            | MFT_ENUM_FLAG_SORTANDFILTER.0
            | MFT_ENUM_FLAG_ASYNCMFT.0
            | MFT_ENUM_FLAG_SYNCMFT.0,
    );
    let mut attrs = None;
    unsafe { MFCreateAttributes(&mut attrs, 1) }
        .map_err(|err| format!("MFCreateAttributes: {err}"))?;
    let attrs = attrs.ok_or("MFCreateAttributes devolveu vazio")?;
    unsafe { attrs.SetUINT64(&MFT_ENUM_ADAPTER_LUID, pack_luid(luid)) }
        .map_err(|err| format!("LUID do enumerador: {err}"))?;
    let mut array = ptr::null_mut();
    let mut count = 0u32;
    unsafe {
        MFTEnum2(
            MFT_CATEGORY_VIDEO_ENCODER,
            flags,
            Some(ptr::from_ref(&input)),
            Some(ptr::from_ref(&output)),
            &attrs,
            &mut array,
            &mut count,
        )
    }
    .map_err(|err| format!("MFTEnum2: {err}"))?;
    Ok(take_activates(array, count))
}

fn take_activates(array: *mut Option<IMFActivate>, count: u32) -> Vec<IMFActivate> {
    let mut out = Vec::new();
    if array.is_null() {
        return out;
    }
    unsafe {
        for index in 0..count as isize {
            if let Some(item) = ptr::read(array.offset(index)) {
                out.push(item);
            }
        }
        CoTaskMemFree(Some(array as *const _));
    }
    out
}

fn set_types(
    transform: &IMFTransform,
    width: u32,
    height: u32,
    bitrate: i64,
) -> Result<(), String> {
    let input = media_type(MFVideoFormat_NV12, width, height, bitrate)?;
    let output = output_type(width, height, bitrate)?;
    if set_io(transform, &input, &output).is_ok() {
        return Ok(());
    }
    eprintln!("[encode-poc] mft recusou perfil ou gop no tipo; abrindo sem esses atributos");
    let plain = media_type(MFVideoFormat_H264, width, height, bitrate)?;
    set_io(transform, &input, &plain)
}

fn set_io(
    transform: &IMFTransform,
    input: &IMFMediaType,
    output: &IMFMediaType,
) -> Result<(), String> {
    if unsafe { transform.SetOutputType(0, output, 0) }.is_ok()
        && unsafe { transform.SetInputType(0, input, 0) }.is_ok()
    {
        return Ok(());
    }
    unsafe { transform.SetInputType(0, input, 0) }.map_err(|err| format!("SetInputType: {err}"))?;
    unsafe { transform.SetOutputType(0, output, 0) }.map_err(|err| format!("SetOutputType: {err}"))
}

fn media_type(
    subtype: GUID,
    width: u32,
    height: u32,
    bitrate: i64,
) -> Result<IMFMediaType, String> {
    let kind = unsafe { MFCreateMediaType() }.map_err(|err| format!("MFCreateMediaType: {err}"))?;
    unsafe { kind.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video) }
        .map_err(|err| format!("MAJOR_TYPE: {err}"))?;
    unsafe { kind.SetGUID(&MF_MT_SUBTYPE, &subtype) }.map_err(|err| format!("SUBTYPE: {err}"))?;
    unsafe {
        kind.SetUINT64(
            &MF_MT_FRAME_SIZE,
            (u64::from(width) << 32) | u64::from(height),
        )
    }
    .map_err(|err| format!("FRAME_SIZE: {err}"))?;
    unsafe { kind.SetUINT64(&MF_MT_FRAME_RATE, (u64::from(TEST_FPS) << 32) | 1) }
        .map_err(|err| format!("FRAME_RATE: {err}"))?;
    unsafe { kind.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32) }
        .map_err(|err| format!("INTERLACE: {err}"))?;
    unsafe { kind.SetUINT32(&MF_MT_AVG_BITRATE, bitrate as u32) }
        .map_err(|err| format!("AVG_BITRATE: {err}"))?;
    Ok(kind)
}

fn output_type(width: u32, height: u32, bitrate: i64) -> Result<IMFMediaType, String> {
    let kind = media_type(MFVideoFormat_H264, width, height, bitrate)?;
    unsafe { kind.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32) }
        .map_err(|err| format!("MF_MT_MPEG2_PROFILE: {err}"))?;
    // 0 pede GOP sem keyframe periódico, o mesmo que CODECAPI_AVEncMPVGOPSize 0.
    unsafe { kind.SetUINT32(&MF_MT_MAX_KEYFRAME_SPACING, 0) }
        .map_err(|err| format!("MF_MT_MAX_KEYFRAME_SPACING: {err}"))?;
    Ok(kind)
}

fn log_output_type(transform: &IMFTransform) {
    let Ok(kind) = (unsafe { transform.GetOutputCurrentType(0) }) else {
        eprintln!("[encode-poc] mft tipo perfil=- gop_spacing=-");
        return;
    };
    let text = |value: windows::core::Result<u32>| {
        value
            .map(|item| item.to_string())
            .unwrap_or_else(|_| "-".into())
    };
    eprintln!(
        "[encode-poc] mft tipo perfil={} gop_spacing={}",
        text(unsafe { kind.GetUINT32(&MF_MT_MPEG2_PROFILE) }),
        text(unsafe { kind.GetUINT32(&MF_MT_MAX_KEYFRAME_SPACING) })
    );
}

fn note_delay(
    encoded: &EncodedFrame,
    sum: &mut f64,
    max: &mut f64,
    count: &mut u64,
    depth_max: &mut u32,
) {
    if let Some(delay) = encoded.mft_delay_ms {
        *sum += delay;
        *max = max.max(delay);
        *count += 1;
    }
    if let Some(depth) = encoded.mft_depth {
        *depth_max = (*depth_max).max(depth);
    }
}

/// CBR no NVIDIA, porque os VBR ficaram presos no bitrate inicial. PeakConstrainedVBR
/// no AMD, que acompanhou 4 e 8 Mbps. Os outros fabricantes ficam no PeakConstrainedVBR.
fn default_rate_mode(name: &str, vendor: &str) -> (u32, &'static str) {
    let tokens = vendor_tokens(name, vendor);
    if tokens.iter().any(|token| *token == "nvidia") {
        (
            0,
            "NVIDIA: só o CBR aplica a troca de bitrate no meio do fluxo",
        )
    } else if tokens
        .iter()
        .any(|token| *token == "amd" || *token == "radeon")
    {
        (1, "AMD: o PeakConstrainedVBR aplicou a troca de bitrate")
    } else {
        (1, "fabricante sem medida; PeakConstrainedVBR")
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum KeyMethod {
    Force,
    Picture,
    Gop,
    Drain,
    Recreate,
}

impl KeyMethod {
    fn name(self) -> &'static str {
        match self {
            Self::Force => "ForceKeyFrame",
            Self::Picture => "picture_type",
            Self::Gop => "gop",
            Self::Drain => "drenar",
            Self::Recreate => "recriar",
        }
    }

    fn next(self) -> Option<Self> {
        match self {
            Self::Force => Some(Self::Picture),
            Self::Picture => Some(Self::Gop),
            Self::Gop => Some(Self::Drain),
            Self::Drain => Some(Self::Recreate),
            Self::Recreate => None,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct KeyPrep {
    force: bool,
    picture: bool,
    gop: bool,
}

enum KeyTry {
    Hit {
        data: Vec<u8>,
        timing: FrameTiming,
        when: &'static str,
        extra_ms: Option<f64>,
    },
    Miss {
        data: Vec<u8>,
        timing: FrameTiming,
        extra_ms: Option<f64>,
    },
}

fn extra_text(extra_ms: Option<f64>) -> String {
    extra_ms
        .map(|ms| format!(" ms={ms:.1}"))
        .unwrap_or_default()
}

fn sequence_sets(transform: &IMFTransform) -> ParameterSets {
    let mut sets = ParameterSets::default();
    let Ok(kind) = (unsafe { transform.GetOutputCurrentType(0) }) else {
        return sets;
    };
    let Ok(size) = (unsafe { kind.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER) }) else {
        return sets;
    };
    if size == 0 {
        return sets;
    }
    let mut blob = vec![0u8; size as usize];
    if unsafe { kind.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut blob, None) }.is_err() {
        return sets;
    }
    sets.observe(&to_annexb(&blob));
    if sets.is_complete() {
        eprintln!("[encode-poc] mft sps/pps lidos do tipo de saída");
    }
    sets
}

/// Troca de bitrate nos segundos 2, 4, 6 e 8. Keyframe nos segundos 1, 3, 5, 7 e 9.
fn switch_action(frame: u32, bps: i64, vbv_ms: u64) -> FrameAction {
    let key = frame % TEST_FPS == 0 && matches!(frame / TEST_FPS, 1 | 3 | 5 | 7 | 9);
    let rate = frame > 0 && frame < TEST_FRAMES && frame % BAND_FRAMES == 0;
    match (rate, key) {
        (true, true) => FrameAction::BitrateKeyframe { bps, vbv_ms },
        (true, false) => FrameAction::Bitrate { bps, vbv_ms },
        (false, true) => FrameAction::Keyframe,
        (false, false) => FrameAction::None,
    }
}

#[derive(Default)]
struct KeyStats {
    requests: u64,
    with_sets: u64,
    on_request: u64,
    on_change: u64,
    awaiting_request: bool,
    awaiting_change: bool,
}

/// Um IDR no quadro do pedido, ou no seguinte, conta em `on_request`.
/// Um IDR no quadro da troca, ou no seguinte, conta em `on_change`.
fn note_switch(rate: bool, key: bool, data: &[u8], stats: &mut KeyStats) {
    let idr = annexb_has_idr(data);
    let sets = idr && annexb_has_nal_type(data, 7) && annexb_has_nal_type(data, 8);
    if rate {
        if idr {
            stats.on_change += 1;
        }
        stats.awaiting_change = true;
    } else if stats.awaiting_change {
        if idr {
            stats.on_change += 1;
        }
        stats.awaiting_change = false;
    }
    if key {
        stats.requests += 1;
        if idr {
            stats.on_request += 1;
            if sets {
                stats.with_sets += 1;
            }
            stats.awaiting_request = false;
        } else {
            stats.awaiting_request = true;
        }
    } else if stats.awaiting_request {
        if idr {
            stats.on_request += 1;
            if sets {
                stats.with_sets += 1;
            }
        }
        stats.awaiting_request = false;
    }
}

fn rate_label_for(mode: Option<u32>) -> &'static str {
    match mode {
        Some(0) => "cbr",
        Some(2) => "vbr",
        Some(1) | None => "vbr_peak",
        _ => "mft",
    }
}

fn set_low_latency(codec: &ICodecAPI) {
    let low = var_bool(true);
    if let Err(err) = unsafe { codec.SetValue(&CODECAPI_AVLowLatencyMode, &low) } {
        eprintln!("[encode-poc] mft SetValue baixa_latencia falhou: {err}");
    }
}

fn set_rate_before_type(
    codec: &ICodecAPI,
    mean_bps: i64,
    forced: Option<u32>,
) -> Result<(), String> {
    if let Some(mode) = forced {
        if let Err(err) = set_u32(codec, &CODECAPI_AVEncCommonRateControlMode, mode) {
            eprintln!(
                "[encode-poc] mft SetValue rc={mode} ({}) falhou: {err}",
                rc_name(Some(mode))
            );
        }
        let cap = crate::rate::MAX_BPS as u32;
        if let Err(err) = set_u32(codec, &CODECAPI_AVEncCommonMaxBitRate, cap) {
            eprintln!("[encode-poc] mft SetValue pico={cap} falhou: {err}");
        }
        set_mean(codec, mean_bps)?;
        let read = read_u32(&unsafe { codec.GetValue(&CODECAPI_AVEncCommonRateControlMode) }.ok());
        eprintln!(
            "[encode-poc] mft rc pedido={} modo_lido={} antes do tipo",
            rc_name(Some(mode)),
            rc_name(read)
        );
        return Ok(());
    }
    let mode = eAVEncCommonRateControlMode_PeakConstrainedVBR.0 as u32;
    let cap = crate::rate::MAX_BPS as u32;
    let mode_ok = set_u32(codec, &CODECAPI_AVEncCommonRateControlMode, mode).is_ok();
    let peak_set = mode_ok && set_u32(codec, &CODECAPI_AVEncCommonMaxBitRate, cap).is_ok();
    if peak_set {
        set_u32(codec, &CODECAPI_AVEncCommonMeanBitRate, mean_bps as u32)
            .map_err(|err| format!("SetValue media: {err}"))?;
        log_rate(codec, mean_bps);
        let read = read_u32(&unsafe { codec.GetValue(&CODECAPI_AVEncCommonMaxBitRate) }.ok());
        if read.is_none_or(|value| value == cap) {
            eprintln!(
                "[encode-poc] mft rc pedido=PeakConstrainedVBR({mode}) pico={cap} media={mean_bps} antes do tipo"
            );
            return Ok(());
        }
        eprintln!(
            "[encode-poc] mft pico recusado na abertura: pedido={cap} lido={}; tentando UnconstrainedVBR só com a média",
            text_u32(read)
        );
    } else {
        eprintln!(
            "[encode-poc] mft pico recusado na abertura (SetValue do PeakConstrainedVBR ou do teto falhou); tentando UnconstrainedVBR só com a média"
        );
    }
    let free = eAVEncCommonRateControlMode_UnconstrainedVBR.0 as u32;
    set_u32(codec, &CODECAPI_AVEncCommonRateControlMode, free)
        .map_err(|err| format!("UnconstrainedVBR: {err}"))?;
    set_mean(codec, mean_bps)
}

fn try_set_u32(codec: &ICodecAPI, api: &GUID, value: u32, label: &str) {
    if let Err(err) = set_u32(codec, api, value) {
        eprintln!("[encode-poc] mft SetValue {label}={value} falhou: {err}");
    }
}

fn set_mean(codec: &ICodecAPI, bps: i64) -> Result<(), String> {
    let value = var_u32(bps as u32);
    unsafe { codec.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &value) }
        .map_err(|err| format!("SetValue media: {err}"))?;
    log_rate(codec, bps);
    Ok(())
}

fn log_rate(codec: &ICodecAPI, bps: i64) {
    let mean = read_u32(&unsafe { codec.GetValue(&CODECAPI_AVEncCommonMeanBitRate) }.ok());
    let cap = read_u32(&unsafe { codec.GetValue(&CODECAPI_AVEncCommonMaxBitRate) }.ok());
    let mode = read_u32(&unsafe { codec.GetValue(&CODECAPI_AVEncCommonRateControlMode) }.ok());
    eprintln!(
        "[encode-poc] mft taxa pedida={bps} modo_lido={} media_lida={} pico_lido={}",
        rc_name(mode),
        text_u32(mean),
        text_u32(cap)
    );
}

fn log_bitrate_support(codec: &ICodecAPI) {
    eprintln!(
        "[encode-poc] mft troca media suportado={} modificavel={} teto suportado={} modificavel={}",
        yes(supported(codec, &CODECAPI_AVEncCommonMeanBitRate)),
        yes(modifiable(codec, &CODECAPI_AVEncCommonMeanBitRate)),
        yes(supported(codec, &CODECAPI_AVEncCommonMaxBitRate)),
        yes(modifiable(codec, &CODECAPI_AVEncCommonMaxBitRate))
    );
}

fn log_applied(codec: &ICodecAPI) {
    let read = |api: &GUID| {
        read_u32(&unsafe { codec.GetValue(api) }.ok())
            .map(|value| value.to_string())
            .unwrap_or_else(|| "-".into())
    };
    let latency = read(&CODECAPI_AVLowLatencyMode);
    let stuck = if latency == "1" { "sim" } else { "não" };
    eprintln!(
        "[encode-poc] mft aplicado rc={} pico={} gop={} bframes={} baixa_latencia={} (pedida=1 pegou={stuck}) perfil={}",
        rc_name(read_u32(&unsafe { codec.GetValue(&CODECAPI_AVEncCommonRateControlMode) }.ok())),
        read(&CODECAPI_AVEncCommonMaxBitRate),
        read(&CODECAPI_AVEncMPVGOPSize),
        read(&CODECAPI_AVEncMPVDefaultBPictureCount),
        latency,
        read(&CODECAPI_AVEncMPVProfile)
    );
}

fn rc_name(mode: Option<u32>) -> String {
    match mode {
        Some(0) => "CBR(0)".into(),
        Some(1) => "PeakConstrainedVBR(1)".into(),
        Some(2) => "UnconstrainedVBR(2)".into(),
        Some(4) => "LowDelayVBR(4)".into(),
        Some(5) => "GlobalVBR(5)".into(),
        Some(6) => "GlobalLowDelayVBR(6)".into(),
        Some(other) => other.to_string(),
        None => "-".into(),
    }
}

fn text_u32(value: Option<u32>) -> String {
    value
        .map(|item| item.to_string())
        .unwrap_or_else(|| "-".into())
}

fn supported(codec: &ICodecAPI, api: &GUID) -> i32 {
    unsafe { (Interface::vtable(codec).IsSupported)(Interface::as_raw(codec), api).0 }
}

fn modifiable(codec: &ICodecAPI, api: &GUID) -> i32 {
    unsafe { codec.IsModifiable(api).0 }
}

fn yes(hr: i32) -> &'static str {
    if hr == 0 {
        "sim"
    } else {
        "não"
    }
}

fn set_u32(codec: &ICodecAPI, api: &GUID, value: u32) -> Result<(), String> {
    let variant = var_u32(value);
    unsafe { codec.SetValue(api, &variant) }.map_err(|err| format!("SetValue {value}: {err}"))
}

fn var_u32(value: u32) -> VARIANT {
    let mut variant = VARIANT::default();
    unsafe {
        (*variant.Anonymous.Anonymous).vt = VT_UI4;
        (*variant.Anonymous.Anonymous).Anonymous.ulVal = value;
    }
    variant
}

fn var_bool(on: bool) -> VARIANT {
    let mut variant = VARIANT::default();
    unsafe {
        (*variant.Anonymous.Anonymous).vt = VT_BOOL;
        (*variant.Anonymous.Anonymous).Anonymous.boolVal =
            windows::Win32::Foundation::VARIANT_BOOL(if on { -1 } else { 0 });
    }
    variant
}

fn read_u32(value: &Option<VARIANT>) -> Option<u32> {
    let value = value.as_ref()?;
    unsafe {
        let inner = &value.Anonymous.Anonymous;
        if inner.vt == VT_UI4 {
            Some(inner.Anonymous.ulVal)
        } else if inner.vt == VT_I4 {
            Some(inner.Anonymous.lVal as u32)
        } else if inner.vt == VT_BOOL {
            Some(u32::from(inner.Anonymous.boolVal.0 != 0))
        } else {
            None
        }
    }
}

fn buffer_bytes(buffer: &IMFMediaBuffer) -> Result<Vec<u8>, String> {
    let mut ptr = std::ptr::null_mut();
    let mut len = 0u32;
    unsafe { buffer.Lock(&mut ptr, None, Some(&mut len)) }.map_err(|err| format!("Lock: {err}"))?;
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) }.to_vec();
    unsafe { buffer.Unlock() }.ok();
    Ok(bytes)
}

fn attr_string(attrs: &IMFAttributes, key: &GUID) -> Option<String> {
    let mut ptr = windows::core::PWSTR::null();
    let mut len = 0u32;
    unsafe {
        attrs.GetAllocatedString(key, &mut ptr, &mut len).ok()?;
        if ptr.is_null() {
            return None;
        }
        let text = ptr.to_string().ok();
        CoTaskMemFree(Some(ptr.as_ptr() as *const _));
        text
    }
}

fn nv12_texture(device: &ID3D11Device, width: u32, height: u32) -> Result<ID3D11Texture2D, String> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_NV12,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
        CPUAccessFlags: 0,
        MiscFlags: 0,
    };
    let mut texture = None;
    unsafe { device.CreateTexture2D(&desc, None, Some(&mut texture)) }
        .map_err(|err| format!("textura NV12 de teste: {err}"))?;
    texture.ok_or_else(|| "CreateTexture2D devolveu vazio".into())
}

fn create_device(luid: LUID) -> Result<(ID3D11Device, ID3D11DeviceContext), String> {
    let factory: IDXGIFactory1 =
        unsafe { CreateDXGIFactory1() }.map_err(|err| format!("CreateDXGIFactory1: {err}"))?;
    let mut index = 0u32;
    let adapter = loop {
        let adapter = unsafe { factory.EnumAdapters1(index) }
            .map_err(|_| format!("nenhum adaptador com LUID {}", format_luid(luid)))?;
        let desc = unsafe { adapter.GetDesc1() }.map_err(|err| format!("GetDesc1: {err}"))?;
        if same_luid(desc.AdapterLuid, luid) {
            break adapter;
        }
        index += 1;
    };
    let mut device = None;
    let mut context = None;
    let flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT.0 | D3D11_CREATE_DEVICE_VIDEO_SUPPORT.0;
    unsafe {
        D3D11CreateDevice(
            &adapter,
            D3D_DRIVER_TYPE_UNKNOWN,
            HMODULE(ptr::null_mut()),
            windows::Win32::Graphics::Direct3D11::D3D11_CREATE_DEVICE_FLAG(flags),
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
    }
    .map_err(|err| format!("D3D11CreateDevice: {err}"))?;
    let device = device.ok_or("D3D11CreateDevice sem device")?;
    let context = context.ok_or("D3D11CreateDevice sem contexto")?;
    let name = adapter_name(&adapter)?;
    eprintln!(
        "[encode-poc] d3d11 adaptador=\"{name}\" flags=BGRA_SUPPORT|VIDEO_SUPPORT luid={}",
        format_luid(luid)
    );
    Ok((device, context))
}

fn prepare_mft_device(device: &ID3D11Device) -> Result<(), String> {
    let multithread: ID3D11Multithread = device
        .cast()
        .map_err(|err| format!("ID3D11Multithread: {err}"))?;
    let before = unsafe { multithread.GetMultithreadProtected() };
    let _ = unsafe { multithread.SetMultithreadProtected(true) };
    let after = unsafe { multithread.GetMultithreadProtected() };
    let video = device.cast::<ID3D11VideoDevice>();
    eprintln!(
        "[encode-poc] d3d11 video_support={} multithread_antes={} multithread={}",
        if video.is_ok() { "sim" } else { "não" },
        on(before),
        on(after)
    );
    if video.is_err() {
        return Err(
            "o device não tem D3D11_CREATE_DEVICE_VIDEO_SUPPORT (ID3D11VideoDevice). O MFT precisa dele antes do SET_D3D_MANAGER."
                .into(),
        );
    }
    if after.0 == 0 {
        return Err("SetMultithreadProtected(TRUE) não ficou ligado".into());
    }
    Ok(())
}

fn on(value: windows::core::BOOL) -> &'static str {
    if value.0 != 0 {
        "sim"
    } else {
        "não"
    }
}

pub fn device_adapter_name(device: &ID3D11Device) -> Result<String, String> {
    let dxgi: IDXGIDevice = device.cast().map_err(|err| format!("IDXGIDevice: {err}"))?;
    let adapter = unsafe { dxgi.GetAdapter() }.map_err(|err| format!("GetAdapter: {err}"))?;
    let adapter: IDXGIAdapter1 = adapter
        .cast()
        .map_err(|err| format!("IDXGIAdapter1: {err}"))?;
    adapter_name(&adapter)
}

pub fn default_adapter_name() -> Result<String, String> {
    let luid = default_luid()?;
    adapters()?
        .into_iter()
        .find(|item| same_luid(item.luid, luid))
        .map(|item| item.name)
        .ok_or_else(|| "o adaptador 0 não apareceu na lista DXGI".into())
}

fn resolve_switch_encoder(kind: VideoEncoderKind) -> Result<VideoEncoderKind, String> {
    if kind != VideoEncoderKind::Auto {
        return Ok(kind);
    }
    let adapter = default_adapter_name()?;
    let dll_error = if crate::schedule::adapter_is_nvidia(&adapter) {
        crate::encode_nvenc::probe_dll().err()
    } else {
        None
    };
    let (picked, reason) = crate::schedule::choose_auto_encoder(&adapter, dll_error.as_deref());
    eprintln!(
        "[encode-poc] encoder escolhido={} motivo={reason}",
        picked.name()
    );
    Ok(picked)
}

fn device_luid(device: &ID3D11Device) -> Result<LUID, String> {
    let dxgi: IDXGIDevice = device.cast().map_err(|err| format!("IDXGIDevice: {err}"))?;
    let adapter = unsafe { dxgi.GetAdapter() }.map_err(|err| format!("GetAdapter: {err}"))?;
    let adapter: IDXGIAdapter1 = adapter
        .cast()
        .map_err(|err| format!("IDXGIAdapter1: {err}"))?;
    let desc = unsafe { adapter.GetDesc1() }.map_err(|err| format!("GetDesc1: {err}"))?;
    Ok(desc.AdapterLuid)
}

fn default_luid() -> Result<LUID, String> {
    let factory: IDXGIFactory1 =
        unsafe { CreateDXGIFactory1() }.map_err(|err| format!("CreateDXGIFactory1: {err}"))?;
    let adapter =
        unsafe { factory.EnumAdapters1(0) }.map_err(|err| format!("EnumAdapters1: {err}"))?;
    let desc = unsafe { adapter.GetDesc1() }.map_err(|err| format!("GetDesc1: {err}"))?;
    Ok(desc.AdapterLuid)
}

struct AdapterInfo {
    luid: LUID,
    name: String,
}

fn adapters() -> Result<Vec<AdapterInfo>, String> {
    let factory: IDXGIFactory1 =
        unsafe { CreateDXGIFactory1() }.map_err(|err| format!("CreateDXGIFactory1: {err}"))?;
    let mut list = Vec::new();
    for index in 0..16u32 {
        let Ok(adapter) = (unsafe { factory.EnumAdapters1(index) }) else {
            break;
        };
        let desc = unsafe { adapter.GetDesc1() }.map_err(|err| format!("GetDesc1: {err}"))?;
        list.push(AdapterInfo {
            luid: desc.AdapterLuid,
            name: wide_text(&desc.Description),
        });
    }
    Ok(list)
}

fn adapter_name(adapter: &IDXGIAdapter1) -> Result<String, String> {
    let desc = unsafe { adapter.GetDesc1() }.map_err(|err| format!("GetDesc1: {err}"))?;
    Ok(wide_text(&desc.Description))
}

fn wide_text(chars: &[u16]) -> String {
    let end = chars.iter().position(|ch| *ch == 0).unwrap_or(chars.len());
    String::from_utf16_lossy(&chars[..end])
}

fn pack_luid(luid: LUID) -> u64 {
    u64::from(luid.LowPart) | (u64::from(luid.HighPart as u32) << 32)
}

fn same_luid(left: LUID, right: LUID) -> bool {
    left.LowPart == right.LowPart && left.HighPart == right.HighPart
}

fn format_luid(luid: LUID) -> String {
    format!("{:08x}:{:08x}", luid.HighPart as u32, luid.LowPart)
}

struct MftKey {
    name: String,
    vendor: String,
    adapter: String,
    low: u32,
    high: i32,
}

impl MftKey {
    fn from(item: &ListedMft) -> Self {
        Self {
            name: item.name.clone(),
            vendor: item.vendor.clone(),
            adapter: item.adapter.clone(),
            low: item.luid.LowPart,
            high: item.luid.HighPart,
        }
    }
}

struct FrameTiming {
    delay: Duration,
    inside: u32,
    asked_more: bool,
}

/// MFT do adaptador da captura. O DX12 fica de fora: recusou a troca de bitrate.
/// Entre os que sobram, o do fabricante do adaptador ganha.
fn default_mft_index(rows: &[MftKey], low: u32, high: i32) -> Option<usize> {
    let mut fallback = None;
    for (index, row) in rows.iter().enumerate() {
        if row.low != low || row.high != high || is_dx12(&row.name) {
            continue;
        }
        let tokens = vendor_tokens(&row.name, &row.vendor);
        if !tokens.is_empty() && adapter_has(&row.adapter, tokens) {
            return Some(index);
        }
        if fallback.is_none() {
            fallback = Some(index);
        }
    }
    fallback
}

fn is_dx12(name: &str) -> bool {
    name.to_ascii_lowercase().contains("dx12")
}

/// Um MFT que o `MFTEnum2` devolve em mais de uma GPU fica na do fabricante.
/// Microsoft (e quem não tem fabricante na descrição) permanece em cada uma.
fn kept_indexes(rows: &[MftKey]) -> Vec<usize> {
    let mut drop = vec![false; rows.len()];
    for i in 0..rows.len() {
        if drop[i] {
            continue;
        }
        let mut group = vec![i];
        for j in (i + 1)..rows.len() {
            if rows[j].name == rows[i].name {
                group.push(j);
            }
        }
        let several = group
            .iter()
            .any(|j| rows[*j].low != rows[i].low || rows[*j].high != rows[i].high);
        if !several {
            continue;
        }
        let tokens = vendor_tokens(&rows[i].name, &rows[i].vendor);
        if tokens.is_empty() {
            continue;
        }
        let matched: Vec<usize> = group
            .iter()
            .copied()
            .filter(|j| adapter_has(&rows[*j].adapter, tokens))
            .collect();
        if matched.is_empty() {
            continue;
        }
        for j in group {
            if !matched.contains(&j) {
                drop[j] = true;
            }
        }
    }
    (0..rows.len()).filter(|i| !drop[*i]).collect()
}

fn keep_matching_adapter(rows: Vec<ListedMft>) -> Vec<ListedMft> {
    let keys: Vec<MftKey> = rows
        .iter()
        .map(|row| MftKey {
            name: row.name.clone(),
            vendor: row.vendor.clone(),
            adapter: row.adapter.clone(),
            low: row.luid.LowPart,
            high: row.luid.HighPart,
        })
        .collect();
    let keep = kept_indexes(&keys);
    for (index, row) in rows.iter().enumerate() {
        if !keep.contains(&index) {
            eprintln!(
                "[encode-poc] mft \"{}\" também apareceu em \"{}\"; fica no adaptador do fabricante",
                row.name, row.adapter
            );
        }
    }
    rows.into_iter()
        .enumerate()
        .filter(|(index, _)| keep.contains(index))
        .map(|(_, row)| row)
        .collect()
}

fn vendor_tokens(name: &str, vendor: &str) -> &'static [&'static str] {
    let blob = format!(
        "{} {}",
        name.to_ascii_lowercase(),
        vendor.to_ascii_lowercase()
    );
    if blob.contains("nvidia") {
        &["nvidia"]
    } else if blob.contains("amd") || blob.contains("radeon") {
        &["amd", "radeon"]
    } else if blob.contains("intel") {
        &["intel"]
    } else {
        &[]
    }
}

fn adapter_has(adapter: &str, tokens: &[&str]) -> bool {
    let adapter = adapter.to_ascii_lowercase();
    tokens.iter().any(|token| adapter.contains(token))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn length_prefixed_nals_become_annex_b() {
        let avcc = [0, 0, 0, 2, 0x67, 0x64, 0, 0, 0, 1, 0x65];
        let annex = to_annexb(&avcc);
        assert!(annex.windows(4).any(|w| w == [0, 0, 0, 1]));
        assert!(crate::webrtc::annexb_has_idr(&annex));
        let already = [0u8, 0, 0, 1, 0x67];
        assert_eq!(to_annexb(&already), already);
    }

    fn key(name: &str, vendor: &str, adapter: &str, low: u32) -> MftKey {
        MftKey {
            name: name.to_string(),
            vendor: vendor.to_string(),
            adapter: adapter.to_string(),
            low,
            high: 0,
        }
    }

    #[test]
    fn an_mft_seen_on_two_gpus_stays_on_the_vendor_adapter() {
        let rows = vec![
            key("AMDh264Encoder", "AMD", "NVIDIA GeForce RTX 3070 Ti", 1),
            key(
                "NVIDIA H.264 Encoder MFT",
                "NVIDIA",
                "NVIDIA GeForce RTX 3070 Ti",
                1,
            ),
            key("AMDh264Encoder", "AMD", "AMD Radeon Graphics", 2),
            key("H264 Encoder MFT", "AMD", "AMD Radeon Graphics", 2),
            key(
                "Microsoft AVC DX12 Encoder",
                "Microsoft",
                "NVIDIA GeForce RTX 3070 Ti",
                1,
            ),
            key(
                "Microsoft AVC DX12 Encoder",
                "Microsoft",
                "AMD Radeon Graphics",
                2,
            ),
        ];
        let kept: Vec<_> = kept_indexes(&rows).into_iter().map(|i| &rows[i]).collect();
        assert!(kept
            .iter()
            .all(|row| row.name != "AMDh264Encoder" || row.low == 2));
        assert!(kept
            .iter()
            .any(|row| row.name.starts_with("NVIDIA") && row.low == 1));
        assert_eq!(
            kept.iter()
                .filter(|row| row.name.starts_with("Microsoft"))
                .count(),
            2
        );
    }

    #[test]
    fn the_capture_adapter_prefers_the_vendor_mft_over_dx12() {
        let rows = vec![
            key(
                "Microsoft AVC DX12 Encoder",
                "Microsoft",
                "NVIDIA GeForce RTX 3070 Ti",
                1,
            ),
            key(
                "NVIDIA H.264 Encoder MFT",
                "NVIDIA",
                "NVIDIA GeForce RTX 3070 Ti",
                1,
            ),
            key("AMDh264Encoder", "AMD", "AMD Radeon Graphics", 2),
        ];
        assert_eq!(default_mft_index(&rows, 1, 0), Some(1));
        assert_eq!(default_mft_index(&rows, 2, 0), Some(2));
        let only_dx12 = vec![key(
            "Microsoft AVC DX12 Encoder",
            "Microsoft",
            "NVIDIA GeForce RTX 3070 Ti",
            1,
        )];
        assert_eq!(default_mft_index(&only_dx12, 1, 0), None);
    }

    #[test]
    fn nvidia_opens_in_cbr_and_amd_in_peak_vbr() {
        assert_eq!(default_rate_mode("NVIDIA H.264 Encoder MFT", "NVIDIA").0, 0);
        assert_eq!(default_rate_mode("AMDh264Encoder", "AMD").0, 1);
        assert_eq!(default_rate_mode("H264 Encoder MFT", "AMD").0, 1);
        assert_eq!(
            default_rate_mode("Intel Quick Sync Video H.264 Encoder MFT", "Intel").0,
            1
        );
        assert!(default_rate_mode("NVIDIA H.264 Encoder MFT", "NVIDIA")
            .1
            .contains("CBR"));
        assert!(default_rate_mode("AMDh264Encoder", "AMD")
            .1
            .contains("PeakConstrainedVBR"));
    }

    #[test]
    fn the_scene_moves_and_is_not_full_scale_noise() {
        let first = fill_scene(0, 256, 16, 256);
        let second = fill_scene(1, 256, 16, 256);
        assert_ne!(first, second);
        let y = &first[..256 * 16];
        assert!(y.iter().any(|b| *b < 40));
        assert!(y.iter().any(|b| *b > 200));
    }

    #[test]
    fn the_switch_test_separates_keyframes_from_bitrate_changes() {
        let mut keys = Vec::new();
        let mut rates = Vec::new();
        for frame in 0..TEST_FRAMES + STILL_FRAMES {
            match switch_action(frame, 8_000_000, 1000) {
                FrameAction::Keyframe => keys.push(frame),
                FrameAction::Bitrate { .. } => rates.push(frame),
                FrameAction::BitrateKeyframe { .. } => {
                    panic!("quadro {frame} pede keyframe e troca juntos")
                }
                FrameAction::None => {}
            }
        }
        assert_eq!(keys, vec![30, 90, 150, 210, 270]);
        assert_eq!(rates, vec![60, 120, 180, 240]);

        let idr = [
            0u8, 0, 0, 1, 0x67, 100, 0, 31, 0, 0, 0, 1, 0x68, 0xce, 0, 0, 0, 1, 0x65, 0x88,
        ];
        let bare = [0u8, 0, 0, 1, 0x65, 0x88];
        let mut stats = KeyStats::default();
        note_switch(false, true, &idr, &mut stats);
        note_switch(false, true, &[0, 0, 0, 1, 0x41], &mut stats);
        note_switch(false, false, &idr, &mut stats);
        note_switch(true, false, &bare, &mut stats);
        note_switch(false, false, &[0, 0, 0, 1, 0x41], &mut stats);
        note_switch(false, true, &bare, &mut stats);
        note_switch(false, false, &[0, 0, 0, 1, 0x41], &mut stats);
        note_switch(true, false, &[0, 0, 0, 1, 0x41], &mut stats);
        note_switch(false, false, &bare, &mut stats);
        assert_eq!(stats.requests, 3);
        assert_eq!(stats.with_sets, 2);
        assert_eq!(
            stats.on_request, 3,
            "o IDR no quadro do pedido ou no seguinte conta"
        );
        assert_eq!(
            stats.on_change, 2,
            "o IDR da troca, neste quadro ou no seguinte, fica de fora do pedido"
        );
    }

    #[test]
    fn the_easy_scene_rolls_and_stays_smooth() {
        let first = fill_easy(0, 64, 8, 64);
        let second = fill_easy(1, 64, 8, 64);
        assert_ne!(first, second);
        let y = &first[..64 * 8];
        for row in y.chunks(64) {
            for pair in row.windows(2) {
                assert!(pair[0].abs_diff(pair[1]) <= 1);
            }
        }
    }
}
