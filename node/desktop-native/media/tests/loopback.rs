use std::env;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio::time::{sleep, timeout};
use webrtc::api::media_engine::MediaEngine;
use webrtc::api::APIBuilder;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication;
use webrtc::rtcp::payload_feedbacks::receiver_estimated_maximum_bitrate::ReceiverEstimatedMaximumBitrate;
use webrtc::rtp::codecs::h264::H264Packet;
use webrtc::rtp::packetizer::Depacketizer;
use webrtc::rtp_transceiver::rtp_codec::RTPCodecType;
use webrtc::rtp_transceiver::rtp_transceiver_direction::RTCRtpTransceiverDirection;
use webrtc::rtp_transceiver::RTCRtpTransceiverInit;
use webrtc::track::track_remote::TrackRemote;
use yoke_media::{answer, Cancellation, Capture, Offer, Stream};

struct Viewer {
    peer: RTCPeerConnection,
    stream: Stream,
    stop: Arc<Cancellation>,
    video: Arc<TrackRemote>,
}

async fn viewer(
    source: Capture,
    emergency: Arc<AtomicBool>,
    (width, height, fps): (u32, u32, u32),
) -> Viewer {
    let mut engine = MediaEngine::default();
    engine.register_default_codecs().unwrap();
    let peer = APIBuilder::new()
        .with_media_engine(engine)
        .build()
        .new_peer_connection(Default::default())
        .await
        .unwrap();
    let (tx, mut rx) = mpsc::channel(1);
    peer.on_track(Box::new(move |track, _, _| {
        let tx = tx.clone();
        Box::pin(async move {
            let _ = tx.send(track).await;
        })
    }));
    peer.add_transceiver_from_kind(
        RTPCodecType::Video,
        Some(RTCRtpTransceiverInit {
            direction: RTCRtpTransceiverDirection::Recvonly,
            send_encodings: Vec::new(),
        }),
    )
    .await
    .unwrap();
    let desc = peer.create_offer(None).await.unwrap();
    let mut complete = peer.gathering_complete_promise().await;
    peer.set_local_description(desc).await.unwrap();
    complete.recv().await;
    let offer: Offer = serde_json::from_value(serde_json::json!({
        "sdp":peer.local_description().await.unwrap().sdp,
        "route":"direct","servers":[],"width":width,"height":height,"fps":fps
    }))
    .unwrap();

    let stop = Cancellation::new(emergency);
    let authorized = Arc::new(AtomicBool::new(false));
    let ready = authorized.clone();
    let capture = Arc::new(move |w, h| {
        assert!(ready.load(Ordering::Acquire), "captured before SDP answer");
        source(w, h)
    });
    let (stream, sdp) = answer(offer, capture, stop.clone()).await.unwrap();
    let answer = RTCSessionDescription::answer(sdp).unwrap();
    let parsed = answer.unmarshal().unwrap();
    assert_eq!(parsed.media_descriptions.len(), 1);
    let video = &parsed.media_descriptions[0];
    assert!(video.has_attribute("sendonly"));
    assert!(video.has_attribute("candidate"));
    assert!(video.has_attribute("end-of-candidates"));
    authorized.store(true, Ordering::Release);
    peer.set_remote_description(answer).await.unwrap();
    let video = timeout(Duration::from_secs(18), rx.recv())
        .await
        .unwrap_or_else(|_| {
            panic!(
                "no track, state={:?}, ice={:?}, stopped={}",
                peer.connection_state(),
                peer.ice_connection_state(),
                stop.stopped()
            )
        })
        .unwrap();
    Viewer {
        peer,
        stream,
        stop,
        video,
    }
}

async fn access_unit(track: &TrackRemote, depacketizer: &mut H264Packet) -> Vec<u8> {
    let mut avc = Vec::new();
    loop {
        let (packet, _) = timeout(Duration::from_secs(5), track.read_rtp())
            .await
            .expect("no RTP")
            .unwrap();
        avc.extend_from_slice(&depacketizer.depacketize(&packet.payload).unwrap());
        if packet.header.marker {
            return avc;
        }
    }
}

