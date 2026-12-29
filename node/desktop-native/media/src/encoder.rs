use crate::Video;
use std::env;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::time::timeout;

#[derive(Debug, Copy, Clone, PartialEq)]
enum Codec {
    Nvenc,
    #[cfg(windows)]
    Amf,
    Qsv,
    #[cfg(windows)]
    Mf,
    #[cfg(target_os = "linux")]
    Vaapi,
    X264,
}

const CODECS: &[Codec] = &[
    Codec::Nvenc,
    #[cfg(windows)]
    Codec::Amf,
    Codec::Qsv,
    #[cfg(windows)]
    Codec::Mf,
    #[cfg(target_os = "linux")]
    Codec::Vaapi,
    Codec::X264,
];

impl Codec {
    fn budget(self, mut video: Video) -> Video {
        if self == Self::X264 {
            // Bound per-viewer CPU cost without another geometry conversion.
            let pixels_per_second = 1280 * 720 * 15;
            let fps = (pixels_per_second / (video.width * video.height)).clamp(1, 15);
            video.fps = video.fps.min(fps);
        }
        video
    }

    fn options(self) -> &'static [&'static str] {
        match self {
            Self::Nvenc => &[
                "-c:v",
                "h264_nvenc",
                "-forced-idr",
                "1",
                "-profile:v",
                "baseline",
                "-preset",
                "p3",
                "-tune",
                "ull",
                "-zerolatency",
                "1",
                "-delay",
                "0",
                "-rc",
                "cbr",
            ],
            #[cfg(windows)]
            Self::Amf => &[
                "-c:v",
                "h264_amf",
                "-profile:v",
                "constrained_baseline",
                "-usage",
                "ultralowlatency",
                "-rc",
                "cbr",
            ],
            Self::Qsv => &[
                "-c:v",
                "h264_qsv",
                "-profile:v",
                "baseline",
                "-async_depth",
                "1",
                "-look_ahead",
                "0",
            ],
            #[cfg(windows)]
            Self::Mf => &[
                "-c:v",
                "h264_mf",
                "-profile:v",
                "66",
                "-hw_encoding",
                "1",
                "-rate_control",
                "cbr",
                "-scenario",
                "display_remoting",
            ],
            #[cfg(target_os = "linux")]
            Self::Vaapi => &[
                "-c:v",
                "h264_vaapi",
                "-profile:v",
                "constrained_baseline",
                "-async_depth",
                "1",
                "-rc_mode",
                "CBR",
            ],
            Self::X264 => &[
                "-c:v",
                "libx264",
                "-forced-idr",
                "1",
                "-profile:v",
                "baseline",
                "-preset",
                "ultrafast",
                "-tune",
                "zerolatency",
                "-threads",
                "2",
            ],
        }
    }
}

