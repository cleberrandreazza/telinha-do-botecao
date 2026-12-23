//! NVENC direto, sem FFmpeg. Os layouts abaixo foram transcritos de `nvEncodeAPI.h`
//! (API 12.2 e 13.1). Os campos novos da 13.1 ficam no espaço que era reservado, e o
//! tamanho de cada estrutura não mudou. A palavra de versão sai de
//! `NvEncodeAPIGetMaxSupportedVersion`, para acompanhar o driver. O aviso de copyright
//! vale para essa transcrição:
//!
//! Copyright (c) 2010-2026 NVIDIA Corporation
//!
//! Permission is hereby granted, free of charge, to any person obtaining a copy of this
//! software and associated documentation files (the "Software"), to deal in the Software
//! without restriction, including without limitation the rights to use, copy, modify,
//! merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//! permit persons to whom the Software is furnished to do so, subject to the following
//! conditions:
//!
//! The above copyright notice and this permission notice shall be included in all copies
//! or substantial portions of the Software.
//!
//! THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
//! INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
//! PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
//! HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//! CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE
//! OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

use std::ffi::{c_void, CStr};
use std::ptr;
use std::time::Instant;

use windows::core::{s, w, Interface, Owned};
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_BIND_RENDER_TARGET,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_NV12, DXGI_SAMPLE_DESC};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

use crate::native_stream::convert::Gpu;
use crate::native_stream::encode::{
    encode_even_dims, EncodedFrame, FrameAction, H264_GOP_FRAMES, H264_LEVEL_IDC_42, LiveEncode,
};
use crate::native_stream::encode_mf::to_annexb;
use crate::native_stream::schedule::vbv_bits;
use crate::native_stream::webrtc::annexb_has_idr;

const RC_VBR: u32 = 1;
const TUNING_ULL: u32 = 3;
const BUFFER_NV12: u32 = 1;
const PIC_STRUCT_FRAME: u32 = 1;
const PIC_TYPE_IDR: u32 = 3;
const FORCE_IDR: u32 = 0x2;
const REPEAT_SPS: u32 = 1 << 12;
const DISABLE_SPS: u32 = 1 << 7;
const FILLER: u32 = 1 << 17;
const ENABLE_MIN_QP: u32 = 1 << 0;
const ENABLE_MAX_QP: u32 = 1 << 1;
const ENABLE_LOOKAHEAD: u32 = 1 << 5;
const ENABLE_SPATIAL_AQ: u32 = 1 << 8;
const ZERO_REORDER: u32 = 1 << 9;
const NEED_MORE_INPUT: i32 = 17;
const QP_MIN: u32 = 16;
const QP_MAX: u32 = 46;

const FN_INITIALIZE: usize = 11;
const FN_CREATE_BITSTREAM: usize = 14;
const FN_DESTROY_BITSTREAM: usize = 15;
const FN_ENCODE: usize = 16;
const FN_LOCK: usize = 17;
const FN_UNLOCK: usize = 18;
const FN_MAP: usize = 25;
const FN_UNMAP: usize = 26;
const FN_DESTROY: usize = 27;
const FN_OPEN_EX: usize = 29;
const FN_REGISTER: usize = 30;
const FN_UNREGISTER: usize = 31;
const FN_RECONFIGURE: usize = 32;
const FN_LAST_ERROR: usize = 37;
const H264_CODEC: NvGuid = NvGuid {
    data1: 0x6bc8_2762,
    data2: 0x4e63,
    data3: 0x4ca4,
    data4: [0xaa, 0x85, 0x1e, 0x50, 0xf3, 0x21, 0xf6, 0xbf],
};
const P4_PRESET: NvGuid = NvGuid {
    data1: 0x90a7_b826,
    data2: 0xdf06,
    data3: 0x4862,
    data4: [0xb9, 0xd2, 0xcd, 0x6d, 0x73, 0xa0, 0x86, 0x81],
};
const BASELINE_PROFILE: NvGuid = NvGuid {
    data1: 0x9901_bb9f,
    data2: 0x0a89,
    data3: 0x4863,
    data4: [0x91, 0x8e, 0x00, 0x52, 0xdd, 0x1e, 0xa2, 0x1e],
};

const fn struct_version(api: u32, ver: u32) -> u32 {
    api | (ver << 16) | (0x7 << 28)
}

const fn version_high(api: u32, ver: u32) -> u32 {
    struct_version(api, ver) | (1 << 31)
}

