use std::env;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio::time::{sleep, timeout};
use webrtc::api::media_engine::MediaEngine;
use webrtc::api::APIBuilder;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtp::codecs::h264::H264Packet;
use webrtc::rtp::packetizer::Depacketizer;
use webrtc::rtp_transceiver::rtp_codec::RTPCodecType;
use webrtc::rtp_transceiver::rtp_transceiver_direction::RTCRtpTransceiverDirection;
use webrtc::rtp_transceiver::RTCRtpTransceiverInit;
use webrtc::track::track_remote::TrackRemote;
use yoke_media::{answer, Offer, Stream};

struct Viewer {
    peer: RTCPeerConnection,
    stream: Stream,
    stop: Arc<AtomicBool>,
    captures: Arc<AtomicUsize>,
    video: Arc<TrackRemote>,
}

async fn viewer() -> Viewer {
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
        "route":"direct","servers":[],"width":320,"height":180,"fps":15
    }))
    .unwrap();

    let stop = Arc::new(AtomicBool::new(false));
    let captures = Arc::new(AtomicUsize::new(0));
    let count = captures.clone();
    let capture = Arc::new(move |w, h| {
        count.fetch_add(1, Ordering::SeqCst);
        Ok([255u8, 0, 0, 255].repeat((w * h) as usize))
    });
    let (stream, sdp) = answer(offer, capture, stop.clone()).await.unwrap();
    assert_eq!(captures.load(Ordering::SeqCst), 0);
    let answer = RTCSessionDescription::answer(sdp).unwrap();
    let parsed = answer.unmarshal().unwrap();
    assert_eq!(parsed.media_descriptions.len(), 1);
    let video = &parsed.media_descriptions[0];
    assert!(video.has_attribute("sendonly"));
    assert!(video.has_attribute("candidate"));
    assert!(video.has_attribute("end-of-candidates"));
    peer.set_remote_description(answer).await.unwrap();
    let video = timeout(Duration::from_secs(18), rx.recv())
        .await
        .unwrap_or_else(|_| {
            panic!(
                "no track, state={:?}, ice={:?}, captures={}, stopped={}",
                peer.connection_state(),
                peer.ice_connection_state(),
                captures.load(Ordering::SeqCst),
                stop.load(Ordering::Acquire)
            )
        })
        .unwrap();
    Viewer {
        peer,
        stream,
        stop,
        captures,
        video,
    }
}

async fn decode(track: &TrackRemote) {
    let mut avc = Vec::new();
    let mut depacketizer = H264Packet::default();
    loop {
        let (packet, _) = timeout(Duration::from_secs(5), track.read_rtp())
            .await
            .expect("no RTP")
            .unwrap();
        avc.extend_from_slice(&depacketizer.depacketize(&packet.payload).unwrap());
        if packet.header.marker {
            break;
        }
    }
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_local_viewers_decode_and_stop_independently() {
    timeout(Duration::from_secs(40), async {
        let (left, right) = tokio::join!(viewer(), viewer());
        tokio::join!(decode(&left.video), decode(&right.video));
        left.stop.store(true, Ordering::Release);
        sleep(Duration::from_millis(100)).await;
        let paused = left.captures.load(Ordering::SeqCst);
        let active = right.captures.load(Ordering::SeqCst);
        sleep(Duration::from_millis(350)).await;
        assert_eq!(paused, left.captures.load(Ordering::SeqCst));
        assert!(right.captures.load(Ordering::SeqCst) > active);
        drop(right.stream);
        assert!(right.stop.load(Ordering::Acquire));
        sleep(Duration::from_millis(100)).await;
        let count = right.captures.load(Ordering::SeqCst);
        sleep(Duration::from_millis(150)).await;
        assert_eq!(count, right.captures.load(Ordering::SeqCst));
        left.peer.close().await.unwrap();
        right.peer.close().await.unwrap();
    })
    .await
    .unwrap();
}
