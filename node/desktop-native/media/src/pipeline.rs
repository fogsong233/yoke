use crate::{Cancellation, Video};
use gst::{glib, prelude::*};
use std::sync::{Arc, Mutex};
#[cfg(target_os = "linux")]
use std::{
    net::Shutdown,
    os::{fd::AsRawFd, unix::net::UnixStream},
};
use tokio::sync::oneshot;
use yoke_platform::VideoSource;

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
    D3d12,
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
    NvD3d11,
    NvCuda,
    #[cfg(windows)]
    D3d12,
    #[cfg(windows)]
    Amf,
    #[cfg(windows)]
    Qsv,
    #[cfg(windows)]
    MediaFoundation {
        hardware: bool,
    },
    #[cfg(target_os = "linux")]
    Va,
    #[cfg(target_os = "linux")]
    Vaapi,
}

impl Codec {
    fn factories(self) -> Vec<gst::ElementFactory> {
        #[cfg(windows)]
        if let Self::MediaFoundation { hardware } = self {
            return plugin_encoders("mediafoundation", hardware);
        }
        #[cfg(windows)]
        if matches!(self, Self::D3d12) {
            return plugin_encoders("d3d12", true);
        }
        let name = match self {
            Self::X264 => "x264enc",
            #[cfg(windows)]
            Self::NvD3d11 => "nvd3d11h264enc",
            Self::NvCuda => "nvh264enc",
            #[cfg(windows)]
            Self::Amf => "amfh264enc",
            #[cfg(windows)]
            Self::Qsv => "qsvh264enc",
            #[cfg(windows)]
            Self::MediaFoundation { .. } | Self::D3d12 => unreachable!(),
            #[cfg(target_os = "linux")]
            Self::Va => "vah264enc",
            #[cfg(target_os = "linux")]
            Self::Vaapi => "vaapih264enc",
        };
        gst::ElementFactory::find(name).into_iter().collect()
    }

    fn software(self) -> bool {
        match self {
            Self::X264 => true,
            #[cfg(windows)]
            Self::MediaFoundation { hardware } => !hardware,
            _ => false,
        }
    }

    fn build(
        self,
        factory: &gst::ElementFactory,
        fps: u32,
        bitrate: u32,
    ) -> Result<gst::Element, String> {
        let model = factory.create().property("bitrate", bitrate);
        let model = match self {
            Self::X264 => model
                .property("key-int-max", fps)
                .property("vbv-buf-capacity", 100u32)
                .property_from_str("tune", "zerolatency")
                .property_from_str("speed-preset", "ultrafast"),
            #[cfg(windows)]
            Self::NvD3d11 => nvenc(model, fps),
            Self::NvCuda => nvenc(model, fps),
            #[cfg(windows)]
            Self::D3d12 => model.property("gop-size", fps),
            #[cfg(windows)]
            Self::Amf => model
                .property("gop-size", fps as i32)
                .property("cabac", false)
                .property_from_str("usage", "ultra-low-latency"),
            #[cfg(windows)]
            Self::Qsv => model
                .property("gop-size", fps)
                .property("b-frames", 0u32)
                .property("low-latency", true),
            #[cfg(windows)]
            Self::MediaFoundation { .. } => model
                .property("gop-size", fps as i32)
                .property("low-latency", true)
                .property("cabac", false),
            #[cfg(target_os = "linux")]
            Self::Va => model
                .property("key-int-max", fps)
                .property("b-frames", 0u32),
            #[cfg(target_os = "linux")]
            Self::Vaapi => model.property("keyframe-period", fps),
        };
        let encoder = model.build().map_err(|e| e.to_string())?;
        let rate_control = match self {
            #[cfg(windows)]
            Self::MediaFoundation { .. } => Some("rc-mode"),
            #[cfg(windows)]
            Self::D3d12 | Self::Amf | Self::Qsv => Some("rate-control"),
            #[cfg(target_os = "linux")]
            Self::Va | Self::Vaapi => Some("rate-control"),
            _ => None,
        };
        if let Some(name) = rate_control {
            let pspec = encoder
                .find_property(name)
                .ok_or("Encoder rate-control unavailable")?;
            let value = glib::Value::deserialize_with_pspec("cbr", &pspec)
                .map_err(|_| "Encoder does not support constant bitrate")?;
            encoder.set_property_from_value(name, &value);
        }
        Ok(encoder)
    }
}

#[cfg(windows)]
fn plugin_encoders(plugin: &str, hardware: bool) -> Vec<gst::ElementFactory> {
    let h264 = gst::Caps::builder("video/x-h264").build();
    gst::Registry::get()
        .features_by_plugin(plugin)
        .into_iter()
        .filter_map(|feature| feature.downcast::<gst::ElementFactory>().ok())
        .filter(|factory| {
            let class = factory.klass();
            class.split('/').any(|part| part == "Encoder")
                && class.split('/').any(|part| part == "Hardware") == hardware
                && factory.static_pad_templates().iter().any(|pad| {
                    pad.direction() == gst::PadDirection::Src && pad.caps().can_intersect(&h264)
                })
        })
        .collect()
}

fn nvenc<'a>(
    model: gst::element_factory::ElementBuilder<'a>,
    fps: u32,
) -> gst::element_factory::ElementBuilder<'a> {
    model
        .property("gop-size", fps as i32)
        .property("zerolatency", true)
        .property_from_str("preset", "p1")
        .property_from_str("tune", "ultra-low-latency")
        .property_from_str("rc-mode", "cbr")
}

pub(crate) struct Plan {
    input: Input,
    conversion: Conversion,
    codec: Codec,
    factory: gst::ElementFactory,
}

