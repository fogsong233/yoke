use crate::negotiation::{description_action, install_twcc, LocalDescription, Negotiation};
use crate::pipeline::{bind_bitrate, element, Branch, Plan};
use crate::{mark_codec_failed, Cancellation, Offer, Route, Source, Video, VideoCodec};
use futures_util::{Stream, StreamExt};
use gst::{glib, prelude::*};
use gst_webrtc::{
    WebRTCBundlePolicy, WebRTCICEConnectionState, WebRTCICEGatheringState,
    WebRTCPeerConnectionState as State, WebRTCRTPTransceiver, WebRTCRTPTransceiverDirection,
    WebRTCSessionDescription,
};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{oneshot, watch};
use tokio::time::{timeout, Instant};

const CONNECT: Duration = Duration::from_secs(15);
const RECONNECT: Duration = Duration::from_millis(6500);
const NEGOTIATE: Duration = Duration::from_secs(12);
const FIRST_FRAME: Duration = Duration::from_secs(4);
const CLOSE: Duration = Duration::from_secs(2);

struct Session {
    pipeline: gst::Pipeline,
    peer: gst::Element,
    pay: gst::Element,
    estimator: Option<gst::Element>,
}

impl Drop for Session {
    fn drop(&mut self) {
        on_blocking_thread(|| {
            let _ = self.pipeline.set_state(gst::State::Null);
        });
    }
}

fn on_blocking_thread(f: impl FnOnce()) {
    if tokio::runtime::Handle::try_current()
        .is_ok_and(|handle| handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(f);
    } else {
        f();
    }
}

impl Session {
    async fn close(&self, route: Route) {
        let close = glib::subclass::SignalId::lookup("close", self.peer.type_());
        if close.is_some() {
            let signal = description_action(&self.peer, "close", &[]);
            let _ = timeout(CLOSE, signal).await;
        } else if route == Route::Relay {
            #[cfg(target_os = "linux")]
            if let Some((source, receipt)) = crate::nice::close(&self.peer) {
                let _ = timeout(CLOSE, receipt).await;
                source.destroy();
            }
        }
    }

