use crate::{is_codec_failed, Cancellation, Video, VideoCodec};
use gst::{glib, prelude::*};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
#[cfg(target_os = "linux")]
use std::{
    net::Shutdown,
    os::{fd::AsRawFd, unix::net::UnixStream},
};
use tokio::sync::oneshot;
use yoke_platform::VideoSource;

const FPS_30_INTERVAL_NS: u64 = 33_333_333;
const FPS_20_INTERVAL_NS: u64 = 50_000_000;
const STEP_DOWN_HOLD: Duration = Duration::from_millis(2000);
const STEP_UP_HOLD: Duration = Duration::from_millis(2500);
const INCREASE_DEBOUNCE: Duration = Duration::from_millis(250);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FpsTier {
    Full,
    Half,
    Low,
}

impl FpsTier {
    pub(crate) fn min_interval_ns(self) -> u64 {
        match self {
            Self::Full => 0,
            Self::Half => FPS_30_INTERVAL_NS,
            Self::Low => FPS_20_INTERVAL_NS,
        }
    }
}

pub(crate) struct AdaptiveFrameGate {
    codec: VideoCodec,
    tier: FpsTier,
    low_since: Option<Instant>,
    high_since: Option<Instant>,
    interval_ns: Arc<AtomicU64>,
}

impl AdaptiveFrameGate {
    pub(crate) fn new(codec: VideoCodec) -> Self {
        Self {
            codec,
            tier: FpsTier::Full,
            low_since: None,
            high_since: None,
            interval_ns: Arc::new(AtomicU64::new(0)),
        }
    }

    pub(crate) fn interval_handle(&self) -> Arc<AtomicU64> {
        self.interval_ns.clone()
    }

    #[cfg(test)]
    pub(crate) fn tier(&self) -> FpsTier {
        self.tier
    }

    fn thresholds(&self) -> (u32, u32, u32, u32) {
        if self.codec.is_high_efficiency() {
            // (down_half, down_low, up_half, up_full) in kbps
            (900, 450, 650, 1300)
        } else {
            (1400, 700, 950, 1900)
        }
    }

    pub(crate) fn observe(&mut self, kbps: u32, now: Instant) -> FpsTier {
        let (down_half, down_low, up_half, up_full) = self.thresholds();
        let wants_down = match self.tier {
            FpsTier::Full => kbps < down_half,
            FpsTier::Half => kbps < down_low,
            FpsTier::Low => false,
        };
        let wants_up = match self.tier {
            FpsTier::Full => false,
            FpsTier::Half => kbps >= up_full,
            FpsTier::Low => kbps >= up_half,
        };
        if wants_down {
            self.high_since = None;
            let since = *self.low_since.get_or_insert(now);
            if now.duration_since(since) >= STEP_DOWN_HOLD {
                self.tier = if kbps < down_low {
                    FpsTier::Low
                } else {
                    match self.tier {
                        FpsTier::Full => FpsTier::Half,
                        FpsTier::Half | FpsTier::Low => FpsTier::Low,
                    }
                };
                self.low_since = None;
                self.interval_ns
                    .store(self.tier.min_interval_ns(), Ordering::Release);
            }
        } else if wants_up {
            self.low_since = None;
            let since = *self.high_since.get_or_insert(now);
            if now.duration_since(since) >= STEP_UP_HOLD {
                self.tier = if self.tier == FpsTier::Low && kbps >= up_full {
                    FpsTier::Full
                } else {
                    match self.tier {
                        FpsTier::Low => FpsTier::Half,
                        FpsTier::Half | FpsTier::Full => FpsTier::Full,
                    }
                };
                self.high_since = None;
                self.interval_ns
                    .store(self.tier.min_interval_ns(), Ordering::Release);
            }
        } else {
            self.low_since = None;
            self.high_since = None;
        }
        self.tier
    }
}

#[derive(Clone)]
pub enum Source {
    Desktop(VideoSource),
    TestPattern,
    #[doc(hidden)]
    TestPatternOn(std::net::IpAddr),
}

