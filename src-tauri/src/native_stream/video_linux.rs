//! A placa de vídeo no Linux. Ocupa o lugar de `convert.rs` (o `mod.rs` faz o `#[path]`):
//! `encode.rs` e `webrtc.rs` usam `convert::Gpu` e `convert::Converted` nos dois sistemas.
//!
//! Caminho de um quadro, sempre na memória da placa:
//! DMABUF do compositor -> EGLImage -> textura GL -> NV12 (dois passes) -> slot CUDA -> NVENC.
//! Sem DMABUF compatível (compositor em outra placa), o quadro vem por memória comum e é
//! enviado como textura; o resto é igual.
//!
//! O contexto GL pertence à thread da captura: `convert` o liga e `release_thread` o solta,
//! para a captura seguinte usar em outra thread. O encode só toca os slots, pelo CUDA.
//!
//! EGL, GLES e CUDA entram por `dlopen`: sem placa NVIDIA, `Gpu::new` devolve erro e o app
//! segue no modo do navegador.

use std::ffi::{c_char, c_int, c_uint, c_void, CStr};
use std::ptr;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Instant;

use libloading::Library;
use parking_lot::Mutex;

use super::encode::LiveEncode;
use super::pipewire_linux::Region;
use super::schedule::{self, RunConfig, VideoEncoderKind, TARGET_HEIGHT};

type Ptr = *mut c_void;

/// `XR24` / `AR24`: BGRx e BGRA na memória, o que o compositor entrega.
pub const FOURCC_XRGB: u32 = u32::from_le_bytes(*b"XR24");
pub const FOURCC_ARGB: u32 = u32::from_le_bytes(*b"AR24");

/// Largura máxima da leitura para a prévia em JPEG.
const PREVIEW_MAX_WIDTH: u32 = 1600;

/// Mesmos campos do Windows, para o log final.
#[derive(Debug, Clone, Copy)]
pub struct WaitStats {
    pub mode: &'static str,
    pub total: u64,
    pub slow: u64,
    pub max_ms: f64,
}

/// Quadro convertido num slot do `Gpu`. Mesmos campos do Windows.
pub struct Converted {
    pub slot: usize,
    pub width: u32,
    pub height: u32,
    /// Do início da conversão até a GPU terminar.
    pub convert_ms: f64,
    /// Só a espera pela GPU.
    pub wait_ms: f64,
    pub color_limited: bool,
}

/// De onde vêm os pixels de um quadro.
pub enum Pixels<'a> {
    Dmabuf {
        fd: c_int,
        fourcc: u32,
        modifier: u64,
        offset: u32,
        stride: u32,
    },
    /// BGRx/BGRA na memória comum, com `stride` bytes por linha.
    Memory { bytes: &'a [u8], stride: u32 },
}

pub struct SourceFrame<'a> {
    pub pixels: Pixels<'a>,
    /// Tamanho do buffer.
    pub width: u32,
    pub height: u32,
    /// Parte útil. Uma janela vem num buffer maior que ela.
    pub crop: Option<Region>,
}

// --- EGL e GLES ---------------------------------------------------------------------------

const EGL_PLATFORM_DEVICE: c_uint = 0x313F;
const EGL_VENDOR: c_int = 0x3053;
const EGL_OPENGL_ES_API: c_uint = 0x30A0;
const EGL_NONE: c_int = 0x3038;
const EGL_CONTEXT_MAJOR: c_int = 0x3098;
const EGL_CONTEXT_MINOR: c_int = 0x30FB;
const EGL_LINUX_DMA_BUF: c_uint = 0x3270;
const EGL_WIDTH: c_int = 0x3057;
const EGL_HEIGHT: c_int = 0x3056;
const EGL_DRM_FOURCC: c_int = 0x3271;
const EGL_PLANE0_FD: c_int = 0x3272;
const EGL_PLANE0_OFFSET: c_int = 0x3273;
const EGL_PLANE0_PITCH: c_int = 0x3274;
const EGL_PLANE0_MODIFIER_LO: c_int = 0x3443;
const EGL_PLANE0_MODIFIER_HI: c_int = 0x3444;

const GL_TEXTURE_2D: c_uint = 0x0DE1;
const GL_FRAMEBUFFER: c_uint = 0x8D40;
const GL_COLOR_ATTACHMENT0: c_uint = 0x8CE0;
const GL_FRAMEBUFFER_COMPLETE: c_uint = 0x8CD5;
const GL_TRIANGLES: c_uint = 0x0004;
const GL_RGBA8: c_uint = 0x8058;
const GL_R8: c_uint = 0x8229;
const GL_RG8: c_uint = 0x822B;
const GL_RGBA: c_uint = 0x1908;
const GL_UNSIGNED_BYTE: c_uint = 0x1401;
const GL_LINEAR: c_int = 0x2601;
const GL_CLAMP_TO_EDGE: c_int = 0x812F;
const GL_TEXTURE_MAG_FILTER: c_uint = 0x2800;
const GL_TEXTURE_MIN_FILTER: c_uint = 0x2801;
const GL_TEXTURE_WRAP_S: c_uint = 0x2802;
const GL_TEXTURE_WRAP_T: c_uint = 0x2803;
const GL_UNPACK_ROW_LENGTH: c_uint = 0x0CF2;
const GL_VERTEX_SHADER: c_uint = 0x8B31;
const GL_FRAGMENT_SHADER: c_uint = 0x8B30;
const GL_COMPILE_STATUS: c_uint = 0x8B81;
const GL_LINK_STATUS: c_uint = 0x8B82;

