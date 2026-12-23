//! BGRA da captura para NV12 na GPU, com o mesmo encaixe 16:9 do app.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::lock_api::RawMutex as RawMutexApi;
use parking_lot::{Mutex, RawMutex};
use windows::core::Interface;
use windows::Win32::Foundation::{
    CloseHandle, HANDLE, RECT, S_FALSE, S_OK, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11Device5, ID3D11DeviceContext, ID3D11DeviceContext4, ID3D11Fence,
    ID3D11Multithread, ID3D11Query, ID3D11Resource, ID3D11Texture2D, ID3D11VideoContext,
    ID3D11VideoContext1, ID3D11VideoDevice, ID3D11VideoProcessor, ID3D11VideoProcessorEnumerator,
    ID3D11VideoProcessorInputView, ID3D11VideoProcessorOutputView, D3D11_ASYNC_GETDATA_DONOTFLUSH,
    D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE, D3D11_FENCE_FLAG_NONE, D3D11_QUERY_DESC,
    D3D11_QUERY_EVENT, D3D11_RESOURCE_MISC_SHARED, D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX,
    D3D11_TEX2D_VPIV, D3D11_TEX2D_VPOV, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
    D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
    D3D11_VIDEO_PROCESSOR_CONTENT_DESC,
    D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_INPUT, D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT,
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC, D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC,
    D3D11_VIDEO_PROCESSOR_STREAM, D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
    D3D11_VPIV_DIMENSION_TEXTURE2D, D3D11_VPOV_DIMENSION_TEXTURE2D,
};
use windows::Win32::Graphics::Dxgi::{IDXGIKeyedMutex, IDXGIResource};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709,
    DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL, DXGI_SAMPLE_DESC,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows_capture::frame::Frame;

use crate::native_stream::schedule::{self, TARGET_HEIGHT, WAIT_SLOW_MS};

/// Limite para a GPU terminar um blit. Passou disso, o quadro é erro.
const WAIT_LIMIT: Duration = Duration::from_millis(500);
/// Intervalo entre consultas do query (só no caminho sem fence).
const QUERY_POLL: Duration = Duration::from_micros(250);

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
    done: DoneSignal,
    waits: WaitCounters,
    state: Mutex<Option<Converter>>,
    /// Teto de altura da saída. Mudou: o próximo quadro refaz o conversor.
    target_height: AtomicU32,
}

/// Como saber que a GPU terminou o blit sem esvaziar a fila a cada consulta.
enum DoneSignal {
    /// ID3D11Fence (D3D11.4): `Signal` na fila e evento do Windows para dormir.
    Fence(FenceSignal),
    /// ID3D11Query de evento, lido com `D3D11_ASYNC_GETDATA_DONOTFLUSH`.
    Query(ID3D11Query),
}

struct FenceSignal {
    fence: ID3D11Fence,
    context: ID3D11DeviceContext4,
    event: EventHandle,
    last: AtomicU64,
}

/// O handle é do processo todo; o Windows aceita usá-lo de qualquer thread.
struct EventHandle(HANDLE);

unsafe impl Send for EventHandle {}
unsafe impl Sync for EventHandle {}

impl Drop for EventHandle {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// O que o quadro precisa esperar, devolvido enquanto a trava ainda está presa.
enum Ticket {
    Fence,
    Query,
}

#[derive(Default)]
struct WaitCounters {
    total: AtomicU64,
    slow: AtomicU64,
    max_micros: AtomicU64,
}

/// Resumo da espera pela GPU, para o log final.
#[derive(Debug, Clone, Copy)]
pub struct WaitStats {
    pub mode: &'static str,
    pub total: u64,
    pub slow: u64,
    pub max_ms: f64,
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
    /// Do início do blit até a GPU terminar (inclui a espera).
    pub convert_ms: f64,
    /// Só a espera pela GPU, fora da trava do contexto.
    pub wait_ms: f64,
    pub color_limited: bool,
}

impl Gpu {
    pub fn new(device: &ID3D11Device, context: &ID3D11DeviceContext) -> Result<Self, String> {
        let (device, context) = if device.cast::<ID3D11VideoDevice>().is_ok() {
            (device.clone(), context.clone())
        } else {
            let luid = super::encode_mf::device_luid(device)?;
            let (encode_device, encode_context) = super::encode_mf::create_device(luid)?;
            eprintln!(
                "[encode-poc] device da captura sem VIDEO_SUPPORT; conversão e encode no mesmo adaptador com BGRA|VIDEO"
            );
            (encode_device, encode_context)
        };

        let multithread: ID3D11Multithread = device
            .cast()
            .map_err(|err| format!("o device da captura não expõe ID3D11Multithread: {err}"))?;
        let _ = unsafe { multithread.SetMultithreadProtected(true) };

        let video_device: ID3D11VideoDevice = device.cast().map_err(|err| {
            format!(
                "ID3D11VideoDevice indisponível ({err}). O device do adaptador não suporta D3D11_CREATE_DEVICE_VIDEO_SUPPORT."
            )
        })?;
        let video_context: ID3D11VideoContext = context
            .cast()
            .map_err(|err| format!("ID3D11VideoContext indisponível: {err}"))?;
        let video_context1 = context.cast::<ID3D11VideoContext1>().ok();
        let done = match create_fence(&device, &context) {
            Ok(fence) => DoneSignal::Fence(fence),
            Err(reason) => {
                eprintln!("[encode-poc] sem ID3D11Fence ({reason}); espera por query DONOTFLUSH");
                DoneSignal::Query(create_event_query(&device)?)
            }
        };

        Ok(Self {
            lock: Arc::new(RawMutex::INIT),
            device,
            context,
            video_device,
            video_context,
            video_context1,
            done,
            waits: WaitCounters::default(),
            state: Mutex::new(None),
            target_height: AtomicU32::new(TARGET_HEIGHT),
        })
    }

