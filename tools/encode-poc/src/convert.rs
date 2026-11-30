//! BGRA da captura para NV12 na GPU, com o mesmo encaixe 16:9 do app.

use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::lock_api::RawMutex as RawMutexApi;
use parking_lot::{Mutex, RawMutex};
use windows::core::Interface;
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Query, ID3D11Resource,
    ID3D11Texture2D, ID3D11VideoContext, ID3D11VideoContext1, ID3D11VideoDevice,
    ID3D11VideoProcessor, ID3D11VideoProcessorEnumerator, ID3D11VideoProcessorInputView,
    ID3D11VideoProcessorOutputView, D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE,
    D3D11_QUERY_DESC, D3D11_QUERY_EVENT, D3D11_TEX2D_VPIV, D3D11_TEX2D_VPOV, D3D11_TEXTURE2D_DESC,
    D3D11_USAGE_DEFAULT, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE, D3D11_VIDEO_PROCESSOR_CONTENT_DESC,
    D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_INPUT, D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT,
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC, D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC,
    D3D11_VIDEO_PROCESSOR_STREAM, D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
    D3D11_VPIV_DIMENSION_TEXTURE2D, D3D11_VPOV_DIMENSION_TEXTURE2D,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709,
    DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING;
use windows_capture::frame::Frame;

use crate::schedule::{self, TARGET_HEIGHT};

/// Trava o immediate context. O FFmpeg usa as mesmas funções no device D3D11VA.
pub struct GpuLock<'a>(&'a RawMutex);

impl<'a> GpuLock<'a> {
    fn new(mutex: &'a RawMutex) -> Self {
        RawMutexApi::lock(mutex);
        Self(mutex)
    }
}

impl Drop for GpuLock<'_> {
    fn drop(&mut self) {
        unsafe { RawMutexApi::unlock(self.0) }
    }
}

pub struct Gpu {
    lock: Arc<RawMutex>,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    video_device: ID3D11VideoDevice,
    video_context: ID3D11VideoContext,
    video_context1: Option<ID3D11VideoContext1>,
    query: ID3D11Query,
    state: Mutex<Option<Converter>>,
}

struct Converter {
    src_width: u32,
    src_height: u32,
    dst_width: u32,
    dst_height: u32,
    color_limited: bool,
    enumerator: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    slots: [ID3D11Texture2D; 2],
    outputs: [ID3D11VideoProcessorOutputView; 2],
    write: usize,
    fallback: Option<ID3D11Texture2D>,
}

pub struct Converted {
    pub slot: usize,
    pub width: u32,
    pub height: u32,
    pub convert_ms: f64,
    pub color_limited: bool,
}

impl Gpu {
    pub fn new(device: &ID3D11Device, context: &ID3D11DeviceContext) -> Result<Self, String> {
        let multithread: ID3D11Multithread = device
            .cast()
            .map_err(|err| format!("o device da captura não expõe ID3D11Multithread: {err}"))?;
        let _ = unsafe { multithread.SetMultithreadProtected(true) };

        let video_device: ID3D11VideoDevice = device.cast().map_err(|err| {
            format!(
                "ID3D11VideoDevice indisponível ({err}). O device do windows-capture não pede D3D11_CREATE_DEVICE_VIDEO_SUPPORT."
            )
        })?;
        let video_context: ID3D11VideoContext = context
            .cast()
            .map_err(|err| format!("ID3D11VideoContext indisponível: {err}"))?;
        let video_context1 = context.cast::<ID3D11VideoContext1>().ok();
        let query = create_event_query(device)?;

        Ok(Self {
            lock: Arc::new(RawMutex::INIT),
            device: device.clone(),
            context: context.clone(),
            video_device,
            video_context,
            video_context1,
            query,
            state: Mutex::new(None),
        })
    }

    pub fn device(&self) -> &ID3D11Device {
        &self.device
    }

    pub fn d3d_lock(&self) -> Arc<RawMutex> {
        Arc::clone(&self.lock)
    }

