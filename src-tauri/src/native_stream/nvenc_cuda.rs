//! NVENC no Linux: `libnvidia-encode.so.1` e um buffer NV12 do CUDA.

use std::ffi::{c_void, CStr};
use std::sync::Arc;

use crate::native_stream::convert::{CudaContext, Gpu, Nv12Buffer};

pub type Device = Arc<CudaContext>;

/// `NV_ENC_DEVICE_TYPE_CUDA`.
pub const DEVICE_TYPE: u32 = 1;
/// `NV_ENC_INPUT_RESOURCE_TYPE_CUDADEVICEPTR`.
pub const RESOURCE_TYPE: u32 = 1;

pub struct Library(libloading::Library);

impl Library {
    pub fn open() -> Result<Self, String> {
        // SAFETY: biblioteca do driver NVIDIA, aberta pelo soname.
        unsafe { libloading::Library::new("libnvidia-encode.so.1") }
            .map(Self)
            .map_err(|err| format!("não achei libnvidia-encode.so.1 (driver NVIDIA): {err}"))
    }

    pub fn symbol(&self, name: &CStr) -> Result<*mut c_void, String> {
        // SAFETY: só o endereço; quem chama dá a assinatura de `nvEncodeAPI.h`.
        unsafe { self.0.get::<*mut c_void>(name.to_bytes_with_nul()) }
            .map(|symbol| *symbol)
            .map_err(|err| format!("libnvidia-encode não exporta {}: {err}", name.to_string_lossy()))
    }
}

/// O buffer que o encoder lê. O quadro do slot é copiado para ele antes de cada encode.
/// O NVENC empilha sozinho o contexto CUDA da sessão.
pub struct Surface {
    cuda: Arc<CudaContext>,
    buffer: Nv12Buffer,
}

impl Surface {
    pub fn new(cuda: &Device, width: u32, height: u32) -> Result<Self, String> {
        Ok(Self { cuda: cuda.clone(), buffer: Nv12Buffer::new(cuda, width, height)? })
    }

    pub fn load_slot(&self, gpu: &Gpu, slot: usize) -> Result<(), String> {
        gpu.copy_slot(slot, &self.buffer)
    }

    pub fn device_ptr(&self) -> *mut c_void {
        self.cuda.raw()
    }

    pub fn resource_ptr(&self) -> *mut c_void {
        self.buffer.device as *mut c_void
    }

    pub fn register_pitch(&self) -> u32 {
        self.buffer.pitch as u32
    }

    pub fn input_pitch(&self) -> u32 {
        self.buffer.pitch as u32
    }
}

/// O NVENC no Linux já entrega Annex B.
pub fn to_annexb(bytes: Vec<u8>) -> Vec<u8> {
    bytes
}