    pub fn wait_mode(&self) -> &'static str {
        match self.done {
            DoneSignal::Fence(_) => "fence",
            DoneSignal::Query(_) => "query_donotflush",
        }
    }

    pub fn wait_stats(&self) -> WaitStats {
        WaitStats {
            mode: self.wait_mode(),
            total: self.waits.total.load(Ordering::Relaxed),
            slow: self.waits.slow.load(Ordering::Relaxed),
            max_ms: self.waits.max_micros.load(Ordering::Relaxed) as f64 / 1000.0,
        }
    }

    pub fn device(&self) -> &ID3D11Device {
        &self.device
    }

    /// A textura já está neste device. A captura reaberta cria outro device.
    pub fn same_device(&self, texture: &ID3D11Texture2D) -> bool {
        let Ok(device) = (unsafe { texture.GetDevice() }) else {
            return false;
        };
        device.as_raw() == self.device.as_raw()
    }

    /// Sobe um BGRA da CPU para uma textura deste device e converte.
    pub fn upload_bgra(
        &self,
        texture: &ID3D11Texture2D,
        data: &[u8],
        width: u32,
        height: u32,
        pitch: u32,
    ) -> Result<Converted, String> {
        let resource: ID3D11Resource = texture
            .cast()
            .map_err(|err| format!("textura de upload como ID3D11Resource: {err}"))?;
        {
            let _gpu = GpuLock::new(&self.lock);
            unsafe {
                self.context.UpdateSubresource(
                    &resource,
                    0,
                    None,
                    data.as_ptr().cast(),
                    pitch,
                    0,
                );
            }
        }
        self.convert_texture(texture, width, height)
    }

    pub fn d3d_lock(&self) -> Arc<RawMutex> {
        Arc::clone(&self.lock)
    }

    /// Vale no próximo quadro convertido.
    pub fn set_target_height(&self, height: u32) {
        self.target_height.store(height, Ordering::Relaxed);
    }

