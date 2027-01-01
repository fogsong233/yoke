use crate::{Offer, Route, Video};
use gst::{glib, prelude::*};
use gst_sdp::{SDPMediaRef, SDPMessage};
use gst_webrtc::{WebRTCICETransportPolicy, WebRTCSDPType, WebRTCSessionDescription};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use url::Url;

const TWCC: &str = "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01";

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
            (Route::Relay, [_, "1", _, _, _, _, "typ", "relay"])
            | (Route::Direct, [_, "1", _, _, _, _, "typ", "host" | "srflx" | "prflx"]) => {
                found = true;
                reflexive |= fields[7] == "srflx";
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
    pub caps: gst::Caps,
    pub payload: u8,
    pub twcc: Option<u32>,
    pub nack: bool,
    servers: Vec<Server>,
    route: Route,
}

impl Negotiation {
    pub fn new(offer: &Offer, video: &mut Video) -> Result<Self, String> {
        let servers = servers(offer)?;
        let sdp =
            SDPMessage::parse_buffer(offer.sdp.as_bytes()).map_err(|_| "Invalid desktop SDP")?;
        let media = video_media(&sdp)?;
        if !direction(media, "recvonly") {
            return Err("Expected a recvonly video offer".into());
        }
        candidates(media, offer.route)?;

        let (payload, profile) = media
            .formats()
            .find_map(|format| {
                let payload = format
                    .parse::<u8>()
                    .ok()
                    // RFC 5761 reserves 64–95 for RTCP demultiplexing. Dynamic
                    // payloads can also be assigned in the unassigned 35–63 range.
                    .filter(|pt| matches!(pt, 35..=63 | 96..=127))?;
                let mapped = media
                    .attributes()
                    .filter(|a| a.key() == "rtpmap")
                    .filter_map(|a| a.value()?.split_once(' '))
                    .any(|(pt, codec)| {
                        pt == format && codec.trim().eq_ignore_ascii_case("H264/90000")
                    });
                if !mapped {
                    return None;
                }
                let fmtp = media
                    .attributes()
                    .filter(|a| a.key() == "fmtp")
                    .filter_map(|a| a.value()?.split_once(' '))
                    .find_map(|(pt, fmtp)| (pt == format).then_some(fmtp))?;
                let parameters: std::collections::HashMap<_, _> = fmtp
                    .split(';')
                    .filter_map(|p| p.split_once('='))
                    .map(|(key, value)| (key.trim(), value.trim()))
                    .collect();
                let profile = parameters.get("profile-level-id")?;
                let level = u32::from_str_radix(profile, 16).ok()?;
                if profile.len() != 6
                    || !matches!(level >> 8, 0x42e0 | 0x42c0 | 0x4200)
                    || (level as u8) < 30
                    || parameters.get("packetization-mode") != Some(&"1")
                {
                    return None;
                }
                video.fit_level(level as u8);
                Some((payload, *profile))
            })
            .ok_or("H.264 baseline video with packetization-mode=1 is required")?;

        let pt = payload.to_string();
        let feedback = |wanted| {
            media
                .attributes()
                .filter(|a| a.key() == "rtcp-fb")
                .filter_map(|a| a.value()?.split_once(' '))
                .any(|(id, name)| (id == "*" || id == pt) && name.trim() == wanted)
        };
        let twcc = feedback("transport-cc")
            .then(|| {
                media
                    .attributes()
                    .chain(sdp.attributes())
                    .filter(|a| a.key() == "extmap")
                    .filter_map(|a| a.value())
                    .find_map(|mapping| {
                        let mut fields = mapping.split_ascii_whitespace();
                        let id = fields.next()?;
                        if fields.next()? != TWCC {
                            return None;
                        }
                        let (id, direction) = id.split_once('/').unwrap_or((id, "sendrecv"));
                        if !matches!(direction, "sendrecv" | "recvonly") {
                            return None;
                        }
                        id.parse::<u32>().ok().filter(|id| (1..=255).contains(id))
                    })
            })
            .flatten();
        let nack = feedback("nack");
        let mut caps = gst::Caps::builder("application/x-rtp")
            .field("media", "video")
            .field("encoding-name", "H264")
            .field("clock-rate", 90_000i32)
            .field("payload", i32::from(payload))
            .field("packetization-mode", "1")
            .field("profile-level-id", profile)
            .field("level-asymmetry-allowed", "1")
            .field_if("rtcp-fb-nack", true, nack)
            .field_if("rtcp-fb-nack-pli", true, feedback("nack pli"))
            .field_if("rtcp-fb-ccm-fir", true, feedback("ccm fir"))
            .field_if("rtcp-fb-transport-cc", true, twcc.is_some())
            .build();
        if let Some(id) = twcc {
            caps.get_mut()
                .unwrap()
                .structure_mut(0)
                .unwrap()
                .set(format!("extmap-{id}"), TWCC);
        }
        Ok(Self {
            remote: WebRTCSessionDescription::new(WebRTCSDPType::Offer, sdp),
            caps,
            payload,
            twcc,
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
