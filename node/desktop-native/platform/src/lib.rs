use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

mod image;
#[cfg(windows)]
#[path = "windows/mod.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "linux/mod.rs"]
mod platform;

type Size = (u32, u32);
type Result<T, E = String> = std::result::Result<T, E>;
const UNAVAILABLE: &str = "Desktop stopped locally or session unavailable";
const UNSUPPORTED: &str = "Unsupported key or character for this keyboard layout";
const HOTKEY: &str = "Could not register Ctrl+Shift+F11 emergency stop";

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub enum Modifier {
    Control,
    Alt,
    Shift,
    Meta,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Region {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

fn default_left() -> Button {
    Button::Left
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub enum Request {
    Size,
    Capture {
        #[serde(rename = "maxWidth")]
        max_width: u32,
        quality: u8,
        semantics: bool,
        region: Option<Region>,
    },
    Move {
        x: u32,
        y: u32,
    },
    Down {
        x: u32,
        y: u32,
        #[serde(default = "default_left")]
        button: Button,
        #[serde(default)]
        modifiers: Vec<Modifier>,
    },
    Up {
        #[serde(default)]
        x: Option<u32>,
        #[serde(default)]
        y: Option<u32>,
    },
    Click {
        x: u32,
        y: u32,
        button: Button,
        #[serde(default)]
        modifiers: Vec<Modifier>,
    },
    Scroll {
        x: u32,
        y: u32,
        dx: f64,
        dy: f64,
        #[serde(default)]
        modifiers: Vec<Modifier>,
    },
    Text {
        text: String,
    },
    Key {
        key: String,
        modifiers: Vec<Modifier>,
    },
}

#[derive(Serialize)]
struct Element {
    role: String,
    name: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

impl Element {
    fn visible(&self, (w, h): Size) -> bool {
        self.x >= 0
            && self.y >= 0
            && self.width > 0
            && self.height > 0
            && self.width <= w as i32 - self.x
            && self.height <= h as i32 - self.y
    }
}

struct Inspection {
    rx: Receiver<Vec<Element>>,
    started: Instant,
}

impl Inspection {
    fn start(f: impl FnOnce() -> Vec<Element> + Send + 'static) -> Option<Self> {
        // Some accessibility providers never reply. Allow only one outstanding call.
        static BUSY: AtomicBool = AtomicBool::new(false);
        if BUSY.swap(true, Ordering::AcqRel) {
            return None;
        }
        let (tx, rx) = mpsc::sync_channel(1);
        let started = Instant::now();
        if thread::Builder::new()
            .spawn(move || {
                let _ = tx.send(f());
                BUSY.store(false, Ordering::Release);
            })
            .is_err()
        {
            BUSY.store(false, Ordering::Release);
            return None;
        }
        Some(Self { rx, started })
    }

    fn finish(self, stop: &AtomicBool) -> Result<Vec<Element>> {
        while !stop.load(Ordering::Acquire) {
            let remaining = Duration::from_millis(180).saturating_sub(self.started.elapsed());
            match self
                .rx
                .recv_timeout(remaining.min(Duration::from_millis(8)))
            {
                Ok(elements) => return Ok(elements),
                Err(RecvTimeoutError::Timeout) if !remaining.is_zero() => continue,
                Err(_) => return Ok(Vec::new()),
            }
        }
        Err(UNAVAILABLE.into())
    }
}

trait Input {
    fn active(&mut self) -> bool;
    fn move_to(&mut self, x: u32, y: u32) -> Result<()>;
    fn button(&mut self, button: Button, pressed: bool) -> Result<()>;
    fn modifier(&mut self, modifier: Modifier, pressed: bool) -> Result<()>;
    fn scroll(&mut self, dx: f64, dy: f64) -> Result<()>;
    fn key(&mut self, key: &str, modifiers: &[Modifier]) -> Result<()>;
    fn text(&mut self, text: &str) -> Result<()>;
}

struct Controller<I: Input> {
    input: I,
    size: Size,
    pressed: Option<Button>,
    held_modifiers: Vec<Modifier>,
}

impl<I: Input> Controller<I> {
    fn press_modifiers(&mut self, modifiers: &[Modifier]) -> Result<()> {
        for &m in modifiers {
            if !self.held_modifiers.contains(&m) {
                self.input.modifier(m, true)?;
                self.held_modifiers.push(m);
            }
        }
        Ok(())
    }

    fn release(&mut self) -> Result<()> {
        let mut result = Ok(());
        if let Some(button) = self.pressed {
            match self.input.button(button, false) {
                Ok(()) => self.pressed = None,
                Err(err) => result = result.and(Err(err)),
            }
        }
        let mut remaining = Vec::new();
        while let Some(m) = self.held_modifiers.pop() {
            if let Err(err) = self.input.modifier(m, false) {
                remaining.push(m);
                result = result.and(Err(err));
            }
        }
        remaining.reverse();
        self.held_modifiers = remaining;
        result
    }

    fn apply(&mut self, request: Request) -> Result<()> {
        use Request::*;
        match &request {
            Size => return Ok(()),
            Up {
                x: Some(x),
                y: Some(y),
            } if *x < self.size.0 && *y < self.size.1 => {
                let moved = self.input.move_to(*x, *y);
                let released = self.release();
                return moved.and(released);
            }
            Up { x: None, y: None } => return self.release(),
            Up { .. } => {
                let _ = self.release();
                return Err("Invalid desktop input".into());
            }
            Key { key, modifiers } if key.len() <= 64 && modifiers.len() <= 4 => {
                return self.input.key(key, modifiers);
            }
            Text { text } if text.chars().count() <= 16 => return self.input.text(text),
            Scroll {
                dx, dy, modifiers, ..
            } if !(dx.abs() <= 32768. && dy.abs() <= 32768.) || modifiers.len() > 4 => {
                return Err("Invalid scroll delta".into());
            }
            Down { modifiers, .. } | Click { modifiers, .. } if modifiers.len() > 4 => {
                return Err("Invalid desktop input".into());
            }
            Move { x, y } | Down { x, y, .. } | Click { x, y, .. } | Scroll { x, y, .. }
                if *x < self.size.0 && *y < self.size.1 =>
            {
                self.input.move_to(*x, *y)?
            }
            _ => return Err("Invalid desktop input".into()),
        }
        match request {
            Down {
                button, modifiers, ..
            } => {
                self.release()?;
                self.press_modifiers(&modifiers)?;
                self.input.button(button, true)?;
                self.pressed = Some(button);
                Ok(())
            }
            Click {
                button, modifiers, ..
            } => {
                self.release()?;
                self.press_modifiers(&modifiers)?;
                self.input.button(button, true)?;
                self.pressed = Some(button);
                self.release()
            }
            Scroll {
                dx, dy, modifiers, ..
            } => {
                if !modifiers.is_empty() {
                    self.release()?;
                    self.press_modifiers(&modifiers)?;
                    let scrolled = self.input.scroll(dx, dy);
                    let released = self.release();
                    scrolled.and(released)
                } else {
                    self.input.scroll(dx, dy)
                }
            }
            _ => Ok(()),
        }
    }

    fn run(&mut self, rx: Receiver<Command>, stop: &AtomicBool) {
        loop {
            let next = rx.recv_timeout(Duration::from_millis(25));
            if matches!(next, Err(RecvTimeoutError::Disconnected)) {
                break;
            }
            if stop.load(Ordering::Acquire) || !self.input.active() {
                stop.store(true, Ordering::Release);
                break;
            }
            if let Ok((request, reply)) = next {
                let result = self.apply(request);
                if result.is_err() && self.release().is_err() {
                    stop.store(true, Ordering::Release);
                    break;
                }
                let _ = reply.send(result);
            }
        }
    }
}

impl<I: Input> Drop for Controller<I> {
    fn drop(&mut self) {
        let _ = self.release();
    }
}

type Command = (Request, SyncSender<Result<()>>);
pub struct Desktop {
    stop: Arc<AtomicBool>,
    size: Size,
    video_source: VideoSource,
    video_viewers: AtomicUsize,
    capture: Mutex<platform::Capture>,
    tx: Option<SyncSender<Command>>,
    worker: Option<JoinHandle<()>>,
}

#[derive(Clone)]
pub enum VideoSource {
    #[cfg(windows)]
    PrimaryMonitor { hdr: bool },
    #[cfg(target_os = "linux")]
    X11,
    #[cfg(target_os = "linux")]
    PipeWire(PipeWireRemote),
}

#[cfg(target_os = "linux")]
pub use platform::PipeWireRemote;

#[cfg(windows)]
pub use platform::video_source as primary_video_source;

pub fn open(stop: Arc<AtomicBool>) -> Result<Desktop> {
    if stop.load(Ordering::Acquire) {
        return Err(UNAVAILABLE.into());
    }
    let (ready, wait) = mpsc::sync_channel(0);
    let (tx, rx) = mpsc::sync_channel(0);
    let signal = stop.clone();
    // Keep the hotkey and button state on their owning thread, independent of
    // GPU readback, scaling, JPEG encoding and accessibility providers.
    let worker = thread::Builder::new()
        .spawn(move || match platform::open() {
            Ok((size, input, capture)) => {
                let mut controller = Controller {
                    input,
                    size,
                    pressed: None,
                    held_modifiers: Vec::new(),
                };
                if ready.send(Ok((size, capture))).is_ok() {
                    controller.run(rx, &signal);
                }
            }
            Err(e) => {
                let _ = ready.send(Err(e));
            }
        })
        .map_err(|_| UNAVAILABLE)?;
    let (size, capture) = wait.recv().map_err(|_| UNAVAILABLE)??;
    #[cfg(windows)]
    let video_source = platform::video_source();
    #[cfg(target_os = "linux")]
    let video_source = capture.video_source();
    Ok(Desktop {
        stop,
        size,
        video_source,
        video_viewers: AtomicUsize::new(0),
        capture: Mutex::new(capture),
        tx: Some(tx),
        worker: Some(worker),
    })
}

impl Drop for Desktop {
    fn drop(&mut self) {
        self.tx.take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl Desktop {
    fn send(&self, request: Request) -> Result<()> {
        let (reply, response) = mpsc::sync_channel(1);
        if self.stop.load(Ordering::Acquire) {
            return Err(UNAVAILABLE.into());
        }
        self.tx
            .as_ref()
            .ok_or(UNAVAILABLE)?
            .send((request, reply))
            .map_err(|_| UNAVAILABLE)?;
        response.recv().map_err(|_| UNAVAILABLE)?
    }

    pub fn size(&self) -> Result<Size> {
        self.send(Request::Size)?;
        Ok(self.size)
    }

    pub fn begin_video(&self) {
        self.video_viewers.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut capture) = self.capture.lock() {
            capture.release_duplication();
        }
    }

    pub fn end_video(&self) {
        let prev = self.video_viewers.fetch_sub(1, Ordering::AcqRel);
        debug_assert!(prev > 0);
    }

    fn read<T>(&self, f: impl FnOnce(&[u8]) -> Result<T>) -> Result<T> {
        let mut capture = self.capture.lock().map_err(|_| UNAVAILABLE)?;
        self.size()?;
        let video_active = self.video_viewers.load(Ordering::Acquire) > 0;
        let data = capture
            .bgra(self.size, video_active)
            .inspect_err(|_| self.stop.store(true, Ordering::Release))?;
        let result = f(data)?;
        drop(capture);
        self.size()?;
        Ok(result)
    }

    pub fn video_source(&self) -> VideoSource {
        self.video_source.clone()
    }

    pub fn request(&self, request: Request) -> Result<(Value, Vec<u8>)> {
        match request {
            Request::Size => {
                let (width, height) = self.size()?;
                Ok((
                    json!({ "width": width, "height": height, "pointerModifiers": true }),
                    vec![],
                ))
            }
            Request::Capture {
                max_width,
                quality,
                semantics,
                region,
            } => {
                if max_width == 0 || !(1..=100).contains(&quality) {
                    return Err("Invalid snapshot profile".into());
                }
                self.size()?;
                let inspection = if semantics {
                    self.capture
                        .lock()
                        .map_err(|_| UNAVAILABLE)?
                        .inspect(self.size, self.stop.clone())
                } else {
                    None
                };
                let ((width, height), data) = self.read(|pixels| match region {
                    Some(region) => {
                        let (size, cropped) = image::crop(pixels, self.size, region)?;
                        image::jpeg(&cropped, size, max_width, quality)
                    }
                    None => image::jpeg(pixels, self.size, max_width, quality),
                })?;
                let elements = inspection
                    .map(|i| i.finish(&self.stop))
                    .transpose()?
                    .unwrap_or_default();
                self.size()?;
                Ok((
                    json!({ "width": width, "height": height, "bytes": data.len(), "elements": elements }),
                    data,
                ))
            }
            _ => {
                self.send(request)?;
                Ok((json!({}), vec![]))
            }
        }
    }
}

fn check_size(width: u32, height: u32) -> Result<Size> {
    if (1..=16384).contains(&width) && (1..=16384).contains(&height) && width * height <= 64_000_000
    {
        Ok((width, height))
    } else {
        Err("Invalid desktop dimensions".into())
    }
}

#[cfg(test)]
mod tests;