    fn new(
        negotiation: &Negotiation,
        video: Video,
        route: Route,
        stop: Arc<Cancellation>,
        stun: Option<&str>,
        source: &Source,
    ) -> Result<Self, String> {
        let peer = gst::ElementFactory::make("webrtcbin")
            .property("bundle-policy", WebRTCBundlePolicy::MaxBundle)
            .property("latency", 0u32)
            .build()
            .map_err(|e| e.to_string())?;
        negotiation.configure(&peer, stun)?;
        if let Source::TestPatternOn(ip) = source {
            let ice = peer.property::<gst_webrtc::WebRTCICE>("ice-agent");
            if !ice.emit_by_name::<bool>("add-local-ip-address", &[&ip.to_string()]) {
                return Err("Unable to bind fixture ICE address".into());
            }
        }
        let ssrc = glib::random_int_range(1, i32::MAX) as u32;
        let mut caps = negotiation.caps.clone();
        caps.make_mut().structure_mut(0).unwrap().set("ssrc", ssrc);
        let payload = u32::from(negotiation.payload);
        let (pay, needs_passthrough) = match negotiation.codec {
            VideoCodec::Av1 => (
                // rtpav1pay inherits RtpBasePay2 where ssrc is i64 and pt accepts 0..=127 directly.
                gst::ElementFactory::make("rtpav1pay")
                    .property("pt", payload)
                    .property("ssrc", i64::from(ssrc))
                    .property("mtu", 1200u32)
                    .build()
                    .map_err(|e| e.to_string())?,
                false,
            ),
            VideoCodec::H265 => (
                // rtph265pay advertises 96–127; rtppassthroughpay maps lower dynamic PTs.
                gst::ElementFactory::make("rtph265pay")
                    .property("pt", payload.max(96))
                    .property("ssrc", ssrc)
                    .property("mtu", 1200u32)
                    .property("config-interval", -1i32)
                    .property_from_str("aggregate-mode", "zero-latency")
                    .build()
                    .map_err(|e| e.to_string())?,
                payload < 96,
            ),
            _ => (
                // rtph264pay advertises the usual 96–127 dynamic range. GStreamer's
                // RTP passthrough element maps the less common lower dynamic PTs.
                gst::ElementFactory::make("rtph264pay")
                    .property("pt", payload.max(96))
                    .property("ssrc", ssrc)
                    .property("mtu", 1200u32)
                    .property("config-interval", -1i32)
                    .property_from_str("aggregate-mode", "zero-latency")
                    .build()
                    .map_err(|e| e.to_string())?,
                payload < 96,
            ),
        };
        let estimator = if let Some(id) = negotiation.twcc {
            install_twcc(&pay, id)?;
            let estimator = element("rtpgccbwe")?;
            if estimator.has_property("estimator") {
                estimator.set_property_from_str("estimator", "linear-regression");
            }
            let maximum = (video.max_kbps() * 1_000).min(35_000_000);
            estimator.set_property("max-bitrate", maximum);
            estimator.set_property(
                "min-bitrate",
                if negotiation.codec.is_high_efficiency() {
                    250_000u32
                } else {
                    320_000u32
                },
            );
            estimator.set_property(
                "estimated-bitrate",
                maximum.min(if route == Route::Relay {
                    3_500_000
                } else {
                    10_000_000
                }),
            );
            peer.connect_closure(
                "request-aux-sender",
                false,
                glib::closure!(
                    #[strong]
                    estimator,
                    move |_: gst::Element, _: gst::Object| estimator.clone()
                ),
            );
            Some(estimator)
        } else {
            None
        };
        // Equivalent constrained-baseline SPSs can signal different constraint
        // bytes. Carry the real SPS in-band and use the agreed fmtp in RTP caps.
        let rtp_caps = gst::ElementFactory::make("capssetter")
            .property("caps", &caps)
            .build()
            .map_err(|e| e.to_string())?;
        let pipeline = gst::Pipeline::new();
        pipeline.set_latency(gst::ClockTime::ZERO);
        pipeline
            .add_many([&pay, &rtp_caps, &peer])
            .map_err(|e| e.to_string())?;
        if needs_passthrough {
            let payload_map = gst::ElementFactory::make("rtppassthroughpay")
                .property("pt", payload)
                .build()
                .map_err(|e| e.to_string())?;
            pipeline.add(&payload_map).map_err(|e| e.to_string())?;
            gst::Element::link_many([&pay, &payload_map, &rtp_caps]).map_err(|e| e.to_string())?;
        } else {
            pay.link(&rtp_caps).map_err(|e| e.to_string())?;
        }
        let sink = peer
            .request_pad_simple("sink_%u")
            .ok_or("WebRTC RTP input unavailable")?;
        sink.set_property("msid", "desktop");
        let transceiver = sink.property::<WebRTCRTPTransceiver>("transceiver");
        transceiver.set_direction(WebRTCRTPTransceiverDirection::Sendonly);
        transceiver.set_codec_preferences(Some(&negotiation.codec_preferences));
        transceiver.set_property("do-nack", negotiation.nack);

        let playout_delay = negotiation.playout_delay;
        let video_content_type = negotiation.video_content_type;
        let output = pay.static_pad("src").ok_or("Missing RTP output")?;
        output.add_probe(
            gst::PadProbeType::BUFFER | gst::PadProbeType::BUFFER_LIST,
            move |_, info| {
                if stop.stopped() {
                    return gst::PadProbeReturn::Drop;
                }
                if playout_delay.is_some() || video_content_type.is_some() {
                    match info.data {
                        Some(gst::PadProbeData::Buffer(ref mut buf)) => {
                            stamp_rtp_extensions(buf.make_mut(), playout_delay, video_content_type);
                        }
                        Some(gst::PadProbeData::BufferList(ref mut list)) => {
                            list.make_mut().foreach_mut(|mut buf, _| {
                                stamp_rtp_extensions(
                                    buf.make_mut(),
                                    playout_delay,
                                    video_content_type,
                                );
                                std::ops::ControlFlow::Continue(Some(buf))
                            });
                        }
                        _ => {}
                    }
                }
                gst::PadProbeReturn::Ok
            },
        );
        rtp_caps
            .static_pad("src")
            .ok_or("Missing negotiated RTP output")?
            .link(&sink)
            .map_err(|e| e.to_string())?;
        Ok(Self {
            pipeline,
            peer,
            pay,
            estimator,
        })
    }