#[repr(C)]
#[derive(Clone, Copy)]
struct NvGuid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Qp {
    inter_p: u32,
    inter_b: u32,
    intra: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct MeHint {
    bits: u32,
    reserved: [u32; 3],
}

#[allow(dead_code)]
#[repr(C)]
#[derive(Clone, Copy)]
struct RcParams {
    version: u32,
    rate_control_mode: u32,
    const_qp: Qp,
    average_bit_rate: u32,
    max_bit_rate: u32,
    vbv_buffer_size: u32,
    vbv_initial_delay: u32,
    flags: u32,
    min_qp: Qp,
    max_qp: Qp,
    initial_rc_qp: Qp,
    temporal_layer_idx_mask: u32,
    temporal_layer_qp: [u8; 8],
    target_quality: u8,
    target_quality_lsb: u8,
    lookahead_depth: u16,
    low_delay_key_frame_scale: u8,
    y_dc: i8,
    u_dc: i8,
    v_dc: i8,
    qp_map_mode: u32,
    multi_pass: u32,
    alpha_layer_bitrate_ratio: u32,
    cb_qp_index_offset: i8,
    cr_qp_index_offset: i8,
    reserved2: u16,
    lookahead_level: u32,
    reserved: [u32; 3],
}

#[allow(dead_code)]
#[repr(C)]
#[derive(Clone, Copy)]
struct H264Config {
    flags: u32,
    level: u32,
    idr_period: u32,
    before_vui: [u32; 15],
    vui: [u32; 28],
    ltr_num_frames: u32,
    ltr_trust_mode: u32,
    chroma_format_idc: u32,
    after_chroma: [u32; 6],
    reserved1: [u32; 265],
    reserved2: [*mut c_void; 64],
}

#[allow(dead_code)]
#[repr(C)]
#[derive(Clone, Copy)]
struct EncConfig {
    version: u32,
    profile: NvGuid,
    gop_length: u32,
    frame_interval_p: i32,
    mono_chrome: u32,
    frame_field_mode: u32,
    mv_precision: u32,
    rc: RcParams,
    codec: H264Config,
    reserved: [u32; 278],
    reserved2: [*mut c_void; 64],
}

#[allow(dead_code)]
#[repr(C)]
#[derive(Clone, Copy)]
struct InitParams {
    version: u32,
    encode_guid: NvGuid,
    preset_guid: NvGuid,
    encode_width: u32,
    encode_height: u32,
    dar_width: u32,
    dar_height: u32,
    frame_rate_num: u32,
    frame_rate_den: u32,
    enable_encode_async: u32,
    enable_ptd: u32,
    flags: u32,
    priv_data_size: u32,
    reserved: u32,
    priv_data: *mut c_void,
    encode_config: *mut EncConfig,
    max_encode_width: u32,
    max_encode_height: u32,
    max_me: [MeHint; 2],
    tuning_info: u32,
    buffer_format: u32,
    num_state_buffers: u32,
    output_stats_level: u32,
    reserved1: [u32; 284],
    reserved2: [*mut c_void; 64],
}

#[allow(dead_code)]
#[repr(C)]
struct ReconfigureParams {
    version: u32,
    reserved: u32,
    re_init: InitParams,
    flags: u32,
    reserved2: u32,
}

#[allow(dead_code)]
#[repr(C)]
struct PresetConfig {
    version: u32,
    reserved: u32,
    preset_cfg: EncConfig,
    reserved1: [u32; 256],
    reserved2: [*mut c_void; 64],
}

#[allow(dead_code)]
#[repr(C)]
struct PicParams {
    version: u32,
    input_width: u32,
    input_height: u32,
    input_pitch: u32,
    encode_pic_flags: u32,
    frame_idx: u32,
    input_time_stamp: u64,
    input_duration: u64,
    input_buffer: *mut c_void,
    output_bitstream: *mut c_void,
    completion_event: *mut c_void,
    buffer_fmt: u32,
    picture_struct: u32,
    picture_type: u32,
    codec: [u64; 193],
    me_hint: [MeHint; 2],
    me_external: *mut c_void,
    reserved2: [u32; 7],
    reserved5: [*mut c_void; 2],
    qp_delta_map: *mut c_void,
    qp_delta_map_size: u32,
    reserved_bit_fields: u32,
    me_hint_dist: [u16; 2],
    reserved4: u32,
    alpha_buffer: *mut c_void,
    me_external_sb: *mut c_void,
    me_sb_hints_count: u32,
    state_buffer_idx: u32,
    output_recon: *mut c_void,
    reserved3: [u32; 284],
    reserved6: [*mut c_void; 57],
}

#[allow(dead_code)]
#[repr(C)]
struct LockBitstream {
    version: u32,
    flags: u32,
    output_bitstream: *mut c_void,
    slice_offsets: *mut u32,
    frame_idx: u32,
    hw_encode_status: u32,
    num_slices: u32,
    bitstream_size_in_bytes: u32,
    output_time_stamp: u64,
    output_duration: u64,
    bitstream_buffer_ptr: *mut u8,
    picture_type: u32,
    picture_struct: u32,
    frame_avg_qp: u32,
    tail: [u8; 1468],
}

#[allow(dead_code)]
#[repr(C)]
struct MapInput {
    version: u32,
    subresource: u32,
    input_resource: *mut c_void,
    registered: *mut c_void,
    mapped: *mut c_void,
    mapped_fmt: u32,
    reserved1: [u32; 251],
    reserved2: [*mut c_void; 63],
}

#[allow(dead_code)]
#[repr(C)]
struct RegisterResource {
    version: u32,
    resource_type: u32,
    width: u32,
    height: u32,
    pitch: u32,
    subresource: u32,
    resource: *mut c_void,
    registered: *mut c_void,
    buffer_format: u32,
    buffer_usage: u32,
    fence: *mut c_void,
    chroma_offset: [u32; 2],
    reserved1: [u32; 246],
    reserved2: [*mut c_void; 61],
}

#[allow(dead_code)]
#[repr(C)]
struct CreateBitstream {
    version: u32,
    size: u32,
    memory_heap: u32,
    reserved: u32,
    bitstream: *mut c_void,
    bitstream_ptr: *mut c_void,
    reserved1: [u32; 58],
    reserved2: [*mut c_void; 64],
}

#[allow(dead_code)]
#[repr(C)]
struct OpenSession {
    version: u32,
    device_type: u32,
    device: *mut c_void,
    reserved: *mut c_void,
    api_version: u32,
    reserved1: [u32; 253],
    reserved2: [*mut c_void; 64],
}

#[repr(C)]
struct FunctionList {
    version: u32,
    reserved: u32,
    ptrs: [*mut c_void; 318],
}

type OpenEx = unsafe extern "system" fn(*mut OpenSession, *mut *mut c_void) -> i32;
type InitEnc = unsafe extern "system" fn(*mut c_void, *mut InitParams) -> i32;
type CreateBs = unsafe extern "system" fn(*mut c_void, *mut CreateBitstream) -> i32;
type DestroyBs = unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32;
type EncodePic = unsafe extern "system" fn(*mut c_void, *mut PicParams) -> i32;
type LockBs = unsafe extern "system" fn(*mut c_void, *mut LockBitstream) -> i32;
type UnlockBs = unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32;
type MapFn = unsafe extern "system" fn(*mut c_void, *mut MapInput) -> i32;
type UnmapFn = unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32;
type DestroyEnc = unsafe extern "system" fn(*mut c_void) -> i32;
type RegisterFn = unsafe extern "system" fn(*mut c_void, *mut RegisterResource) -> i32;
type UnregisterFn = unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32;
type ReconfigFn = unsafe extern "system" fn(*mut c_void, *mut ReconfigureParams) -> i32;
type LastErr = unsafe extern "system" fn(*mut c_void) -> *const i8;

struct Api {
    open_ex: OpenEx,
    initialize: InitEnc,
    create_bitstream: CreateBs,
    destroy_bitstream: DestroyBs,
    encode: EncodePic,
    lock: LockBs,
    unlock: UnlockBs,
    map: MapFn,
    unmap: UnmapFn,
    destroy: DestroyEnc,
    register: RegisterFn,
    unregister: UnregisterFn,
    reconfigure: ReconfigFn,
    last_error: LastErr,
}

pub struct NvencEncoder {
    /// Segura a DLL até o fim do encoder. O `Owned` chama `FreeLibrary` ao soltar o campo.
    #[allow(dead_code)]
    library: Owned<HMODULE>,
    api: Api,
    session: *mut c_void,
    registered: *mut c_void,
    bitstream: *mut c_void,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    texture: ID3D11Texture2D,
    width: u32,
    height: u32,
    api_version: u32,
    vbv_ms: u64,
    current_bps: i64,
    pts: u64,
    config: EncConfig,
    init: InitParams,
    logged_delay: bool,
    check_next: bool,
}

impl Drop for NvencEncoder {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Confere se o driver NVIDIA expõe a DLL. Não abre sessão.
pub fn probe_dll() -> Result<(), String> {
    let library = unsafe { LoadLibraryW(w!("nvEncodeAPI64.dll")) }
        .map_err(|err| format!("não achei nvEncodeAPI64.dll (driver NVIDIA): {err}"))?;
    drop(unsafe { Owned::new(library) });
    Ok(())
}

impl NvencEncoder {
    pub fn open(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        bitrate: i64,
        vbv_ms: u64,
    ) -> Result<Self, String> {
        let (width, height) = encode_even_dims(width, height);
        if width == 0 || height == 0 {
            return Err("nvenc precisa de largura e altura".into());
        }
        let library = unsafe { LoadLibraryW(w!("nvEncodeAPI64.dll")) }
            .map_err(|err| format!("não achei nvEncodeAPI64.dll (driver NVIDIA): {err}"))?;
        let (api, api_version) = load_api(&library)?;
        let context = unsafe { device.GetImmediateContext() }
            .map_err(|err| format!("GetImmediateContext: {err}"))?;
        let mut encoder = Self {
            library: unsafe { Owned::new(library) },
            api,
            session: ptr::null_mut(),
            registered: ptr::null_mut(),
            bitstream: ptr::null_mut(),
            device: device.clone(),
            context,
            texture: nv12_texture(device, width, height)?,
            width,
            height,
            api_version,
            vbv_ms,
            current_bps: bitrate,
            pts: 0,
            config: zeroed(),
            init: zeroed(),
            logged_delay: false,
            check_next: false,
        };
        encoder.open_session()?;
        encoder.configure(bitrate)?;
        encoder.register_texture()?;
        encoder.create_output()?;
        eprintln!(
            "[encode-poc] nvenc preset=p4 tune=ull rc=vbr qmin={QP_MIN} qmax={QP_MAX} maxrate={bitrate} vbv_ms={vbv_ms} gop={H264_GOP_FRAMES} bframes=0 repeat_sps_pps=1"
        );
        Ok(encoder)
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
        if Interface::as_raw(texture) != Interface::as_raw(&self.texture) {
            unsafe {
                self.context
                    .CopySubresourceRegion(&self.texture, 0, 0, 0, 0, texture, 0, None);
                self.context.Flush();
            }
        }
        if let Some(bps) = rate {
            self.reconfigure(bps)?;
        }
        let (data, delay_ms, qp, picture) = self.submit(ask_key)?;
        let key = annexb_has_idr(&data);
        if picture == PIC_TYPE_IDR && !key {
            eprintln!("[encode-poc] nvenc picture_type=idr sem nal tipo 5");
        }
        if ask_key {
            eprintln!(
                "[encode-poc] nvenc keyframe force_idr quadro=este idr={}",
                crate::native_stream::sim(key)
            );
        }
        if rate.is_some() {
            eprintln!(
                "[encode-poc] nvenc troca neste_quadro idr={}",
                crate::native_stream::sim(key)
            );
            self.check_next = true;
        } else if self.check_next {
            eprintln!(
                "[encode-poc] nvenc troca quadro_seguinte idr={}",
                crate::native_stream::sim(key)
            );
            self.check_next = false;
        }
        if !self.logged_delay || delay_ms >= 5.0 {
            eprintln!("[encode-poc] nvenc atraso_ms={delay_ms:.2}");
            self.logged_delay = true;
        }
        let bytes = data.len() as u64;
        Ok(EncodedFrame {
            bytes,
            key,
            encode_ms: started.elapsed().as_secs_f64() * 1000.0,
            reconfigure_ok: rate.is_some(),
            had_packet: bytes > 0,
            data,
            qp: Some(qp),
            mft_delay_ms: Some(delay_ms),
            mft_depth: Some(1),
        })
    }

