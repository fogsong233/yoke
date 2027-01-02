use super::{active, Dpi};
use crate::{Result, Size, UNAVAILABLE};
use windows::{
    core::{Error, Interface},
    Win32::{
        Foundation::{E_FAIL, E_NOINTERFACE, HMODULE, POINT},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_UNKNOWN,
            Direct3D11::*,
            Dxgi::{Common::*, *},
            Gdi::*,
        },
    },
};

pub fn video_source() -> crate::VideoSource {
    unsafe fn primary_is_hdr() -> windows::core::Result<bool> {
        let monitor = MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY);
        let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
        for i in 0.. {
            let adapter = factory.EnumAdapters1(i)?;
            for j in 0.. {
                let Ok(output) = adapter.EnumOutputs(j) else {
                    break;
                };
                if output.GetDesc()?.Monitor == monitor {
                    let info = output.cast::<IDXGIOutput6>()?.GetDesc1()?;
                    return Ok(info.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020);
                }
            }
        }
        Ok(false)
    }
    crate::VideoSource::PrimaryMonitor {
        hdr: unsafe { primary_is_hdr() }.unwrap_or(false),
    }
}

struct Duplication {
    source: IDXGIOutputDuplication,
    context: ID3D11DeviceContext,
    staging: ID3D11Texture2D,
    valid: bool,
}

impl Duplication {
    unsafe fn open((w, h): Size) -> windows::core::Result<Self> {
        let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
        let mut i = 0;
        loop {
            let adapter = factory.EnumAdapters1(i)?;
            i += 1;
            let mut j = 0;
            while let Ok(output) = adapter.EnumOutputs(j) {
                j += 1;
                let info = output.GetDesc()?;
                let bounds = info.DesktopCoordinates;
                if !info.AttachedToDesktop.as_bool()
                    || bounds.left != 0
                    || bounds.top != 0
                    || bounds.right != w as i32
                    || bounds.bottom != h as i32
                {
                    continue;
                }
                if info.Rotation != DXGI_MODE_ROTATION_IDENTITY {
                    return Err(DXGI_ERROR_UNSUPPORTED.into());
                }
                let (mut device, mut context) = (None, None);
                D3D11CreateDevice(
                    &adapter,
                    D3D_DRIVER_TYPE_UNKNOWN,
                    HMODULE::default(),
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    None,
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut context),
                )?;
                let device = device.ok_or_else(Error::empty)?;
                // Prefer IDXGIOutput5::DuplicateOutput1 requesting BGRA8 so Windows 10/11 HDR
                // displays hardware-tonemap on the GPU instead of delivering FP16 and falling back to CPU GDI.
                let source = output
                    .cast::<IDXGIOutput5>()
                    .and_then(|out5| {
                        out5.DuplicateOutput1(&device, 0, &[DXGI_FORMAT_B8G8R8A8_UNORM])
                    })
                    .or_else(|_| output.cast::<IDXGIOutput1>()?.DuplicateOutput(&device))?;
                let desc = D3D11_TEXTURE2D_DESC {
                    Width: w,
                    Height: h,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    Usage: D3D11_USAGE_STAGING,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                    ..Default::default()
                };
                let mut staging = None;
                device.CreateTexture2D(&desc, None, Some(&mut staging))?;
                return Ok(Self {
                    source,
                    context: context.ok_or_else(Error::empty)?,
                    staging: staging.ok_or_else(Error::empty)?,
                    valid: false,
                });
            }
        }
    }

    unsafe fn read(&mut self, size: Size, pixels: &mut [u8]) -> windows::core::Result<()> {
        let mut frame = None;
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let wait = if self.valid { 0 } else { 500 };
        if let Err(e) = self.source.AcquireNextFrame(wait, &mut info, &mut frame) {
            return if self.valid && e.code() == DXGI_ERROR_WAIT_TIMEOUT {
                Ok(())
            } else {
                Err(e)
            };
        }
        let result = self.copy(frame, size, pixels);
        self.source.ReleaseFrame()?;
        result?;
        self.valid = true;
        Ok(())
    }

    unsafe fn copy(
        &self,
        frame: Option<IDXGIResource>,
        size: Size,
        pixels: &mut [u8],
    ) -> windows::core::Result<()> {
        let texture: ID3D11Texture2D = frame.ok_or_else(|| Error::from(E_FAIL))?.cast()?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        texture.GetDesc(&mut desc);
        check_texture(&desc, size)?;
        self.context.CopyResource(&self.staging, &texture);
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        self.context
            .Map(&self.staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
        let w = size.0;
        let valid = !mapped.pData.is_null() && mapped.RowPitch >= w * 4;
        if valid {
            for (y, row) in pixels.chunks_exact_mut(w as usize * 4).enumerate() {
                let from = mapped.pData.cast::<u8>().add(mapped.RowPitch as usize * y);
                std::ptr::copy_nonoverlapping(from, row.as_mut_ptr(), row.len());
            }
        }
        self.context.Unmap(&self.staging, 0);
        valid.then_some(()).ok_or_else(|| E_FAIL.into())
    }
}

fn check_texture(desc: &D3D11_TEXTURE2D_DESC, size: Size) -> windows::core::Result<()> {
    if (desc.Width, desc.Height) != size {
        return Err(E_FAIL.into());
    }
    if desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM {
        return Err(DXGI_ERROR_UNSUPPORTED.into());
    }
    Ok(())
}

