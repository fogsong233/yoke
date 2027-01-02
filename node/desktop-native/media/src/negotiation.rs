use crate::{is_codec_failed, Offer, Route, Video, VideoCodec};
use gst::{glib, prelude::*};
use gst_sdp::{SDPMediaRef, SDPMessage};
use gst_webrtc::{WebRTCICETransportPolicy, WebRTCSDPType, WebRTCSessionDescription};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use std::collections::HashMap;
use url::Url;

const TWCC: &str = "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01";
const PLAYOUT_DELAY: &str = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay";
const VIDEO_CONTENT_TYPE: &str = "http://www.webrtc.org/experiments/rtp-hdrext/video-content-type";

#[derive(Debug)]
enum Server {
    Stun(Url),
    Turn(Url),
}

fn servers(offer: &Offer) -> Result<Vec<Server>, String> {
    let mut servers = Vec::new();
    for server in &offer.servers {
        if server.urls.is_empty()
            || (offer.route == Route::Relay
                && (server.username.is_empty() || server.credential.is_empty()))
        {
            return Err("Incomplete ICE server configuration".into());
        }
        for raw in &server.urls {
            // WebRTC uses an opaque ICE URI. libnice's GStreamer wrapper takes
            // a hierarchical URI, with TURN credentials in percent-encoded userinfo.
            let (scheme, address) = raw.split_once(':').ok_or("Invalid ICE URL")?;
            let scheme = scheme.to_ascii_lowercase();
            if address.is_empty()
                || address.contains(['/', '#', '@', '\\'])
                || address.chars().any(char::is_whitespace)
            {
                return Err("Invalid ICE URL".into());
            }
            let mut uri =
                Url::parse(&format!("{scheme}://{address}")).map_err(|_| "Invalid ICE URL")?;
            if !uri.has_host() || uri.port() == Some(0) {
                return Err("Invalid ICE server address".into());
            }
            let transport = uri.query();
            let parsed = match (offer.route, scheme.as_str()) {
                (Route::Direct, "stun") if transport.is_none() => Server::Stun(uri),
                (Route::Relay, "turn")
                    if matches!(transport, None | Some("transport=tcp" | "transport=udp")) =>
                {
                    turn(uri, server)?
                }
                (Route::Relay, "turns") if matches!(transport, None | Some("transport=tcp")) => {
                    // An unqualified TURNS URI always uses TLS over TCP.
                    uri.set_query(Some("transport=tcp"));
                    turn(uri, server)?
                }
                _ => return Err("ICE server does not match the requested route".into()),
            };
            servers.push(parsed);
        }
    }
    if offer.route == Route::Relay && servers.is_empty() {
        return Err("TURN is not configured".into());
    }
    Ok(servers)
}

fn turn(mut uri: Url, server: &crate::IceServer) -> Result<Server, String> {
    uri.set_username(&utf8_percent_encode(&server.username, NON_ALPHANUMERIC).to_string())
        .map_err(|_| "Invalid TURN username")?;
    uri.set_password(Some(
        &utf8_percent_encode(&server.credential, NON_ALPHANUMERIC).to_string(),
    ))
    .map_err(|_| "Invalid TURN credential")?;
    Ok(Server::Turn(uri))
}

fn video_media(sdp: &gst_sdp::SDPMessageRef) -> Result<&SDPMediaRef, String> {
    let mut media = sdp.medias();
    let video = media.next().ok_or("Missing video track")?;
    if media.next().is_some()
        || video.media() != Some("video")
        || video.port() == 0
        || video.proto() != Some("UDP/TLS/RTP/SAVPF")
        || video.formats_len() > 128
    {
        return Err("Expected a single active WebRTC video track".into());
    }
    Ok(video)
}

fn direction(media: &SDPMediaRef, expected: &str) -> bool {
    media
        .attributes()
        .filter(|a| matches!(a.key(), "sendonly" | "recvonly" | "sendrecv" | "inactive"))
        .map(|a| a.key())
        .eq([expected])
}

