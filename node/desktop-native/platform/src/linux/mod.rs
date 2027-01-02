mod accessibility;
mod pipewire;
mod portal;
mod x11;

use crate::{Button, Input, Inspection, Modifier, Result, Size, UNAVAILABLE, UNSUPPORTED};
use std::{
    env,
    future::Future,
    sync::{atomic::AtomicBool, Arc},
    time::Duration,
};
use tokio::runtime::{Builder, Runtime};
use zbus::{
    zvariant::{OwnedObjectPath, OwnedValue},
    Connection, Proxy,
};

pub use portal::PipeWireRemote;

fn wait<T>(
    runtime: &Runtime,
    timeout: Duration,
    task: impl Future<Output = Result<T>>,
) -> Result<T> {
    runtime.block_on(async {
        tokio::time::timeout(timeout, task)
            .await
            .map_err(|_| UNAVAILABLE)?
    })
}

pub(super) fn runtime() -> Result<Runtime> {
    Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| UNAVAILABLE.into())
}

struct Login {
    properties: Proxy<'static>,
    runtime: Runtime,
}

impl Login {
    fn open() -> Result<Option<Self>> {
        let Some(sid) = env::var("XDG_SESSION_ID").ok().filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        let runtime = runtime()?;
        let properties = wait(&runtime, Duration::from_secs(1), async {
            const LOGIN: &str = "org.freedesktop.login1";
            let bus = Connection::system().await.map_err(|_| UNAVAILABLE)?;
            let manager = Proxy::new(
                &bus,
                LOGIN,
                "/org/freedesktop/login1",
                "org.freedesktop.login1.Manager",
            )
            .await
            .map_err(|_| UNAVAILABLE)?;
            let path: OwnedObjectPath = manager
                .call("GetSession", &(sid,))
                .await
                .map_err(|_| UNAVAILABLE)?;
            Proxy::new_owned(bus.clone(), LOGIN, path, "org.freedesktop.DBus.Properties")
                .await
                .map_err(|_| UNAVAILABLE.into())
        })?;
        Ok(Some(Self {
            properties,
            runtime,
        }))
    }

    fn active(&self) -> bool {
        wait(&self.runtime, Duration::from_secs(1), async {
            for (name, expected) in [("Active", true), ("LockedHint", false)] {
                let flag: OwnedValue = self
                    .properties
                    .call("Get", &("org.freedesktop.login1.Session", name))
                    .await
                    .map_err(|_| UNAVAILABLE)?;
                if bool::try_from(flag).ok() != Some(expected) {
                    return Err(UNAVAILABLE.into());
                }
            }
            Ok(())
        })
        .is_ok()
    }
}

pub(crate) struct Linux {
    login: Option<Login>,
    device: Box<dyn Input>,
}

impl Input for Linux {
    fn active(&mut self) -> bool {
        self.device.active() && self.login.as_ref().is_none_or(Login::active)
    }
    fn move_to(&mut self, x: u32, y: u32) -> Result<()> {
        self.device.move_to(x, y)
    }
    fn button(&mut self, button: Button, pressed: bool) -> Result<()> {
        self.device.button(button, pressed)
    }
    fn modifier(&mut self, modifier: Modifier, pressed: bool) -> Result<()> {
        self.device.modifier(modifier, pressed)
    }
    fn scroll(&mut self, dx: f64, dy: f64) -> Result<()> {
        self.device.scroll(dx, dy)
    }
    fn key(&mut self, key: &str, modifiers: &[Modifier]) -> Result<()> {
        self.device.key(key, modifiers)
    }
    fn text(&mut self, text: &str) -> Result<()> {
        self.device.text(text)
    }
}

pub(crate) enum Capture {
    X11(Box<x11::Screen>),
    Portal(pipewire::Frames, PipeWireRemote),
}

impl Capture {
    pub(crate) fn release_duplication(&mut self) {}

    pub(crate) fn bgra(&mut self, size: Size, _video_active: bool) -> Result<&[u8]> {
        match self {
            Self::X11(screen) => screen.bgra(size),
            Self::Portal(stream, _) => stream.bgra(size),
        }
    }

    pub(crate) fn inspect(&self, size: Size, stop: Arc<AtomicBool>) -> Option<Inspection> {
        match self {
            Self::X11(_) => Inspection::start(move || accessibility::controls(size, stop)),
            Self::Portal(..) => None,
        }
    }

