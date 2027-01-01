use gst::{glib, prelude::*};
use gst_sdp::SDPMessage;
use gst_webrtc::{
    WebRTCBundlePolicy, WebRTCICEGatheringState, WebRTCICETransportPolicy, WebRTCRTPTransceiver,
    WebRTCRTPTransceiverDirection, WebRTCSDPType, WebRTCSessionDescription,
};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, watch};
use tokio::time::timeout;
use yoke_media::{answer, Cancellation, IceServer, Offer, Route, Source, Stream};

const DEADLINE: Duration = Duration::from_secs(15);
const TWCC: &str = "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01";

struct Viewer {
    pipeline: gst::Pipeline,
    receiver: gst::Element,
    depay: gst::Element,
    frames: mpsc::Receiver<gst::Sample>,
    encoded: mpsc::Receiver<bool>,
    payload: i32,
}

impl Drop for Viewer {
    fn drop(&mut self) {
        self.pipeline.set_state(gst::State::Null).unwrap();
    }
}

fn element(factory: &str) -> gst::Element {
    gst::ElementFactory::make(factory).build().unwrap()
}

async fn action(
    peer: &gst::Element,
    signal: &str,
    args: &[&dyn glib::value::ToValue],
) -> Option<gst::promise::PromiseReply> {
    let (promise, waiter) = gst::Promise::new_future();
    let mut parameters = args.to_vec();
    parameters.push(&promise);
    peer.emit_by_name::<()>(signal, &parameters);
    let result = timeout(DEADLINE, waiter).await.expect(signal).unwrap();
    if let Some(error) = result
        .as_ref()
        .and_then(|s| s.get::<glib::Error>("error").ok())
    {
        panic!("{signal}: {error}");
    }
    result
}

impl Viewer {
    fn new(turn: Option<(&str, IpAddr)>) -> Self {
        Self::with_payload(turn, 102)
    }

    fn with_payload(turn: Option<(&str, IpAddr)>, payload: i32) -> Self {
        yoke_media::init().unwrap();
        let receiver = gst::ElementFactory::make("webrtcbin")
            .property("bundle-policy", WebRTCBundlePolicy::MaxBundle)
            .property("latency", 0u32)
            .build()
            .unwrap();
        if let Some((turn, ip)) = turn {
            receiver.set_property("ice-transport-policy", WebRTCICETransportPolicy::Relay);
            assert!(receiver.emit_by_name::<bool>("add-turn-server", &[&turn]));
            let ice = receiver.property::<gst_webrtc::WebRTCICE>("ice-agent");
            assert!(ice.emit_by_name::<bool>("add-local-ip-address", &[&ip.to_string()]));
        }
        let caps = gst::Caps::builder("application/x-rtp")
            .field("media", "video")
            .field("encoding-name", "H264")
            .field("clock-rate", 90_000i32)
            .field("payload", payload)
            .field("packetization-mode", "1")
            .field("profile-level-id", "42e01f")
            .field("level-asymmetry-allowed", "1")
            .field("rtcp-fb-nack", true)
            .field("rtcp-fb-nack-pli", true)
            .field("rtcp-fb-transport-cc", true)
            .field("extmap-3", TWCC)
            .build();
        let transceiver = receiver.emit_by_name::<WebRTCRTPTransceiver>(
            "add-transceiver",
            &[&WebRTCRTPTransceiverDirection::Recvonly, &caps],
        );
        transceiver.set_property("do-nack", true);
        let pipeline = gst::Pipeline::new();
        let depay = element("rtph264depay");
        let parser = element("h264parse");
        let decoder = element("openh264dec");
        let sink = gst_app::AppSink::builder().sync(false).build();
        pipeline
            .add_many([&receiver, &depay, &parser, &decoder, sink.upcast_ref()])
            .unwrap();
        gst::Element::link_many([&depay, &parser, &decoder, sink.upcast_ref()]).unwrap();
        let depay_sink = depay.static_pad("sink").unwrap();
        receiver.connect_pad_added(move |_, pad| {
            pad.link(&depay_sink).unwrap();
        });
        let (encoded_tx, encoded) = mpsc::channel(120);
        parser
            .static_pad("src")
            .unwrap()
            .add_probe(gst::PadProbeType::BUFFER, move |_, info| {
                if let Some(buffer) = info.buffer() {
                    let _ =
                        encoded_tx.try_send(!buffer.flags().contains(gst::BufferFlags::DELTA_UNIT));
                }
                gst::PadProbeReturn::Ok
            });
        let (frames_tx, frames) = mpsc::channel(120);
        sink.set_callbacks(
            gst_app::AppSinkCallbacks::builder()
                .new_sample(move |sink| {
                    let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                    let _ = frames_tx.try_send(sample);
                    Ok(gst::FlowSuccess::Ok)
                })
                .build(),
        );
        Self {
            pipeline,
            receiver,
            depay,
            frames,
            encoded,
            payload,
        }
    }