    /// Converte o quadro do WGC e espera a GPU antes de devolver a textura ao pool.
    pub fn convert(&self, frame: &Frame) -> Result<Converted, String> {
        let desc = frame.desc();
        if desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM {
            return Err(format!(
                "a captura entregou o formato {}, e o processador espera BGRA8",
                desc.Format.0
            ));
        }
        if desc.SampleDesc.Count != 1 {
            return Err("a textura da captura está multisample".into());
        }
        let src_width = frame.width();
        let src_height = frame.height();
        if src_width < 2 || src_height < 2 {
            return Err("quadro pequeno demais".into());
        }

        let _gpu = GpuLock::new(&self.lock);
        let started = Instant::now();
        let mut state = self.state.lock();
        let converter = self.converter_for(&mut state, src_width, src_height)?;
        let slot = converter.write;
        let input = match create_input_view(
            &self.video_device,
            &converter.enumerator,
            frame.as_raw_texture(),
        ) {
            Ok(view) => view,
            Err(_) => {
                let fallback =
                    fallback_texture(&mut converter.fallback, &self.device, src_width, src_height)?;
                let source: ID3D11Resource = frame
                    .as_raw_texture()
                    .cast()
                    .map_err(|err| format!("textura do WGC como ID3D11Resource: {err}"))?;
                let destination: ID3D11Resource = fallback.cast().map_err(|err| {
                    format!("textura BGRA intermediária como ID3D11Resource: {err}")
                })?;
                unsafe { self.context.CopyResource(&destination, &source) };
                create_input_view(&self.video_device, &converter.enumerator, &fallback)
                    .map_err(|err| format!("a textura BGRA não entrou no video processor: {err}"))?
            }
        };
        blit(
            &self.video_context,
            &converter.processor,
            &converter.outputs[slot],
            input,
        )?;
        wait_query(&self.context, &self.query)?;
        converter.write ^= 1;
        let converted = Converted {
            slot,
            width: converter.dst_width,
            height: converter.dst_height,
            convert_ms: elapsed_ms(started),
            color_limited: converter.color_limited,
        };
        Ok(converted)
    }

    /// Copia o NV12 do slot para a textura do pool do FFmpeg. O caller não segura a trava.
    pub fn copy_slot(
        &self,
        slot: usize,
        destination: &ID3D11Texture2D,
        subresource: u32,
    ) -> Result<(), String> {
        let _gpu = GpuLock::new(&self.lock);
        let state = self.state.lock();
        let converter = state.as_ref().ok_or("ainda não há quadro NV12")?;
        let source = converter
            .slots
            .get(slot)
            .ok_or("slot NV12 fora do par de buffers")?;
        unsafe {
            self.context
                .CopySubresourceRegion(destination, subresource, 0, 0, 0, source, 0, None);
        }
        Ok(())
    }