fn candidates(media: &SDPMediaRef, route: Route) -> Result<bool, String> {
    let mut found = false;
    let mut reflexive = false;
    for candidate in media.attributes().filter(|a| a.key() == "candidate") {
        // RFC 8839 candidate-attribute: foundation component transport
        // priority address port "typ" candidate-type, followed by extensions.
        let fields: Vec<_> = candidate
            .value()
            .unwrap_or_default()
            .split_ascii_whitespace()
            .take(8)
            .collect();
        match (route, fields.as_slice()) {
            (Route::Relay, [_, "1" | "2", _, _, _, _, "typ", "relay"])
            | (Route::Direct, [_, "1" | "2", _, _, _, _, "typ", "host" | "srflx" | "prflx"]) => {
                if fields[1] == "1" {
                    found = true;
                    reflexive |= fields[7] == "srflx";
                }
            }
            _ => return Err("ICE candidate does not match the requested route".into()),
        }
    }
    if found {
        Ok(reflexive)
    } else {
        Err("No ICE candidate for the requested route".into())
    }
}

pub(crate) struct LocalDescription {
    pub sdp: String,
    pub reflexive: bool,
}

pub(crate) struct Negotiation {
    pub remote: WebRTCSessionDescription,
    pub codec: VideoCodec,
    pub caps: gst::Caps,
    pub codec_preferences: gst::Caps,
    pub payload: u8,
    #[cfg(test)]
    pub rtx_payload: Option<u8>,
    pub twcc: Option<u32>,
    pub playout_delay: Option<u8>,
    pub video_content_type: Option<u8>,
    pub nack: bool,
    servers: Vec<Server>,
    route: Route,
}

fn parse_fmtp_params<'a>(media: &'a SDPMediaRef, format: &str) -> HashMap<&'a str, &'a str> {
    media
        .attributes()
        .filter(|a| a.key() == "fmtp")
        .filter_map(|a| a.value()?.split_once(' '))
        .find_map(|(pt, fmtp)| (pt == format).then_some(fmtp))
        .map(|fmtp| {
            fmtp.split(';')
                .filter_map(|p| p.split_once('='))
                .map(|(key, value)| (key.trim(), value.trim()))
                .collect()
        })
        .unwrap_or_default()
}

struct Candidate<'a> {
    codec: VideoCodec,
    payload: u8,
    h264_profile: Option<&'a str>,
    h264_level: u8,
    h264_asymmetric: bool,
    fmtp_params: HashMap<&'a str, &'a str>,
}