    async fn offer(&self) -> String {
        let (changed, mut state) = watch::channel(WebRTCICEGatheringState::New);
        self.receiver
            .connect_notify(Some("ice-gathering-state"), move |peer, _| {
                changed.send_replace(peer.property("ice-gathering-state"));
            });
        self.pipeline.set_state(gst::State::Playing).unwrap();
        let reply = action(&self.receiver, "create-offer", &[&None::<gst::Structure>])
            .await
            .unwrap();
        let offer = reply.get::<WebRTCSessionDescription>("offer").unwrap();
        action(&self.receiver, "set-local-description", &[&offer]).await;
        timeout(
            DEADLINE,
            state.wait_for(|state| *state == WebRTCICEGatheringState::Complete),
        )
        .await
        .unwrap()
        .unwrap();
        self.receiver
            .property::<WebRTCSessionDescription>("local-description")
            .sdp()
            .as_text()
            .unwrap()
    }

    async fn accept(&self, answer: &str) {
        let answer = WebRTCSessionDescription::new(
            WebRTCSDPType::Answer,
            SDPMessage::parse_buffer(answer.as_bytes()).unwrap(),
        );
        action(&self.receiver, "set-remote-description", &[&answer]).await;
    }

    async fn frame(&mut self) {
        let frame = timeout(DEADLINE, self.frames.recv())
            .await
            .expect("decoded H.264 frame")
            .unwrap();
        let caps = frame.caps().unwrap().structure(0).unwrap();
        assert_eq!(caps.get::<i32>("width").unwrap(), 640);
        assert_eq!(caps.get::<i32>("height").unwrap(), 360);
        assert!(frame.buffer().unwrap().size() >= 640 * 360);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn direct_gathering_uses_a_working_stun_after_an_unanswered_server() {
    let first = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let second = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let servers = vec![IceServer {
        urls: [first.local_addr().unwrap(), second.local_addr().unwrap()]
            .map(|address| format!("stun:{address}"))
            .to_vec(),
        username: String::new(),
        credential: String::new(),
    }];
    let viewer = Viewer::new(None);
    let offer = Offer {
        sdp: viewer.offer().await,
        route: Route::Direct,
        servers,
        width: 640,
        height: 360,
        fps: Some(30),
    };
    let stop = Cancellation::new(Arc::new(AtomicBool::new(false)));
    let reply = async {
        let mut request = [0; 512];
        let (len, _) = first.recv_from(&mut request).await.unwrap();
        assert!(len >= 20);
        let (len, address) = second.recv_from(&mut request).await.unwrap();
        assert!(len >= 20);
        assert_eq!(&request[..2], &[0, 1]);
        // RFC 8489 Binding Success with a fixture XOR-MAPPED-ADDRESS.
        let mut response = [0; 32];
        response[..4].copy_from_slice(&[1, 1, 0, 12]);
        response[4..20].copy_from_slice(&request[4..20]);
        response[20..26].copy_from_slice(&[0, 0x20, 0, 8, 0, 1]);
        response[26..28].copy_from_slice(&(54002u16 ^ 0x2112).to_be_bytes());
        response[28..32].copy_from_slice(&(0xc0000209u32 ^ 0x2112a442).to_be_bytes());
        second.send_to(&response, address).await.unwrap();
    };
    let (answer, ()) = timeout(DEADLINE, async {
        tokio::join!(
            answer(
                offer,
                Source::TestPatternOn(IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)),
                stop
            ),
            reply
        )
    })
    .await
    .unwrap();
    let (stream, sdp) = answer.unwrap();
    assert!(
        sdp.lines()
            .any(|line| line.starts_with("a=candidate:")
                && line.contains("192.0.2.9 54002 typ srflx"))
    );
    stream.close().await;
}

async fn connect(
    viewer: &Viewer,
    stop: Arc<Cancellation>,
    route: Route,
    servers: Vec<IceServer>,
    source: Source,
) -> (Stream, String) {
    let offer = Offer {
        sdp: viewer.offer().await,
        route,
        servers,
        width: 640,
        height: 360,
        fps: Some(30),
    };
    let (stream, sdp) = answer(offer, source, stop).await.unwrap();
    assert!(sdp.contains("a=sendonly"));
    assert!(sdp.contains(&format!("a=rtcp-fb:{} nack pli", viewer.payload)));
    assert!(sdp.contains(&format!("a=rtcp-fb:{} transport-cc", viewer.payload)));
    assert!(sdp.contains(TWCC));
    viewer.accept(&sdp).await;
    (stream, sdp)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn h264_decodes_with_a_low_dynamic_payload_type() {
    let mut viewer = Viewer::with_payload(None, 51);
    let stop = Cancellation::new(Arc::new(AtomicBool::new(false)));
    let (stream, _) = connect(&viewer, stop, Route::Direct, vec![], Source::TestPattern).await;
    viewer.frame().await;
    stream.close().await;
}

fn udp_ports(sdp: &str) -> Vec<SocketAddr> {
    let sdp = SDPMessage::parse_buffer(sdp.as_bytes()).unwrap();
    sdp.media(0)
        .unwrap()
        .attributes()
        .filter(|a| a.key() == "candidate")
        .filter_map(|a| {
            let fields: Vec<_> = a.value()?.split_ascii_whitespace().collect();
            if !fields.get(2)?.eq_ignore_ascii_case("udp") {
                return None;
            }
            let ip: IpAddr = fields.get(4)?.parse().ok()?;
            ip.is_ipv4()
                .then(|| SocketAddr::new(ip, fields[5].parse().unwrap()))
        })
        .collect()
}

fn ports_released(sdp: &str) {
    let ports = udp_ports(sdp);
    assert!(!ports.is_empty());
    for port in ports {
        UdpSocket::bind(port).unwrap_or_else(|e| panic!("ICE port {port} still in use: {e}"));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn two_viewers_decode_and_release_independently_then_emergency_closes_the_other() {
    let global = Arc::new(AtomicBool::new(false));
    let stop_a = Cancellation::new(global.clone());
    let stop_b = Cancellation::new(global.clone());
    let mut a = Viewer::new(None);
    let mut b = Viewer::new(None);
    let (first, sdp_a) = connect(
        &a,
        stop_a.clone(),
        Route::Direct,
        vec![],
        Source::TestPattern,
    )
    .await;
    let (second, sdp_b) = connect(
        &b,
        stop_b.clone(),
        Route::Direct,
        vec![],
        Source::TestPattern,
    )
    .await;
    a.frame().await;
    b.frame().await;
    first.close().await;
    ports_released(&sdp_a);
    assert!(stop_a.stopped());
    assert!(!stop_b.stopped());
    while b.frames.try_recv().is_ok() {}
    b.frame().await;
    global.store(true, Ordering::Release);
    timeout(DEADLINE, stop_b.revoked()).await.unwrap();
    second.close().await;
    ports_released(&sdp_b);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pli_requests_a_new_idr_before_the_periodic_keyframe() {
    let mut viewer = Viewer::new(None);
    let stop = Cancellation::new(Arc::new(AtomicBool::new(false)));
    let (stream, _) = connect(&viewer, stop, Route::Direct, vec![], Source::TestPattern).await;
    viewer.frame().await;
    timeout(DEADLINE, async {
        while viewer.encoded.recv().await == Some(true) {}
    })
    .await
    .unwrap();

    let requested = Instant::now();
    let event = gst_video::UpstreamForceKeyUnitEvent::builder()
        .all_headers(true)
        .build();
    assert!(viewer.depay.static_pad("sink").unwrap().push_event(event));
    let mut pictures = 0;
    timeout(DEADLINE, async {
        while let Some(keyframe) = viewer.encoded.recv().await {
            if keyframe {
                break;
            }
            pictures += 1;
        }
    })
    .await
    .unwrap();
    assert!(
        pictures < 20,
        "{pictures} predicted frames after PLI in {:?}",
        requested.elapsed()
    );
    stream.close().await;
}

#[cfg(target_os = "linux")]
struct Turn(std::process::Child);

#[cfg(target_os = "linux")]
impl Drop for Turn {
    fn drop(&mut self) {
        if self.0.try_wait().unwrap().is_none() {
            self.0.kill().unwrap();
        }
        self.0.wait().unwrap();
    }
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn relay_gathers_only_turn_candidates_and_decodes_through_coturn() {
    use std::process::{Command, Stdio};
    let ip = IpAddr::V4(std::net::Ipv4Addr::LOCALHOST);
    let socket = UdpSocket::bind(SocketAddr::new(ip, 0)).unwrap();
    let port = socket.local_addr().unwrap().port();
    drop(socket);
    let _turn = Turn(
        Command::new("turnserver")
            .args([
                "-n",
                &format!("--listening-ip={ip}"),
                &format!("--relay-ip={ip}"),
                "--no-multicast-peers",
                "--allow-loopback-peers",
                "--no-cli",
                "--no-tls",
                "--no-dtls",
                "--lt-cred-mech",
                "--realm=yoke.test",
                "--user=viewer:fixture-password",
                "--relay-threads=1",
                "--log-file=stdout",
                "--pidfile=/dev/null",
                "--userdb=:memory:",
                &format!("--listening-port={port}"),
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap(),
    );
    let uri = format!("turn://viewer:fixture-password@{ip}:{port}?transport=udp");
    let servers = vec![IceServer {
        urls: vec![format!("turn:{ip}:{port}?transport=udp")],
        username: "viewer".into(),
        credential: "fixture-password".into(),
    }];
    let mut viewer = Viewer::new(Some((&uri, ip)));
    let stop = Cancellation::new(Arc::new(AtomicBool::new(false)));
    let (stream, sdp) = connect(
        &viewer,
        stop,
        Route::Relay,
        servers,
        Source::TestPatternOn(ip),
    )
    .await;
    assert!(sdp
        .lines()
        .filter(|line| line.starts_with("a=candidate:"))
        .all(|line| line.contains(" typ relay")));
    viewer.frame().await;
    stream.close().await;
    // Coturn disposes the relay socket on its allocation timer after the
    // sender acknowledges Refresh(lifetime=0). Rebind each advertised port.
    let ports = udp_ports(&sdp);
    assert!(!ports.is_empty());
    timeout(Duration::from_secs(4), async {
        loop {
            if ports.iter().all(|port| UdpSocket::bind(port).is_ok()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("TURN allocations retired");
}