    /// Converte o quadro do WGC e espera a GPU antes de devolver a textura ao pool.
    /// A trava do contexto só fica presa para enfileirar o blit e o sinal. A espera
    /// roda fora dela, para o encoder e o WGC não ficarem parados atrás desta thread.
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
        self.convert_texture(frame.as_raw_texture(), src_width, src_height)
    }

    /// O mesmo blit de `convert`, a partir de uma textura BGRA deste device.
    pub fn convert_texture(
        &self,
        texture: &ID3D11Texture2D,
        src_width: u32,
        src_height: u32,
    ) -> Result<Converted, String> {
        if src_width < 2 || src_height < 2 {
            return Err("quadro pequeno demais".into());
        }

        let (mut converted, ticket, started) = {
            let _gpu = GpuLock::new(&self.lock);
            let started = Instant::now();
            let mut state = self.state.lock();
            let converter = self.converter_for(&mut state, src_width, src_height)?;
            let slot = converter.write;
            let input = match create_input_view(
                &self.video_device,
                &converter.enumerator,
                texture,
            ) {
                Ok(view) => view,
                Err(_) => {
                    let fallback = fallback_texture(
                        &mut converter.fallback,
                        &self.device,
                        src_width,
                        src_height,
                    )?;
                    let source: ID3D11Resource = texture
                        .cast()
                        .map_err(|err| format!("textura do WGC como ID3D11Resource: {err}"))?;
                    let destination: ID3D11Resource = fallback.cast().map_err(|err| {
                        format!("textura BGRA intermediária como ID3D11Resource: {err}")
                    })?;
                    unsafe { self.context.CopyResource(&destination, &source) };
                    create_input_view(&self.video_device, &converter.enumerator, &fallback)
                        .map_err(|err| {
                            format!("a textura BGRA não entrou no video processor: {err}")
                        })?
                }
            };
            blit(
                &self.video_context,
                &converter.processor,
                &converter.outputs[slot],
                input,
            )?;
            let ticket = self.mark_done()?;
            converter.write ^= 1;
            let converted = Converted {
                slot,
                width: converter.dst_width,
                height: converter.dst_height,
                convert_ms: 0.0,
                wait_ms: 0.0,
                color_limited: converter.color_limited,
            };
            (converted, ticket, started)
        };
        converted.wait_ms = self.wait_done(ticket)?;
        converted.convert_ms = elapsed_ms(started);
        Ok(converted)
    }

    /// Enfileira o marcador depois do blit. Chamar com a trava presa.
    fn mark_done(&self) -> Result<Ticket, String> {
        match &self.done {
            DoneSignal::Fence(signal) => {
                let value = signal.last.fetch_add(1, Ordering::Relaxed) + 1;
                unsafe {
                    signal
                        .context
                        .Signal(&signal.fence, value)
                        .map_err(|err| format!("ID3D11DeviceContext4::Signal: {err}"))?;
                    signal
                        .fence
                        .SetEventOnCompletion(value, signal.event.0)
                        .map_err(|err| format!("ID3D11Fence::SetEventOnCompletion: {err}"))?;
                }
                Ok(Ticket::Fence)
            }
            DoneSignal::Query(query) => {
                unsafe { self.context.End(query) };
                Ok(Ticket::Query)
            }
        }
    }

    /// Espera o marcador sem trava e sem Flush. Devolve os milissegundos gastos.
    fn wait_done(&self, ticket: Ticket) -> Result<f64, String> {
        let started = Instant::now();
        match (&self.done, ticket) {
            (DoneSignal::Fence(signal), Ticket::Fence) => wait_fence(signal, started)?,
            (DoneSignal::Query(query), Ticket::Query) => {
                self.wait_query(query, started)?;
            }
            _ => return Err("o marcador não combina com o modo de espera".into()),
        }
        let waited = started.elapsed();
        self.waits.total.fetch_add(1, Ordering::Relaxed);
        if elapsed_ms(started) > WAIT_SLOW_MS {
            self.waits.slow.fetch_add(1, Ordering::Relaxed);
        }
        self.waits
            .max_micros
            .fetch_max(waited.as_micros() as u64, Ordering::Relaxed);
        Ok(waited.as_secs_f64() * 1000.0)
    }

    /// `DONOTFLUSH` e uma pausa curta entre consultas. A trava só prende cada GetData.
    fn wait_query(&self, query: &ID3D11Query, started: Instant) -> Result<(), String> {
        loop {
            let mut done = 0u32;
            // O wrapper do windows-rs devolve `Result<()>` e trata S_FALSE ("ainda não
            // terminou") como sucesso. Por isso a chamada vai direto pela vtable.
            let hr = {
                let _gpu = GpuLock::new(&self.lock);
                unsafe {
                    (Interface::vtable(&self.context).GetData)(
                        Interface::as_raw(&self.context),
                        Interface::as_raw(query),
                        (&mut done as *mut u32).cast(),
                        std::mem::size_of::<u32>() as u32,
                        D3D11_ASYNC_GETDATA_DONOTFLUSH.0 as u32,
                    )
                }
            };
            if hr == S_OK {
                return Ok(());
            }
            if hr != S_FALSE {
                return Err(format!("GetData: {}", windows::core::Error::from(hr)));
            }
            if started.elapsed() > WAIT_LIMIT {
                return Err("o video processor não terminou em 500 ms".into());
            }
            std::thread::sleep(QUERY_POLL);
        }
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

    /// Copia uma textura NV12 qualquer para o destino. O teste de bitrate usa isto no
    /// lugar do slot da captura.
    pub fn copy_texture(
        &self,
        source: &ID3D11Texture2D,
        destination: &ID3D11Texture2D,
        subresource: u32,
    ) -> Result<(), String> {
        let _gpu = GpuLock::new(&self.lock);
        unsafe {
            self.context
                .CopySubresourceRegion(destination, subresource, 0, 0, 0, source, 0, None);
        }
        Ok(())
    }

    /// Escreve NV12 (Y e depois UV) numa textura `DEFAULT`. `pitch` é o passo do plano Y.
    pub fn upload_nv12(
        &self,
        texture: &ID3D11Texture2D,
        data: &[u8],
        pitch: u32,
    ) -> Result<(), String> {
        let _gpu = GpuLock::new(&self.lock);
        unsafe {
            self.context.UpdateSubresource(
                texture,
                0,
                None,
                data.as_ptr() as *const _,
                pitch,
                0,
            );
        }
        Ok(())
    }

    fn converter_for<'state>(
        &self,
        state: &'state mut Option<Converter>,
        src_width: u32,
        src_height: u32,
    ) -> Result<&'state mut Converter, String> {
        let target_height = self.target_height.load(Ordering::Relaxed);
        let (dst_width, dst_height) = schedule::output_size(src_width, src_height, target_height);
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