    fn open_session(&mut self) -> Result<(), String> {
        let mut params = zeroed::<OpenSession>();
        params.version = struct_version(self.api_version, 1);
        params.device_type = 0;
        params.device = Interface::as_raw(&self.device) as *mut c_void;
        params.api_version = self.api_version;
        let mut session = ptr::null_mut();
        let status = unsafe { (self.api.open_ex)(&mut params, &mut session) };
        if status != 0 || session.is_null() {
            return Err(self.failure(status, "nvEncOpenEncodeSessionEx"));
        }
        self.session = session;
        Ok(())
    }

    fn configure(&mut self, bitrate: i64) -> Result<(), String> {
        // O P4 e o ultra low latency vão no Initialize. A consulta do preset
        // devolveu versão inválida para toda palavra testada neste driver; os
        // campos que mudam o resultado ficam explícitos, e 0 pede o padrão.
        self.config = zeroed();
        self.config.version = version_high(self.api_version, 9);
        self.config.profile = BASELINE_PROFILE;
        self.config.frame_field_mode = 1;
        self.config.gop_length = H264_GOP_FRAMES;
        self.config.frame_interval_p = 1;
        self.config.rc.version = struct_version(self.api_version, 1);
        self.config.rc.rate_control_mode = RC_VBR;
        self.config.rc.flags |= ENABLE_MIN_QP | ENABLE_MAX_QP | ENABLE_SPATIAL_AQ | ZERO_REORDER;
        self.config.rc.flags &= !ENABLE_LOOKAHEAD;
        self.config.rc.lookahead_depth = 0;
        self.config.rc.min_qp = qp_all(QP_MIN);
        self.config.rc.max_qp = qp_all(QP_MAX);
        self.config.codec.flags |= REPEAT_SPS;
        self.config.codec.flags &= !DISABLE_SPS;
        self.config.codec.flags &= !FILLER;
        self.config.codec.level = H264_LEVEL_IDC_42;
        self.config.codec.idr_period = H264_GOP_FRAMES;
        self.config.codec.chroma_format_idc = 1;
        self.write_rate(bitrate)?;

        self.init = zeroed();
        self.init.version = version_high(self.api_version, 7);
        self.init.encode_guid = H264_CODEC;
        self.init.preset_guid = P4_PRESET;
        self.init.encode_width = self.width;
        self.init.encode_height = self.height;
        self.init.dar_width = self.width;
        self.init.dar_height = self.height;
        self.init.frame_rate_num = super::encode::ENCODE_FPS;
        self.init.frame_rate_den = 1;
        self.init.enable_encode_async = 0;
        self.init.enable_ptd = 1;
        self.init.tuning_info = TUNING_ULL;
        self.init.encode_config = ptr::addr_of_mut!(self.config);
        let status = unsafe { (self.api.initialize)(self.session, &mut self.init) };
        self.init.encode_config = ptr::null_mut();
        self.check(status, "nvEncInitializeEncoder")
    }