pub(crate) struct Encoders(&'static [Codec]);

impl Encoders {
    pub fn configured() -> Result<Self, String> {
        let codecs = match env::var("YOKE_DESKTOP_ENCODER").as_deref() {
            Ok("auto") | Err(env::VarError::NotPresent) => CODECS,
            Ok("hardware") => &CODECS[..CODECS.len() - 1],
            Ok("software") => &[Codec::X264],
            _ => return Err("Invalid YOKE_DESKTOP_ENCODER".into()),
        };
        Ok(Self(codecs))
    }

    pub async fn start(&mut self, video: Video, kbps: u32) -> Result<Encoder, String> {
        let black = vec![0; video.bytes()];
        while let Some(&codec) = self.0.first() {
            let video = codec.budget(video);
            let mut encoder = Encoder::new(codec, video, kbps.min(video.max_kbps()))?;
            // The 12 s negotiation deadline must leave time for software
            // even when every hardware driver stalls on its first frame.
            let budget = if codec != Codec::X264 && self.0.contains(&Codec::X264) {
                Duration::from_millis(1700)
            } else {
                Duration::from_secs(3)
            };
            if matches!(timeout(budget, encoder.encode(&black)).await, Ok(Ok(_))) {
                return Ok(encoder);
            }
            self.failed();
        }
        Err("No usable low-latency H.264 encoder".into())
    }

    pub fn failed(&mut self) {
        self.0 = &self.0[1..];
    }
}

pub(crate) struct Encoder {
    pub video: Video,
    _child: Child,
    input: ChildStdin,
    output: ChildStdout,
    metadata: Lines<BufReader<ChildStderr>>,
}

impl Encoder {
    fn new(codec: Codec, video: Video, kbps: u32) -> Result<Self, String> {
        let mut cmd = Command::new(env::var_os("YOKE_FFMPEG").unwrap_or_else(|| "ffmpeg".into()));
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd.kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .args([
                "-loglevel",
                "quiet",
                "-nostdin",
                "-probesize",
                "32",
                "-analyzeduration",
                "0",
            ]);
        #[cfg(target_os = "linux")]
        if codec == Codec::Vaapi {
            cmd.args(["-vaapi_device", "/dev/dri/renderD128"]);
        }
        cmd.args(["-f", "rawvideo", "-pixel_format", "rgba", "-video_size"])
            .arg(format!("{}x{}", video.width, video.height))
            .arg("-framerate")
            .arg(video.fps.to_string())
            .args(["-i", "pipe:0", "-map", "0:v", "-filter_threads", "2"]);
        match codec {
            #[cfg(target_os = "linux")]
            Codec::Vaapi => cmd.args(["-vf", "format=nv12,hwupload"]),
            Codec::X264 => cmd.args(["-pix_fmt", "yuv420p"]),
            _ => cmd.args(["-pix_fmt", "nv12"]),
        };
        let rate = format!("{kbps}k");
        // Tee writes the framecrc size before that exact Annex B access unit. This keeps
        // pipe boundaries and multi-slice frames independent, without waiting for the next frame.
        let mut child = cmd
            .args(codec.options())
            // Frame zero is the local warm-up probe, never part of the stream.
            .args(["-force_key_frames", "expr:eq(n,1)"])
            .arg("-g")
            .arg(video.fps.to_string())
            .args(["-bf", "0", "-b:v", &rate, "-maxrate", &rate, "-bufsize"])
            .arg(format!("{}k", kbps / 2))
            .args([
                "-f",
                "tee",
                "[f=framecrc:flush_packets=1]pipe:2|[f=h264:flush_packets=1]pipe:1",
            ])
            .spawn()
            .map_err(|e| format!("Unable to launch FFmpeg: {e}"))?;
        Ok(Self {
            video,
            input: child.stdin.take().unwrap(),
            output: child.stdout.take().unwrap(),
            metadata: BufReader::new(child.stderr.take().unwrap()).lines(),
            _child: child,
        })
    }

    pub async fn encode(&mut self, rgba: &[u8]) -> Result<Vec<u8>, String> {
        timeout(Duration::from_secs(3), self.packet(rgba))
            .await
            .map_err(|_| "FFmpeg encoder timed out".to_string())?
            .map_err(|e| format!("FFmpeg encoder failed: {e}"))
    }

    async fn packet(&mut self, rgba: &[u8]) -> std::io::Result<Vec<u8>> {
        self.input.write_all(rgba).await?;
        self.input.flush().await?;
        while let Some(line) = self.metadata.next_line().await? {
            if line.starts_with('#') {
                continue;
            }
            let len = line
                .split(',')
                .nth(4)
                .and_then(|n| n.trim().parse::<usize>().ok())
                .filter(|n| (1..=8 * 1024 * 1024).contains(n))
                .ok_or(std::io::ErrorKind::InvalidData)?;
            let mut data = vec![0; len];
            self.output.read_exact(&mut data).await?;
            return Ok(data);
        }
        Err(std::io::ErrorKind::UnexpectedEof.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Route;

    #[test]
    fn software_fallback_keeps_geometry_and_bounds_pixel_rate() {
        for (w, h, fps, expected) in [
            (1920, 1080, 30, 6),
            (1080, 1920, 30, 6),
            (1280, 720, 30, 15),
            (720, 740, 30, 15),
            (320, 180, 8, 8),
        ] {
            let video = Video {
                width: w,
                height: h,
                route: Route::Direct,
                fps,
            };
            let software = Codec::X264.budget(video);
            assert_eq!(
                (software.width, software.height, software.fps),
                (w, h, expected)
            );
            assert!(software.max_kbps() <= video.max_kbps());
            assert_eq!(Codec::Nvenc.budget(video).fps, fps);
        }
    }
}