#[derive(Clone, Copy)]
enum Input {
    Pattern,
    #[cfg(windows)]
    D3d11(&'static str),
    #[cfg(windows)]
    D3d12 {
        hdr: bool,
    },
    #[cfg(target_os = "linux")]
    X11,
    #[cfg(target_os = "linux")]
    PipeWire,
}

#[derive(Clone, Copy)]
enum Conversion {
    Cpu,
    #[cfg(windows)]
    D3d11,
    #[cfg(windows)]
    D3d11Download,
    #[cfg(windows)]
    D3d12,
    #[cfg(windows)]
    D3d12Download,
    #[cfg(windows)]
    D3d12ToD3d11,
    #[cfg(target_os = "linux")]
    Va {
        dma_buf: bool,
    },
    #[cfg(target_os = "linux")]
    Vaapi,
    #[cfg(target_os = "linux")]
    Cuda,
}

#[derive(Clone, Copy)]
enum Codec {
    X264,
    #[cfg(windows)]
    NvD3d11H264,
    #[cfg(windows)]
    NvD3d11H265,
    #[cfg(windows)]
    NvD3d11Av1,
    #[cfg(target_os = "linux")]
    NvCudaH264,
    #[cfg(target_os = "linux")]
    NvCudaH265,
    #[cfg(target_os = "linux")]
    NvCudaAv1,
    #[cfg(windows)]
    D3d12H264,
    #[cfg(windows)]
    AmfH264,
    #[cfg(windows)]
    AmfH265,
    #[cfg(windows)]
    AmfAv1,
    #[cfg(windows)]
    QsvH264,
    #[cfg(windows)]
    QsvH265,
    #[cfg(windows)]
    QsvAv1,
    #[cfg(windows)]
    MediaFoundationH264 {
        hardware: bool,
    },
    #[cfg(windows)]
    MediaFoundationH265 {
        hardware: bool,
    },
    #[cfg(target_os = "linux")]
    VaH264,
    #[cfg(target_os = "linux")]
    VaH265,
    #[cfg(target_os = "linux")]
    VaAv1,
    #[cfg(target_os = "linux")]
    VaapiH264,
    #[cfg(target_os = "linux")]
    VaapiH265,
}

fn profile_caps(video_codec: VideoCodec) -> gst::Caps {
    match video_codec {
        VideoCodec::Av1 => gst::Caps::builder("video/x-av1")
            .field("profile", "main")
            .build(),
        VideoCodec::H265 => gst::Caps::builder("video/x-h265")
            .field("profile", "main")
            .build(),
        VideoCodec::H264High => gst::Caps::builder("video/x-h264")
            .field("profile", "high")
            .build(),
        VideoCodec::H264Main => gst::Caps::builder("video/x-h264")
            .field("profile", "main")
            .build(),
        VideoCodec::H264ConstrainedBaseline => gst::Caps::builder("video/x-h264")
            .field("profile", "constrained-baseline")
            .build(),
        VideoCodec::H264Baseline => gst::Caps::builder("video/x-h264")
            .field(
                "profile",
                gst::List::new(["constrained-baseline", "baseline"]),
            )
            .build(),
    }
}

fn factory_supports_caps(factory: &gst::ElementFactory, wanted: &gst::Caps) -> bool {
    factory.static_pad_templates().iter().any(|pad| {
        pad.direction() == gst::PadDirection::Src && pad.caps().can_intersect(wanted)
    })
}

impl Codec {
    fn factories(self, video_codec: VideoCodec) -> Vec<gst::ElementFactory> {
        let wanted = profile_caps(video_codec);
        #[cfg(windows)]
        if let Self::MediaFoundationH264 { hardware } = self {
            return plugin_encoders("mediafoundation", hardware, &wanted);
        }
        #[cfg(windows)]
        if let Self::MediaFoundationH265 { hardware } = self {
            return plugin_encoders("mediafoundation", hardware, &wanted);
        }
        #[cfg(windows)]
        if matches!(self, Self::D3d12H264) {
            return plugin_encoders("d3d12", true, &wanted);
        }
        let name = match self {
            Self::X264 => "x264enc",
            #[cfg(windows)]
            Self::NvD3d11H264 => "nvd3d11h264enc",
            #[cfg(windows)]
            Self::NvD3d11H265 => "nvd3d11h265enc",
            #[cfg(windows)]
            Self::NvD3d11Av1 => "nvd3d11av1enc",
            #[cfg(target_os = "linux")]
            Self::NvCudaH264 => "nvh264enc",
            #[cfg(target_os = "linux")]
            Self::NvCudaH265 => "nvh265enc",
            #[cfg(target_os = "linux")]
            Self::NvCudaAv1 => "nvav1enc",
            #[cfg(windows)]
            Self::AmfH264 => "amfh264enc",
            #[cfg(windows)]
            Self::AmfH265 => "amfh265enc",
            #[cfg(windows)]
            Self::AmfAv1 => "amfav1enc",
            #[cfg(windows)]
            Self::QsvH264 => "qsvh264enc",
            #[cfg(windows)]
            Self::QsvH265 => "qsvh265enc",
            #[cfg(windows)]
            Self::QsvAv1 => "qsvav1enc",
            #[cfg(windows)]
            Self::MediaFoundationH264 { .. }
            | Self::MediaFoundationH265 { .. }
            | Self::D3d12H264 => unreachable!(),
            #[cfg(target_os = "linux")]
            Self::VaH264 => "vah264enc",
            #[cfg(target_os = "linux")]
            Self::VaH265 => "vah265enc",
            #[cfg(target_os = "linux")]
            Self::VaAv1 => "vaav1enc",
            #[cfg(target_os = "linux")]
            Self::VaapiH264 => "vaapih264enc",
            #[cfg(target_os = "linux")]
            Self::VaapiH265 => "vaapih265enc",
        };
        gst::ElementFactory::find(name)
            .filter(|factory| factory_supports_caps(factory, &wanted))
            .into_iter()
            .collect()
    }