    fn register_texture(&mut self) -> Result<(), String> {
        let mut params = zeroed::<RegisterResource>();
        params.version = struct_version(self.api_version, 5);
        params.resource_type = 0;
        params.width = self.width;
        params.height = self.height;
        params.resource = Interface::as_raw(&self.texture) as *mut c_void;
        params.buffer_format = BUFFER_NV12;
        let status = unsafe { (self.api.register)(self.session, &mut params) };
        self.check(status, "nvEncRegisterResource")?;
        if params.registered.is_null() {
            return Err("nvEncRegisterResource devolveu um recurso nulo".into());
        }
        self.registered = params.registered;
        Ok(())
    }

    fn create_output(&mut self) -> Result<(), String> {
        let mut params = zeroed::<CreateBitstream>();
        params.version = struct_version(self.api_version, 1);
        let status = unsafe { (self.api.create_bitstream)(self.session, &mut params) };
        self.check(status, "nvEncCreateBitstreamBuffer")?;
        if params.bitstream.is_null() {
            return Err("nvEncCreateBitstreamBuffer devolveu um buffer nulo".into());
        }
        self.bitstream = params.bitstream;
        Ok(())
    }

    fn reconfigure(&mut self, bitrate: i64) -> Result<(), String> {
        self.write_rate(bitrate)?;
        let status = self.push_config();
        eprintln!(
            "[encode-poc] nvenc taxa pedida={bitrate} anterior={} reset=0 force_idr=0 status={status}",
            self.current_bps
        );
        self.check(status, "nvEncReconfigureEncoder")?;
        self.current_bps = bitrate;
        Ok(())
    }