async fn decode(track: &TrackRemote) {
    let avc = access_unit(track, &mut H264Packet::default()).await;
    let mut cmd = Command::new(env::var_os("YOKE_FFMPEG").unwrap_or_else(|| "ffmpeg".into()));
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .kill_on_drop(true)
        .args([
            "-loglevel",
            "error",
            "-f",
            "h264",
            "-i",
            "pipe:0",
            "-frames:v",
            "1",
            "-pix_fmt",
            "rgba",
            "-f",
            "rawvideo",
            "pipe:1",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(&avc).await.unwrap();
    let output = timeout(Duration::from_secs(5), child.wait_with_output())
        .await
        .expect("decoder stuck")
        .unwrap();
    assert!(output.status.success());
    assert_eq!(output.stdout.len(), 320 * 180 * 4);
    let pixel = &output.stdout[..4];
    assert!(
        pixel[0] > 240 && pixel[1] < 10 && pixel[2] < 10,
        "{pixel:?}"
    );
}

#[derive(Default)]
struct Source {
    paused: Mutex<bool>,
    ready: Condvar,
    active: AtomicUsize,
    reads: AtomicUsize,
}

impl Source {
    fn read(&self, w: u32, h: u32) -> Result<Vec<u8>, String> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        let lock = self.paused.lock().unwrap();
        if *lock {
            self.active.fetch_add(1, Ordering::SeqCst);
            let (_guard, result) = self
                .ready
                .wait_timeout_while(lock, Duration::from_secs(3), |paused| *paused)
                .unwrap();
            self.active.fetch_sub(1, Ordering::SeqCst);
            assert!(!result.timed_out(), "test did not resume capture");
        }
        Ok([255u8, 0, 0, 255].repeat((w * h) as usize))
    }

    async fn pause(&self, viewers: usize) {
        *self.paused.lock().unwrap() = true;
        wait_for(&self.active, viewers).await;
        // Let packets already in flight drain while every capture is held.
        sleep(Duration::from_millis(55)).await;
    }

    fn resume(&self) {
        *self.paused.lock().unwrap() = false;
        self.ready.notify_all();
    }
}

fn received(track: Arc<TrackRemote>) -> Arc<AtomicUsize> {
    let count = Arc::new(AtomicUsize::new(0));
    let frames = count.clone();
    tokio::spawn(async move {
        while let Ok((packet, _)) = track.read_rtp().await {
            if packet.header.marker {
                frames.fetch_add(1, Ordering::SeqCst);
            }
        }
    });
    count
}

async fn wait_for(counter: &AtomicUsize, minimum: usize) {
    timeout(Duration::from_secs(2), async {
        while counter.load(Ordering::SeqCst) < minimum {
            sleep(Duration::from_millis(4)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_local_viewers_decode_one_source_and_stop_independently() {
    timeout(Duration::from_secs(40), async {
        let source = Arc::new(Source::default());
        let shared = source.clone();
        let capture: Capture = Arc::new(move |w,h| shared.read(w,h));
        let emergency = Arc::new(AtomicBool::new(false));
        let (left, right) = tokio::join!(
            viewer(capture.clone(), emergency.clone(), (320, 180, 15)),
            viewer(capture, emergency.clone(), (320, 180, 15)),
        );
        tokio::join!(decode(&left.video), decode(&right.video));
        let first = received(left.video);
        let second = received(right.video);
        tokio::join!(wait_for(&first,3),wait_for(&second,3));
        source.pause(2).await;
        let stopped = first.load(Ordering::SeqCst);
        let live = second.load(Ordering::SeqCst);
        left.stop.revoke();
        source.resume();
        wait_for(&second, live + 5).await;
        assert_eq!(first.load(Ordering::SeqCst), stopped);
        assert!(!right.stop.stopped());
        source.pause(1).await;
        let last = second.load(Ordering::SeqCst);
        let reads = source.reads.load(Ordering::SeqCst);
        emergency.store(true, Ordering::Release);
        source.resume();
        sleep(Duration::from_millis(400)).await;
        assert_eq!(first.load(Ordering::SeqCst), stopped);
        assert_eq!(second.load(Ordering::SeqCst), last);
        assert_eq!(source.reads.load(Ordering::SeqCst), reads);
        assert!(right.stop.stopped());
        println!("RTP frames before unwatch [{stopped},{live}], before emergency [{stopped},{last}], after [{},{}]", first.load(Ordering::SeqCst), second.load(Ordering::SeqCst));
        drop((left.stream, right.stream));
        left.peer.close().await.unwrap();
        right.peer.close().await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_decoder_loss_restarts_the_gop_when_the_link_is_constrained() {
    let make_picture = |seed: u32| {
        let mut pixel = seed;
        (0..1280 * 720)
            .flat_map(|_| {
                pixel = pixel.wrapping_mul(1664525).wrapping_add(1013904223);
                (pixel | 0xff000000).to_le_bytes()
            })
            .collect::<Vec<_>>()
    };
    let pictures = [make_picture(113), make_picture(503), make_picture(3831)];
    let sequence = AtomicUsize::new(0);
    let source: Capture = Arc::new(move |width, height| {
        assert_eq!((width, height), (1280, 720));
        Ok(pictures[sequence.fetch_add(1, Ordering::Relaxed) % pictures.len()].clone())
    });
    let viewer = viewer(source, Arc::new(AtomicBool::new(false)), (1280, 720, 30)).await;
    let mut depacketizer = H264Packet::default();
    let keyframe = |unit: &[u8]| {
        unit.windows(4)
            .any(|nal| nal[..3] == [0, 0, 1] && nal[3] & 0x1f == 5)
    };
    let first = timeout(
        Duration::from_secs(4),
        access_unit(&viewer.video, &mut depacketizer),
    )
    .await
    .unwrap();
    assert!(keyframe(&first));
    let ssrc = viewer.video.ssrc();
    viewer
        .peer
        .write_rtcp(&[Box::new(ReceiverEstimatedMaximumBitrate {
            sender_ssrc: 1,
            bitrate: 160_000.,
            ssrcs: vec![ssrc],
        })])
        .await
        .unwrap();
    for _ in 0..3 {
        let unit = timeout(
            Duration::from_secs(2),
            access_unit(&viewer.video, &mut depacketizer),
        )
        .await
        .unwrap();
        assert!(
            !keyframe(&unit),
            "Changing the rate must preserve the encoder's current GOP"
        );
    }
    viewer
        .peer
        .write_rtcp(&[Box::new(PictureLossIndication {
            sender_ssrc: 1,
            media_ssrc: ssrc,
        })])
        .await
        .unwrap();
    let recovered = timeout(Duration::from_millis(6500), async {
        loop {
            if keyframe(&access_unit(&viewer.video, &mut depacketizer).await) {
                break;
            }
        }
    })
    .await;
    viewer.stop.revoke();
    viewer.peer.close().await.unwrap();
    assert!(
        recovered.is_ok(),
        "The decoder must receive a recovery keyframe before the stall deadline"
    );
}
