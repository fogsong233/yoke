use super::*;
use serde_json::json;
use webrtc::peer_connection::policy::ice_transport_policy::RTCIceTransportPolicy;

fn direct() -> Offer {
    serde_json::from_value(json!({
        "route":"direct", "width":1080, "height":1920, "fps":30, "sdp":"",
        "servers":[{"urls":["stun:localhost:3478"]}]
    }))
    .unwrap()
}

#[test]
fn relay_never_silently_uses_direct_ice() {
    let mut offer = direct();
    assert_eq!(
        negotiation::config(&offer).unwrap().ice_transport_policy,
        RTCIceTransportPolicy::All
    );
    offer.route = Route::Relay;
    assert!(negotiation::config(&offer).is_err());
    offer.servers.clear();
    assert!(negotiation::config(&offer).is_err());
    offer.servers.push(IceServer {
        urls: vec![
            "turn:localhost:3478?transport=udp".into(),
            "turns:localhost:5349?transport=tcp".into(),
        ],
        username: "temporary".into(),
        credential: String::new(),
    });
    assert!(negotiation::config(&offer).is_err());
    offer.servers[0].credential = "short-lived".into();
    let config = negotiation::config(&offer).unwrap();
    assert_eq!(config.ice_transport_policy, RTCIceTransportPolicy::Relay);
    assert_eq!(config.ice_servers[0].urls, offer.servers[0].urls);
    assert_eq!(config.ice_servers[0].username, "temporary");
    assert_eq!(config.ice_servers[0].credential, "short-lived");
    offer.route = Route::Direct;
    assert!(negotiation::config(&offer).is_err());
}

#[test]
fn video_bounds_cover_both_orientations_before_allocating() {
    let mut offer = direct();
    assert_eq!(Video::from_offer(&offer).unwrap().max_kbps(), 6500);
    offer.route = Route::Relay;
    assert!(Video::from_offer(&offer).is_err());
    offer.width = 1280;
    offer.height = 720;
    assert!(Video::from_offer(&offer).is_err());
    offer.fps = 15;
    assert_eq!(Video::from_offer(&offer).unwrap().max_kbps(), 1500);
    for width in [0, 317, 1282, u32::MAX] {
        offer.width = width;
        assert!(Video::from_offer(&offer).is_err());
    }
}

#[test]
fn profile_level_caps_keep_portrait_and_landscape_aspect_ratio() {
    let mut video = Video::from_offer(&direct()).unwrap();
    video.fit_level(40);
    assert_eq!((video.width, video.height), (1080, 1920));
    video.fit_level(31);
    assert_eq!((video.width, video.height), (720, 1280));
    video.width = 1440;
    video.height = 1080;
    video.fit_level(31);
    assert_eq!((video.width, video.height), (960, 720));
}

#[tokio::test]
async fn rejected_or_revoked_offer_never_captures_and_releases_the_viewer() {
    for revoked in [false, true] {
        let stop = Arc::new(AtomicBool::new(revoked));
        let capture = Arc::new(|_, _| panic!("unexpected capture"));
        assert!(answer(direct(), capture, stop.clone()).await.is_err());
        assert!(stop.load(Ordering::Acquire));
    }
}