impl Source {
    pub(crate) fn plans(&self) -> Result<Vec<Plan>, String> {
        #[cfg(windows)]
        use Conversion::{D3d11, D3d11Download};
        let mut candidates = Vec::new();
        match self {
            Self::TestPattern | Self::TestPatternOn(_) => {
                candidates.push((Input::Pattern, Conversion::Cpu, Codec::X264))
            }
            #[cfg(windows)]
            Self::Desktop(VideoSource::PrimaryMonitor { hdr }) => {
                if *hdr {
                    candidates.extend([
                        (Input::D3d12, Conversion::D3d12, Codec::NvCuda),
                        (Input::D3d12, Conversion::D3d12, Codec::D3d12),
                        (Input::D3d12, Conversion::D3d12Download, Codec::X264),
                        (
                            Input::D3d12,
                            Conversion::D3d12Download,
                            Codec::MediaFoundation { hardware: false },
                        ),
                    ]);
                }
                let apis = if std::env::var("YOKE_DESKTOP_CAPTURE").as_deref() == Ok("dxgi") {
                    &["dxgi"][..]
                } else {
                    &["wgc", "dxgi"][..]
                };
                candidates.extend(
                    [
                        (D3d11, Codec::NvD3d11),
                        (D3d11, Codec::Amf),
                        (D3d11, Codec::Qsv),
                        (D3d11, Codec::MediaFoundation { hardware: true }),
                        (D3d11Download, Codec::X264),
                        (D3d11Download, Codec::MediaFoundation { hardware: false }),
                    ]
                    .into_iter()
                    .flat_map(|(conversion, codec)| {
                        apis.iter()
                            .map(move |api| (Input::D3d11(api), conversion, codec))
                    }),
                );
            }
            #[cfg(target_os = "linux")]
            Self::Desktop(source) => {
                let mut paths = Vec::new();
                let input = match source {
                    VideoSource::X11 => Input::X11,
                    VideoSource::PipeWire(_) => {
                        paths.push((Conversion::Va { dma_buf: true }, Codec::Va));
                        Input::PipeWire
                    }
                };
                paths.extend([
                    (Conversion::Va { dma_buf: false }, Codec::Va),
                    (Conversion::Vaapi, Codec::Vaapi),
                    (Conversion::Cuda, Codec::NvCuda),
                    (Conversion::Cpu, Codec::X264),
                ]);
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
                codec.factories().into_iter().map(move |factory| Plan {
                    input,
                    conversion,
                    codec,
                    factory,
                })
            })
            .collect();
        if plans.is_empty() {
            return Err("No compatible GStreamer H.264 encoder is installed".into());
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

fn raw(video: Video, memory: Option<&str>) -> gst::Caps {
    let mut caps = gst::Caps::builder("video/x-raw")
        .field("format", "NV12")
        .field("width", video.width as i32)
        .field("height", video.height as i32)
        .field("framerate", gst::Fraction::new(video.fps as i32, 1))
        .field("pixel-aspect-ratio", gst::Fraction::new(1, 1))
        .build();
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
                elements.push(filter(raw(video, None))?);
            }
            #[cfg(windows)]
            Self::D3d11 | Self::D3d11Download => {
                elements.push(element("d3d11convert")?);
                elements.push(filter(raw(video, Some("memory:D3D11Memory")))?);
                if matches!(self, Self::D3d11Download) {
                    elements.push(element("d3d11download")?);
                    elements.push(filter(raw(video, None))?);
                }
            }
            #[cfg(windows)]
            Self::D3d12 | Self::D3d12Download => {
                elements.push(element("d3d12convert")?);
                elements.push(filter(raw(video, Some("memory:D3D12Memory")))?);
                if matches!(self, Self::D3d12Download) {
                    elements.push(element("d3d12download")?);
                    elements.push(filter(raw(video, None))?);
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
                elements.push(filter(raw(video, Some("memory:VAMemory")))?);
            }
            #[cfg(target_os = "linux")]
            Self::Vaapi => {
                elements.push(element("vaapipostproc")?);
                elements.push(filter(raw(video, Some("memory:VASurface")))?);
            }
            #[cfg(target_os = "linux")]
            Self::Cuda => {
                elements.push(element("cudaupload")?);
                elements.push(element("cudaconvertscale")?);
                elements.push(filter(raw(video, Some("memory:CUDAMemory")))?);
            }
        }
        Ok(())
    }
}

pub(crate) struct Branch {
    pub bin: gst::Bin,
    pub encoder: gst::Element,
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
        let encoder = self.codec.build(&self.factory, video.fps, bitrate)?;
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
            Input::D3d12 => gst::ElementFactory::make("d3d12screencapturesrc")
                .property_from_str("capture-api", "dxgi")
                .property_from_str("tonemap", "reinhard")
                .property("show-cursor", true)
                .build()
                .map_err(|e| e.to_string())?,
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
        elements.push(filter(
            gst::Caps::builder("video/x-h264")
                .field(
                    "profile",
                    gst::List::new(["constrained-baseline", "baseline"]),
                )
                .build(),
        )?);
        let parser = element("h264parse")?;
        elements.push(parser.clone());
        let bin = gst::Bin::new();
        bin.add_many(&elements).map_err(|e| e.to_string())?;
        gst::Element::link_many(&elements).map_err(|e| e.to_string())?;

        let output = parser.static_pad("src").ok_or("Missing H.264 output")?;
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
) -> glib::SignalHandlerId {
    let encoder = encoder.downgrade();
    estimator.connect_notify(Some("estimated-bitrate"), move |bwe, _| {
        if let Some(encoder) = encoder.upgrade() {
            encoder.set_property(
                "bitrate",
                (bwe.property::<u32>("estimated-bitrate") / 1000).max(1),
            );
        }
    })
}
