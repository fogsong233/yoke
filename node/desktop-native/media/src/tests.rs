use super::*;
use crate::negotiation::Negotiation;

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
    let offer = offer();
    let mut video = Video::from_offer(&offer).unwrap();
    let negotiated = Negotiation::new(&offer, &mut video).unwrap();
    assert_eq!((video.width, video.height, video.fps), (1280, 720, 30));
    assert_eq!(negotiated.payload, 102);
    assert!(negotiated.nack);
    assert_eq!(negotiated.twcc, Some(3));
    let caps = negotiated.caps.structure(0).unwrap();
    assert!(caps.get::<bool>("rtcp-fb-nack-pli").unwrap());
    assert!(caps.get::<bool>("rtcp-fb-transport-cc").unwrap());
    assert_eq!(caps.get::<&str>("profile-level-id").unwrap(), "42e01f");
}

#[test]
fn validates_both_orientations_and_rejects_invalid_requests() {
    init().unwrap();
    let mut offer = offer();
    offer.width = 2160;
    offer.height = 3840;
    let mut video = Video::from_offer(&offer).unwrap();
    Negotiation::new(&offer, &mut video).unwrap();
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
    let mut offer = offer();
    let mut video = Video::from_offer(&offer).unwrap();
    let turn = "turn:192.0.2.10:3478?transport=udp";
    offer.servers.push(IceServer {
        urls: vec![turn.into()],
        username: "user".into(),
        credential: "secret".into(),
    });
    assert!(
        Negotiation::new(&offer, &mut video).is_err(),
        "TURN in Direct"
    );
    offer.route = Route::Relay;
    assert!(
        Negotiation::new(&offer, &mut video).is_err(),
        "host candidate in Relay"
    );
    offer.sdp = offer.sdp.replace("typ host", "typ relay");
    assert!(Negotiation::new(&offer, &mut video).is_ok());
    offer.servers[0].urls = vec!["turns:192.0.2.10?transport=udp".into()];
    assert!(Negotiation::new(&offer, &mut video).is_err());
    offer.servers[0].urls = vec!["stun:192.0.2.10".into()];
    assert!(Negotiation::new(&offer, &mut video).is_err());
    offer.servers.clear();
    assert!(Negotiation::new(&offer, &mut video).is_err());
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