    /// Aplica `self.config` na sessão aberta, sem reset nem IDR.
    fn push_config(&mut self) -> i32 {
        self.init.encode_config = ptr::addr_of_mut!(self.config);
        let mut params = zeroed::<ReconfigureParams>();
        params.version = version_high(self.api_version, 2);
        params.re_init = self.init;
        params.flags = 0;
        let status = unsafe { (self.api.reconfigure)(self.session, &mut params) };
        self.init.encode_config = ptr::null_mut();
        status
    }

    fn write_rate(&mut self, bitrate: i64) -> Result<(), String> {
        let bps =
            u32::try_from(bitrate).map_err(|_| format!("bitrate {bitrate} não cabe no nvenc"))?;
        let vbv = u32::try_from(vbv_bits(bitrate, self.vbv_ms)?)
            .map_err(|_| "o VBV não cabe no nvenc".to_string())?;
        self.config.rc.average_bit_rate = bps;
        self.config.rc.max_bit_rate = bps;
        self.config.rc.vbv_buffer_size = vbv;
        self.config.rc.vbv_initial_delay = vbv;
        eprintln!(
            "[encode-poc] nvenc vbv max_bps={bps} buffer_bits={vbv} vbv_ms={}",
            self.vbv_ms
        );
        Ok(())
    }

    fn submit(&mut self, ask_key: bool) -> Result<(Vec<u8>, f64, i32, u32), String> {
        let mut map = zeroed::<MapInput>();
        map.version = struct_version(self.api_version, 4);
        map.registered = self.registered;
        let status = unsafe { (self.api.map)(self.session, &mut map) };
        self.check(status, "nvEncMapInputResource")?;
        let mapped = map.mapped;
        if mapped.is_null() {
            return Err("nvEncMapInputResource devolveu um buffer nulo".into());
        }
        let started = Instant::now();
        let mut pic = zeroed::<PicParams>();
        pic.version = version_high(self.api_version, 7);
        pic.input_width = self.width;
        pic.input_height = self.height;
        pic.input_pitch = self.width;
        pic.encode_pic_flags = if ask_key { FORCE_IDR } else { 0 };
        pic.frame_idx = self.pts as u32;
        pic.input_time_stamp = self.pts;
        pic.input_duration = 1;
        pic.input_buffer = mapped;
        pic.output_bitstream = self.bitstream;
        pic.buffer_fmt = map.mapped_fmt;
        pic.picture_struct = PIC_STRUCT_FRAME;
        let status = unsafe { (self.api.encode)(self.session, &mut pic) };
        if status == NEED_MORE_INPUT {
            unsafe { (self.api.unmap)(self.session, mapped) };
            return Err(
                "nvenc pediu mais quadros (status 17); o lookahead não ficou desligado".into(),
            );
        }
        if status != 0 {
            unsafe { (self.api.unmap)(self.session, mapped) };
            return Err(self.failure(status, "nvEncEncodePicture"));
        }
        let mut lock = zeroed::<LockBitstream>();
        lock.version = version_high(self.api_version, 2);
        lock.output_bitstream = self.bitstream;
        let status = unsafe { (self.api.lock)(self.session, &mut lock) };
        let delay_ms = started.elapsed().as_secs_f64() * 1000.0;
        if status != 0 {
            unsafe { (self.api.unmap)(self.session, mapped) };
            return Err(self.failure(status, "nvEncLockBitstream"));
        }
        let size = lock.bitstream_size_in_bytes as usize;
        let bytes = if lock.bitstream_buffer_ptr.is_null() || size == 0 {
            Vec::new()
        } else {
            unsafe { std::slice::from_raw_parts(lock.bitstream_buffer_ptr, size).to_vec() }
        };
        let qp = i32::try_from(lock.frame_avg_qp).unwrap_or(i32::MAX);
        let picture = lock.picture_type;
        unsafe { (self.api.unlock)(self.session, self.bitstream) };
        unsafe { (self.api.unmap)(self.session, mapped) };
        self.pts += 1;
        if bytes.is_empty() {
            return Err("nvenc devolveu um quadro vazio".into());
        }
        Ok((to_annexb(&bytes), delay_ms, qp, picture))
    }