/// Declara as funções de uma biblioteca e quem as carrega por nome.
macro_rules! functions {
    ($table:ident { $($field:ident = $symbol:literal : fn($($arg:ty),*) $(-> $ret:ty)?;)* }) => {
        struct $table { $($field: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)* }
        impl $table {
            fn load(find: &dyn Fn(&str) -> Ptr) -> Result<Self, String> {
                Ok(Self { $($field: {
                    let symbol = find(concat!($symbol, "\0"));
                    if symbol.is_null() {
                        return Err(format!("o driver não tem {}", $symbol));
                    }
                    // SAFETY: o símbolo tem a assinatura do cabeçalho da biblioteca.
                    unsafe { std::mem::transmute::<Ptr, unsafe extern "C" fn($($arg),*) $(-> $ret)?>(symbol) }
                },)* })
            }
        }
    };
}

functions!(Egl {
    get_proc = "eglGetProcAddress": fn(*const c_char) -> Ptr;
    initialize = "eglInitialize": fn(Ptr, *mut c_int, *mut c_int) -> c_uint;
    terminate = "eglTerminate": fn(Ptr) -> c_uint;
    query_string = "eglQueryString": fn(Ptr, c_int) -> *const c_char;
    bind_api = "eglBindAPI": fn(c_uint) -> c_uint;
    create_context = "eglCreateContext": fn(Ptr, Ptr, Ptr, *const c_int) -> Ptr;
    destroy_context = "eglDestroyContext": fn(Ptr, Ptr) -> c_uint;
    make_current = "eglMakeCurrent": fn(Ptr, Ptr, Ptr, Ptr) -> c_uint;
    get_error = "eglGetError": fn() -> c_int;
});

functions!(EglExt {
    query_devices = "eglQueryDevicesEXT": fn(c_int, *mut Ptr, *mut c_int) -> c_uint;
    platform_display = "eglGetPlatformDisplayEXT": fn(c_uint, Ptr, *const c_int) -> Ptr;
    create_image = "eglCreateImageKHR": fn(Ptr, Ptr, c_uint, Ptr, *const c_int) -> Ptr;
    destroy_image = "eglDestroyImageKHR": fn(Ptr, Ptr) -> c_uint;
    query_modifiers = "eglQueryDmaBufModifiersEXT": fn(Ptr, c_int, c_int, *mut u64, *mut c_uint, *mut c_int) -> c_uint;
    image_to_texture = "glEGLImageTargetTexture2DOES": fn(c_uint, Ptr);
});

functions!(Gl {
    gen_textures = "glGenTextures": fn(c_int, *mut c_uint);
    delete_textures = "glDeleteTextures": fn(c_int, *const c_uint);
    bind_texture = "glBindTexture": fn(c_uint, c_uint);
    tex_storage = "glTexStorage2D": fn(c_uint, c_int, c_uint, c_int, c_int);
    tex_sub_image = "glTexSubImage2D": fn(c_uint, c_int, c_int, c_int, c_int, c_int, c_uint, c_uint, *const c_void);
    tex_parameter = "glTexParameteri": fn(c_uint, c_uint, c_int);
    pixel_store = "glPixelStorei": fn(c_uint, c_int);
    gen_framebuffers = "glGenFramebuffers": fn(c_int, *mut c_uint);
    delete_framebuffers = "glDeleteFramebuffers": fn(c_int, *const c_uint);
    bind_framebuffer = "glBindFramebuffer": fn(c_uint, c_uint);
    framebuffer_texture = "glFramebufferTexture2D": fn(c_uint, c_uint, c_uint, c_uint, c_int);
    check_framebuffer = "glCheckFramebufferStatus": fn(c_uint) -> c_uint;
    gen_vertex_arrays = "glGenVertexArrays": fn(c_int, *mut c_uint);
    bind_vertex_array = "glBindVertexArray": fn(c_uint);
    create_shader = "glCreateShader": fn(c_uint) -> c_uint;
    shader_source = "glShaderSource": fn(c_uint, c_int, *const *const c_char, *const c_int);
    compile_shader = "glCompileShader": fn(c_uint);
    shader_status = "glGetShaderiv": fn(c_uint, c_uint, *mut c_int);
    shader_log = "glGetShaderInfoLog": fn(c_uint, c_int, *mut c_int, *mut c_char);
    delete_shader = "glDeleteShader": fn(c_uint);
    create_program = "glCreateProgram": fn() -> c_uint;
    attach_shader = "glAttachShader": fn(c_uint, c_uint);
    link_program = "glLinkProgram": fn(c_uint);
    program_status = "glGetProgramiv": fn(c_uint, c_uint, *mut c_int);
    use_program = "glUseProgram": fn(c_uint);
    uniform_location = "glGetUniformLocation": fn(c_uint, *const c_char) -> c_int;
    uniform1i = "glUniform1i": fn(c_int, c_int);
    uniform2f = "glUniform2f": fn(c_int, f32, f32);
    uniform4f = "glUniform4f": fn(c_int, f32, f32, f32, f32);
    viewport = "glViewport": fn(c_int, c_int, c_int, c_int);
    draw_arrays = "glDrawArrays": fn(c_uint, c_int, c_int);
    read_pixels = "glReadPixels": fn(c_int, c_int, c_int, c_int, c_uint, c_uint, Ptr);
    get_error = "glGetError": fn() -> c_uint;
});

// --- CUDA ---------------------------------------------------------------------------------

const MEMORY_DEVICE: c_uint = 2;
const MEMORY_ARRAY: c_uint = 3;
const REGISTER_READ_ONLY: c_uint = 1;
const SCHED_BLOCKING_SYNC: c_uint = 4;

/// `CUDA_MEMCPY2D_v2`.
#[repr(C)]
struct Copy2d {
    src_x: usize,
    src_y: usize,
    src_type: c_uint,
    src_host: *const c_void,
    src_device: u64,
    src_array: Ptr,
    src_pitch: usize,
    dst_x: usize,
    dst_y: usize,
    dst_type: c_uint,
    dst_host: Ptr,
    dst_device: u64,
    dst_array: Ptr,
    dst_pitch: usize,
    width_bytes: usize,
    height: usize,
}