impl Negotiation {
    pub fn new(
        offer: &Offer,
        video: &mut Video,
        available_codecs: &[VideoCodec],
    ) -> Result<Self, String> {
        let servers = servers(offer)?;
        let sdp =
            SDPMessage::parse_buffer(offer.sdp.as_bytes()).map_err(|_| "Invalid desktop SDP")?;
        let media = video_media(&sdp)?;
        if !direction(media, "recvonly") {
            return Err("Expected a recvonly video offer".into());
        }
        candidates(media, offer.route)?;

        let rtpmap: HashMap<&str, &str> = media
            .attributes()
            .filter(|a| a.key() == "rtpmap")
            .filter_map(|a| a.value()?.split_once(' '))
            .map(|(pt, codec)| (pt, codec.trim()))
            .collect();

        let mut rtx_for_apt = HashMap::<u8, u8>::new();
        for format in media.formats() {
            let Some(rtx_pt) = format
                .parse::<u8>()
                .ok()
                .filter(|pt| matches!(pt, 35..=63 | 96..=127))
            else {
                continue;
            };
            let Some(encoding) = rtpmap.get(format) else {
                continue;
            };
            if !encoding.eq_ignore_ascii_case("rtx/90000") {
                continue;
            }
            let params = parse_fmtp_params(media, format);
            if let Some(apt) = params.get("apt").and_then(|v| v.parse::<u8>().ok()) {
                rtx_for_apt.entry(apt).or_insert(rtx_pt);
            }
        }

        let mut best: Option<Candidate<'_>> = None;
        for format in media.formats() {
            let Some(payload) = format
                .parse::<u8>()
                .ok()
                // RFC 5761 reserves 64–95 for RTCP demultiplexing. Dynamic
                // payloads can also be assigned in the unassigned 35–63 range.
                .filter(|pt| matches!(pt, 35..=63 | 96..=127))
            else {
                continue;
            };
            let Some(encoding) = rtpmap.get(format) else {
                continue;
            };
            let params = parse_fmtp_params(media, format);
            let candidate = if encoding.eq_ignore_ascii_case("AV1/90000") {
                if params.get("profile").is_some_and(|p| *p != "0") {
                    continue;
                }
                Candidate {
                    codec: VideoCodec::Av1,
                    payload,
                    h264_profile: None,
                    h264_level: 0,
                    h264_asymmetric: false,
                    fmtp_params: params,
                }
            } else if encoding.eq_ignore_ascii_case("H265/90000") {
                if params.get("profile-id").is_some_and(|p| *p != "1") {
                    continue;
                }
                Candidate {
                    codec: VideoCodec::H265,
                    payload,
                    h264_profile: None,
                    h264_level: 0,
                    h264_asymmetric: false,
                    fmtp_params: params,
                }
            } else if encoding.eq_ignore_ascii_case("H264/90000") {
                let Some(profile) = params.get("profile-level-id").copied() else {
                    continue;
                };
                let Ok(level) = u32::from_str_radix(profile, 16) else {
                    continue;
                };
                if profile.len() != 6
                    || (level as u8) < 30
                    || params.get("packetization-mode") != Some(&"1")
                {
                    continue;
                }
                let codec = match level >> 8 {
                    0x6400 | 0x640c => VideoCodec::H264High,
                    0x4d00 | 0x4d40 => VideoCodec::H264Main,
                    0x42e0 | 0x42c0 => VideoCodec::H264ConstrainedBaseline,
                    0x4200 => VideoCodec::H264Baseline,
                    _ => continue,
                };
                let asymmetric = params.get("level-asymmetry-allowed") == Some(&"1");
                Candidate {
                    codec,
                    payload,
                    h264_profile: Some(profile),
                    h264_level: level as u8,
                    h264_asymmetric: asymmetric,
                    fmtp_params: params,
                }
            } else {
                continue;
            };
            if !available_codecs.contains(&candidate.codec) || is_codec_failed(candidate.codec) {
                continue;
            }
            if best
                .as_ref()
                .is_none_or(|prev| candidate.codec.rank() < prev.codec.rank())
            {
                best = Some(candidate);
            }
        }
        let chosen = best.ok_or("No mutually supported video codec is available")?;
        match chosen.codec {
            VideoCodec::Av1 | VideoCodec::H265 => {
                // Keep 1440p60/4K60 untouched even when Chromium sends placeholder level-idx=5.
                video.width = (video.width & !1).max(2);
                video.height = (video.height & !1).max(2);
            }
            _ => {
                // RFC 6184: when level-asymmetry-allowed=1, the sender may exceed the
                // receiver's offered decode level (up to Level 5.2 = 1080p60/4K60 here).
                video.fit_level(if chosen.h264_asymmetric {
                    52
                } else {
                    chosen.h264_level
                });
            }
        }

        let payload = chosen.payload;
        let pt = payload.to_string();
        let feedback = |wanted| {
            media
                .attributes()
                .filter(|a| a.key() == "rtcp-fb")
                .filter_map(|a| a.value()?.split_once(' '))
                .any(|(id, name)| (id == "*" || id == pt) && name.trim() == wanted)
        };
        let extmap_id = |uri: &str, max_id: u32| {
            media
                .attributes()
                .chain(sdp.attributes())
                .filter(|a| a.key() == "extmap")
                .filter_map(|a| a.value())
                .find_map(|mapping| {
                    let mut fields = mapping.split_ascii_whitespace();
                    let id = fields.next()?;
                    if fields.next()? != uri {
                        return None;
                    }
                    let (id, direction) = id.split_once('/').unwrap_or((id, "sendrecv"));
                    if !matches!(direction, "sendrecv" | "recvonly") {
                        return None;
                    }
                    id.parse::<u32>()
                        .ok()
                        .filter(|id| (1..=max_id).contains(id))
                })
        };
        let twcc = feedback("transport-cc")
            .then(|| extmap_id(TWCC, 255))
            .flatten();
        let playout_delay = extmap_id(PLAYOUT_DELAY, 14).map(|id| id as u8);
        let video_content_type = extmap_id(VIDEO_CONTENT_TYPE, 14).map(|id| id as u8);
        let nack = feedback("nack");
        let rtx_payload = nack.then(|| rtx_for_apt.get(&payload).copied()).flatten();
        let mut caps = gst::Caps::builder("application/x-rtp")
            .field("media", "video")
            .field("encoding-name", chosen.codec.encoding_name())
            .field("clock-rate", 90_000i32)
            .field("payload", i32::from(payload))
            .field_if("rtcp-fb-nack", true, nack)
            .field_if("rtcp-fb-nack-pli", true, feedback("nack pli"))
            .field_if("rtcp-fb-ccm-fir", true, feedback("ccm fir"))
            .field_if("rtcp-fb-transport-cc", true, twcc.is_some())
            .build();
        {
            let structure = caps.get_mut().unwrap().structure_mut(0).unwrap();
            match chosen.codec {
                VideoCodec::Av1 => {
                    for key in ["profile", "level-idx", "tier"] {
                        if let Some(value) = chosen.fmtp_params.get(key) {
                            structure.set(key, *value);
                        }
                    }
                }
                VideoCodec::H265 => {
                    for key in ["profile-id", "level-id", "tier-flag", "tx-mode"] {
                        if let Some(value) = chosen.fmtp_params.get(key) {
                            structure.set(key, *value);
                        }
                    }
                }
                _ => {
                    structure.set("packetization-mode", "1");
                    if let Some(profile) = chosen.h264_profile {
                        structure.set("profile-level-id", profile);
                    }
                    structure.set("level-asymmetry-allowed", "1");
                }
            }
            if let Some(id) = twcc {
                structure.set(format!("extmap-{id}"), TWCC);
            }
            if let Some(id) = playout_delay {
                structure.set(format!("extmap-{id}"), PLAYOUT_DELAY);
            }
            if let Some(id) = video_content_type {
                structure.set(format!("extmap-{id}"), VIDEO_CONTENT_TYPE);
            }
        }
        let mut codec_preferences = caps.clone();
        if let Some(rtx_pt) = rtx_payload {
            if let Some(rtx_caps) = media.caps_from_media(i32::from(rtx_pt)) {
                if let Some(structure) = rtx_caps.structure(0) {
                    codec_preferences
                        .make_mut()
                        .append_structure(structure.to_owned());
                }
            }
        }
        let codec = chosen.codec;
        drop(chosen);
        Ok(Self {
            remote: WebRTCSessionDescription::new(WebRTCSDPType::Offer, sdp),
            codec,
            caps,
            codec_preferences,
            payload,
            #[cfg(test)]
            rtx_payload,
            twcc,
            playout_delay,
            video_content_type,
            nack,
            servers,
            route: offer.route,
        })
    }