    fn check(&self, status: i32, what: &str) -> Result<(), String> {
        if status == 0 {
            Ok(())
        } else {
            Err(self.failure(status, what))
        }
    }

    fn failure(&self, status: i32, what: &str) -> String {
        format!("{what}: nvenc status {status}{}", self.driver_text())
    }

    fn driver_text(&self) -> String {
        if self.session.is_null() {
            return String::new();
        }
        let ptr = unsafe { (self.api.last_error)(self.session) };
        if ptr.is_null() {
            return String::new();
        }
        let text = unsafe { CStr::from_ptr(ptr) }.to_string_lossy();
        if text.is_empty() || text.eq_ignore_ascii_case("success.") {
            String::new()
        } else {
            format!(" ({text})")
        }
    }

    fn shutdown(&mut self) {
        if self.session.is_null() {
            return;
        }
        let session = self.session;
        if !self.registered.is_null() {
            unsafe { (self.api.unregister)(session, self.registered) };
            self.registered = ptr::null_mut();
        }
        if !self.bitstream.is_null() {
            unsafe { (self.api.destroy_bitstream)(session, self.bitstream) };
            self.bitstream = ptr::null_mut();
        }
        unsafe { (self.api.destroy)(session) };
        self.session = ptr::null_mut();
    }
}

impl LiveEncode for NvencEncoder {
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

    fn cap_qp(&mut self, max: Option<u32>) -> Result<bool, String> {
        self.config.rc.max_qp = qp_all(max.unwrap_or(QP_MAX));
        let status = self.push_config();
        self.check(status, "nvEncReconfigureEncoder (qp)")?;
        Ok(true)
    }

    fn encoder_name(&self) -> &str {
        "nvenc"
    }

    fn frame_size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn profile_name(&self) -> &'static str {
        "baseline"
    }

    fn rate_label(&self) -> &'static str {
        "vbr"
    }
}

fn load_api(library: &HMODULE) -> Result<(Api, u32), String> {
    let api_version = driver_api_version(library)?;
    type Create = unsafe extern "system" fn(*mut FunctionList) -> i32;
    let create: Create = fn_ptr(library)?;
    let mut list = zeroed::<FunctionList>();
    list.version = struct_version(api_version, 2);
    let status = unsafe { create(&mut list) };
    if status != 0 {
        return Err(format!("NvEncodeAPICreateInstance: nvenc status {status}"));
    }
    Ok((
        Api {
            open_ex: list_fn(&list, FN_OPEN_EX, "nvEncOpenEncodeSessionEx")?,
            initialize: list_fn(&list, FN_INITIALIZE, "nvEncInitializeEncoder")?,
            create_bitstream: list_fn(&list, FN_CREATE_BITSTREAM, "nvEncCreateBitstreamBuffer")?,
            destroy_bitstream: list_fn(&list, FN_DESTROY_BITSTREAM, "nvEncDestroyBitstreamBuffer")?,
            encode: list_fn(&list, FN_ENCODE, "nvEncEncodePicture")?,
            lock: list_fn(&list, FN_LOCK, "nvEncLockBitstream")?,
            unlock: list_fn(&list, FN_UNLOCK, "nvEncUnlockBitstream")?,
            map: list_fn(&list, FN_MAP, "nvEncMapInputResource")?,
            unmap: list_fn(&list, FN_UNMAP, "nvEncUnmapInputResource")?,
            destroy: list_fn(&list, FN_DESTROY, "nvEncDestroyEncoder")?,
            register: list_fn(&list, FN_REGISTER, "nvEncRegisterResource")?,
            unregister: list_fn(&list, FN_UNREGISTER, "nvEncUnregisterResource")?,
            reconfigure: list_fn(&list, FN_RECONFIGURE, "nvEncReconfigureEncoder")?,
            last_error: list_fn(&list, FN_LAST_ERROR, "nvEncGetLastErrorString")?,
        },
        api_version,
    ))
}

