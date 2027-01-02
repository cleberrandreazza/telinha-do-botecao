//! NVENC no Windows: `nvEncodeAPI64.dll` e uma textura NV12 do D3D11.

use std::ffi::{c_void, CStr};

use windows::core::{w, Interface, Owned, PCSTR};
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11Texture2D, D3D11_BIND_RENDER_TARGET, D3D11_TEXTURE2D_DESC,
    D3D11_USAGE_DEFAULT,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_NV12, DXGI_SAMPLE_DESC};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

use crate::native_stream::convert::Gpu;

pub type Device = ID3D11Device;

/// `NV_ENC_DEVICE_TYPE_DIRECTX`.
pub const DEVICE_TYPE: u32 = 0;
/// `NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX`.
pub const RESOURCE_TYPE: u32 = 0;

/// O `Owned` chama `FreeLibrary` ao soltar.
pub struct Library(Owned<HMODULE>);

impl Library {
    pub fn open() -> Result<Self, String> {
        let library = unsafe { LoadLibraryW(w!("nvEncodeAPI64.dll")) }
            .map_err(|err| format!("não achei nvEncodeAPI64.dll (driver NVIDIA): {err}"))?;
        Ok(Self(unsafe { Owned::new(library) }))
    }

    pub fn symbol(&self, name: &CStr) -> Result<*mut c_void, String> {
        unsafe { GetProcAddress(*self.0, PCSTR(name.as_ptr() as *const u8)) }
            .map(|symbol| symbol as *mut c_void)
            .ok_or_else(|| format!("nvEncodeAPI64.dll não exporta {}", name.to_string_lossy()))
    }
}

/// A textura que o encoder lê. O quadro do slot é copiado para ela antes de cada encode.
pub struct Surface {
    device: ID3D11Device,
    texture: ID3D11Texture2D,
    width: u32,
}

impl Surface {
    pub fn new(device: &ID3D11Device, width: u32, height: u32) -> Result<Self, String> {
        Ok(Self {
            device: device.clone(),
            texture: nv12_texture(device, width, height)?,
            width,
        })
    }

    pub fn load_slot(&self, gpu: &Gpu, slot: usize) -> Result<(), String> {
        gpu.copy_slot(slot, &self.texture, 0)
    }

    pub fn device_ptr(&self) -> *mut c_void {
        Interface::as_raw(&self.device)
    }

    pub fn resource_ptr(&self) -> *mut c_void {
        Interface::as_raw(&self.texture)
    }

    /// Textura registra sem passo.
    pub fn register_pitch(&self) -> u32 {
        0
    }

    pub fn input_pitch(&self) -> u32 {
        self.width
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

pub fn to_annexb(bytes: Vec<u8>) -> Vec<u8> {
    crate::native_stream::encode_mf::to_annexb(&bytes)
}