/// Dorme no evento da fence. Não toca no contexto, então não há trava nem Flush.
fn wait_fence(signal: &FenceSignal, started: Instant) -> Result<(), String> {
    let slice = WAIT_SLOW_MS as u32;
    let mut result = unsafe { WaitForSingleObject(signal.event.0, slice) };
    while result == WAIT_TIMEOUT {
        if started.elapsed() > WAIT_LIMIT {
            return Err("o video processor não terminou em 500 ms".into());
        }
        result = unsafe { WaitForSingleObject(signal.event.0, 10) };
    }
    if result == WAIT_OBJECT_0 {
        Ok(())
    } else {
        Err(format!("WaitForSingleObject devolveu {}", result.0))
    }
}

fn create_fence(
    device: &ID3D11Device,
    context: &ID3D11DeviceContext,
) -> Result<FenceSignal, String> {
    let device5: ID3D11Device5 = device
        .cast()
        .map_err(|err| format!("ID3D11Device5 indisponível: {err}"))?;
    let context4: ID3D11DeviceContext4 = context
        .cast()
        .map_err(|err| format!("ID3D11DeviceContext4 indisponível: {err}"))?;
    let mut fence: Option<ID3D11Fence> = None;
    unsafe { device5.CreateFence(0, D3D11_FENCE_FLAG_NONE, &mut fence) }
        .map_err(|err| format!("CreateFence: {err}"))?;
    let fence = fence.ok_or("CreateFence devolveu vazio")?;
    let event = unsafe { CreateEventW(None, false, false, windows::core::PCWSTR::null()) }
        .map_err(|err| format!("CreateEventW: {err}"))?;
    Ok(FenceSignal {
        fence,
        context: context4,
        event: EventHandle(event),
        last: AtomicU64::new(0),
    })
}

/// Copia um quadro de outro device D3D11 para o device do encode.
/// A tela cheia fecha a sessão WGC; a sessão nova nasce noutro device.
#[derive(Default)]
pub struct SharedCopy {
    width: u32,
    height: u32,
    source: isize,
    shared: Option<ID3D11Texture2D>,
    local: Option<ID3D11Texture2D>,
    cpu: Option<ID3D11Texture2D>,
    shared_failed: bool,
}

impl SharedCopy {
    pub fn accept(&mut self, frame: &mut Frame, gpu: &Gpu) -> Result<Converted, String> {
        let texture = frame.as_raw_texture().clone();
        if gpu.same_device(&texture) {
            return gpu.convert(frame);
        }
        let width = frame.width();
        let height = frame.height();
        if !self.shared_failed {
            match self.copy_shared(&texture, width, height, gpu) {
                Ok(converted) => return Ok(converted),
                Err(err) => {
                    eprintln!(
                        "[encode-poc] copia entre devices falhou ({err}); o quadro segue pela CPU"
                    );
                    self.shared_failed = true;
                    self.shared = None;
                    self.local = None;
                }
            }
        }
        self.copy_cpu(frame, gpu)
    }

