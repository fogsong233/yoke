use crate::{Offer, Route, Video};
use std::sync::Arc;
use webrtc::api::interceptor_registry::{configure_nack, configure_rtcp_reports};
use webrtc::api::media_engine::{MediaEngine, MIME_TYPE_H264};
use webrtc::api::APIBuilder;
use webrtc::ice::url::{SchemeType, Url};
use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::interceptor::registry::Registry;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::policy::ice_transport_policy::RTCIceTransportPolicy;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtp_transceiver::rtp_codec::{
    RTCRtpCodecCapability, RTCRtpCodecParameters, RTPCodecType,
};
use webrtc::rtp_transceiver::rtp_sender::RTCRtpSender;
use webrtc::rtp_transceiver::rtp_transceiver_direction::RTCRtpTransceiverDirection;
use webrtc::rtp_transceiver::{RTCPFeedback, RTCRtpTransceiverInit, TYPE_RTCP_FB_GOOG_REMB};
use webrtc::track::track_local::track_local_static_sample::TrackLocalStaticSample;

pub(crate) fn config(offer: &Offer) -> Result<RTCConfiguration, String> {
    let policy = match offer.route {
        Route::Direct => RTCIceTransportPolicy::All,
        Route::Relay if offer.servers.is_empty() => return Err("TURN is not configured".into()),
        Route::Relay => RTCIceTransportPolicy::Relay,
    };
    let mut servers = Vec::new();
    for server in &offer.servers {
        if server.urls.is_empty()
            || (offer.route == Route::Relay
                && (server.username.is_empty() || server.credential.is_empty()))
        {
            return Err("Incomplete ICE server configuration".into());
        }
        for url in &server.urls {
            let parsed = Url::parse_url(url).map_err(|_| "Invalid ICE URL")?;
            if !matches!(
                (offer.route, parsed.scheme),
                (Route::Direct, SchemeType::Stun)
                    | (Route::Relay, SchemeType::Turn | SchemeType::Turns)
            ) {
                return Err("ICE server does not match the requested route".into());
            }
        }
        servers.push(RTCIceServer {
            urls: server.urls.clone(),
            username: server.username.clone(),
            credential: server.credential.clone(),
        });
    }
    Ok(RTCConfiguration {
        ice_servers: servers,
        ice_transport_policy: policy,
        ..Default::default()
    })
}

fn codec(
    remote: &RTCSessionDescription,
    output: &mut Video,
) -> Result<RTCRtpCodecParameters, String> {
    let sdp = remote.unmarshal().map_err(|_| "Invalid SDP")?;
    let [video] = sdp.media_descriptions.as_slice() else {
        return Err("Expected a single video track".into());
    };
    if RTPCodecType::from(video.media_name.media.as_str()) != RTPCodecType::Video
        || video.media_name.port.value == 0
        || video.media_name.formats.len() > 128
        || !video.has_attribute("recvonly")
        || video.has_attribute("sendrecv")
        || video.has_attribute("sendonly")
        || video.has_attribute("inactive")
    {
        return Err("Expected a recvonly video offer".into());
    }
    for format in &video.media_name.formats {
        let Some(codec) = format
            .parse()
            .ok()
            .and_then(|pt| sdp.get_codec_for_payload_type(pt).ok())
        else {
            continue;
        };
        if !codec.name.eq_ignore_ascii_case("h264") || codec.clock_rate != 90_000 {
            continue;
        }
        let params: std::collections::HashMap<_, _> = codec
            .fmtp
            .split(';')
            .filter_map(|p| p.trim().split_once('='))
            .collect();
        if params.get("packetization-mode") != Some(&"1") {
            continue;
        }
        let Some(profile) = params
            .get("profile-level-id")
            .filter(|p| p.len() == 6)
            .and_then(|p| u32::from_str_radix(p, 16).ok())
        else {
            continue;
        };
        let level = profile as u8;
        if !matches!(profile >> 8, 0x42e0 | 0x42c0 | 0x4200) || level < 30 {
            continue;
        }
        output.fit_level(level);
        return Ok(RTCRtpCodecParameters {
            payload_type: codec.payload_type,
            capability: RTCRtpCodecCapability {
                mime_type: MIME_TYPE_H264.into(),
                clock_rate: 90_000,
                sdp_fmtp_line: codec.fmtp,
                rtcp_feedback: vec![
                    RTCPFeedback {
                        typ: TYPE_RTCP_FB_GOOG_REMB.into(),
                        ..Default::default()
                    },
                    RTCPFeedback {
                        typ: "ccm".into(),
                        parameter: "fir".into(),
                    },
                    RTCPFeedback {
                        typ: "nack".into(),
                        parameter: "pli".into(),
                    },
                ],
                ..Default::default()
            },
            ..Default::default()
        });
    }
    Err("H.264 baseline video with packetization-mode=1 is required".into())
}

pub(crate) struct Peer {
    pub connection: RTCPeerConnection,
    pub track: Arc<TrackLocalStaticSample>,
}

impl Peer {
    pub async fn new(
        remote: &RTCSessionDescription,
        config: RTCConfiguration,
        output: &mut Video,
    ) -> Result<Self, String> {
        let codec = codec(remote, output)?;
        let track = Arc::new(TrackLocalStaticSample::new(
            codec.capability.clone(),
            "screen".into(),
            "desktop".into(),
        ));
        let mut engine = MediaEngine::default();
        engine
            .register_codec(codec, RTPCodecType::Video)
            .map_err(|e| e.to_string())?;
        let registry = configure_rtcp_reports(configure_nack(Registry::new(), &mut engine));
        let api = APIBuilder::new()
            .with_media_engine(engine)
            .with_interceptor_registry(registry)
            .build();
        let connection = api
            .new_peer_connection(config)
            .await
            .map_err(|_| "Unable to create desktop peer")?;
        Ok(Self { connection, track })
    }

    pub async fn describe(
        &self,
        remote: RTCSessionDescription,
    ) -> Result<(String, Arc<RTCRtpSender>), String> {
        let peer = &self.connection;
        let transceiver = peer
            .add_transceiver_from_track(
                self.track.clone(),
                Some(RTCRtpTransceiverInit {
                    direction: RTCRtpTransceiverDirection::Sendonly,
                    send_encodings: vec![],
                }),
            )
            .await
            .map_err(|e| e.to_string())?;
        peer.set_remote_description(remote)
            .await
            .map_err(|_| "Rejected desktop video offer")?;
        let answer = peer.create_answer(None).await.map_err(|e| e.to_string())?;
        let mut complete = peer.gathering_complete_promise().await;
        peer.set_local_description(answer)
            .await
            .map_err(|e| e.to_string())?;
        complete.recv().await;
        let local = peer
            .local_description()
            .await
            .ok_or("Missing desktop answer")?;
        let sdp = local.unmarshal().map_err(|_| "Invalid desktop answer")?;
        let [video] = sdp.media_descriptions.as_slice() else {
            return Err("Missing video track".into());
        };
        if !video.has_attribute("sendonly")
            || !video.attributes.iter().any(|a| a.is_ice_candidate())
        {
            return Err("No sendonly video path available".into());
        }
        Ok((local.sdp, transceiver.sender().await))
    }
}