    async fn describe(
        &self,
        negotiation: &Negotiation,
        route: Route,
        has_stun: bool,
    ) -> Result<LocalDescription, String> {
        let peer = &self.peer;
        let mut gathering = observe::<WebRTCICEGatheringState>(peer, "ice-gathering-state");
        self.pipeline
            .set_state(gst::State::Playing)
            .map_err(|e| e.to_string())?;
        let remote = description_action(peer, "set-remote-description", &[&negotiation.remote]);
        remote.await?;
        let create = description_action(peer, "create-answer", &[&None::<gst::Structure>]);
        let reply = create.await?.ok_or("Missing desktop answer")?;
        let answer = reply
            .get::<WebRTCSessionDescription>("answer")
            .map_err(|e| e.to_string())?;
        let local = description_action(peer, "set-local-description", &[&answer]);
        local.await?;
        let gather_limit = Duration::from_millis(if route == Route::Relay { 4000 } else { 1300 });
        let settle_delay = Duration::from_millis(if route == Route::Relay || has_stun {
            80
        } else {
            40
        });
        let deadline = Instant::now() + gather_limit;
        let mut settle_at: Option<Instant> = None;
        loop {
            if *gathering.borrow() == WebRTCICEGatheringState::Complete {
                break;
            }
            if settle_at.is_none()
                && self
                    .local_description(negotiation)
                    .is_ok_and(|desc| route == Route::Relay || desc.reflexive || !has_stun)
            {
                settle_at = Some(Instant::now() + settle_delay);
            }
            let target = settle_at.map_or(deadline, |settle| settle.min(deadline));
            if Instant::now() >= target {
                break;
            }
            let next_tick = target.min(Instant::now() + Duration::from_millis(50));
            tokio::select! {
                changed = gathering.changed() => {
                    if changed.is_err() {
                        return Err("ICE gathering interrupted".into());
                    }
                }
                _ = tokio::time::sleep_until(next_tick) => {}
            }
        }
        self.local_description(negotiation)
    }

    fn local_description(&self, negotiation: &Negotiation) -> Result<LocalDescription, String> {
        let local = self
            .peer
            .property::<Option<WebRTCSessionDescription>>("local-description")
            .ok_or("Missing gathered desktop answer")?;
        negotiation.answer(&local)
    }

    fn bitrate(&self, video: Video) -> u32 {
        self.estimator.as_ref().map_or(video.max_kbps(), |bwe| {
            (bwe.property::<u32>("estimated-bitrate") / 1000).max(1)
        })
    }

    fn request_keyframe(&self) {
        let structure = gst::Structure::builder("GstForceKeyUnit")
            .field("all-headers", true)
            .build();
        let event = gst::event::CustomUpstream::new(structure);
        if let Some(src) = self.pay.static_pad("src") {
            let _ = src.send_event(event);
        }
    }

    async fn publish(
        &self,
        codec: VideoCodec,
        video: Video,
        source: &Source,
        plans: &[Plan],
        stop: &Arc<Cancellation>,
        errors: &mut (impl Stream<Item = gst::Message> + Unpin),
    ) -> Result<(), String> {
        let mut produced_any = false;
        for plan in plans {
            let start = async {
                let (branch, first) = plan
                    .build(source, video, self.bitrate(video), stop.clone())
                    .await?;
                let active = ActiveBranch::attach(self, branch)?;
                active.start().await?;
                tokio::select! {
                    ready = first => ready.map_err(|_| "Capture ended before producing video")?,
                    error = active.failure(errors) => return Err(error),
                }
                Ok::<_, String>(active)
            };
            match timeout(FIRST_FRAME, start).await {
                Ok(Ok(active)) => {
                    produced_any = true;
                    eprintln!(
                        "[desktop-video] {:?} ({}) {}x{} at {} fps",
                        codec,
                        plan.codec(),
                        video.width,
                        video.height,
                        video.fps
                    );
                    let failure = active.failure(errors).await;
                    eprintln!("[desktop-video] {}: {failure}", plan.codec());
                }
                Ok(Err(error)) => eprintln!("[desktop-video] {}: {error}", plan.codec()),
                Err(_) => eprintln!("[desktop-video] {}: no first frame", plan.codec()),
            }
        }
        if !produced_any {
            mark_codec_failed(codec);
        }
        Err("No GStreamer desktop video pipeline available".into())
    }
}

struct ActiveBranch<'a> {
    session: &'a Session,
    branch: Branch,
    bitrate: Option<glib::SignalHandlerId>,
    starting: Arc<Mutex<bool>>,
}

