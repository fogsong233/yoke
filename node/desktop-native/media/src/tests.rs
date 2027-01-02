use super::*;
use crate::negotiation::Negotiation;
use crate::pipeline::{AdaptiveFrameGate, FpsTier};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

static CODEC_BLOCKLIST_LOCK: Mutex<()> = Mutex::new(());

struct CodecBlocklistGuard(#[allow(dead_code)] MutexGuard<'static, ()>);

impl Drop for CodecBlocklistGuard {
    fn drop(&mut self) {
        clear_failed_codecs();
    }
}

fn lock_failed_codecs() -> CodecBlocklistGuard {
    let guard = CODEC_BLOCKLIST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    clear_failed_codecs();
    CodecBlocklistGuard(guard)
}

const H264_BASE: &[VideoCodec] = &[
    VideoCodec::H264ConstrainedBaseline,
    VideoCodec::H264Baseline,
];
const ALL_CODECS: &[VideoCodec] = &[
    VideoCodec::Av1,
    VideoCodec::H265,
    VideoCodec::H264High,
    VideoCodec::H264Main,
    VideoCodec::H264ConstrainedBaseline,
    VideoCodec::H264Baseline,
];

fn offer() -> Offer {
    Offer {
        sdp: [
            "v=0",
            "o=- 1856493561455460190 2 IN IP4 127.0.0.1",
            "s=-",
            "t=0 0",
            "m=video 9 UDP/TLS/RTP/SAVPF 97 102",
            "c=IN IP4 0.0.0.0",
            "a=mid:0",
            "a=recvonly",
            "a=rtcp-mux",
            "a=rtpmap:97 VP8/90000",
            "a=rtpmap:102 H264/90000",
            "a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
            "a=rtcp-fb:102 nack",
            "a=rtcp-fb:102 nack pli",
            "a=rtcp-fb:102 transport-cc",
            "a=extmap:3/recvonly http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01",
            "a=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay",
            "a=candidate:1 1 UDP 2122260223 192.0.2.10 50724 typ host generation 0",
            "",
        ].join("\r\n"),
        route: Route::Direct,
        servers: vec![],
        width: 3840,
        height: 2160,
        fps: Some(60),
    }
}

#[test]
fn negotiates_h264_feedback_and_preserves_profile_level_limits() {
    init().unwrap();
    let _guard = lock_failed_codecs();
    let mut offer = offer();
    offer.width = 1920;
    offer.height = 1080;
    let mut video = Video::from_offer(&offer).unwrap();
    let negotiated = Negotiation::new(&offer, &mut video, H264_BASE).unwrap();
    assert_eq!((video.width, video.height, video.fps), (1920, 1080, 60));
    assert_eq!(negotiated.payload, 102);
    assert!(negotiated.nack);
    assert_eq!(negotiated.twcc, Some(3));
    assert_eq!(negotiated.playout_delay, Some(5));
    let caps = negotiated.caps.structure(0).unwrap();
    assert!(caps.get::<bool>("rtcp-fb-nack-pli").unwrap());
    assert!(caps.get::<bool>("rtcp-fb-transport-cc").unwrap());
    assert_eq!(
        caps.get::<&str>("extmap-5").unwrap(),
        "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay"
    );
    assert_eq!(caps.get::<&str>("profile-level-id").unwrap(), "42e01f");

    offer.width = 3840;
    offer.height = 2160;
    offer.sdp = offer
        .sdp
        .replace("level-asymmetry-allowed=1;", "level-asymmetry-allowed=0;");
    let mut symmetric = Video::from_offer(&offer).unwrap();
    Negotiation::new(&offer, &mut symmetric, H264_BASE).unwrap();
    assert_eq!(
        (symmetric.width, symmetric.height, symmetric.fps),
        (1280, 720, 30)
    );
}

#[test]
fn prefers_constrained_baseline_over_baseline_profile() {
    init().unwrap();
    let _guard = lock_failed_codecs();
    let mut offer = offer();
    offer.width = 1920;
    offer.height = 1080;
    offer.sdp = offer
        .sdp
        .replace("m=video 9 UDP/TLS/RTP/SAVPF 97 102", "m=video 9 UDP/TLS/RTP/SAVPF 97 100 102")
        .replace(
            "a=rtpmap:102 H264/90000\r\n",
            "a=rtpmap:100 H264/90000\r\na=fmtp:100 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f\r\na=rtpmap:102 H264/90000\r\n",
        );
    let mut video = Video::from_offer(&offer).unwrap();
    let negotiated = Negotiation::new(&offer, &mut video, H264_BASE).unwrap();
    assert_eq!(negotiated.payload, 102);
    assert_eq!((video.width, video.height, video.fps), (1920, 1080, 60));
}

#[test]
fn preserves_1440p60_and_1600x900p60_under_asymmetric_level_52() {
    init().unwrap();
    let _guard = lock_failed_codecs();
    for (width, height) in [(2560, 1440), (1600, 900)] {
        let mut req = offer();
        req.width = width;
        req.height = height;
        let mut video = Video::from_offer(&req).unwrap();
        Negotiation::new(&req, &mut video, H264_BASE).unwrap();
        assert_eq!((video.width, video.height, video.fps), (width, height, 60));
    }
}

#[test]
fn negotiates_codec_priority_rtx_content_type_and_blocklist_fallback() {
    init().unwrap();
    let _guard = lock_failed_codecs();
    let mut req = offer();
    req.width = 2560;
    req.height = 1440;
    req.sdp = [
        "v=0",
        "o=- 1856493561455460190 2 IN IP4 127.0.0.1",
        "s=-",
        "t=0 0",
        "m=video 9 UDP/TLS/RTP/SAVPF 102 103 108 109 116 118 45 46 49 50",
        "c=IN IP4 0.0.0.0",
        "a=mid:0",
        "a=recvonly",
        "a=rtcp-mux",
        "a=rtpmap:102 H264/90000",
        "a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f",
        "a=rtpmap:103 rtx/90000",
        "a=fmtp:103 apt=102",
        "a=rtpmap:108 H264/90000",
        "a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
        "a=rtpmap:109 rtx/90000",
        "a=fmtp:109 apt=108",
        "a=rtpmap:116 H264/90000",
        "a=fmtp:116 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f",
        "a=rtpmap:118 H264/90000",
        "a=fmtp:118 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f",
        "a=rtpmap:45 AV1/90000",
        "a=fmtp:45 level-idx=5;profile=0;tier=0",
        "a=rtpmap:46 rtx/90000",
        "a=fmtp:46 apt=45",
        "a=rtpmap:49 H265/90000",
        "a=fmtp:49 profile-id=1;level-id=153",
        "a=rtpmap:50 rtx/90000",
        "a=fmtp:50 apt=49",
        "a=rtcp-fb:* nack",
        "a=rtcp-fb:* nack pli",
        "a=rtcp-fb:* transport-cc",
        "a=extmap:4 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01",
        "a=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay",
        "a=extmap:6 http://www.webrtc.org/experiments/rtp-hdrext/video-content-type",
        "a=candidate:1 1 UDP 2122260223 192.0.2.10 50724 typ host generation 0",
        "",
    ]
    .join("\r\n");

    let mut video = Video::from_offer(&req).unwrap();
    let av1 = Negotiation::new(&req, &mut video, ALL_CODECS).unwrap();
    assert_eq!(av1.codec, VideoCodec::Av1);
    assert_eq!(av1.payload, 45);
    assert_eq!(av1.rtx_payload, Some(46));
    assert_eq!(av1.video_content_type, Some(6));
    assert_eq!(av1.playout_delay, Some(5));
    assert_eq!(av1.twcc, Some(4));
    assert_eq!((video.width, video.height, video.fps), (2560, 1440, 60));
    assert_eq!(av1.codec_preferences.size(), 2);
    assert_eq!(
        av1.codec_preferences.structure(1).unwrap().get::<&str>("encoding-name").unwrap(),
        "RTX"
    );

    mark_codec_failed(VideoCodec::Av1);
    let mut video = Video::from_offer(&req).unwrap();
    let h265 = Negotiation::new(&req, &mut video, ALL_CODECS).unwrap();
    assert_eq!(h265.codec, VideoCodec::H265);
    assert_eq!(h265.payload, 49);
    assert_eq!(h265.rtx_payload, Some(50));

    mark_codec_failed(VideoCodec::H265);
    let mut video = Video::from_offer(&req).unwrap();
    let high = Negotiation::new(&req, &mut video, ALL_CODECS).unwrap();
    assert_eq!(high.codec, VideoCodec::H264High);
    assert_eq!(high.payload, 118);

    mark_codec_failed(VideoCodec::H264High);
    let mut video = Video::from_offer(&req).unwrap();
    let main = Negotiation::new(&req, &mut video, ALL_CODECS).unwrap();
    assert_eq!(main.codec, VideoCodec::H264Main);

    mark_codec_failed(VideoCodec::H264Main);
    // Baseline is never blocklisted even if mark_codec_failed is called.
    mark_codec_failed(VideoCodec::H264ConstrainedBaseline);
    mark_codec_failed(VideoCodec::H264Baseline);
    let mut video = Video::from_offer(&req).unwrap();
    let cb = Negotiation::new(&req, &mut video, ALL_CODECS).unwrap();
    assert_eq!(cb.codec, VideoCodec::H264ConstrainedBaseline);
    assert_eq!(cb.payload, 108);
    assert_eq!(cb.rtx_payload, Some(109));
}

#[test]
fn adaptive_frame_gate_uses_hysteresis_without_flapping() {
    let mut gate = AdaptiveFrameGate::new(VideoCodec::H264High);
    let t0 = Instant::now();
    // Brief dip does not drop fps tier.
    assert_eq!(gate.observe(1000, t0), FpsTier::Full);
    assert_eq!(gate.observe(1000, t0 + Duration::from_millis(1900)), FpsTier::Full);
    assert_eq!(gate.observe(1000, t0 + Duration::from_millis(2000)), FpsTier::Half);
    assert_eq!(gate.interval_handle().load(Ordering::Acquire), 33_333_333);
    // Further sustained drop lowers to 20 fps.
    let t1 = t0 + Duration::from_secs(3);
    assert_eq!(gate.observe(500, t1), FpsTier::Half);
    assert_eq!(gate.observe(500, t1 + Duration::from_secs(2)), FpsTier::Low);
    assert_eq!(gate.interval_handle().load(Ordering::Acquire), 50_000_000);
    // Spike shorter than 2.5s does not flap upward.
    let t2 = t1 + Duration::from_secs(3);
    assert_eq!(gate.observe(2200, t2), FpsTier::Low);
    assert_eq!(gate.observe(1200, t2 + Duration::from_secs(1)), FpsTier::Low);
    // Sustained recovery steps straight back to Full when above up_full.
    let t3 = t2 + Duration::from_secs(2);
    assert_eq!(gate.observe(2200, t3), FpsTier::Low);
    assert_eq!(gate.observe(2200, t3 + Duration::from_millis(2500)), FpsTier::Full);
    assert_eq!(gate.tier(), FpsTier::Full);
    assert_eq!(gate.interval_handle().load(Ordering::Acquire), 0);

    // High-efficiency codecs use lower step-down thresholds.
    let mut av1 = AdaptiveFrameGate::new(VideoCodec::Av1);
    assert_eq!(av1.observe(1000, t0), FpsTier::Full);
    assert_eq!(av1.observe(1000, t0 + Duration::from_secs(5)), FpsTier::Full);
    assert_eq!(av1.observe(800, t0 + Duration::from_secs(6)), FpsTier::Full);
    assert_eq!(av1.observe(800, t0 + Duration::from_secs(8)), FpsTier::Half);
}

#[test]
fn accepts_firefox_component_two_candidates_while_enforcing_route_limits() {
    init().unwrap();
    let _guard = lock_failed_codecs();
    let firefox_sdp = [
        "v=0",
        "o=mozilla...THIS_IS_SDPARTA-99.0 452305807460152958 0 IN IP4 0.0.0.0",
        "s=-",
        "t=0 0",
        "m=video 9 UDP/TLS/RTP/SAVPF 126 127 99 100",
        "c=IN IP4 0.0.0.0",
        "a=mid:0",
        "a=recvonly",
        "a=rtcp-mux",
        "a=rtpmap:126 H264/90000",
        "a=fmtp:126 profile-level-id=42e01f;level-asymmetry-allowed=1;packetization-mode=1",
        "a=rtpmap:127 rtx/90000",
        "a=fmtp:127 apt=126",
        "a=rtpmap:99 AV1/90000",
        "a=fmtp:99 profile=0;level-idx=9;tier=0",
        "a=rtpmap:100 rtx/90000",
        "a=fmtp:100 apt=99",
        "a=rtcp-fb:99 nack",
        "a=rtcp-fb:99 nack pli",
        "a=rtcp-fb:99 transport-cc",
        "a=extmap:6/recvonly http://www.webrtc.org/experiments/rtp-hdrext/playout-delay",
        "a=extmap:7 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01",
        "a=candidate:0 1 UDP 2122252543 1a9de73c-f3c8-454b-ba7b-87e6e4037fe1.local 52655 typ host",
        "a=candidate:1 1 TCP 2105524479 1a9de73c-f3c8-454b-ba7b-87e6e4037fe1.local 9 typ host tcptype active",
        "a=candidate:0 2 UDP 2122252542 1a9de73c-f3c8-454b-ba7b-87e6e4037fe1.local 52656 typ host",
        "a=candidate:1 2 TCP 2105524478 1a9de73c-f3c8-454b-ba7b-87e6e4037fe1.local 9 typ host tcptype active",
        "",
    ]
    .join("\r\n");
    let make_req = |sdp: String| Offer {
        sdp,
        route: Route::Direct,
        servers: vec![],
        width: 1920,
        height: 1080,
        fps: Some(60),
    };
    let req = make_req(firefox_sdp.clone());

    let mut video = Video::from_offer(&req).unwrap();
    let negotiated = Negotiation::new(&req, &mut video, ALL_CODECS).unwrap();
    assert_eq!(negotiated.codec, VideoCodec::Av1);
    assert_eq!(negotiated.payload, 99);
    assert_eq!(negotiated.rtx_payload, Some(100));
    assert_eq!(negotiated.playout_delay, Some(6));

    // Component 2 host candidate must still be rejected in Relay mode even when component 1 is relay.
    let mut relay = make_req(
        firefox_sdp
            .replace(
                "a=candidate:0 1 UDP 2122252543 1a9de73c-f3c8-454b-ba7b-87e6e4037fe1.local 52655 typ host",
                "a=candidate:0 1 UDP 2122252543 192.0.2.10 52655 typ relay",
            )
            .replace(
                "a=candidate:1 1 TCP 2105524479 1a9de73c-f3c8-454b-ba7b-87e6e4037fe1.local 9 typ host tcptype active",
                "a=candidate:1 1 UDP 2105524479 192.0.2.10 52657 typ relay",
            ),
    );
    relay.route = Route::Relay;
    relay.servers.push(IceServer {
        urls: vec!["turn:192.0.2.10:3478?transport=udp".into()],
        username: "user".into(),
        credential: "secret".into(),
    });
    let mut video = Video::from_offer(&relay).unwrap();
    assert!(Negotiation::new(&relay, &mut video, ALL_CODECS).is_err());

    // Component 3 candidate must be rejected in Direct mode.
    let mut comp3 = make_req(firefox_sdp.clone());
    comp3.sdp.push_str(
        "a=candidate:2 3 UDP 2122252541 1a9de73c-f3c8-454b-ba7b-87e6e4037fe1.local 52658 typ host\r\n",
    );
    let mut video = Video::from_offer(&comp3).unwrap();
    assert!(Negotiation::new(&comp3, &mut video, ALL_CODECS).is_err());

    // Only component 2 candidates (no component 1) must be rejected.
    let comp2_only = make_req(
        firefox_sdp
            .lines()
            .filter(|line| {
                !line.starts_with("a=candidate:0 1 ") && !line.starts_with("a=candidate:1 1 ")
            })
            .collect::<Vec<_>>()
            .join("\r\n")
            + "\r\n",
    );
    let mut video = Video::from_offer(&comp2_only).unwrap();
    assert!(Negotiation::new(&comp2_only, &mut video, ALL_CODECS).is_err());
}

#[test]
fn validates_both_orientations_and_rejects_invalid_requests() {
    init().unwrap();
    let _guard = lock_failed_codecs();
    let mut offer = offer();
    offer.width = 2160;
    offer.height = 3840;
    offer.sdp = offer
        .sdp
        .replace("level-asymmetry-allowed=1;", "level-asymmetry-allowed=0;");
    let mut video = Video::from_offer(&offer).unwrap();
    Negotiation::new(&offer, &mut video, H264_BASE).unwrap();
    assert_eq!((video.width, video.height, video.fps), (720, 1280, 30));
    offer.width = u32::MAX;
    assert!(Video::from_offer(&offer).is_err());
    offer.width = 2160;
    offer.fps = Some(0);
    assert!(Video::from_offer(&offer).is_err());
}

#[test]
fn route_constraints_apply_to_servers_and_remote_candidates() {
    init().unwrap();
    let _guard = lock_failed_codecs();
    let mut offer = offer();
    let mut video = Video::from_offer(&offer).unwrap();
    let turn = "turn:192.0.2.10:3478?transport=udp";
    offer.servers.push(IceServer {
        urls: vec![turn.into()],
        username: "user".into(),
        credential: "secret".into(),
    });
    assert!(
        Negotiation::new(&offer, &mut video, H264_BASE).is_err(),
        "TURN in Direct"
    );
    offer.route = Route::Relay;
    assert!(
        Negotiation::new(&offer, &mut video, H264_BASE).is_err(),
        "host candidate in Relay"
    );
    offer.sdp = offer.sdp.replace("typ host", "typ relay");
    assert!(Negotiation::new(&offer, &mut video, H264_BASE).is_ok());
    offer.servers[0].urls = vec!["turns:192.0.2.10?transport=udp".into()];
    assert!(Negotiation::new(&offer, &mut video, H264_BASE).is_err());
    offer.servers[0].urls = vec!["stun:192.0.2.10".into()];
    assert!(Negotiation::new(&offer, &mut video, H264_BASE).is_err());
    offer.servers.clear();
    assert!(Negotiation::new(&offer, &mut video, H264_BASE).is_err());
}

#[tokio::test]
async fn revoked_and_rejected_offers_release_the_viewer() {
    let global = Arc::new(AtomicBool::new(false));
    let stop = Cancellation::new(global.clone());
    let mut invalid = offer();
    invalid.sdp.push_str("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n");
    assert!(answer(invalid, Source::TestPattern, stop.clone())
        .await
        .is_err());
    assert!(stop.stopped());
    let next = Cancellation::new(global);
    next.revoke();
    assert!(answer(offer(), Source::TestPattern, next.clone())
        .await
        .is_err());
    assert!(next.stopped());
}