    pub fn stun_servers(&self) -> Vec<Option<&str>> {
        let mut stun: Vec<_> = self
            .servers
            .iter()
            .filter_map(|server| match server {
                Server::Stun(uri) => Some(Some(uri.as_str())),
                Server::Turn(_) => None,
            })
            .collect();
        if stun.is_empty() {
            stun.push(None);
        }
        stun
    }

    pub fn configure(&self, peer: &gst::Element, stun: Option<&str>) -> Result<(), String> {
        peer.set_property(
            "ice-transport-policy",
            match self.route {
                Route::Direct => WebRTCICETransportPolicy::All,
                Route::Relay => WebRTCICETransportPolicy::Relay,
            },
        );
        if let Some(uri) = stun {
            peer.set_property("stun-server", uri);
        }
        for server in &self.servers {
            if let Server::Turn(uri) = server {
                if !peer.emit_by_name::<bool>("add-turn-server", &[&uri.as_str()]) {
                    return Err("Unable to configure TURN".into());
                }
            }
        }
        Ok(())
    }

    pub fn answer(&self, local: &WebRTCSessionDescription) -> Result<LocalDescription, String> {
        let sdp = local.sdp();
        let video = video_media(&sdp)?;
        if !direction(video, "sendonly") {
            return Err("No sendonly video path available".into());
        }
        let reflexive = candidates(video, self.route)?;
        let sdp = sdp.as_text().map_err(|e| e.to_string())?;
        Ok(LocalDescription { sdp, reflexive })
    }
}

pub(crate) fn install_twcc(pay: &gst::Element, id: u32) -> Result<(), String> {
    use gst_rtp::prelude::*;
    let extension = gst_rtp::RTPHeaderExtension::create_from_uri(TWCC)
        .ok_or("GStreamer TWCC header extension unavailable")?;
    extension.set_id(id);
    pay.emit_by_name::<()>("add-extension", &[&extension]);
    Ok(())
}

pub(crate) fn description_action(
    peer: &gst::Element,
    signal: &'static str,
    args: &[&dyn glib::value::ToValue],
) -> impl std::future::Future<Output = Result<Option<gst::promise::PromiseReply>, String>> + Send {
    let (promise, wait) = gst::Promise::new_future();
    let mut arguments = args.to_vec();
    arguments.push(&promise);
    peer.emit_by_name::<()>(signal, &arguments);
    async move {
        let reply = wait.await.map_err(|e| format!("{signal}: {e:?}"))?;
        if let Some(error) = reply
            .as_ref()
            .and_then(|s| s.get::<glib::Error>("error").ok())
        {
            return Err(format!("{signal}: {error}"));
        }
        Ok(reply)
    }
}