    fn software(self) -> bool {
        match self {
            Self::X264 => true,
            #[cfg(windows)]
            Self::MediaFoundationH264 { hardware } | Self::MediaFoundationH265 { hardware } => {
                !hardware
            }
            _ => false,
        }
    }

    fn build(
        self,
        factory: &gst::ElementFactory,
        video_codec: VideoCodec,
        fps: u32,
        bitrate: u32,
    ) -> Result<(gst::Element, bool), String> {
        let gop = fps.saturating_mul(5);
        let cabac = matches!(video_codec, VideoCodec::H264High | VideoCodec::H264Main);
        let model = factory.create().property("bitrate", bitrate);
        let model = match self {
            Self::X264 => model
                .property("key-int-max", gop)
                .property("vbv-buf-capacity", 100u32)
                .property_from_str("tune", "zerolatency")
                .property_from_str("speed-preset", "ultrafast"),
            #[cfg(windows)]
            Self::NvD3d11H264 | Self::NvD3d11H265 | Self::NvD3d11Av1 => nvenc(model, gop),
            #[cfg(target_os = "linux")]
            Self::NvCudaH264 | Self::NvCudaH265 | Self::NvCudaAv1 => nvenc(model, gop),
            #[cfg(windows)]
            Self::D3d12H264 => model
                .property("gop-size", gop)
                .property("ref-frames", 1u32)
                .property("frame-analysis", false)
                .property("min-force-key-unit-interval", 250_000_000u64),
            #[cfg(windows)]
            Self::AmfH264 => model
                .property("gop-size", gop as i32)
                .property("cabac", cabac)
                .property_from_str("usage", "ultra-low-latency"),
            #[cfg(windows)]
            Self::AmfH265 | Self::AmfAv1 => model
                .property("gop-size", gop as i32)
                .property_from_str("usage", "ultra-low-latency"),
            #[cfg(windows)]
            Self::QsvH264 | Self::QsvH265 | Self::QsvAv1 => model
                .property("gop-size", gop)
                .property("b-frames", 0u32)
                .property("low-latency", true),
            #[cfg(windows)]
            Self::MediaFoundationH264 { .. } => model
                .property("gop-size", gop as i32)
                .property("low-latency", true)
                .property("cabac", cabac),
            #[cfg(windows)]
            Self::MediaFoundationH265 { .. } => model
                .property("gop-size", gop as i32)
                .property("low-latency", true),
            #[cfg(target_os = "linux")]
            Self::VaH264 | Self::VaH265 | Self::VaAv1 => model
                .property("key-int-max", gop)
                .property("b-frames", 0u32),
            #[cfg(target_os = "linux")]
            Self::VaapiH264 | Self::VaapiH265 => model.property("keyframe-period", gop),
        };
        let encoder = model.build().map_err(|e| e.to_string())?;
        let mut capped_vbr = false;
        #[cfg(windows)]
        if matches!(
            self,
            Self::NvD3d11H264 | Self::NvD3d11H265 | Self::NvD3d11Av1
        ) {
            capped_vbr = tune_nvenc_runtime(&encoder, self, bitrate, cabac);
        }
        #[cfg(target_os = "linux")]
        if matches!(self, Self::NvCudaH264 | Self::NvCudaH265 | Self::NvCudaAv1) {
            capped_vbr = tune_nvenc_runtime(&encoder, self, bitrate, cabac);
        }
        let rate_control = match self {
            #[cfg(windows)]
            Self::MediaFoundationH264 { .. } | Self::MediaFoundationH265 { .. } => Some("rc-mode"),
            #[cfg(windows)]
            Self::D3d12H264
            | Self::AmfH264
            | Self::AmfH265
            | Self::AmfAv1
            | Self::QsvH264
            | Self::QsvH265
            | Self::QsvAv1 => Some("rate-control"),
            #[cfg(target_os = "linux")]
            Self::VaH264 | Self::VaH265 | Self::VaAv1 | Self::VaapiH264 | Self::VaapiH265 => {
                Some("rate-control")
            }
            _ => None,
        };
        if let Some(name) = rate_control {
            if let Some(pspec) = encoder.find_property(name) {
                if let Ok(value) = glib::Value::deserialize_with_pspec("cbr", &pspec) {
                    encoder.set_property_from_value(name, &value);
                }
            }
        }
        Ok((encoder, capped_vbr))
    }
}

#[cfg(windows)]
fn plugin_encoders(plugin: &str, hardware: bool, wanted: &gst::Caps) -> Vec<gst::ElementFactory> {
    gst::Registry::get()
        .features_by_plugin(plugin)
        .into_iter()
        .filter_map(|feature| feature.downcast::<gst::ElementFactory>().ok())
        .filter(|factory| {
            let class = factory.klass();
            class.split('/').any(|part| part == "Encoder")
                && class.split('/').any(|part| part == "Hardware") == hardware
                && factory_supports_caps(factory, wanted)
        })
        .collect()
}

fn nvenc<'a>(
    model: gst::element_factory::ElementBuilder<'a>,
    gop: u32,
) -> gst::element_factory::ElementBuilder<'a> {
    model
        .property("gop-size", gop as i32)
        .property("zerolatency", true)
        .property("bframes", 0u32)
        .property_from_str("preset", "p2")
        .property_from_str("tune", "ultra-low-latency")
}

