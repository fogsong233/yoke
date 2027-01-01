//! The default fixture has no display or OS input. The Windows timing probe
//! can opt into capture without opening the platform input controller.
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, AtomicU8, Ordering},
    Arc,
};
use yoke_desktop_native::{serve, Desktop};
use yoke_media::Source;
use yoke_platform::Request;
struct Pattern(AtomicU8, Source);
impl Pattern {
    fn frame(&self, width: u32, height: u32) -> Result<Vec<u8>, String> {
        if width != 640 || height != 360 {
            return Err("Unsupported frame".into());
        }
        let phase = self.0.fetch_add(1, Ordering::Relaxed);
        let mut data = vec![0xff; 640 * 360 * 4];
        for (i, pixel) in data.chunks_exact_mut(4).enumerate() {
            pixel[0] = ((i % 640) / 3) as u8;
            pixel[1] = (i / 1280) as u8;
            pixel[2] = phase.wrapping_mul(3);
        }
        Ok(data)
    }
}

impl Desktop for Pattern {
    fn video_source(&self) -> Source {
        self.1.clone()
    }

    fn request(&self, request: Request) -> Result<(Value, Vec<u8>), String> {
        let mut data = Vec::new();
        match request {
            Request::Size => {}
            Request::Capture { quality, .. } => {
                jpeg_encoder::Encoder::new(&mut data, quality)
                    .encode(
                        &self.frame(640, 360)?,
                        640,
                        360,
                        jpeg_encoder::ColorType::Rgba,
                    )
                    .map_err(|e| e.to_string())?;
            }
            _ => return Err("No input in this fixture".into()),
        }
        Ok((json!({"width":640,"height":360}), data))
    }
}
#[tokio::main(worker_threads = 2)]
async fn main() {
    let source = Source::TestPattern;
    #[cfg(windows)]
    let source = if std::env::args_os().nth(1).as_deref() == Some("--primary-monitor".as_ref()) {
        let monitor = yoke_platform::primary_video_source();
        let yoke_platform::VideoSource::PrimaryMonitor { hdr } = monitor;
        eprintln!("[desktop-video] primary monitor HDR: {hdr}");
        Source::Desktop(monitor)
    } else {
        source
    };
    serve(
        Pattern(AtomicU8::new(0), source),
        Arc::new(AtomicBool::new(false)),
    )
    .await;
}
