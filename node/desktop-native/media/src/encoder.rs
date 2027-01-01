use crate::Video;
use std::env;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;
use tokio::task::JoinSet;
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
    Vaapi(u32),
    X264,
}

const CODECS: &[Codec] = &[
    Codec::Nvenc,
    #[cfg(windows)]
    Codec::Amf,
    Codec::Qsv,
    #[cfg(windows)]
    Codec::Mf,
    Codec::X264,
];

impl Codec {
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
                "p1",
                "-tune",
                "ull",
                "-zerolatency",
                "1",
                "-delay",
                "0",
                "-multipass",
                "disabled",
                "-spatial-aq",
                "0",
                "-no-scenecut",
                "1",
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
            Self::Vaapi(_) => &[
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
                "-rc-lookahead",
                "0",
                "-sync-lookahead",
                "0",
                "-sliced-threads",
                "1",
                "-threads",
                "2",
            ],
        }
    }
}

static CODEC: Mutex<Option<Codec>> = Mutex::const_new(None);

pub(crate) struct Encoders {
    allowed: Vec<Codec>,
    failed: Vec<Codec>,
}

impl Encoders {
    pub fn configured() -> Result<Self, String> {
        let codecs = match env::var("YOKE_DESKTOP_ENCODER").as_deref() {
            Ok("auto") | Err(env::VarError::NotPresent) => CODECS,
            Ok("hardware") => &CODECS[..CODECS.len() - 1],
            Ok("software") => &[Codec::X264],
            _ => return Err("Invalid YOKE_DESKTOP_ENCODER".into()),
        };
        let allowed = codecs.to_vec();
        #[cfg(target_os = "linux")]
        let allowed = {
            let mut allowed = allowed;
            if codecs != [Codec::X264] {
                allowed.extend(
                    std::fs::read_dir("/dev/dri")
                        .into_iter()
                        .flatten()
                        .filter_map(Result::ok)
                        .filter_map(|entry| {
                            entry
                                .file_name()
                                .to_str()?
                                .strip_prefix("renderD")?
                                .parse::<u32>()
                                .ok()
                                .map(Codec::Vaapi)
                        }),
                );
            }
            allowed
        };
        Ok(Self {
            allowed,
            failed: Vec::new(),
        })
    }

    fn eligible(&self, codec: Codec) -> bool {
        self.allowed.contains(&codec) && !self.failed.contains(&codec)
    }

    pub async fn start(&mut self, video: Video) -> Result<Encoder, String> {
        // Only the first viewer probes the platform. Other viewers can construct
        // the selected codec independently and retry if their geometry fails.
        let mut cached = CODEC.lock().await;
        if let Some(codec) = cached.filter(|codec| self.eligible(*codec)) {
            drop(cached);
            if let Ok(encoder) = Encoder::warm(codec, video, vec![0; video.bytes()].into()).await {
                return Ok(encoder);
            }
            self.invalidate(codec).await;
            cached = CODEC.lock().await;
        }
        let black: std::sync::Arc<[u8]> = vec![0; video.bytes()].into();
        let mut probes = JoinSet::new();
        for &codec in &self.allowed {
            if codec != Codec::X264 && self.eligible(codec) {
                probes.spawn(Encoder::warm(codec, video, black.clone()));
            }
        }
        let hardware = async {
            while let Some(result) = probes.join_next().await {
                if let Ok(Ok(encoder)) = result {
                    return Some(encoder);
                }
            }
            None
        };
        let best = timeout(Duration::from_millis(1700), hardware)
            .await
            .ok()
            .flatten();
        probes.shutdown().await;
        let encoder = match best {
            Some(encoder) => encoder,
            None if self.eligible(Codec::X264) => Encoder::warm(Codec::X264, video, black).await?,
            None => return Err("No usable low-latency H.264 encoder".into()),
        };
        *cached = Some(encoder.codec);
        Ok(encoder)
    }

    async fn invalidate(&mut self, codec: Codec) {
        self.failed.push(codec);
        let mut cached = CODEC.lock().await;
        if *cached == Some(codec) {
            *cached = None;
        }
    }

    pub async fn failed(&mut self, encoder: &Encoder) {
        self.invalidate(encoder.codec).await;
    }
}

pub(crate) struct Encoder {
    codec: Codec,
    _child: Child,
    input: ChildStdin,
    output: ChildStdout,
    metadata: Lines<BufReader<ChildStderr>>,
}

impl Encoder {
    async fn warm(codec: Codec, video: Video, black: std::sync::Arc<[u8]>) -> Result<Self, String> {
        let mut encoder = Self::new(codec, video)?;
        encoder.encode(&black).await?;
        Ok(encoder)
    }

    fn new(codec: Codec, video: Video) -> Result<Self, String> {
        let kbps = video.max_kbps();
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
                "-fflags",
                "+nobuffer+flush_packets",
                "-flags",
                "low_delay",
                "-probesize",
                "32",
                "-analyzeduration",
                "0",
            ]);
        #[cfg(target_os = "linux")]
        if let Codec::Vaapi(device) = codec {
            cmd.arg("-vaapi_device")
                .arg(format!("/dev/dri/renderD{device}"));
        }
        cmd.args(["-f", "rawvideo", "-pixel_format", "rgba", "-video_size"])
            .arg(format!("{}x{}", video.width, video.height))
            .arg("-framerate")
            .arg(video.fps.to_string())
            .args(["-i", "pipe:0", "-map", "0:v", "-filter_threads", "2"]);
        match codec {
            #[cfg(target_os = "linux")]
            Codec::Vaapi(_) => cmd.args(["-vf", "format=nv12,hwupload"]),
            Codec::X264 => cmd.args(["-pix_fmt", "yuv420p"]),
            _ => cmd.args(["-pix_fmt", "nv12"]),
        };
        let rate = format!("{kbps}k");
        // Tee writes the framecrc size before that exact Annex B access unit. This keeps
        // pipe boundaries and multi-slice frames independent, without waiting for the next frame.
        let mut child = cmd
            .args(codec.options())
            // Frame zero is the local warm-up probe, never part of the stream.
            // Keep GOP long (~5s) to prevent periodic keyframe bitrate spikes; decoder loss triggers PLI/FIR recovery.
            .args(["-force_key_frames", "expr:eq(n,1)"])
            .arg("-g")
            .arg((video.fps.saturating_mul(5)).max(120).to_string())
            .args(["-bf", "0", "-b:v", &rate, "-maxrate", &rate, "-bufsize"])
            .arg(format!("{}k", (kbps * 3 / (video.fps * 2).max(1)).max(16)))
            .args([
                "-f",
                "tee",
                "[f=framecrc:flush_packets=1]pipe:2|[f=h264:flush_packets=1]pipe:1",
            ])
            .spawn()
            .map_err(|e| format!("Unable to launch FFmpeg: {e}"))?;
        Ok(Self {
            codec,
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
