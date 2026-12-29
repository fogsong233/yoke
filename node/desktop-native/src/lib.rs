use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use yoke_platform::Request;

pub trait Capture: Send + Sync + 'static {
    fn request(&self, request: Request) -> Result<(Value, Vec<u8>), String>;
    fn frame(&self, width: u32, height: u32) -> Result<Vec<u8>, String>;
}

impl Capture for yoke_platform::Desktop {
    fn request(&self, request: Request) -> Result<(Value, Vec<u8>), String> {
        self.request(request)
    }
    fn frame(&self, width: u32, height: u32) -> Result<Vec<u8>, String> {
        self.frame(width, height)
    }
}
use yoke_media::{Offer, Stream};

#[derive(Deserialize)]
struct Command {
    id: u32,
    request: Action,
}
#[derive(Deserialize)]
#[serde(untagged)]
enum Action {
    Media(Media),
    Input(Request),
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Media {
    Video { viewer: u32, offer: Offer },
    Unwatch { viewer: u32 },
}

type Reply = Result<(Value, Vec<u8>), String>;

fn send(id: u32, result: Reply) {
    let (mut header, bytes) = match result {
        Ok(pair) => pair,
        Err(_) => (
            json!({"error":"Native desktop operation unavailable"}),
            Vec::new(),
        ),
    };
    header["id"] = Value::from(id);
    header["bytes"] = Value::from(bytes.len());
    let mut out = io::stdout().lock();
    if writeln!(out, "{header}")
        .and_then(|_| out.write_all(&bytes))
        .and_then(|_| out.flush())
        .is_err()
    {
        std::process::exit(1)
    }
}

struct Watch {
    cancelled: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<Option<Stream>>,
}
impl Drop for Watch {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
        self.task.abort();
    }
}

fn answer(id: u32, offer: Offer, desktop: Arc<dyn Capture>, stop: Arc<AtomicBool>) -> Watch {
    let cancelled = Arc::new(AtomicBool::new(false));
    let cancelled_task = cancelled.clone();
    let task = tokio::spawn(async move {
        let capture_stop = cancelled_task.clone();
        let capture = Arc::new(move |width, height| {
            if stop.load(Ordering::Acquire) || capture_stop.load(Ordering::Acquire) {
                return Err("Capture stopped".into());
            }
            desktop.frame(width, height)
        });
        match yoke_media::answer(offer, capture, cancelled_task).await {
            Ok((stream, sdp)) => {
                send(id, Ok((json!({"sdp":sdp}), Vec::new())));
                Some(stream)
            }
            Err(error) => {
                send(id, Err(error));
                None
            }
        }
    });
    Watch { task, cancelled }
}

fn run(desktop: Arc<dyn Capture>, stop: Arc<AtomicBool>) -> io::Result<()> {
    let mut viewers = HashMap::new();
    let mut input = io::stdin().lock();
    loop {
        let mut bytes = Vec::new();
        if input
            .by_ref()
            .take(128 * 1024)
            .read_until(b'\n', &mut bytes)?
            == 0
        {
            break;
        }
        if !bytes.ends_with(b"\n") || stop.load(Ordering::Acquire) {
            break;
        }
        let Command { id, request } = serde_json::from_slice(&bytes)?;
        match request {
            Action::Input(request) => send(id, desktop.request(request)),
            Action::Media(Media::Unwatch { viewer }) => {
                viewers.remove(&viewer);
                send(id, Ok((json!({}), Vec::new())));
            }
            Action::Media(Media::Video { viewer, offer }) => {
                viewers.retain(|_, watch: &mut Watch| !watch.cancelled.load(Ordering::Acquire));
                if viewers.len() >= 12 || viewers.contains_key(&viewer) {
                    send(id, Err("Viewer limit".into()));
                    continue;
                }
                viewers.insert(viewer, answer(id, offer, desktop.clone(), stop.clone()));
            }
        }
    }
    Ok(())
}

pub fn serve(desktop: impl Capture, stop: Arc<AtomicBool>) {
    let notify = Arc::new(std::sync::Once::new());
    let background = notify.clone();
    let emergency = stop.clone();
    tokio::spawn(async move {
        while !emergency.load(Ordering::Acquire) {
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
        background.call_once(send_emergency);
    });
    let _ = run(Arc::new(desktop), stop.clone());
    // A request may wake stdin before the watchdog. Do not let the runtime
    // exit until the parent has been told to retire this desktop.
    if stop.load(Ordering::Acquire) {
        notify.call_once(send_emergency);
    }
}

fn send_emergency() {
    send(0, Ok((json!({"stop":true}), Vec::new())));
}