impl<'a> ActiveBranch<'a> {
    fn attach(session: &'a Session, branch: Branch) -> Result<Self, String> {
        session
            .pipeline
            .add(&branch.bin)
            .map_err(|e| e.to_string())?;
        let mut active = Self {
            session,
            branch,
            bitrate: None,
            starting: Arc::new(Mutex::new(true)),
        };
        active
            .branch
            .bin
            .link(&session.pay)
            .map_err(|e| e.to_string())?;
        if let Some(bwe) = &session.estimator {
            active.bitrate = Some(bind_bitrate(
                bwe,
                &active.branch.encoder,
                active.branch.capped_vbr,
                active.branch.frame_gate.clone(),
            ));
        }
        Ok(active)
    }

    async fn start(&self) -> Result<(), String> {
        let (send, started) = oneshot::channel();
        let starting = self.starting.clone();
        self.branch.bin.call_async(move |bin| {
            let still_starting = starting.lock().unwrap();
            if *still_starting {
                let _ = send.send(bin.sync_state_with_parent());
            }
        });
        started
            .await
            .map_err(|_| "Starting desktop capture was cancelled")?
            .map_err(|e| e.to_string())?;
        let _ = self.session.pipeline.recalculate_latency();
        Ok(())
    }

    async fn failure(&self, errors: &mut (impl Stream<Item = gst::Message> + Unpin)) -> String {
        while let Some(message) = errors.next().await {
            let Some(source) = message.src() else {
                continue;
            };
            if source == self.session.pipeline.upcast_ref::<gst::Object>()
                || source.has_as_ancestor(&self.session.pipeline)
            {
                return match message.view() {
                    gst::MessageView::Error(error) => error.error().to_string(),
                    _ => "Desktop media pipeline ended".into(),
                };
            }
        }
        "Desktop media pipeline stopped".into()
    }
}

impl Drop for ActiveBranch<'_> {
    fn drop(&mut self) {
        if let (Some(bwe), Some(signal)) = (&self.session.estimator, self.bitrate.take()) {
            bwe.disconnect(signal);
        }
        self.branch.cancel_capture();
        on_blocking_thread(|| {
            let mut starting = self.starting.lock().unwrap();
            *starting = false;
            let _ = self.branch.bin.set_state(gst::State::Null);
            self.branch.bin.unlink(&self.session.pay);
            let _ = self.session.pipeline.remove(&self.branch.bin);
        });
    }
}

fn stamp_rtp_extensions(
    buffer: &mut gst::BufferRef,
    playout_delay: Option<u8>,
    video_content_type: Option<u8>,
) {
    if let Ok(mut rtp) = gst_rtp::RTPBuffer::from_buffer_writable(buffer) {
        if let Some(ext_id) = playout_delay {
            // WebRTC playout-delay 1-byte header: 12-bit min (0 ms) + 12-bit max (0 ms).
            let _ = rtp.add_extension_onebyte_header(ext_id, &[0, 0, 0]);
        }
        if let Some(ext_id) = video_content_type {
            // WebRTC video-content-type: 0x01 = kScreenshare (crisp text/UI handling).
            let _ = rtp.add_extension_onebyte_header(ext_id, &[0x01]);
        }
    }
}

