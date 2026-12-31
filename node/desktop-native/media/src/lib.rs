mod encoder;
mod negotiation;
mod rate;
#[cfg(test)]
mod tests;
#[path = "../../../../wire/rust/src/video_size.rs"]
mod video_size;

use encoder::Encoders;
use negotiation::Peer;
use rate::Rate;
use serde::Deserialize;
use std::future::{poll_fn, Future};
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, watch, Notify};
use tokio::time::{sleep, timeout};
use webrtc::media::Sample;
use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState as State;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::track::track_local::track_local_static_sample::TrackLocalStaticSample;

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
struct Video {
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

    fn bytes(self) -> usize {
        (self.width * self.height * 4) as usize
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

pub type Capture = Arc<dyn Fn(u32, u32) -> Result<Vec<u8>, String> + Send + Sync>;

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

    async fn revoked(&self) {
        while !self.stopped() {
            tokio::select! {
                _ = self.wake.notified() => {},
                _ = sleep(Duration::from_millis(8)) => {},
            }
        }
    }

    // The track may wait for a transport lock before writing. Recheck both
    // permissions on every poll, even before the emergency watchdog wakes.
    async fn send_if_live<F: Future>(&self, send: F) -> Option<F::Output> {
        let mut send = pin!(send);
        poll_fn(|cx| {
            if self.stopped() {
                Poll::Ready(None)
            } else {
                send.as_mut().poll(cx).map(Some)
            }
        })
        .await
    }
}

pub struct Stream {
    stop: Arc<Cancellation>,
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.stop.revoke();
    }
}

const RECONNECT_GRACE: Duration = Duration::from_millis(6500);

async fn connected(states: &mut watch::Receiver<State>, grace: Duration) -> bool {
    let next =
        states.wait_for(|state| matches!(state, State::Connected | State::Failed | State::Closed));
    matches!(timeout(grace, next).await, Ok(Ok(state)) if *state == State::Connected)
}

pub async fn answer(
    offer: Offer,
    capture: Capture,
    stop: Arc<Cancellation>,
) -> Result<(Stream, String), String> {
    if stop.stopped() {
        return Err("Desktop sharing stopped".into());
    }
    let stream = Stream { stop: stop.clone() };
    let mut video = Video::from_offer(&offer)?;
    let config = negotiation::config(&offer)?;
    let remote = RTCSessionDescription::offer(offer.sdp).map_err(|_| "Invalid desktop SDP")?;
    let mut encoders = Encoders::configured()?;
    let peer = Peer::new(&remote, config, &mut video).await?;
    let (changes, mut states) = watch::channel(peer.connection.connection_state());
    peer.connection
        .on_peer_connection_state_change(Box::new(move |state| {
            let _ = changes.send(state);
            Box::pin(async {})
        }));
    let (send, receive) = oneshot::channel::<Result<String, String>>();
    tokio::spawn(async move {
        let run = async {
            let result = timeout(Duration::from_secs(12), peer.describe(remote))
                .await
                .unwrap_or_else(|_| Err("Desktop media setup timed out".into()));
            let (sdp, sender) = match result {
                Ok(pair) => pair,
                Err(e) => {
                    let _ = send.send(Err(e));
                    return;
                }
            };
            if stop.stopped() || send.send(Ok(sdp)).is_err() {
                return;
            }
            let rate = Mutex::new(Rate::new(video.max_kbps()));
            let mut grace = Duration::from_secs(15);
            while connected(&mut states, grace).await {
                grace = RECONNECT_GRACE;
                // Pause capture during an ICE outage. A new encoder starts the recovered
                // connection with a keyframe, independent of any packets lost in transit.
                tokio::select! {
                    biased;
                    _ = states.wait_for(|state| *state != State::Connected) => {},
                    _ = rate::feedback(&sender, &rate) => break,
                    _ = publish(&peer.track, video, &mut encoders, capture.clone(), &stop, &rate) => break,
                }
            }
        };
        tokio::select! {
            biased;
            _ = stop.revoked() => {},
            _ = run => {},
        }
        stop.revoke();
        let _ = peer.connection.close().await;
    });
    let sdp = receive.await.map_err(|_| "Desktop sharing stopped")??;
    if stream.stop.stopped() {
        return Err("Desktop sharing stopped".into());
    }
    Ok((stream, sdp))
}

async fn publish(
    track: &TrackLocalStaticSample,
    requested: Video,
    encoders: &mut Encoders,
    capture: Capture,
    stop: &Arc<Cancellation>,
    rate: &Mutex<Rate>,
) -> Result<(), String> {
    let mut previous = None;
    'restart: loop {
        let mut encoder = encoders.start(requested).await?;
        let started = Instant::now();
        let video = requested;
        let period = Duration::from_secs_f64(1. / video.fps as f64);
        loop {
            // FFmpeg's CLI cannot request an IDR from the running codec. Recover
            // an explicitly reported decoder outage without restarting on rate changes.
            if rate.lock().unwrap().refresh_requested(started.elapsed()) {
                continue 'restart;
            }
            let start = Instant::now();
            let source = capture.clone();
            let revoked = stop.clone();
            let rgba = tokio::task::spawn_blocking(move || {
                if revoked.stopped() {
                    return Err("Desktop sharing stopped".into());
                }
                source(video.width, video.height)
            })
            .await
            .map_err(|e| e.to_string())??;
            if stop.stopped() {
                return Ok(());
            }
            if rgba.len() != video.bytes() {
                return Err("Invalid RGBA frame size".into());
            }
            let Ok(data) = encoder.encode(&rgba).await else {
                encoders.failed(&encoder).await;
                continue 'restart;
            };
            if stop.stopped() {
                return Ok(());
            }
            let cadence = {
                let mut rate = rate.lock().unwrap();
                if data
                    .windows(4)
                    .any(|nal| nal[..3] == [0, 0, 1] && nal[3] & 0x1f == 5)
                {
                    rate.keyframe();
                }
                rate.cadence(period, data.len(), start.elapsed())
            };
            let duration = previous
                .replace(start)
                .map_or(period, |last| start.duration_since(last));
            let frame = Sample {
                data: data.into(),
                duration,
                ..Default::default()
            };
            let sent = timeout(
                Duration::from_millis(500),
                stop.send_if_live(track.write_sample(&frame)),
            )
            .await
            .map_err(|_| "Desktop video send timed out")?;
            let Some(sent) = sent else { return Ok(()) };
            sent.map_err(|e| e.to_string())?;
            sleep(cadence.saturating_sub(start.elapsed())).await;
        }
    }
}