functions!(Cuda {
    init = "cuInit": fn(c_uint) -> c_int;
    gl_devices = "cuGLGetDevices_v2": fn(*mut c_uint, *mut c_int, c_uint, c_uint) -> c_int;
    context_create = "cuCtxCreate_v2": fn(*mut Ptr, c_uint, c_int) -> c_int;
    context_destroy = "cuCtxDestroy_v2": fn(Ptr) -> c_int;
    context_push = "cuCtxPushCurrent_v2": fn(Ptr) -> c_int;
    context_pop = "cuCtxPopCurrent_v2": fn(*mut Ptr) -> c_int;
    synchronize = "cuCtxSynchronize": fn() -> c_int;
    alloc_pitch = "cuMemAllocPitch_v2": fn(*mut u64, *mut usize, usize, usize, c_uint) -> c_int;
    free = "cuMemFree_v2": fn(u64) -> c_int;
    copy_2d = "cuMemcpy2D_v2": fn(*const Copy2d) -> c_int;
    register_image = "cuGraphicsGLRegisterImage": fn(*mut Ptr, c_uint, c_uint, c_uint) -> c_int;
    unregister = "cuGraphicsUnregisterResource": fn(Ptr) -> c_int;
    map = "cuGraphicsMapResources": fn(c_uint, *mut Ptr, Ptr) -> c_int;
    unmap = "cuGraphicsUnmapResources": fn(c_uint, *mut Ptr, Ptr) -> c_int;
    mapped_array = "cuGraphicsSubResourceGetMappedArray": fn(*mut Ptr, Ptr, c_uint, c_uint) -> c_int;
});

fn cu(status: c_int, what: &str) -> Result<(), String> {
    if status == 0 {
        Ok(())
    } else {
        Err(format!("{what}: CUDA {status}"))
    }
}

/// Contexto CUDA dividido entre a captura e o encoder. Morre com o último dono.
pub struct CudaContext {
    api: Cuda,
    raw: Ptr,
}

// SAFETY: o contexto CUDA aceita qualquer thread, desde que cada uma o empilhe (`enter`).
unsafe impl Send for CudaContext {}
unsafe impl Sync for CudaContext {}

pub struct Entered<'a>(&'a CudaContext);

impl Drop for Entered<'_> {
    fn drop(&mut self) {
        let mut popped = ptr::null_mut();
        // SAFETY: par do `enter` na mesma thread.
        unsafe { (self.0.api.context_pop)(&mut popped) };
    }
}

impl CudaContext {
    pub fn raw(&self) -> Ptr {
        self.raw
    }

    pub fn enter(&self) -> Result<Entered<'_>, String> {
        // SAFETY: o contexto vive enquanto `self`.
        cu(unsafe { (self.api.context_push)(self.raw) }, "cuCtxPushCurrent")?;
        Ok(Entered(self))
    }
}

impl Drop for CudaContext {
    fn drop(&mut self) {
        // SAFETY: último dono; os buffers e recursos seguram um `Arc` e já saíram.
        unsafe { (self.api.context_destroy)(self.raw) };
    }
}

/// NV12 na memória da placa: Y e, logo abaixo, UV, com o mesmo passo.
pub struct Nv12Buffer {
    cuda: Arc<CudaContext>,
    pub device: u64,
    pub pitch: usize,
    pub width: u32,
    pub height: u32,
}

impl Nv12Buffer {
    pub fn new(cuda: &Arc<CudaContext>, width: u32, height: u32) -> Result<Self, String> {
        let _current = cuda.enter()?;
        let (mut device, mut pitch) = (0u64, 0usize);
        let rows = height as usize + height as usize / 2;
        // SAFETY: saídas locais; o contexto está empilhado.
        let status = unsafe { (cuda.api.alloc_pitch)(&mut device, &mut pitch, width as usize, rows, 16) };
        cu(status, "memória da placa")?;
        Ok(Self { cuda: cuda.clone(), device, pitch, width, height })
    }

    /// Copia outro NV12 do mesmo tamanho e espera a cópia acabar.
    pub fn copy_from(&self, source: &Nv12Buffer) -> Result<(), String> {
        if (self.width, self.height) != (source.width, source.height) {
            return Err(format!(
                "o quadro tem {}x{} e o encoder {}x{}",
                source.width, source.height, self.width, self.height
            ));
        }
        let _current = self.cuda.enter()?;
        let copy = Copy2d {
            src_type: MEMORY_DEVICE,
            src_device: source.device,
            src_pitch: source.pitch,
            ..self.destination(0, self.height as usize + self.height as usize / 2)
        };
        // SAFETY: os dois buffers têm `pitch * altura * 1,5` bytes e vivem até o fim daqui.
        unsafe {
            cu((self.cuda.api.copy_2d)(&copy), "cópia do quadro")?;
            cu((self.cuda.api.synchronize)(), "espera da cópia")
        }
    }

    fn destination(&self, row: usize, height: usize) -> Copy2d {
        Copy2d {
            src_x: 0,
            src_y: 0,
            src_type: 0,
            src_host: ptr::null(),
            src_device: 0,
            src_array: ptr::null_mut(),
            src_pitch: 0,
            dst_x: 0,
            dst_y: row,
            dst_type: MEMORY_DEVICE,
            dst_host: ptr::null_mut(),
            dst_device: self.device,
            dst_array: ptr::null_mut(),
            dst_pitch: self.pitch,
            width_bytes: self.width as usize,
            height,
        }
    }
}

impl Drop for Nv12Buffer {
    fn drop(&mut self) {
        if let Ok(_current) = self.cuda.enter() {
            // SAFETY: alocado por `new` e solto uma vez.
            unsafe { (self.cuda.api.free)(self.device) };
        }
    }
}

// --- Conversão ----------------------------------------------------------------------------

const VERTEX: &str = "#version 320 es
void main() {
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}";