fn tune_nvenc_runtime(encoder: &gst::Element, codec: Codec, bitrate: u32, cabac: bool) -> bool {
    let capped_vbr = encoder.has_property("const-quality")
        && encoder.has_property("max-bitrate")
        && encoder
            .find_property("rc-mode")
            .and_then(|p| glib::Value::deserialize_with_pspec("vbr", &p).ok())
            .is_some();
    if capped_vbr {
        encoder.set_property_from_str("rc-mode", "vbr");
        encoder.set_property("bitrate", 0u32);
        encoder.set_property("const-quality", 25.0f64);
        encoder.set_property("max-bitrate", bitrate);
        if encoder.has_property("vbv-buffer-size") {
            encoder.set_property("vbv-buffer-size", (bitrate / 6).max(64));
        }
    } else if encoder.has_property("rc-mode") {
        encoder.set_property_from_str("rc-mode", "cbr");
    }
    if encoder.has_property("spatial-aq") {
        encoder.set_property("spatial-aq", true);
    }
    if encoder.has_property("aq-strength") {
        encoder.set_property("aq-strength", 4u32);
    }
    if encoder.has_property("min-force-key-unit-interval") {
        encoder.set_property("min-force-key-unit-interval", 250_000_000u64);
    }
    if encoder.has_property("repeat-sequence-header") {
        encoder.set_property("repeat-sequence-header", true);
    }
    #[cfg(windows)]
    let is_h264 = matches!(codec, Codec::NvD3d11H264);
    #[cfg(target_os = "linux")]
    let is_h264 = matches!(codec, Codec::NvCudaH264);
    if is_h264 && encoder.has_property("cabac") {
        encoder.set_property("cabac", cabac);
    }
    capped_vbr
}

pub(crate) struct Plan {
    input: Input,
    conversion: Conversion,
    codec: Codec,
    video_codec: VideoCodec,
    factory: gst::ElementFactory,
}

impl Source {
    pub(crate) fn supported_codecs(&self) -> Vec<VideoCodec> {
        const ORDER: [VideoCodec; 6] = [
            VideoCodec::Av1,
            VideoCodec::H265,
            VideoCodec::H264High,
            VideoCodec::H264Main,
            VideoCodec::H264ConstrainedBaseline,
            VideoCodec::H264Baseline,
        ];
        ORDER
            .into_iter()
            .filter(|&codec| !is_codec_failed(codec) && self.plans(codec).is_ok())
            .collect()
    }