fn observe<T>(peer: &gst::Element, name: &'static str) -> watch::Receiver<T>
where
    T: for<'a> glib::value::FromValue<'a> + Send + Sync + 'static,
{
    let (update, value) = watch::channel(peer.property::<T>(name));
    peer.connect_notify(Some(name), move |peer, _| {
        update.send_replace(peer.property::<T>(name));
    });
    value
}

async fn ready_for_media(
    ice_states: &mut watch::Receiver<WebRTCICEConnectionState>,
    states: &mut watch::Receiver<State>,
    grace: Duration,
) -> bool {
    let wait = async {
        loop {
            let ice = *ice_states.borrow();
            let peer = *states.borrow();
            if matches!(peer, State::Failed | State::Closed)
                || matches!(
                    ice,
                    WebRTCICEConnectionState::Failed | WebRTCICEConnectionState::Closed
                )
            {
                return false;
            }
            if peer == State::Connected
                || matches!(
                    ice,
                    WebRTCICEConnectionState::Connected | WebRTCICEConnectionState::Completed
                )
            {
                return true;
            }
            tokio::select! {
                changed = ice_states.changed() => {
                    if changed.is_err() {
                        return false;
                    }
                }
                changed = states.changed() => {
                    if changed.is_err() {
                        return false;
                    }
                }
            }
        }
    };
    matches!(timeout(grace, wait).await, Ok(true))
}

async fn gather(
    negotiation: &Negotiation,
    route: Route,
    video: Video,
    source: &Source,
    stop: &Arc<Cancellation>,
) -> Result<(Session, String), String> {
    let servers = negotiation.stun_servers();
    let deadline = Instant::now() + NEGOTIATE;
    let mut fallback = None;
    let mut error = "No ICE path for desktop video".into();
    for (index, stun) in servers.iter().enumerate() {
        if stop.stopped() {
            break;
        }
        let remaining = servers.len() - index;
        let max_attempt = Duration::from_millis(if route == Route::Relay { 4000 } else { 1300 });
        let budget = (deadline.saturating_duration_since(Instant::now()) / remaining as u32)
            .min(max_attempt);
        let session = Session::new(negotiation, video, route, stop.clone(), *stun, source)?;
        let local = tokio::select! {
            biased;
            _ = stop.revoked() => Err("Desktop sharing stopped".into()),
            result = timeout(budget, session.describe(negotiation, route, stun.is_some())) => {
                result.unwrap_or_else(|_| session.local_description(negotiation))
            },
        };
        match local {
            Ok(local) if local.reflexive || remaining == 1 => return Ok((session, local.sdp)),
            Ok(local) if fallback.is_none() => {
                // webrtcbin accepts one STUN URL per peer. Keep a usable
                // host answer while trying the later configured STUN URLs.
                fallback = Some((session, local.sdp));
                continue;
            }
            Ok(_) => {}
            Err(problem) => error = problem,
        }
        session.close(route).await;
    }
    fallback.ok_or(error)
}

pub(crate) async fn run(
    offer: Offer,
    source: Source,
    stop: Arc<Cancellation>,
    result: oneshot::Sender<Result<String, String>>,
) {
    if stop.stopped() {
        return;
    }
    let initialise = async {
        tokio::task::spawn_blocking(crate::init).await.map_err(|e| e.to_string())?
    };
    tokio::select! {
        biased;
        _ = stop.revoked() => return,
        ready = initialise => {
            if let Err(error) = ready {
                let _ = result.send(Err(error));
                return;
            }
        }
    }
    let prepare = || {
        let mut video = Video::from_offer(&offer)?;
        let available = source.supported_codecs();
        if available.is_empty() {
            return Err("No compatible GStreamer video encoder is installed".into());
        }
        let negotiation = Negotiation::new(&offer, &mut video, &available)?;
        let plans = source.plans(negotiation.codec)?;
        Ok::<_, String>((video, negotiation, plans))
    };
    let (video, negotiation, plans) = match prepare() {
        Ok(value) => value,
        Err(error) => {
            let _ = result.send(Err(error));
            return;
        }
    };
    let (session, sdp) = match gather(&negotiation, offer.route, video, &source, &stop).await {
        Ok(value) => value,
        Err(error) => {
            let _ = result.send(Err(error));
            return;
        }
    };
    let Some(bus) = session.pipeline.bus() else {
        return;
    };
    let mut errors = bus.stream_filtered(&[gst::MessageType::Error, gst::MessageType::Eos]);
    let mut states = observe::<State>(&session.peer, "connection-state");
    let mut ice_states = observe::<WebRTCICEConnectionState>(&session.peer, "ice-connection-state");
    let run = async {
        if stop.stopped() || result.send(Ok(sdp)).is_err() {
            return;
        }
        let mut grace = CONNECT;
        while ready_for_media(&mut ice_states, &mut states, grace).await {
            grace = RECONNECT;
            let mut keyframe_sent = *states.borrow() == State::Connected;
            let mut dtls_wait = states.clone();
            let publish = session.publish(
                negotiation.codec,
                video,
                &source,
                &plans,
                &stop,
                &mut errors,
            );
            tokio::pin!(publish);
            loop {
                tokio::select! {
                    biased;
                    _ = states.wait_for(|state| matches!(state, State::Failed | State::Closed | State::Disconnected)) => break,
                    changed = dtls_wait.wait_for(|state| *state == State::Connected), if !keyframe_sent => {
                        keyframe_sent = true;
                        if changed.is_ok() {
                            session.request_keyframe();
                        }
                    }
                    _ = &mut publish => return,
                }
            }
        }
    };
    tokio::select! {
        biased;
        _ = stop.revoked() => {},
        _ = run => {},
    }
    session.close(offer.route).await;
}