fn driver_api_version(library: &HMODULE) -> Result<u32, String> {
    type GetMax = unsafe extern "system" fn(*mut u32) -> i32;
    let symbol = unsafe { GetProcAddress(*library, s!("NvEncodeAPIGetMaxSupportedVersion")) }
        .ok_or("nvEncodeAPI64.dll não exporta NvEncodeAPIGetMaxSupportedVersion")?;
    let get_max: GetMax = unsafe { std::mem::transmute_copy(&symbol) };
    let mut packed = 0u32;
    let status = unsafe { get_max(&mut packed) };
    if status != 0 {
        return Err(format!(
            "NvEncodeAPIGetMaxSupportedVersion: nvenc status {status}"
        ));
    }
    let major = packed >> 4;
    let minor = packed & 0xF;
    if major == 0 {
        return Err(format!("nvenc devolveu uma versão inválida ({packed:#x})"));
    }
    eprintln!("[encode-poc] nvenc api={major}.{minor}");
    Ok(major | (minor << 24))
}

fn fn_ptr<T>(library: &HMODULE) -> Result<T, String> {
    let symbol = unsafe { GetProcAddress(*library, s!("NvEncodeAPICreateInstance")) }
        .ok_or("nvEncodeAPI64.dll não exporta NvEncodeAPICreateInstance")?;
    Ok(unsafe { std::mem::transmute_copy(&symbol) })
}

fn list_fn<T>(list: &FunctionList, index: usize, name: &str) -> Result<T, String> {
    let ptr = list.ptrs[index];
    if ptr.is_null() {
        return Err(format!("nvenc não devolveu {name}"));
    }
    Ok(unsafe { std::mem::transmute_copy(&ptr) })
}