    pub(crate) fn plans(&self, video_codec: VideoCodec) -> Result<Vec<Plan>, String> {
        #[cfg(windows)]
        use Conversion::{D3d11, D3d11Download, D3d12Download, D3d12ToD3d11};
        let mut candidates = Vec::new();
        match self {
            Self::TestPattern | Self::TestPatternOn(_) => {
                if !video_codec.is_h264() {
                    return Err("Test pattern supports H.264 only".into());
                }
                candidates.push((Input::Pattern, Conversion::Cpu, Codec::X264));
            }
            #[cfg(windows)]
            Self::Desktop(VideoSource::PrimaryMonitor { hdr }) => {
                let apis = match std::env::var("YOKE_DESKTOP_CAPTURE").as_deref() {
                    Ok("dxgi") => &["dxgi"][..],
                    Ok("wgc") => &["wgc"][..],
                    _ => &["dxgi", "wgc"][..],
                };
                match video_codec {
                    VideoCodec::Av1 => {
                        for api in apis.iter().take(1) {
                            candidates.extend([
                                (Input::D3d11(api), D3d11, Codec::NvD3d11Av1),
                                (Input::D3d11(api), D3d11, Codec::QsvAv1),
                                (Input::D3d11(api), D3d11, Codec::AmfAv1),
                            ]);
                        }
                        if *hdr {
                            candidates.push((
                                Input::D3d12 { hdr: true },
                                D3d12ToD3d11,
                                Codec::NvD3d11Av1,
                            ));
                        }
                        for api in apis.iter().skip(1) {
                            candidates.extend([
                                (Input::D3d11(api), D3d11, Codec::NvD3d11Av1),
                                (Input::D3d11(api), D3d11, Codec::QsvAv1),
                                (Input::D3d11(api), D3d11, Codec::AmfAv1),
                            ]);
                        }
                    }
                    VideoCodec::H265 => {
                        for api in apis.iter().take(1) {
                            candidates.extend([
                                (Input::D3d11(api), D3d11, Codec::NvD3d11H265),
                                (Input::D3d11(api), D3d11, Codec::AmfH265),
                                (Input::D3d11(api), D3d11, Codec::QsvH265),
                                (
                                    Input::D3d11(api),
                                    D3d11,
                                    Codec::MediaFoundationH265 { hardware: true },
                                ),
                            ]);
                        }
                        if *hdr {
                            candidates.extend([
                                (
                                    Input::D3d12 { hdr: true },
                                    D3d12ToD3d11,
                                    Codec::NvD3d11H265,
                                ),
                                (
                                    Input::D3d12 { hdr: true },
                                    D3d12Download,
                                    Codec::MediaFoundationH265 { hardware: true },
                                ),
                            ]);
                        }
                        for api in apis.iter().skip(1) {
                            candidates.extend([
                                (Input::D3d11(api), D3d11, Codec::NvD3d11H265),
                                (Input::D3d11(api), D3d11, Codec::AmfH265),
                                (Input::D3d11(api), D3d11, Codec::QsvH265),
                                (
                                    Input::D3d11(api),
                                    D3d11,
                                    Codec::MediaFoundationH265 { hardware: true },
                                ),
                            ]);
                        }
                    }
                    _ => {
                        // D3D12 screen capture + hardware encoder handles both HDR and SDR
                        // zero-copy with CABAC high-profile support and zero B-frame delay.
                        candidates.push((
                            Input::D3d12 { hdr: *hdr },
                            Conversion::D3d12,
                            Codec::D3d12H264,
                        ));
                        if *hdr {
                            candidates.extend([
                                (Input::D3d12 { hdr: true }, D3d12Download, Codec::X264),
                                (
                                    Input::D3d12 { hdr: true },
                                    D3d12Download,
                                    Codec::MediaFoundationH264 { hardware: false },
                                ),
                            ]);
                        }
                        candidates.extend(
                            [
                                (D3d11, Codec::NvD3d11H264),
                                (D3d11, Codec::AmfH264),
                                (D3d11, Codec::QsvH264),
                                (D3d11, Codec::MediaFoundationH264 { hardware: true }),
                                (D3d11Download, Codec::X264),
                                (
                                    D3d11Download,
                                    Codec::MediaFoundationH264 { hardware: false },
                                ),
                            ]
                            .into_iter()
                            .flat_map(|(conversion, codec)| {
                                apis.iter()
                                    .map(move |api| (Input::D3d11(api), conversion, codec))
                            }),
                        );
                    }
                }
            }
            #[cfg(target_os = "linux")]
            Self::Desktop(source) => {
                let mut paths = Vec::new();
                let input = match source {
                    VideoSource::X11 => Input::X11,
                    VideoSource::PipeWire(_) => {
                        match video_codec {
                            VideoCodec::Av1 => {
                                paths.push((Conversion::Va { dma_buf: true }, Codec::VaAv1));
                            }
                            VideoCodec::H265 => {
                                paths.push((Conversion::Va { dma_buf: true }, Codec::VaH265));
                            }
                            _ => {
                                paths.push((Conversion::Va { dma_buf: true }, Codec::VaH264));
                            }
                        }
                        Input::PipeWire
                    }
                };
                match video_codec {
                    VideoCodec::Av1 => {
                        paths.extend([
                            (Conversion::Va { dma_buf: false }, Codec::VaAv1),
                            (Conversion::Cuda, Codec::NvCudaAv1),
                        ]);
                    }
                    VideoCodec::H265 => {
                        paths.extend([
                            (Conversion::Va { dma_buf: false }, Codec::VaH265),
                            (Conversion::Vaapi, Codec::VaapiH265),
                            (Conversion::Cuda, Codec::NvCudaH265),
                        ]);
                    }
                    _ => {
                        paths.extend([
                            (Conversion::Va { dma_buf: false }, Codec::VaH264),
                            (Conversion::Vaapi, Codec::VaapiH264),
                            (Conversion::Cuda, Codec::NvCudaH264),
                            (Conversion::Cpu, Codec::X264),
                        ]);
                    }
                }
                candidates.extend(
                    paths
                        .into_iter()
                        .map(|(conversion, codec)| (input, conversion, codec)),
                );
            }
        }
        let mode = match std::env::var("YOKE_DESKTOP_ENCODER").as_deref() {
            Err(_) | Ok("auto") => None,
            Ok("software") => Some(true),
            Ok("hardware") => Some(false),
            _ => return Err("Invalid YOKE_DESKTOP_ENCODER setting".into()),
        };
        let plans: Vec<_> = candidates
            .into_iter()
            .filter(|(_, _, codec)| {
                matches!(self, Self::TestPattern | Self::TestPatternOn(_))
                    || mode.is_none_or(|software| codec.software() == software)
            })
            .flat_map(|(input, conversion, codec)| {
                codec
                    .factories(video_codec)
                    .into_iter()
                    .map(move |factory| Plan {
                        input,
                        conversion,
                        codec,
                        video_codec,
                        factory,
                    })
            })
            .collect();
        if plans.is_empty() {
            return Err("No compatible GStreamer video encoder is installed".into());
        }
        Ok(plans)
    }
}