    pub(crate) fn video_source(&self) -> crate::VideoSource {
        match self {
            Self::X11(_) => crate::VideoSource::X11,
            Self::Portal(_, remote) => crate::VideoSource::PipeWire(remote.clone()),
        }
    }
}

fn wayland(kind: &str, display: bool) -> bool {
    kind.eq_ignore_ascii_case("wayland") || display
}

pub(crate) fn open() -> Result<(Size, Linux, Capture)> {
    let login = Login::open()?;
    if login.as_ref().is_some_and(|login| !login.active()) {
        return Err(UNAVAILABLE.into());
    }
    let kind = env::var("XDG_SESSION_TYPE").unwrap_or_default();
    let is_wayland = wayland(
        &kind,
        env::var_os("WAYLAND_DISPLAY").is_some_and(|s| !s.is_empty()),
    );
    let (size, device, capture): (Size, Box<dyn Input>, Capture) = if is_wayland {
        let (size, portal, frames, remote) = portal::open()?;
        (size, Box::new(portal), Capture::Portal(frames, remote))
    } else {
        let (size, x11, screen) = x11::open()?;
        (size, Box::new(x11), Capture::X11(Box::new(screen)))
    };
    Ok((size, Linux { login, device }, capture))
}

fn modifier(m: &Modifier) -> u32 {
    match m {
        Modifier::Shift => 0xffe1,
        Modifier::Control => 0xffe3,
        Modifier::Alt => 0xffe9,
        Modifier::Meta => 0xffeb,
    }
}

fn character(c: char) -> u32 {
    match c {
        '\n' => 0xff0d,
        '\t' => 0xff09,
        v if v as u32 <= 255 => v as u32,
        v => v as u32 | 0x01000000,
    }
}

fn keysym(name: &str) -> Result<u32> {
    Ok(match name {
        "Backspace" => 0xff08,
        "Tab" => 0xff09,
        "Enter" => 0xff0d,
        "Pause" => 0xff13,
        "Escape" => 0xff1b,
        "Space" => 32,
        "Home" => 0xff50,
        "ArrowLeft" => 0xff51,
        "ArrowUp" => 0xff52,
        "ArrowRight" => 0xff53,
        "ArrowDown" => 0xff54,
        "PageUp" => 0xff55,
        "PageDown" => 0xff56,
        "End" => 0xff57,
        "PrintScreen" => 0xff61,
        "Insert" => 0xff63,
        "ContextMenu" => 0xff67,
        "Delete" => 0xffff,
        "Shift" => 0xffe1,
        "Control" => 0xffe3,
        "CapsLock" => 0xffe5,
        "Alt" => 0xffe9,
        "Meta" => 0xffeb,
        _ if name.chars().count() == 1 => character(name.chars().next().ok_or(UNSUPPORTED)?),
        _ => {
            0xffbd
                + name
                    .strip_prefix('F')
                    .and_then(|s| s.parse::<u32>().ok())
                    .filter(|n| (1..=24).contains(n))
                    .ok_or(UNSUPPORTED)?
        }
    })
}

fn chord(keys: &[u32], mut emit: impl FnMut(u32, bool) -> Result<()>) -> Result<()> {
    let mut result = Ok(());
    let mut count = 0;
    for &key in keys {
        result = emit(key, true);
        if result.is_err() {
            break;
        }
        count += 1;
    }
    for &key in keys[..count].iter().rev() {
        result = result.and(emit(key, false));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wayland_preempts_x11_even_in_mixed_environments() {
        assert!(wayland("wayland", false));
        assert!(wayland("x11", true));
        assert!(!wayland("x11", false));
    }

    #[test]
    fn failed_chord_still_releases_modifiers() {
        let mut emitted = vec![];
        let result = chord(&[1, 2, 3], |code, pressed| {
            emitted.push((code, pressed));
            if code == 2 && pressed {
                Err("rejected".into())
            } else {
                Ok(())
            }
        });
        assert!(result.is_err());
        assert_eq!(emitted, [(1, true), (2, true), (1, false)]);
        assert_eq!(keysym("F11").unwrap(), 0xffc8);
        assert_eq!(keysym("中").unwrap(), 0x01004e2d);
    }
}