    fn converter_for<'state>(
        &self,
        state: &'state mut Option<Converter>,
        src_width: u32,
        src_height: u32,
    ) -> Result<&'state mut Converter, String> {
        let (dst_width, dst_height) = schedule::output_size(src_width, src_height, TARGET_HEIGHT);
        let rebuild = match state.as_ref() {
            Some(current) => {
                current.src_width != src_width
                    || current.src_height != src_height
                    || current.dst_width != dst_width
                    || current.dst_height != dst_height
            }
            None => true,
        };
        if rebuild {
            *state = Some(self.build_converter(src_width, src_height, dst_width, dst_height)?);
        }
        Ok(state.as_mut().expect("o conversor acabou de ser criado"))
    }

    fn build_converter(
        &self,
        src_width: u32,
        src_height: u32,
        dst_width: u32,
        dst_height: u32,
    ) -> Result<Converter, String> {
        let content = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
            InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            InputFrameRate: rate_30(),
            InputWidth: src_width,
            InputHeight: src_height,
            OutputFrameRate: rate_30(),
            OutputWidth: dst_width,
            OutputHeight: dst_height,
            Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
        };
        let enumerator = unsafe { self.video_device.CreateVideoProcessorEnumerator(&content) }
            .map_err(|err| format!("CreateVideoProcessorEnumerator: {err}"))?;
        require_format(&enumerator, DXGI_FORMAT_B8G8R8A8_UNORM, true)?;
        require_format(&enumerator, DXGI_FORMAT_NV12, false)?;
        let processor = unsafe { self.video_device.CreateVideoProcessor(&enumerator, 0) }
            .map_err(|err| format!("CreateVideoProcessor: {err}"))?;

        let source = RECT {
            left: 0,
            top: 0,
            right: schedule::even_dim(src_width) as i32,
            bottom: schedule::even_dim(src_height) as i32,
        };
        let dest = RECT {
            left: 0,
            top: 0,
            right: dst_width as i32,
            bottom: dst_height as i32,
        };
        unsafe {
            self.video_context.VideoProcessorSetStreamFrameFormat(
                &processor,
                0,
                D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            );
            self.video_context.VideoProcessorSetStreamSourceRect(
                &processor,
                0,
                true,
                Some(&source),
            );
            self.video_context
                .VideoProcessorSetStreamDestRect(&processor, 0, true, Some(&dest));
            self.video_context
                .VideoProcessorSetOutputTargetRect(&processor, true, Some(&dest));
        }
        let color_limited = if let Some(context) = &self.video_context1 {
            unsafe {
                context.VideoProcessorSetStreamColorSpace1(
                    &processor,
                    0,
                    DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
                );
                context.VideoProcessorSetOutputColorSpace1(
                    &processor,
                    DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709,
                );
            }
            true
        } else {
            false
        };

        let slots = [
            nv12_texture(&self.device, dst_width, dst_height)?,
            nv12_texture(&self.device, dst_width, dst_height)?,
        ];
        let outputs = [
            create_output_view(&self.video_device, &enumerator, &slots[0])?,
            create_output_view(&self.video_device, &enumerator, &slots[1])?,
        ];
        Ok(Converter {
            src_width,
            src_height,
            dst_width,
            dst_height,
            color_limited,
            enumerator,
            processor,
            slots,
            outputs,
            write: 0,
            fallback: None,
        })
    }
}

fn rate_30() -> DXGI_RATIONAL {
    DXGI_RATIONAL {
        Numerator: 30,
        Denominator: 1,
    }
}

fn require_format(
    enumerator: &ID3D11VideoProcessorEnumerator,
    format: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT,
    input: bool,
) -> Result<(), String> {
    let flags = unsafe { enumerator.CheckVideoProcessorFormat(format) }
        .map_err(|err| format!("CheckVideoProcessorFormat: {err}"))?;
    let needed = if input {
        D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_INPUT.0
    } else {
        D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT.0
    } as u32;
    if flags & needed == 0 {
        let side = if input { "entrada BGRA" } else { "saída NV12" };
        return Err(format!("o video processor não aceita {side}"));
    }
    Ok(())
}

fn nv12_texture(device: &ID3D11Device, width: u32, height: u32) -> Result<ID3D11Texture2D, String> {
    let mut texture = None;
    unsafe {
        device.CreateTexture2D(
            &texture_desc(
                width,
                height,
                DXGI_FORMAT_NV12,
                D3D11_BIND_RENDER_TARGET.0 as u32,
            ),
            None,
            Some(&mut texture),
        )
    }
    .map_err(|err| format!("textura NV12 {width}x{height}: {err}"))?;
    texture.ok_or_else(|| "CreateTexture2D devolveu vazio".to_string())
}

fn fallback_texture(
    slot: &mut Option<ID3D11Texture2D>,
    device: &ID3D11Device,
    width: u32,
    height: u32,
) -> Result<ID3D11Texture2D, String> {
    if slot.is_none() {
        let bind = (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32;
        let mut texture = None;
        unsafe {
            device.CreateTexture2D(
                &texture_desc(width, height, DXGI_FORMAT_B8G8R8A8_UNORM, bind),
                None,
                Some(&mut texture),
            )
        }
        .map_err(|err| format!("textura BGRA intermediária: {err}"))?;
        *slot = Some(texture.ok_or("CreateTexture2D devolveu vazio")?);
    }
    Ok(slot
        .as_ref()
        .expect("a textura intermediária acabou de ser criada")
        .clone())
}

fn texture_desc(
    width: u32,
    height: u32,
    format: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT,
    bind: u32,
) -> D3D11_TEXTURE2D_DESC {
    D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: bind,
        CPUAccessFlags: 0,
        MiscFlags: 0,
    }
}