pub(crate) fn element(name: &str) -> Result<gst::Element, String> {
    gst::ElementFactory::make(name)
        .build()
        .map_err(|e| e.to_string())
}

fn filter(caps: gst::Caps) -> Result<gst::Element, String> {
    gst::ElementFactory::make("capsfilter")
        .property("caps", caps)
        .build()
        .map_err(|e| e.to_string())
}

fn raw(video: Video, memory: Option<&str>, bt709: bool) -> gst::Caps {
    let mut builder = gst::Caps::builder("video/x-raw")
        .field("format", "NV12")
        .field("width", video.width as i32)
        .field("height", video.height as i32)
        .field("framerate", gst::Fraction::new(video.fps as i32, 1))
        .field("pixel-aspect-ratio", gst::Fraction::new(1, 1));
    if bt709 {
        builder = builder.field("colorimetry", "bt709");
    }
    let mut caps = builder.build();
    if let Some(memory) = memory {
        caps.get_mut()
            .unwrap()
            .set_features(0, Some(gst::CapsFeatures::new([memory])));
    }
    caps
}

impl Conversion {
    fn build(self, video: Video, elements: &mut Vec<gst::Element>) -> Result<(), String> {
        match self {
            Self::Cpu => {
                elements.push(element("videoconvertscale")?);
                elements.push(filter(raw(video, None, false))?);
            }
            #[cfg(windows)]
            Self::D3d11 | Self::D3d11Download => {
                elements.push(element("d3d11convert")?);
                elements.push(filter(raw(video, Some("memory:D3D11Memory"), true))?);
                if matches!(self, Self::D3d11Download) {
                    elements.push(element("d3d11download")?);
                    elements.push(filter(raw(video, None, true))?);
                }
            }
            #[cfg(windows)]
            Self::D3d12 | Self::D3d12Download | Self::D3d12ToD3d11 => {
                elements.push(
                    gst::ElementFactory::make("d3d12convert")
                        .property("async-depth", 1u32)
                        .build()
                        .map_err(|e| e.to_string())?,
                );
                elements.push(filter(raw(video, Some("memory:D3D12Memory"), true))?);
                if matches!(self, Self::D3d12Download | Self::D3d12ToD3d11) {
                    elements.push(element("d3d12download")?);
                    elements.push(filter(raw(video, None, true))?);
                }
                if matches!(self, Self::D3d12ToD3d11) {
                    elements.push(element("d3d11upload")?);
                    elements.push(filter(raw(video, Some("memory:D3D11Memory"), true))?);
                }
            }
            #[cfg(target_os = "linux")]
            Self::Va { dma_buf } => {
                if dma_buf {
                    elements.push(filter(
                        gst::Caps::builder("video/x-raw")
                            .features(["memory:DMABuf"])
                            .field("format", "DMA_DRM")
                            .build(),
                    )?);
                }
                elements.push(element("vapostproc")?);
                elements.push(filter(raw(video, Some("memory:VAMemory"), true))?);
            }
            #[cfg(target_os = "linux")]
            Self::Vaapi => {
                elements.push(element("vaapipostproc")?);
                elements.push(filter(raw(video, Some("memory:VASurface"), true))?);
            }
            #[cfg(target_os = "linux")]
            Self::Cuda => {
                elements.push(element("cudaupload")?);
                elements.push(element("cudaconvertscale")?);
                elements.push(filter(raw(video, Some("memory:CUDAMemory"), true))?);
            }
        }
        Ok(())
    }
}

