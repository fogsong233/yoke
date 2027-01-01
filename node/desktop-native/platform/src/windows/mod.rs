mod capture;
mod input;
mod uia;

pub use capture::video_source;
pub(crate) use capture::Capture;

use crate::{check_size, Result, Size, HOTKEY, UNAVAILABLE};
use windows::{
    core::PWSTR,
    Win32::{
        Foundation::HANDLE,
        System::{RemoteDesktop::*, StationsAndDesktops::*},
        UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    },
};

struct Dpi(DPI_AWARENESS_CONTEXT);

impl Dpi {
    fn enter() -> Result<Self> {
        let previous =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        if previous.0.is_null() {
            return Err("Per-monitor DPI awareness unavailable".into());
        }
        Ok(Self(previous))
    }
}

impl Drop for Dpi {
    fn drop(&mut self) {
        unsafe {
            let _ = SetThreadDpiAwarenessContext(self.0);
        }
    }
}

fn dimensions() -> Result<Size> {
    unsafe {
        check_size(
            GetSystemMetrics(SM_CXSCREEN) as u32,
            GetSystemMetrics(SM_CYSCREEN) as u32,
        )
    }
}

fn active(size: Size) -> bool {
    if dimensions().ok() != Some(size) {
        return false;
    }
    unsafe {
        let mut data = PWSTR::null();
        let mut bytes = 0;
        if WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSConnectState,
            &mut data,
            &mut bytes,
        )
        .is_err()
        {
            return false;
        }
        let connected =
            !data.is_null() && bytes >= 4 && data.0.cast::<i32>().read_unaligned() == WTSActive.0;
        WTSFreeMemory(data.0.cast());
        if !connected {
            return false;
        }
        let Ok(desktop) =
            OpenInputDesktop(DESKTOP_CONTROL_FLAGS::default(), false, DESKTOP_READOBJECTS)
        else {
            return false;
        };
        let mut name = [0u16; 128];
        let read = GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            None,
        );
        let _ = CloseDesktop(desktop);
        read.is_ok()
            && String::from_utf16_lossy(name.split(|&c| c == 0).next().unwrap_or_default())
                .eq_ignore_ascii_case("Default")
    }
}

pub(crate) struct Windows {
    _dpi: Dpi,
    size: Size,
}

impl Drop for Windows {
    fn drop(&mut self) {
        unsafe {
            let _ = UnregisterHotKey(None, 1);
        }
    }
}

pub(crate) fn open() -> Result<(Size, Windows, Capture)> {
    let dpi = Dpi::enter()?;
    let size = dimensions()?;
    if !active(size) {
        return Err(UNAVAILABLE.into());
    }
    unsafe {
        RegisterHotKey(
            None,
            1,
            MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT,
            VK_F11.0.into(),
        )
    }
    .map_err(|_| HOTKEY)?;
    let input = Windows { _dpi: dpi, size };
    let capture = Capture::new(size)?;
    Ok((size, input, capture))
}