unsafe fn gdi((w, h): Size, pixels: &mut [u8]) -> Result<()> {
    let display = GetDC(None);
    if display.is_invalid() {
        return Err(UNAVAILABLE.into());
    }
    let memory = CreateCompatibleDC(Some(display));
    let bitmap = CreateCompatibleBitmap(display, w as i32, h as i32);
    let mut ok = false;
    if !memory.is_invalid() && !bitmap.is_invalid() {
        let old = SelectObject(memory, bitmap.into());
        if !old.is_invalid() {
            let copied = BitBlt(
                memory,
                0,
                0,
                w as i32,
                h as i32,
                Some(display),
                0,
                0,
                SRCCOPY,
            )
            .is_ok();
            let _ = SelectObject(memory, old);
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w as i32,
                    biHeight: -(h as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            ok = copied
                && GetDIBits(
                    display,
                    bitmap,
                    0,
                    h,
                    Some(pixels.as_mut_ptr().cast()),
                    &mut info,
                    DIB_RGB_COLORS,
                ) == h as i32;
        }
    }
    if !memory.is_invalid() {
        let _ = DeleteDC(memory);
    }
    if !bitmap.is_invalid() {
        let _ = DeleteObject(bitmap.into());
    }
    ReleaseDC(None, display);
    ok.then_some(()).ok_or_else(|| UNAVAILABLE.into())
}

pub(crate) struct Capture {
    duplication: Option<Duplication>,
    use_dxgi: bool,
    allow_gdi: bool,
    pixels: Vec<u8>,
}

fn can_fallback(error: windows::core::HRESULT) -> bool {
    matches!(
        error,
        E_NOINTERFACE
            | DXGI_ERROR_UNSUPPORTED
            | DXGI_ERROR_NOT_FOUND
            | DXGI_ERROR_NOT_CURRENTLY_AVAILABLE
    )
}

impl Capture {
    pub(super) fn new(size: Size) -> Result<Self> {
        let mode = std::env::var("YOKE_DESKTOP_CAPTURE").unwrap_or_else(|_| "auto".into());
        let (use_dxgi, allow_gdi) = match mode.as_str() {
            "gdi" => (false, true),
            "auto" => (true, true),
            "dxgi" => (true, false),
            _ => return Err("Invalid YOKE_DESKTOP_CAPTURE setting".into()),
        };
        Ok(Self {
            // Open DXGI duplication lazily so GStreamer video capture can own it without
            // colliding on DuplicateOutput1 (0x80070057) inside the same process.
            duplication: None,
            use_dxgi,
            allow_gdi,
            pixels: vec![0; (size.0 * size.1 * 4) as usize],
        })
    }

    pub(crate) fn release_duplication(&mut self) {
        self.duplication = None;
    }

    pub(crate) fn bgra(&mut self, size: Size, video_active: bool) -> Result<&[u8]> {
        let _dpi = Dpi::enter()?;
        unsafe {
            if video_active && self.allow_gdi {
                self.duplication = None;
                gdi(size, &mut self.pixels)?;
                return Ok(&self.pixels);
            }
            if self.duplication.is_none() && self.use_dxgi {
                match Duplication::open(size) {
                    Ok(source) => self.duplication = Some(source),
                    Err(e) if self.allow_gdi && can_fallback(e.code()) && active(size) => {}
                    Err(_) => return Err("DXGI desktop duplication unavailable".into()),
                }
            }
            if let Some(source) = &mut self.duplication {
                match source.read(size, &mut self.pixels) {
                    Ok(()) => return Ok(&self.pixels),
                    // A static desktop can time out before its first frame, and HDR can return
                    // a floating-point texture that cannot be copied into the BGRA staging buffer.
                    Err(e)
                        if can_fallback_read(e.code(), self.allow_gdi, source.valid)
                            && active(size) =>
                    {
                        self.duplication = None;
                    }
                    Err(_) => return Err(UNAVAILABLE.into()),
                }
            }
            gdi(size, &mut self.pixels)?;
        }
        Ok(&self.pixels)
    }
}

fn can_fallback_read(error: windows::core::HRESULT, auto: bool, have_frame: bool) -> bool {
    auto && (error == DXGI_ERROR_UNSUPPORTED || (!have_frame && error == DXGI_ERROR_WAIT_TIMEOUT))
}

#[test]
fn only_unavailable_duplication_allows_gdi() {
    use windows::Win32::Foundation::E_ACCESSDENIED;
    assert!(can_fallback(DXGI_ERROR_UNSUPPORTED));
    assert!(can_fallback(DXGI_ERROR_NOT_CURRENTLY_AVAILABLE));
    assert!(can_fallback_read(DXGI_ERROR_WAIT_TIMEOUT, true, false));
    assert!(!can_fallback_read(DXGI_ERROR_WAIT_TIMEOUT, false, false));
    assert!(!can_fallback_read(DXGI_ERROR_WAIT_TIMEOUT, true, true));
    for code in [
        E_ACCESSDENIED,
        DXGI_ERROR_ACCESS_DENIED,
        DXGI_ERROR_ACCESS_LOST,
        DXGI_ERROR_SESSION_DISCONNECTED,
    ] {
        assert!(!can_fallback(code));
        assert!(!can_fallback_read(code, true, false));
    }
}

#[test]
fn automatically_falls_back_from_hdr_at_the_same_geometry() {
    let mut texture = D3D11_TEXTURE2D_DESC {
        Width: 3840,
        Height: 2160,
        Format: DXGI_FORMAT_R16G16B16A16_FLOAT,
        ..Default::default()
    };
    let hdr = check_texture(&texture, (3840, 2160)).unwrap_err().code();
    assert_eq!(hdr, DXGI_ERROR_UNSUPPORTED);
    assert!(can_fallback_read(hdr, true, false));
    assert!(!can_fallback_read(hdr, false, false));

    let resized = check_texture(&texture, (1920, 1080)).unwrap_err().code();
    assert!(!can_fallback_read(resized, true, false));
    texture.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    assert!(check_texture(&texture, (3840, 2160)).is_ok());
}