/// `crop`: origem e tamanho na textura. `dst`: tamanho do alvo em pixels. `tap`: distância
/// das 4 amostras, em pixels do alvo (0 = uma amostra só, para não borrar a 1:1).
/// O croma é lido meio pixel de luma à esquerda do centro. BT.709 faixa limitada, como no
/// Windows (`YCBCR_STUDIO_G22_LEFT_P709`).
const FRAGMENT: &str = "#version 320 es
precision highp float;
uniform sampler2D source;
uniform vec4 crop;
uniform vec2 dst;
uniform vec2 tap;
uniform int mode;
out vec4 color;
vec3 at(vec2 p) { return texture(source, crop.xy + clamp(p / dst, 0.0, 1.0) * crop.zw).rgb; }
void main() {
    vec2 p = gl_FragCoord.xy;
    if (mode == 1) p.x -= 0.25;
    vec3 c = tap.x == 0.0 ? at(p)
        : 0.25 * (at(p + tap * vec2(-1.0, -1.0)) + at(p + tap * vec2(1.0, -1.0))
                + at(p + tap * vec2(-1.0, 1.0)) + at(p + tap));
    float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
    if (mode == 0) color = vec4((16.0 + 219.0 * y) / 255.0);
    else if (mode == 1) color = vec4((128.0 + 224.0 * vec2(c.b - y, c.r - y) / vec2(1.8556, 1.5748)) / 255.0, 0.0, 1.0);
    else color = vec4(c.bgr, 1.0);
}";

/// Um plano do NV12: a textura onde o GL desenha e o registro dela no CUDA.
struct Plane {
    texture: c_uint,
    framebuffer: c_uint,
    resource: Ptr,
    width: u32,
    height: u32,
}

struct Target {
    luma: Plane,
    chroma: Plane,
    slots: [Arc<Nv12Buffer>; 2],
    write: usize,
}

#[derive(Default)]
struct Upload {
    texture: c_uint,
    width: u32,
    height: u32,
}

#[derive(Default)]
struct Preview {
    texture: c_uint,
    framebuffer: c_uint,
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

struct Uniforms {
    crop: c_int,
    dst: c_int,
    tap: c_int,
    mode: c_int,
}

struct Render {
    egl: Egl,
    ext: EglExt,
    gl: Gl,
    display: Ptr,
    context: Ptr,
    uniforms: Uniforms,
    checked: bool,
    target: Option<Target>,
    upload: Upload,
    preview: Preview,
}

// SAFETY: o contexto GL é ligado e solto a cada posse da trava (ver `Gpu::convert`).
unsafe impl Send for Render {}

pub struct Gpu {
    render: Mutex<Render>,
    /// Par de quadros que o encode lê. Fora de `render`: o encode não espera o desenho.
    slots: Mutex<Option<[Arc<Nv12Buffer>; 2]>>,
    cuda: Arc<CudaContext>,
    target_height: AtomicU32,
    modifiers: Vec<u64>,
}

/// Abre a biblioteca e a mantém até o fim do processo: o driver registra rotinas de saída.
fn open_library(name: &str) -> Result<&'static Library, String> {
    // SAFETY: bibliotecas do sistema, abertas pelo soname.
    let library = unsafe { Library::new(name) }.map_err(|err| format!("{name}: {err}"))?;
    Ok(Box::leak(Box::new(library)))
}

fn symbol_in(library: &Library, name: &str) -> Ptr {
    // SAFETY: só o endereço; quem chama dá a assinatura.
    unsafe { library.get::<Ptr>(name.as_bytes()) }.map_or(ptr::null_mut(), |symbol| *symbol)
}

impl Gpu {
    /// Abre a placa NVIDIA. Qualquer peça que falte volta como erro.
    pub fn new() -> Result<Self, String> {
        let egl_library = open_library("libEGL.so.1")?;
        let gles_library = open_library("libGLESv2.so.2")?;
        let cuda_library = open_library("libcuda.so.1")
            .map_err(|err| format!("a transmissão nativa precisa de uma placa NVIDIA ({err})"))?;
        let egl = Egl::load(&|name| symbol_in(egl_library, name))?;
        // SAFETY: `get_proc` recebe nomes terminados em zero.
        let by_proc = |name: &str| unsafe { (egl.get_proc)(name.as_ptr() as *const c_char) };
        let ext = EglExt::load(&by_proc)?;
        let gl = Gl::load(&|name| {
            let found = symbol_in(gles_library, name);
            if found.is_null() { by_proc(name) } else { found }
        })?;
        let cuda = Cuda::load(&|name| symbol_in(cuda_library, name))?;

        // SAFETY: chamadas na ordem da especificação, com ponteiros locais.
        unsafe {
            let display = nvidia_display(&egl, &ext)?;
            (egl.bind_api)(EGL_OPENGL_ES_API);
            let attributes = [EGL_CONTEXT_MAJOR, 3, EGL_CONTEXT_MINOR, 2, EGL_NONE];
            let context = (egl.create_context)(display, ptr::null_mut(), ptr::null_mut(), attributes.as_ptr());
            if context.is_null() {
                return Err(format!("eglCreateContext: {:#x}", (egl.get_error)()));
            }
            if (egl.make_current)(display, ptr::null_mut(), ptr::null_mut(), context) == 0 {
                return Err(format!("eglMakeCurrent: {:#x}", (egl.get_error)()));
            }
            let built = build_program(&gl).and_then(|uniforms| Ok((uniforms, cuda_context(cuda)?)));
            let (uniforms, cuda) = match built {
                Ok(built) => built,
                Err(err) => {
                    (egl.make_current)(display, ptr::null_mut(), ptr::null_mut(), ptr::null_mut());
                    (egl.destroy_context)(display, context);
                    return Err(err);
                }
            };
            let modifiers = importable_modifiers(&ext, display, FOURCC_XRGB);
            (egl.make_current)(display, ptr::null_mut(), ptr::null_mut(), ptr::null_mut());
            eprintln!("[encode-poc] gpu linux: EGL+CUDA prontos, {} formatos de DMABUF", modifiers.len());
            Ok(Self {
                render: Mutex::new(Render {
                    egl,
                    ext,
                    gl,
                    display,
                    context,
                    uniforms,
                    checked: false,
                    target: None,
                    upload: Upload::default(),
                    preview: Preview::default(),
                }),
                slots: Mutex::new(None),
                cuda: Arc::new(cuda),
                target_height: AtomicU32::new(TARGET_HEIGHT),
                modifiers,
            })
        }
    }

