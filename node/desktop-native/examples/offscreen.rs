//! No display, permission prompt, global keyboard hook or OS input.
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, AtomicU8, Ordering},
    Arc,
};
use yoke_desktop_native::{serve, Capture};
use yoke_platform::Request;
struct Pattern(AtomicU8);
impl Capture for Pattern {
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
    serve(Pattern(AtomicU8::new(0)), Arc::new(AtomicBool::new(false)));
}