fn qp_all(value: u32) -> Qp {
    Qp {
        inter_p: value,
        inter_b: value,
        intra: value,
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
        .map_err(|err| format!("textura NV12 do nvenc: {err}"))?;
    texture.ok_or_else(|| "CreateTexture2D devolveu vazio".into())
}

fn zeroed<T>() -> T {
    unsafe { std::mem::zeroed() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_transcribed_layouts_match_the_12_2_header() {
        assert_eq!(std::mem::size_of::<RcParams>(), 128);
        assert_eq!(std::mem::size_of::<H264Config>(), 1792);
        assert_eq!(std::mem::size_of::<EncConfig>(), 3584);
        assert_eq!(std::mem::size_of::<InitParams>(), 1800);
        assert_eq!(std::mem::size_of::<ReconfigureParams>(), 1816);
        assert_eq!(std::mem::size_of::<PresetConfig>(), 5128);
        assert_eq!(std::mem::size_of::<PicParams>(), 3360);
        assert_eq!(std::mem::size_of::<LockBitstream>(), 1544);
        assert_eq!(std::mem::size_of::<MapInput>(), 1544);
        assert_eq!(std::mem::size_of::<RegisterResource>(), 1536);
        assert_eq!(std::mem::size_of::<CreateBitstream>(), 776);
        assert_eq!(std::mem::size_of::<OpenSession>(), 1552);
        assert_eq!(std::mem::size_of::<FunctionList>(), 2552);
        assert_eq!(std::mem::offset_of!(H264Config, idr_period), 8);
        assert_eq!(std::mem::offset_of!(H264Config, chroma_format_idc), 192);
        assert_eq!(std::mem::offset_of!(EncConfig, rc), 40);
        assert_eq!(std::mem::offset_of!(EncConfig, codec), 168);
        assert_eq!(std::mem::offset_of!(InitParams, encode_config), 88);
        assert_eq!(std::mem::offset_of!(PicParams, input_buffer), 40);
        assert_eq!(std::mem::offset_of!(PicParams, codec), 80);
        assert_eq!(
            std::mem::offset_of!(LockBitstream, bitstream_size_in_bytes),
            36
        );
        assert_eq!(
            std::mem::offset_of!(LockBitstream, bitstream_buffer_ptr),
            56
        );
        assert_eq!(std::mem::offset_of!(LockBitstream, picture_type), 64);
        assert_eq!(REPEAT_SPS, 1 << 12);
        let api_12_2 = 12 | (2 << 24);
        let api_13_1 = 13 | (1 << 24);
        assert_eq!(struct_version(api_12_2, 1), 0x7201_000C);
        assert_eq!(version_high(api_12_2, 9), 0xF209_000C);
        assert_eq!(struct_version(api_13_1, 1), 0x7101_000D);
        assert_eq!(version_high(api_13_1, 5), 0xF105_000D);
        assert_eq!(
            guid_bytes(H264_CODEC),
            [
                0x62, 0x27, 0xc8, 0x6b, 0x63, 0x4e, 0xa4, 0x4c, 0xaa, 0x85, 0x1e, 0x50, 0xf3, 0x21,
                0xf6, 0xbf
            ]
        );
        assert_eq!(
            guid_bytes(P4_PRESET),
            [
                0x26, 0xb8, 0xa7, 0x90, 0x06, 0xdf, 0x62, 0x48, 0xb9, 0xd2, 0xcd, 0x6d, 0x73, 0xa0,
                0x86, 0x81
            ]
        );
        assert_eq!(
            guid_bytes(BASELINE_PROFILE),
            [
                0x9f, 0xbb, 0x01, 0x99, 0x89, 0x0a, 0x63, 0x48, 0x91, 0x8e, 0x00, 0x52, 0xdd, 0x1e,
                0xa2, 0x1e
            ]
        );
    }

    fn guid_bytes(guid: NvGuid) -> [u8; 16] {
        let mut out = [0u8; 16];
        out[..4].copy_from_slice(&guid.data1.to_le_bytes());
        out[4..6].copy_from_slice(&guid.data2.to_le_bytes());
        out[6..8].copy_from_slice(&guid.data3.to_le_bytes());
        out[8..].copy_from_slice(&guid.data4);
        out
    }

    /// Tela que rola e para. Mede o QP: sem repetir o quadro parado, quem assiste fica com
    /// o último quadro da rolagem, o mais comprimido.
    #[test]
    #[ignore = "precisa de uma placa NVIDIA"]
    fn repeating_a_still_frame_sharpens_it() {
        use crate::native_stream::convert::Gpu;
        use windows::Win32::Graphics::Direct3D11::*;
        const W: u32 = 1920;
        const H: u32 = 1080;
        let (device, context) =
            crate::native_stream::d3d11_device::create_d3d11_hardware_or_warp(
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
            )
            .unwrap();
        let gpu = Gpu::new(&device, &context).unwrap();
        let desc = D3D11_TEXTURE2D_DESC {
            Width: W,
            Height: H,
            MipLevels: 1,
            ArraySize: 1,
            Format: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };
        let mut texture = None;
        unsafe { gpu.device().CreateTexture2D(&desc, None, Some(&mut texture)) }.unwrap();
        let texture = texture.unwrap();
        // Linhas de texto: 40 letras inventadas de 8x14 (pontos de 2 px), palavras e margens.
        let hash = |value: u32| {
            let mixed = (value ^ (value >> 15)).wrapping_mul(2_246_822_519);
            mixed ^ (mixed >> 13)
        };
        let page = |scroll: u32| {
            let mut data = vec![20u8; (W * H * 4) as usize];
            for y in 0..H {
                let (row, line) = ((y + scroll) / 20, (y + scroll) % 20);
                if line >= 14 {
                    continue;
                }
                for x in 0..W {
                    let (column, dot) = (x / 10, x % 10);
                    let letter = hash(row * 977 + column * 31) % 48;
                    if dot >= 8 || letter >= 40 || column > 40 + hash(row) % 140 {
                        continue;
                    }
                    if hash(letter * 1009 + (line / 2) * 8 + dot / 2) % 5 < 2 {
                        let at = ((y * W + x) * 4) as usize;
                        data[at..at + 3].fill(220);
                    }
                }
            }
            data
        };
        let mut encoder = NvencEncoder::open(gpu.device(), W, H, 4_500_000, 1000).unwrap();
        let mut last = 0;
        let mut slot = 0;
        for frame in 0..60u32 {
            let shown = gpu.upload_bgra(&texture, &page(frame * 97), W, H, W * 4).unwrap();
            slot = shown.slot;
            last = encoder.encode_frame(&gpu, slot, FrameAction::None).unwrap().qp.unwrap();
        }
        let mut now = Instant::now();
        let mut sharpen = crate::native_stream::still_sharpen::StillSharpen::new(now);
        let mut still = Vec::new();
        for frame in 0..90 {
            now += std::time::Duration::from_millis(16);
            let cap = sharpen.due(now);
            if cap.is_some() {
                encoder.cap_qp(cap).unwrap();
            }
            let action = if frame == 80 { FrameAction::Keyframe } else { FrameAction::None };
            let encoded = encoder.encode_frame(&gpu, slot, action).unwrap();
            if cap.is_some() {
                encoder.cap_qp(None).unwrap();
            }
            sharpen.observe(now, encoded.bytes, encoded.key, cap.is_some(), 4_500_000);
            still.push((encoded.qp.unwrap(), encoded.bytes, encoded.key));
        }
        eprintln!("MEDE QP ao parar: {last}; parado (qp, bytes, idr): {still:?}");
        let sharp = still.iter().map(|item| item.0).min().unwrap();
        assert!(sharp + 15 <= last, "a imagem parada não ficou mais nítida: {sharp}");
    }
}
