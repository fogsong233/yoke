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

#[tokio::test]
async fn disconnected_peer_can_recover_but_failure_and_timeout_are_terminal() {
    let (tx, mut states) = watch::channel(State::Connected);
    assert!(connected(&mut states, RECONNECT_GRACE).await);
    tx.send(State::Disconnected).unwrap();
    let reconnect = async {
        sleep(Duration::from_millis(20)).await;
        tx.send(State::Connecting).unwrap();
        tokio::task::yield_now().await;
        tx.send(State::Connected).unwrap();
    };
    let (resumed, ()) = tokio::join!(connected(&mut states, RECONNECT_GRACE), reconnect);
    assert!(resumed);
    tx.send(State::Disconnected).unwrap();
    assert!(!connected(&mut states, Duration::from_millis(10)).await);
    for terminal in [State::Failed, State::Closed] {
        tx.send(terminal).unwrap();
        let result = timeout(
            Duration::from_millis(100),
            connected(&mut states, RECONNECT_GRACE),
        )
        .await;
        assert_eq!(result.unwrap(), false);
    }
}

#[tokio::test]
async fn revocation_interrupts_the_reconnect_wait() {
    let (_tx, mut states) = watch::channel(State::Disconnected);
    let stop = Cancellation::new(Arc::new(AtomicBool::new(false)));
    let wait = async {
        tokio::select! {
            _ = stop.revoked() => {},
            _ = connected(&mut states, RECONNECT_GRACE) => panic!("ignored revocation"),
        }
    };
    let revoke = async {
        tokio::task::yield_now().await;
        stop.revoke();
    };
    let (result, ()) = tokio::join!(timeout(Duration::from_millis(250), wait), revoke);
    result.unwrap();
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
    assert_eq!(Video::from_offer(&offer).unwrap().max_kbps(), 7776);
    offer.route = Route::Relay;
    assert_eq!(Video::from_offer(&offer).unwrap().fps, 30);
    offer.width = 1280;
    offer.height = 720;
    assert_eq!(Video::from_offer(&offer).unwrap().fps, 30);
    offer.fps = Some(15);
    assert_eq!(Video::from_offer(&offer).unwrap().max_kbps(), 1728);
    for width in [317, 1282, 16384] {
        offer.width = width;
        let mut output = Video::from_offer(&offer).unwrap();
        output.fit_level(40);
        assert!(output.width.div_ceil(16) * output.height.div_ceil(16) <= 8192);
        assert_eq!((output.width % 2, output.height % 2), (0, 0));
    }
    for width in [0, 1, 16385, u32::MAX] {
        offer.width = width;
        assert!(Video::from_offer(&offer).is_err());
    }
}

#[test]
fn profile_level_caps_keep_portrait_and_landscape_aspect_ratio() {
    for (width, height, expected) in [
        (1920, 1980, (944, 974)),
        (1980, 1920, (974, 944)),
        (3841, 2161, (1280, 720)),
    ] {
        let mut offer = direct();
        offer.width = width;
        offer.height = height;
        let mut output = Video::from_offer(&offer).unwrap();
        output.fit_level(31);
        assert_eq!((output.width, output.height), expected);
        assert!((output.width * height).abs_diff(output.height * width) <= 2 * width.max(height));
    }
    let mut video = Video::from_offer(&direct()).unwrap();
    video.fit_level(40);
    assert_eq!((video.width, video.height), (1080, 1920));
    video.fit_level(31);
    assert_eq!((video.width, video.height), (720, 1280));
    video.width = 1440;
    video.height = 1080;
    video.fit_level(31);
    assert_eq!((video.width, video.height), (1104, 828));
}

#[tokio::test]
async fn rejected_or_revoked_offer_never_captures_and_releases_the_viewer() {
    for revoked in [false, true] {
        let stop = Cancellation::new(Arc::new(AtomicBool::new(revoked)));
        let capture = Arc::new(|_, _| panic!("unexpected capture"));
        assert!(answer(direct(), capture, stop.clone()).await.is_err());
        assert!(stop.stopped());
    }
}

#[tokio::test]
async fn cancellation_after_encode_or_during_send_suppresses_the_frame() {
    for global in [false, true] {
        for queued in [false, true] {
            let emergency = Arc::new(AtomicBool::new(false));
            let stop = Cancellation::new(emergency.clone());
            let cancel = || {
                if global {
                    emergency.store(true, Ordering::Release)
                } else {
                    stop.revoke()
                }
            };
            if !queued {
                cancel();
            }
            let mut polls = 0;
            let write = poll_fn(|cx| {
                polls += 1;
                if polls == 1 && queued {
                    cancel();
                    cx.waker().wake_by_ref();
                    Poll::Pending
                } else {
                    Poll::Ready(())
                }
            });
            assert_eq!(stop.send_if_live(write).await, None);
            assert_eq!(polls, u8::from(queued));
        }
    }
}

#[test]
fn dropping_a_stream_cancels_only_its_own_viewer() {
    let emergency = Arc::new(AtomicBool::new(false));
    let stop = Cancellation::new(emergency.clone());
    drop(Stream { stop: stop.clone() });
    assert!(stop.stopped());
    assert!(!emergency.load(Ordering::Acquire));
}