fn create_event_query(device: &ID3D11Device) -> Result<ID3D11Query, String> {
    let desc = D3D11_QUERY_DESC {
        Query: D3D11_QUERY_EVENT,
        MiscFlags: 0,
    };
    let mut query = None;
    unsafe { device.CreateQuery(&desc, Some(&mut query)) }
        .map_err(|err| format!("CreateQuery: {err}"))?;
    query.ok_or_else(|| "CreateQuery devolveu vazio".to_string())
}

fn create_input_view(
    video_device: &ID3D11VideoDevice,
    enumerator: &ID3D11VideoProcessorEnumerator,
    texture: &ID3D11Texture2D,
) -> Result<ID3D11VideoProcessorInputView, String> {
    let resource: ID3D11Resource = texture
        .cast()
        .map_err(|err| format!("BGRA como ID3D11Resource: {err}"))?;
    let mut desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC::default();
    desc.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    desc.Anonymous.Texture2D = D3D11_TEX2D_VPIV {
        MipSlice: 0,
        ArraySlice: 0,
    };
    let mut view = None;
    unsafe {
        video_device
            .CreateVideoProcessorInputView(&resource, enumerator, &desc, Some(&mut view))
            .map_err(|err| format!("CreateVideoProcessorInputView: {err}"))?;
    }
    view.ok_or_else(|| "CreateVideoProcessorInputView devolveu vazio".to_string())
}

fn create_output_view(
    video_device: &ID3D11VideoDevice,
    enumerator: &ID3D11VideoProcessorEnumerator,
    texture: &ID3D11Texture2D,
) -> Result<ID3D11VideoProcessorOutputView, String> {
    let resource: ID3D11Resource = texture
        .cast()
        .map_err(|err| format!("NV12 como ID3D11Resource: {err}"))?;
    let mut desc = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC::default();
    desc.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
    desc.Anonymous.Texture2D = D3D11_TEX2D_VPOV { MipSlice: 0 };
    let mut view = None;
    unsafe {
        video_device
            .CreateVideoProcessorOutputView(&resource, enumerator, &desc, Some(&mut view))
            .map_err(|err| format!("CreateVideoProcessorOutputView: {err}"))?;
    }
    view.ok_or_else(|| "CreateVideoProcessorOutputView devolveu vazio".to_string())
}

fn blit(
    context: &ID3D11VideoContext,
    processor: &ID3D11VideoProcessor,
    output: &ID3D11VideoProcessorOutputView,
    input: ID3D11VideoProcessorInputView,
) -> Result<(), String> {
    let mut stream = D3D11_VIDEO_PROCESSOR_STREAM::default();
    stream.Enable = true.into();
    stream.pInputSurface = std::mem::ManuallyDrop::new(Some(input));
    let result =
        unsafe { context.VideoProcessorBlt(processor, output, 0, std::slice::from_ref(&stream)) };
    let _input = std::mem::ManuallyDrop::into_inner(stream.pInputSurface);
    result.map_err(|err| format!("VideoProcessorBlt: {err}"))
}

fn wait_query(context: &ID3D11DeviceContext, query: &ID3D11Query) -> Result<(), String> {
    unsafe { context.End(query) };
    let started = Instant::now();
    loop {
        let mut done = 0u32;
        match unsafe {
            context.GetData(
                query,
                Some((&mut done as *mut u32).cast()),
                std::mem::size_of::<u32>() as u32,
                0,
            )
        } {
            Ok(()) => return Ok(()),
            Err(err) if err.code() == DXGI_ERROR_WAS_STILL_DRAWING => {
                if started.elapsed() > Duration::from_millis(500) {
                    return Err("o video processor não terminou em 500 ms".into());
                }
                std::thread::yield_now();
            }
            Err(err) => return Err(format!("GetData: {err}")),
        }
    }
}

fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}
