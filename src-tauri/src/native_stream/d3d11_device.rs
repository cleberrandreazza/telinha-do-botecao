//! Criação de device D3D11 com fallback WARP em VMs sem GPU (ex.: CI Windows).

use std::ptr;

use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::{
    D3D_DRIVER_TYPE, D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN, D3D_DRIVER_TYPE_WARP,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, D3D11_CREATE_DEVICE_FLAG, ID3D11Device, ID3D11DeviceContext,
    D3D11_SDK_VERSION,
};
use windows::Win32::Graphics::Dxgi::{IDXGIAdapter1, DXGI_ERROR_UNSUPPORTED};

fn is_dxgi_unsupported(err: &windows::core::Error) -> bool {
    err.code() == DXGI_ERROR_UNSUPPORTED
}

unsafe fn create_d3d11_on_adapter(
    adapter: &IDXGIAdapter1,
    flags: D3D11_CREATE_DEVICE_FLAG,
    device: &mut Option<ID3D11Device>,
    context: &mut Option<ID3D11DeviceContext>,
) -> Result<(), windows::core::Error> {
    D3D11CreateDevice(
        adapter,
        D3D_DRIVER_TYPE_UNKNOWN,
        HMODULE(ptr::null_mut()),
        flags,
        None,
        D3D11_SDK_VERSION,
        Some(device),
        None,
        Some(context),
    )
}

unsafe fn create_d3d11_driver_type(
    driver: D3D_DRIVER_TYPE,
    flags: D3D11_CREATE_DEVICE_FLAG,
    device: &mut Option<ID3D11Device>,
    context: &mut Option<ID3D11DeviceContext>,
) -> Result<(), windows::core::Error> {
    D3D11CreateDevice(
        None,
        driver,
        HMODULE(ptr::null_mut()),
        flags,
        None,
        D3D11_SDK_VERSION,
        Some(device),
        None,
        Some(context),
    )
}

/// `HARDWARE` (ou adaptador + `UNKNOWN`) e, em `DXGI_ERROR_UNSUPPORTED`, `WARP`.
pub(crate) fn create_d3d11_hardware_or_warp(
    flags: D3D11_CREATE_DEVICE_FLAG,
) -> Result<(ID3D11Device, ID3D11DeviceContext), windows::core::Error> {
    let mut device = None;
    let mut context = None;
    let hw = unsafe { create_d3d11_driver_type(D3D_DRIVER_TYPE_HARDWARE, flags, &mut device, &mut context) };
    match hw {
        Ok(()) => {}
        Err(err) if is_dxgi_unsupported(&err) => {
            eprintln!(
                "[encode-poc] D3D11CreateDevice HARDWARE retornou DXGI_ERROR_UNSUPPORTED; tentando WARP"
            );
            device = None;
            context = None;
            unsafe { create_d3d11_driver_type(D3D_DRIVER_TYPE_WARP, flags, &mut device, &mut context) }?;
        }
        Err(err) => return Err(err),
    }
    let device = device.expect("D3D11CreateDevice sem device");
    let context = context.expect("D3D11CreateDevice sem contexto");
    Ok((device, context))
}

/// Device no adaptador do `luid`; se não suportado, cai para `WARP`.
pub(crate) fn create_d3d11_for_adapter_or_warp(
    adapter: &IDXGIAdapter1,
    flags: D3D11_CREATE_DEVICE_FLAG,
) -> Result<(ID3D11Device, ID3D11DeviceContext), windows::core::Error> {
    let mut device = None;
    let mut context = None;
    let primary = unsafe { create_d3d11_on_adapter(adapter, flags, &mut device, &mut context) };
    match primary {
        Ok(()) => {}
        Err(err) if is_dxgi_unsupported(&err) => {
            eprintln!(
                "[encode-poc] D3D11CreateDevice no adaptador retornou DXGI_ERROR_UNSUPPORTED; tentando WARP (pAdapter=None)"
            );
            device = None;
            context = None;
            // WARP exige pAdapter == None (não reutilizar o IDXGIAdapter1).
            unsafe { create_d3d11_driver_type(D3D_DRIVER_TYPE_WARP, flags, &mut device, &mut context) }?;
        }
        Err(err) => return Err(err),
    }
    let device = device.expect("D3D11CreateDevice sem device");
    let context = context.expect("D3D11CreateDevice sem contexto");
    Ok((device, context))
}