pub(crate) struct Branch {
    pub bin: gst::Bin,
    pub encoder: gst::Element,
    pub capped_vbr: bool,
    pub frame_gate: Arc<Mutex<AdaptiveFrameGate>>,
    #[cfg(target_os = "linux")]
    pipewire: Option<UnixStream>,
}

impl Branch {
    pub fn cancel_capture(&self) {
        #[cfg(target_os = "linux")]
        if let Some(socket) = &self.pipewire {
            // pipewiresrc can wait synchronously for the portal remote.
            // Shutdown wakes its duplicate of this viewer's socket too.
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
}

impl Plan {
    pub fn codec(&self) -> glib::GString {
        self.factory.name()
    }

    pub async fn build(
        &self,
        _source: &Source,
        video: Video,
        bitrate: u32,
        stop: Arc<Cancellation>,
    ) -> Result<(Branch, oneshot::Receiver<()>), String> {
        let (encoder, capped_vbr) = self
            .codec
            .build(&self.factory, self.video_codec, video.fps, bitrate)?;
        let frame_gate = Arc::new(Mutex::new(AdaptiveFrameGate::new(self.video_codec)));
        if let Some(sink_pad) = encoder.static_pad("sink") {
            let interval_ns = frame_gate.lock().unwrap().interval_handle();
            let last_passed = Mutex::new(None::<Instant>);
            sink_pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
                let min_ns = interval_ns.load(Ordering::Acquire);
                if min_ns == 0 {
                    return gst::PadProbeReturn::Ok;
                }
                if info
                    .buffer()
                    .is_some_and(|b| b.flags().contains(gst::BufferFlags::DISCONT))
                {
                    if let Ok(mut last) = last_passed.lock() {
                        *last = Some(Instant::now());
                    }
                    return gst::PadProbeReturn::Ok;
                }
                let now = Instant::now();
                if let Ok(mut last) = last_passed.lock() {
                    if let Some(prev) = *last {
                        if now.duration_since(prev).as_nanos() < u128::from(min_ns) {
                            return gst::PadProbeReturn::Drop;
                        }
                    }
                    *last = Some(now);
                }
                gst::PadProbeReturn::Ok
            });
        }

        #[cfg(target_os = "linux")]
        let mut pipewire = None;
        let input = match self.input {
            Input::Pattern => gst::ElementFactory::make("videotestsrc")
                .property("is-live", true)
                .property_from_str("pattern", "ball")
                .build()
                .map_err(|e| e.to_string())?,
            #[cfg(windows)]
            Input::D3d11(api) => gst::ElementFactory::make("d3d11screencapturesrc")
                .property_from_str("capture-api", api)
                .property("show-cursor", true)
                .build()
                .map_err(|e| e.to_string())?,
            #[cfg(windows)]
            Input::D3d12 { hdr } => {
                let builder = gst::ElementFactory::make("d3d12screencapturesrc")
                    .property_from_str("capture-api", "dxgi")
                    .property("show-cursor", true);
                let builder = if hdr {
                    builder.property_from_str("tonemap", "reinhard")
                } else {
                    builder
                };
                builder.build().map_err(|e| e.to_string())?
            }
            #[cfg(target_os = "linux")]
            Input::X11 => gst::ElementFactory::make("ximagesrc")
                .property("use-damage", false)
                .build()
                .map_err(|e| e.to_string())?,
            #[cfg(target_os = "linux")]
            Input::PipeWire => {
                let Source::Desktop(VideoSource::PipeWire(remote)) = _source else {
                    return Err("Missing desktop portal grant".into());
                };
                let src = element("pipewiresrc")?;
                let fd = UnixStream::from(remote.connect().await?);
                src.set_property("fd", fd.as_raw_fd());
                src.set_property("provide-clock", false);
                src.set_property("always-copy", false);
                src.set_property("keepalive-time", 1_000u32.div_ceil(video.fps) as i32);
                if let Some(serial) = remote.serial.filter(|_| src.has_property("target-object")) {
                    src.set_property("target-object", serial.to_string());
                } else {
                    src.set_property("path", remote.node.to_string());
                }
                pipewire = Some(fd);
                src
            }
        };

        let mut elements = vec![input];
        #[cfg(target_os = "linux")]
        if matches!(self.input, Input::PipeWire) {
            // The compositor owns the source cadence. Drop excess frames
            // without touching the DMA buffer or waiting for a second frame.
            elements.push(
                gst::ElementFactory::make("videorate")
                    .property("drop-only", true)
                    .build()
                    .map_err(|e| e.to_string())?,
            );
        }
        self.conversion.build(video, &mut elements)?;
        elements.push(encoder.clone());
        let (encoded_caps, parser_name) = match self.video_codec {
            VideoCodec::Av1 => (
                gst::Caps::builder("video/x-av1")
                    .field("stream-format", "obu-stream")
                    .field("alignment", "tu")
                    .build(),
                "av1parse",
            ),
            VideoCodec::H265 => (profile_caps(VideoCodec::H265), "h265parse"),
            codec => (profile_caps(codec), "h264parse"),
        };
        elements.push(filter(encoded_caps)?);
        let parser = element(parser_name)?;
        elements.push(parser.clone());
        let bin = gst::Bin::new();
        bin.add_many(&elements).map_err(|e| e.to_string())?;
        gst::Element::link_many(&elements).map_err(|e| e.to_string())?;

        let output = parser.static_pad("src").ok_or("Missing encoded output")?;
        let (first, ready) = oneshot::channel();
        let first = Mutex::new(Some(first));
        output.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
            if stop.stopped() {
                return gst::PadProbeReturn::Drop;
            }
            if let Some(first) = first.lock().unwrap().take() {
                let _ = first.send(());
            }
            gst::PadProbeReturn::Remove
        });
        let pad = gst::GhostPad::with_target(&output).map_err(|e| e.to_string())?;
        pad.set_active(true).map_err(|e| e.to_string())?;
        bin.add_pad(&pad).map_err(|e| e.to_string())?;
        Ok((
            Branch {
                bin,
                encoder,
                capped_vbr,
                frame_gate,
                #[cfg(target_os = "linux")]
                pipewire,
            },
            ready,
        ))
    }
}