    fn copy_shared(
        &mut self,
        texture: &ID3D11Texture2D,
        width: u32,
        height: u32,
        gpu: &Gpu,
    ) -> Result<Converted, String> {
        self.prepare_shared(texture, width, height, gpu)?;
        let device = unsafe { texture.GetDevice() }
            .map_err(|err| format!("device da captura reaberta: {err}"))?;
        let context = unsafe { device.GetImmediateContext() }
            .map_err(|err| format!("contexto da captura reaberta: {err}"))?;
        let shared = self.shared.clone().ok_or("textura compartilhada ausente")?;
        let local = self.local.clone().ok_or("textura do encode ausente")?;
        let source_mutex: IDXGIKeyedMutex = shared
            .cast()
            .map_err(|err| format!("mutex da textura compartilhada: {err}"))?;
        unsafe { source_mutex.AcquireSync(0, 20) }
            .map_err(|err| format!("trava da captura reaberta: {err}"))?;
        let source: ID3D11Resource = texture
            .cast()
            .map_err(|err| format!("textura da captura como ID3D11Resource: {err}"))?;
        let destination: ID3D11Resource = shared
            .cast()
            .map_err(|err| format!("textura compartilhada como ID3D11Resource: {err}"))?;
        unsafe { context.CopyResource(&destination, &source) };
        unsafe { context.Flush() };
        unsafe { source_mutex.ReleaseSync(1) }
            .map_err(|err| format!("soltar a captura reaberta: {err}"))?;
        let local_mutex: IDXGIKeyedMutex = local
            .cast()
            .map_err(|err| format!("mutex no device do encode: {err}"))?;
        unsafe { local_mutex.AcquireSync(1, 20) }
            .map_err(|err| format!("trava no device do encode: {err}"))?;
        let converted = gpu.convert_texture(&local, width, height);
        let _ = unsafe { local_mutex.ReleaseSync(0) };
        converted
    }

    fn prepare_shared(
        &mut self,
        texture: &ID3D11Texture2D,
        width: u32,
        height: u32,
        gpu: &Gpu,
    ) -> Result<(), String> {
        let device = unsafe { texture.GetDevice() }
            .map_err(|err| format!("device da textura: {err}"))?;
        let source = device.as_raw() as isize;
        if self.width == width && self.height == height && self.source == source && self.local.is_some()
        {
            return Ok(());
        }
        let bind = (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32;
        let mut desc = texture_desc(width, height, DXGI_FORMAT_B8G8R8A8_UNORM, bind);
        desc.MiscFlags = (D3D11_RESOURCE_MISC_SHARED.0 | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX.0) as u32;
        let mut shared = None;
        unsafe { device.CreateTexture2D(&desc, None, Some(&mut shared)) }
            .map_err(|err| format!("textura compartilhada {width}x{height}: {err}"))?;
        let shared = shared.ok_or("CreateTexture2D devolveu vazio")?;
        let resource: IDXGIResource = shared
            .cast()
            .map_err(|err| format!("IDXGIResource da captura reaberta: {err}"))?;
        let handle = unsafe { resource.GetSharedHandle() }
            .map_err(|err| format!("handle compartilhado: {err}"))?;
        let mut local = None;
        unsafe { gpu.device().OpenSharedResource(handle, &mut local) }
            .map_err(|err| format!("abrir a textura no device do encode: {err}"))?;
        self.width = width;
        self.height = height;
        self.source = source;
        self.shared = Some(shared);
        self.local = Some(local.ok_or("OpenSharedResource devolveu vazio")?);
        Ok(())
    }

    fn copy_cpu(&mut self, frame: &mut Frame, gpu: &Gpu) -> Result<Converted, String> {
        let width = frame.width();
        let height = frame.height();
        self.prepare_cpu(width, height, gpu)?;
        let mut buffer = frame
            .buffer()
            .map_err(|err| format!("frame.buffer(): {err}"))?;
        let pitch = buffer.row_pitch();
        let texture = self.cpu.clone().ok_or("textura de upload ausente")?;
        gpu.upload_bgra(&texture, buffer.as_raw_buffer(), width, height, pitch)
    }

    fn prepare_cpu(&mut self, width: u32, height: u32, gpu: &Gpu) -> Result<(), String> {
        if self.cpu.is_some() && self.width == width && self.height == height {
            return Ok(());
        }
        let bind = D3D11_BIND_SHADER_RESOURCE.0 as u32;
        let desc = texture_desc(width, height, DXGI_FORMAT_B8G8R8A8_UNORM, bind);
        let mut texture = None;
        unsafe { gpu.device().CreateTexture2D(&desc, None, Some(&mut texture)) }
            .map_err(|err| format!("textura de upload {width}x{height}: {err}"))?;
        self.width = width;
        self.height = height;
        self.cpu = Some(texture.ok_or("CreateTexture2D devolveu vazio")?);
        Ok(())
    }
}

fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}