    /// Organizações de memória que esta placa importa como textura comum.
    pub fn modifiers(&self) -> &[u64] {
        &self.modifiers
    }

    pub fn cuda(&self) -> &Arc<CudaContext> {
        &self.cuda
    }

    /// Vale no próximo quadro convertido.
    pub fn set_target_height(&self, height: u32) {
        self.target_height.store(height, Ordering::Relaxed);
    }

    pub fn wait_stats(&self) -> WaitStats {
        WaitStats { mode: "cuda", total: 0, slow: 0, max_ms: 0.0 }
    }

    /// Converte o quadro para NV12 num slot e espera a placa terminar, para o buffer do
    /// compositor poder voltar. `preview` recebe BGRA reduzido, se pedido.
    pub fn convert(
        &self,
        frame: &SourceFrame<'_>,
        preview: Option<&mut dyn FnMut(&[u8], u32, u32, usize)>,
    ) -> Result<Converted, String> {
        let started = Instant::now();
        let crop = visible_region(frame)?;
        let mut render = self.render.lock();
        let render = &mut *render;
        render.make_current()?;
        let target_height = self.target_height.load(Ordering::Relaxed);
        let (width, height) = schedule::output_size(crop.width, crop.height, target_height);
        self.prepare_target(render, width, height)?;

        let source = render.import(frame)?;
        let drawn = render.draw(source.texture, frame, crop, preview);
        render.release_source(source);
        drawn?;

        let waiting = Instant::now();
        let target = render.target.as_mut().expect("o alvo acabou de ser criado");
        let slot = target.write;
        {
            // A trava impede o encode de ler o slot pela metade.
            let _slots = self.slots.lock();
            copy_planes(&self.cuda, target, slot)?;
        }
        target.write ^= 1;
        Ok(Converted {
            slot,
            width,
            height,
            convert_ms: elapsed_ms(started),
            wait_ms: elapsed_ms(waiting),
            color_limited: true,
        })
    }

    /// Solta o contexto GL desta thread. Chamar quando a captura termina.
    pub fn release_thread(&self) {
        self.render.lock().release_current();
    }

    /// Copia o NV12 do slot para o buffer do encoder.
    pub fn copy_slot(&self, slot: usize, destination: &Nv12Buffer) -> Result<(), String> {
        let slots = self.slots.lock();
        let source = slots
            .as_ref()
            .ok_or("ainda não há quadro NV12")?
            .get(slot)
            .ok_or("slot NV12 fora do par de buffers")?;
        destination.copy_from(source)
    }

    fn prepare_target(&self, render: &mut Render, width: u32, height: u32) -> Result<(), String> {
        if render
            .target
            .as_ref()
            .is_some_and(|target| (target.luma.width, target.luma.height) == (width, height))
        {
            return Ok(());
        }
        render.drop_target(&self.cuda);
        let slots = [
            Arc::new(Nv12Buffer::new(&self.cuda, width, height)?),
            Arc::new(Nv12Buffer::new(&self.cuda, width, height)?),
        ];
        let luma = render.plane(&self.cuda, GL_R8, width, height)?;
        let chroma = match render.plane(&self.cuda, GL_RG8, width / 2, height / 2) {
            Ok(chroma) => chroma,
            Err(err) => {
                render.drop_plane(&self.cuda, luma);
                return Err(err);
            }
        };
        *self.slots.lock() = Some(slots.clone());
        render.target = Some(Target { luma, chroma, slots, write: 0 });
        Ok(())
    }
}

impl Drop for Gpu {
    fn drop(&mut self) {
        let render = self.render.get_mut();
        if render.make_current().is_ok() {
            render.drop_target(&self.cuda);
        }
        render.release_current();
        // SAFETY: último dono. O `EGLDisplay` é do processo e fica inicializado: outro
        // `Gpu` recebe o mesmo e um `eglTerminate` aqui o derrubaria.
        unsafe { (render.egl.destroy_context)(render.display, render.context) };
    }
}

/// Textura de origem e a imagem EGL que a sustenta, se veio de DMABUF.
struct Imported {
    texture: c_uint,
    image: Ptr,
    owned: bool,
}

impl Render {
    fn make_current(&self) -> Result<(), String> {
        // SAFETY: contexto e display deste `Render`. Repetir na mesma thread é barato.
        unsafe {
            (self.egl.bind_api)(EGL_OPENGL_ES_API);
            if (self.egl.make_current)(self.display, ptr::null_mut(), ptr::null_mut(), self.context) == 0 {
                return Err(format!("eglMakeCurrent: {:#x}", (self.egl.get_error)()));
            }
        }
        Ok(())
    }

    fn release_current(&self) {
        // SAFETY: soltar sem ter contexto ligado não faz nada.
        unsafe { (self.egl.make_current)(self.display, ptr::null_mut(), ptr::null_mut(), ptr::null_mut()) };
    }