pub(crate) fn bind_bitrate(
    estimator: &gst::Element,
    encoder: &gst::Element,
    capped_vbr: bool,
    frame_gate: Arc<Mutex<AdaptiveFrameGate>>,
) -> glib::SignalHandlerId {
    let encoder_weak = encoder.downgrade();
    let initial_kbps = (estimator.property::<u32>("estimated-bitrate") / 1000).max(1);
    let state = Mutex::new((initial_kbps, Instant::now()));
    estimator.connect_notify(Some("estimated-bitrate"), move |bwe, _| {
        let new_kbps = (bwe.property::<u32>("estimated-bitrate") / 1000).max(1);
        let now = Instant::now();
        if let Ok(mut gate) = frame_gate.lock() {
            gate.observe(new_kbps, now);
        }
        let apply = if let Ok(mut last) = state.lock() {
            let (last_kbps, last_at) = *last;
            let decrease = new_kbps.saturating_add(150) <= last_kbps
                || u64::from(new_kbps) * 100 <= u64::from(last_kbps) * 95;
            let increase = new_kbps >= last_kbps.saturating_add((last_kbps / 12).max(150))
                && now.duration_since(last_at) >= INCREASE_DEBOUNCE;
            if decrease || increase {
                *last = (new_kbps, now);
                true
            } else {
                false
            }
        } else {
            true
        };
        if apply {
            if let Some(encoder) = encoder_weak.upgrade() {
                if capped_vbr {
                    encoder.set_property("max-bitrate", new_kbps);
                    if encoder.has_property("vbv-buffer-size") {
                        encoder.set_property("vbv-buffer-size", (new_kbps / 6).max(64));
                    }
                } else {
                    encoder.set_property("bitrate", new_kbps);
                }
            }
        }
    })
}
