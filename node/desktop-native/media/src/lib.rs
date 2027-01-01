mod negotiation;
#[cfg(target_os = "linux")]
mod nice;
mod pipeline;
mod session;
#[cfg(test)]
mod tests;
#[path = "../../../../wire/rust/src/video_size.rs"]
mod video_size;

pub use pipeline::Source;
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::{oneshot, Notify};

#[derive(Deserialize, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Route {
    Direct,
    Relay,
}

#[derive(Deserialize)]
pub struct IceServer {
    pub urls: Vec<String>,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub credential: String,
}

#[derive(Deserialize)]
pub struct Offer {
    pub sdp: String,
    pub route: Route,
    pub servers: Vec<IceServer>,
    pub width: u32,
    pub height: u32,
    pub fps: Option<u32>,
}

#[derive(Copy, Clone)]
pub(crate) struct Video {
    width: u32,
    height: u32,
    fps: u32,
}

impl Video {
    fn from_offer(offer: &Offer) -> Result<Self, String> {
        const FRAME_RATE_LIMIT: u32 = 120;
        let (width, height, fps) = (
            offer.width,
            offer.height,
            offer.fps.unwrap_or(FRAME_RATE_LIMIT),
        );
        if !(2..=16384).contains(&width)
            || !(2..=16384).contains(&height)
            || !(1..=FRAME_RATE_LIMIT).contains(&fps)
        {
            return Err("Unsupported desktop video dimensions or frame rate".into());
        }
        Ok(Self { width, height, fps })
    }

    fn fit_level(&mut self, level: u8) {
        (self.width, self.height) = video_size::fit(self.width, self.height, level);
        self.fps = self
            .fps
            .min(video_size::frame_rate(self.width, self.height, level));
    }

    fn max_kbps(self) -> u32 {
        ((u64::from(self.width) * u64::from(self.height) * u64::from(self.fps) / 8000) as u32)
            .max(320)
    }
}

pub fn init() -> Result<(), String> {
    static INIT: OnceLock<Result<(), String>> = OnceLock::new();
    INIT.get_or_init(|| {
        gst::init().map_err(|e| e.to_string())?;
        if gst::ElementFactory::find("rtpgccbwe").is_none() {
            gstrsrtp::plugin_register_static().map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .clone()
}

pub fn check_runtime() -> Result<(String, Vec<String>), String> {
    init()?;
    for element in [
        "webrtcbin",
        "nicesrc",
        "nicesink",
        "clocksync",
        "rtpbin",
        "rtpfunnel",
        "rtph264pay",
        "capssetter",
        "h264parse",
        "dtlssrtpenc",
        "dtlssrtpdec",
        "srtpenc",
        "srtpdec",
        "rtpgccbwe",
        "rtphdrexttwcc",
    ] {
        if gst::ElementFactory::find(element).is_none() {
            return Err(format!("GStreamer element {element} unavailable"));
        }
    }
    #[cfg(windows)]
    let source = yoke_platform::VideoSource::PrimaryMonitor { hdr: false };
    #[cfg(target_os = "linux")]
    let source = yoke_platform::VideoSource::X11;
    let mut encoders: Vec<_> = Source::Desktop(source)
        .plans()?
        .iter()
        .map(|plan| plan.codec().to_string())
        .collect();
    encoders.sort();
    encoders.dedup();
    let (major, minor, patch, _) = gst::version();
    Ok((format!("{major}.{minor}.{patch}"), encoders))
}

pub struct Cancellation {
    desktop: Arc<AtomicBool>,
    viewer: AtomicBool,
    wake: Notify,
}

impl Cancellation {
    pub fn new(desktop: Arc<AtomicBool>) -> Arc<Self> {
        Arc::new(Self {
            desktop,
            viewer: AtomicBool::new(false),
            wake: Notify::new(),
        })
    }

    pub fn revoke(&self) {
        self.viewer.store(true, Ordering::Release);
        self.wake.notify_one();
    }

    pub fn stopped(&self) -> bool {
        self.viewer.load(Ordering::Acquire) || self.desktop.load(Ordering::Acquire)
    }

    pub async fn revoked(&self) {
        while !self.stopped() {
            tokio::select! {
                _ = self.wake.notified() => {},
                _ = tokio::time::sleep(Duration::from_millis(8)) => {},
            }
        }
    }
}

pub struct Stream {
    stop: Arc<Cancellation>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl Stream {
    pub async fn close(mut self) {
        self.stop.revoke();
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.stop.revoke();
    }
}

pub async fn answer(
    offer: Offer,
    source: Source,
    stop: Arc<Cancellation>,
) -> Result<(Stream, String), String> {
    if stop.stopped() {
        return Err("Desktop sharing stopped".into());
    }
    let (send, receive) = oneshot::channel();
    let run_stop = stop.clone();
    let task = tokio::spawn(async move {
        session::run(offer, source, run_stop.clone(), send).await;
        run_stop.revoke();
    });
    let stream = Stream {
        stop,
        task: Some(task),
    };
    match receive.await {
        Ok(Ok(sdp)) if !stream.stop.stopped() => Ok((stream, sdp)),
        result => {
            stream.close().await;
            result
                .ok()
                .and_then(Result::err)
                .map_or_else(|| Err("Desktop sharing stopped".into()), Err)
        }
    }
}