    fn sampling(&self) {
        // SAFETY: há uma textura 2D ligada.
        unsafe {
            (self.gl.tex_parameter)(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
            (self.gl.tex_parameter)(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
            (self.gl.tex_parameter)(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
            (self.gl.tex_parameter)(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        }
    }

    fn import(&mut self, frame: &SourceFrame<'_>) -> Result<Imported, String> {
        match &frame.pixels {
            &Pixels::Dmabuf { fd, fourcc, modifier, offset, stride } => {
                let attributes = [
                    EGL_WIDTH, frame.width as c_int,
                    EGL_HEIGHT, frame.height as c_int,
                    EGL_DRM_FOURCC, fourcc as c_int,
                    EGL_PLANE0_FD, fd,
                    EGL_PLANE0_OFFSET, offset as c_int,
                    EGL_PLANE0_PITCH, stride as c_int,
                    EGL_PLANE0_MODIFIER_LO, modifier as u32 as c_int,
                    EGL_PLANE0_MODIFIER_HI, (modifier >> 32) as u32 as c_int,
                    EGL_NONE,
                ];
                // SAFETY: o descritor vale durante o callback; a imagem morre em `release_source`.
                unsafe {
                    let image = (self.ext.create_image)(
                        self.display,
                        ptr::null_mut(),
                        EGL_LINUX_DMA_BUF,
                        ptr::null_mut(),
                        attributes.as_ptr(),
                    );
                    if image.is_null() {
                        return Err(format!("DMABUF não importado: EGL {:#x}", (self.egl.get_error)()));
                    }
                    let mut texture = 0;
                    (self.gl.gen_textures)(1, &mut texture);
                    (self.gl.bind_texture)(GL_TEXTURE_2D, texture);
                    (self.ext.image_to_texture)(GL_TEXTURE_2D, image);
                    self.sampling();
                    Ok(Imported { texture, image, owned: true })
                }
            }
            Pixels::Memory { bytes, stride } => {
                let needed = *stride as usize * (frame.height as usize - 1) + frame.width as usize * 4;
                if *stride < frame.width * 4 || stride % 4 != 0 || bytes.len() < needed {
                    return Err("quadro na memória menor que o anunciado".into());
                }
                // SAFETY: o tamanho foi conferido acima.
                unsafe {
                    if (self.upload.width, self.upload.height) != (frame.width, frame.height) {
                        (self.gl.delete_textures)(1, &self.upload.texture);
                        (self.gl.gen_textures)(1, &mut self.upload.texture);
                        (self.gl.bind_texture)(GL_TEXTURE_2D, self.upload.texture);
                        (self.gl.tex_storage)(GL_TEXTURE_2D, 1, GL_RGBA8, frame.width as c_int, frame.height as c_int);
                        self.sampling();
                        // Os bytes são BGRx: troca vermelho e azul na leitura.
                        (self.gl.tex_parameter)(GL_TEXTURE_2D, 0x8E42, 0x1905);
                        (self.gl.tex_parameter)(GL_TEXTURE_2D, 0x8E44, 0x1903);
                        (self.upload.width, self.upload.height) = (frame.width, frame.height);
                    }
                    (self.gl.bind_texture)(GL_TEXTURE_2D, self.upload.texture);
                    (self.gl.pixel_store)(GL_UNPACK_ROW_LENGTH, (stride / 4) as c_int);
                    (self.gl.tex_sub_image)(
                        GL_TEXTURE_2D, 0, 0, 0,
                        frame.width as c_int, frame.height as c_int,
                        GL_RGBA, GL_UNSIGNED_BYTE, bytes.as_ptr() as *const c_void,
                    );
                    (self.gl.pixel_store)(GL_UNPACK_ROW_LENGTH, 0);
                }
                Ok(Imported { texture: self.upload.texture, image: ptr::null_mut(), owned: false })
            }
        }
    }

    fn release_source(&self, source: Imported) {
        // SAFETY: textura e imagem criadas em `import`. O driver as segura até o desenho acabar.
        unsafe {
            if source.owned {
                (self.gl.delete_textures)(1, &source.texture);
            }
            if !source.image.is_null() {
                (self.ext.destroy_image)(self.display, source.image);
            }
        }
    }

    fn draw(
        &mut self,
        texture: c_uint,
        frame: &SourceFrame<'_>,
        crop: Region,
        preview: Option<&mut dyn FnMut(&[u8], u32, u32, usize)>,
    ) -> Result<(), String> {
        let target = self.target.as_ref().expect("o alvo existe antes do desenho");
        let (frame_w, frame_h) = (frame.width as f32, frame.height as f32);
        // SAFETY: contexto ligado; todos os objetos são deste contexto.
        unsafe {
            (self.gl.bind_texture)(GL_TEXTURE_2D, texture);
            (self.gl.uniform4f)(
                self.uniforms.crop,
                crop.x as f32 / frame_w,
                crop.y as f32 / frame_h,
                crop.width as f32 / frame_w,
                crop.height as f32 / frame_h,
            );
            self.pass(target.luma.framebuffer, crop, target.luma.width, target.luma.height, 0);
            self.pass(target.chroma.framebuffer, crop, target.chroma.width, target.chroma.height, 1);
            if !self.checked {
                self.checked = true;
                let error = (self.gl.get_error)();
                if error != 0 {
                    return Err(format!("conversão de cor: GL {error:#x}"));
                }
            }
        }
        if let Some(receive) = preview {
            self.read_preview(texture, crop, receive)?;
        }
        Ok(())
    }

    /// SAFETY: contexto ligado e textura de origem ligada.
    unsafe fn pass(&self, framebuffer: c_uint, crop: Region, width: u32, height: u32, mode: c_int) {
        (self.gl.bind_framebuffer)(GL_FRAMEBUFFER, framebuffer);
        (self.gl.viewport)(0, 0, width as c_int, height as c_int);
        (self.gl.uniform2f)(self.uniforms.dst, width as f32, height as f32);
        let tap = tap_offset(crop.height, height);
        (self.gl.uniform2f)(self.uniforms.tap, tap, tap);
        (self.gl.uniform1i)(self.uniforms.mode, mode);
        (self.gl.draw_arrays)(GL_TRIANGLES, 0, 3);
    }

    fn read_preview(
        &mut self,
        texture: c_uint,
        crop: Region,
        receive: &mut dyn FnMut(&[u8], u32, u32, usize),
    ) -> Result<(), String> {
        let width = crop.width.min(PREVIEW_MAX_WIDTH).max(2);
        let height = ((u64::from(crop.height) * u64::from(width) / u64::from(crop.width)) as u32).max(2);
        // SAFETY: contexto ligado; `pixels` tem largura*altura*4 bytes.
        unsafe {
            if (self.preview.width, self.preview.height) != (width, height) {
                (self.gl.delete_framebuffers)(1, &self.preview.framebuffer);
                (self.gl.delete_textures)(1, &self.preview.texture);
                (self.gl.gen_textures)(1, &mut self.preview.texture);
                (self.gl.bind_texture)(GL_TEXTURE_2D, self.preview.texture);
                (self.gl.tex_storage)(GL_TEXTURE_2D, 1, GL_RGBA8, width as c_int, height as c_int);
                (self.gl.gen_framebuffers)(1, &mut self.preview.framebuffer);
                (self.gl.bind_framebuffer)(GL_FRAMEBUFFER, self.preview.framebuffer);
                (self.gl.framebuffer_texture)(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, self.preview.texture, 0);
                (self.preview.width, self.preview.height) = (width, height);
                self.preview.pixels.resize(width as usize * height as usize * 4, 0);
            }
            (self.gl.bind_texture)(GL_TEXTURE_2D, texture);
            self.pass(self.preview.framebuffer, crop, width, height, 2);
            (self.gl.read_pixels)(
                0, 0, width as c_int, height as c_int,
                GL_RGBA, GL_UNSIGNED_BYTE, self.preview.pixels.as_mut_ptr() as Ptr,
            );
        }
        receive(&self.preview.pixels, width, height, width as usize * 4);
        Ok(())
    }

    fn plane(&self, cuda: &CudaContext, format: c_uint, width: u32, height: u32) -> Result<Plane, String> {
        let (mut texture, mut framebuffer, mut resource) = (0, 0, ptr::null_mut());
        let _current = cuda.enter()?;
        // SAFETY: contexto GL ligado e CUDA empilhado; em erro, o que foi criado sai.
        unsafe {
            (self.gl.gen_textures)(1, &mut texture);
            (self.gl.bind_texture)(GL_TEXTURE_2D, texture);
            (self.gl.tex_storage)(GL_TEXTURE_2D, 1, format, width as c_int, height as c_int);
            (self.gl.gen_framebuffers)(1, &mut framebuffer);
            (self.gl.bind_framebuffer)(GL_FRAMEBUFFER, framebuffer);
            (self.gl.framebuffer_texture)(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture, 0);
            let complete = (self.gl.check_framebuffer)(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
            let registered = if complete {
                cu(
                    (cuda.api.register_image)(&mut resource, texture, GL_TEXTURE_2D, REGISTER_READ_ONLY),
                    "textura no CUDA",
                )
            } else {
                Err("o alvo da conversão de cor não fechou".into())
            };
            if let Err(err) = registered {
                (self.gl.delete_framebuffers)(1, &framebuffer);
                (self.gl.delete_textures)(1, &texture);
                return Err(err);
            }
        }
        Ok(Plane { texture, framebuffer, resource, width, height })
    }

    fn drop_plane(&self, cuda: &CudaContext, plane: Plane) {
        if let Ok(_current) = cuda.enter() {
            // SAFETY: registrado em `plane`, sai uma vez.
            unsafe { (cuda.api.unregister)(plane.resource) };
        }
        // SAFETY: objetos deste contexto.
        unsafe {
            (self.gl.delete_framebuffers)(1, &plane.framebuffer);
            (self.gl.delete_textures)(1, &plane.texture);
        }
    }

    fn drop_target(&mut self, cuda: &CudaContext) {
        if let Some(target) = self.target.take() {
            self.drop_plane(cuda, target.luma);
            self.drop_plane(cuda, target.chroma);
        }
    }
}

fn copy_planes(cuda: &CudaContext, target: &Target, slot: usize) -> Result<(), String> {
    let _current = cuda.enter()?;
    let buffer = &target.slots[slot];
    let mut resources = [target.luma.resource, target.chroma.resource];
    // SAFETY: os recursos estão registrados; mapear espera o GL acabar de escrever neles.
    unsafe {
        cu((cuda.api.map)(2, resources.as_mut_ptr(), ptr::null_mut()), "mapear o quadro")?;
        let copied = (|| {
            let rows = [(0, buffer.height as usize), (buffer.height as usize, buffer.height as usize / 2)];
            for (resource, (row, height)) in resources.iter().zip(rows) {
                let mut array = ptr::null_mut();
                cu((cuda.api.mapped_array)(&mut array, *resource, 0, 0), "plano do quadro")?;
                let copy = Copy2d {
                    src_type: MEMORY_ARRAY,
                    src_array: array,
                    ..buffer.destination(row, height)
                };
                cu((cuda.api.copy_2d)(&copy), "cópia do plano")?;
            }
            Ok(())
        })();
        let unmapped = cu((cuda.api.unmap)(2, resources.as_mut_ptr(), ptr::null_mut()), "soltar o quadro");
        copied.and(unmapped)?;
        cu((cuda.api.synchronize)(), "espera da placa")
    }
}

/// Recorte dentro do quadro, com pelo menos 2x2.
fn visible_region(frame: &SourceFrame<'_>) -> Result<Region, String> {
    let full = Region { x: 0, y: 0, width: frame.width, height: frame.height };
    let crop = frame.crop.unwrap_or(full);
    let x = crop.x.clamp(0, frame.width as i32);
    let y = crop.y.clamp(0, frame.height as i32);
    let region = Region {
        x,
        y,
        width: crop.width.min(frame.width - x as u32),
        height: crop.height.min(frame.height - y as u32),
    };
    if region.width < 2 || region.height < 2 {
        return Err("quadro pequeno demais".into());
    }
    Ok(region)
}

/// Uma amostra bilinear cobre até 1,5x de redução; acima disso, quatro.
fn tap_offset(source: u32, destination: u32) -> f32 {
    if source as f32 > destination as f32 * 1.5 {
        0.25
    } else {
        0.0
    }
}

/// SAFETY: funções EGL válidas.
unsafe fn nvidia_display(egl: &Egl, ext: &EglExt) -> Result<Ptr, String> {
    let mut devices = [ptr::null_mut(); 16];
    let mut count = 0;
    (ext.query_devices)(devices.len() as c_int, devices.as_mut_ptr(), &mut count);
    for device in devices.iter().take(count.max(0) as usize) {
        let display = (ext.platform_display)(EGL_PLATFORM_DEVICE, *device, ptr::null());
        if display.is_null() || (egl.initialize)(display, ptr::null_mut(), ptr::null_mut()) == 0 {
            continue;
        }
        let vendor = (egl.query_string)(display, EGL_VENDOR);
        if !vendor.is_null() && CStr::from_ptr(vendor).to_string_lossy().contains("NVIDIA") {
            return Ok(display);
        }
        (egl.terminate)(display);
    }
    Err("nenhuma placa NVIDIA com EGL".into())
}

/// SAFETY: o contexto GL está ligado (o CUDA escolhe a placa por ele).
unsafe fn cuda_context(cuda: Cuda) -> Result<CudaContext, String> {
    cu((cuda.init)(0), "cuInit")?;
    let (mut count, mut device) = (0, 0);
    cu((cuda.gl_devices)(&mut count, &mut device, 1, 1), "placa do CUDA")?;
    if count == 0 {
        return Err("o CUDA não achou a placa do EGL".into());
    }
    let mut raw = ptr::null_mut();
    cu((cuda.context_create)(&mut raw, SCHED_BLOCKING_SYNC, device), "contexto CUDA")?;
    let mut popped = ptr::null_mut();
    (cuda.context_pop)(&mut popped);
    Ok(CudaContext { api: cuda, raw })
}

/// SAFETY: `display` inicializado.
unsafe fn importable_modifiers(ext: &EglExt, display: Ptr, fourcc: u32) -> Vec<u64> {
    let mut count = 0;
    (ext.query_modifiers)(display, fourcc as c_int, 0, ptr::null_mut(), ptr::null_mut(), &mut count);
    let size = count.max(0) as usize;
    let (mut modifiers, mut external) = (vec![0u64; size], vec![0 as c_uint; size]);
    if (ext.query_modifiers)(display, fourcc as c_int, count, modifiers.as_mut_ptr(), external.as_mut_ptr(), &mut count) == 0 {
        return Vec::new();
    }
    modifiers.into_iter().zip(external).filter(|(_, only)| *only == 0).map(|(modifier, _)| modifier).collect()
}

/// SAFETY: contexto GL ligado.
unsafe fn build_program(gl: &Gl) -> Result<Uniforms, String> {
    let compile = |kind: c_uint, source: &str| -> Result<c_uint, String> {
        let shader = (gl.create_shader)(kind);
        let (text, length) = (source.as_ptr() as *const c_char, source.len() as c_int);
        (gl.shader_source)(shader, 1, &text, &length);
        (gl.compile_shader)(shader);
        let mut ok = 0;
        (gl.shader_status)(shader, GL_COMPILE_STATUS, &mut ok);
        if ok == 0 {
            let mut log = [0u8; 512];
            let mut length = 0;
            (gl.shader_log)(shader, log.len() as c_int, &mut length, log.as_mut_ptr() as *mut c_char);
            let length = (length.max(0) as usize).min(log.len());
            return Err(format!("conversor de cor: {}", String::from_utf8_lossy(&log[..length])));
        }
        Ok(shader)
    };
    let vertex = compile(GL_VERTEX_SHADER, VERTEX)?;
    let fragment = compile(GL_FRAGMENT_SHADER, FRAGMENT)?;
    let program = (gl.create_program)();
    (gl.attach_shader)(program, vertex);
    (gl.attach_shader)(program, fragment);
    (gl.link_program)(program);
    (gl.delete_shader)(vertex);
    (gl.delete_shader)(fragment);
    let mut ok = 0;
    (gl.program_status)(program, GL_LINK_STATUS, &mut ok);
    if ok == 0 {
        return Err("o conversor de cor não ligou".into());
    }
    // O programa, o VAO e a unidade 0 ficam ligados pela vida do contexto.
    (gl.use_program)(program);
    let mut vertex_array = 0;
    (gl.gen_vertex_arrays)(1, &mut vertex_array);
    (gl.bind_vertex_array)(vertex_array);
    let at = |name: &CStr| (gl.uniform_location)(program, name.as_ptr());
    (gl.uniform1i)(at(c"source"), 0);
    Ok(Uniforms { crop: at(c"crop"), dst: at(c"dst"), tap: at(c"tap"), mode: at(c"mode") })
}

fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

/// O Linux só tem NVENC por enquanto; AMD e Intel seguem no modo do navegador.
pub fn resolve_encoder(kind: VideoEncoderKind) -> Result<(VideoEncoderKind, String), String> {
    Ok(match kind {
        VideoEncoderKind::Auto => (VideoEncoderKind::Nvenc, "placa NVIDIA com CUDA".into()),
        other => (other, "pedido explicito".into()),
    })
}

pub fn open_encoder(
    kind: VideoEncoderKind,
    gpu: &Gpu,
    width: u32,
    height: u32,
    bitrate: i64,
    config: &RunConfig,
) -> Result<Box<dyn LiveEncode>, String> {
    if kind != VideoEncoderKind::Nvenc {
        return Err(format!("o encoder {} não existe no Linux", kind.name()));
    }
    Ok(Box::new(super::encode_nvenc::NvencEncoder::open(
        gpu.cuda(),
        width,
        height,
        bitrate,
        config.vbv_ms,
    )?))
}
