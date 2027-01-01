use super::{character, chord, keysym, modifier, pipewire, wait};
use crate::{Button, Input, Modifier, Result, Size, UNAVAILABLE};
use futures_lite::{future::poll_once, StreamExt};
use std::{
    cell::Cell,
    collections::HashMap,
    os::fd::OwnedFd,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::runtime::{Builder, Runtime};
use zbus::{
    proxy::SignalStream,
    zvariant::{DeserializeDict, OwnedFd as BusFd, OwnedObjectPath, Type, Value},
    Connection, Proxy,
};

const DENIED: &str = "Wayland Portal unavailable or permission declined";
const SERVICE: &str = "org.freedesktop.portal.Desktop";
const ROOT: &str = "/org/freedesktop/portal/desktop";
const REMOTE: &str = "org.freedesktop.portal.RemoteDesktop";
const CAST: &str = "org.freedesktop.portal.ScreenCast";
const INPUT: u32 = 3;
const MONITOR: u32 = 1;
type Options<'a> = HashMap<&'a str, Value<'a>>;

#[derive(Debug, Default, DeserializeDict, Type)]
#[zvariant(signature = "dict")]
struct Properties {
    source_type: Option<u32>,
    logical_size: Option<(i32, i32)>,
    size: Option<(i32, i32)>,
    #[zvariant(rename = "pipewire-serial")]
    serial: Option<u64>,
}

#[derive(Debug, Default, DeserializeDict, Type)]
#[zvariant(signature = "dict")]
struct Response {
    session_handle: Option<String>,
    devices: Option<u32>,
    streams: Option<Vec<(u32, Properties)>>,
}

#[derive(Debug)]
struct Stream {
    id: u32,
    logical: Option<(i32, i32)>,
    serial: Option<u64>,
}

impl Response {
    fn authorized(mut self) -> Result<Stream> {
        let streams = self.streams.as_mut().ok_or(DENIED)?;
        if self.devices.unwrap_or(0) & INPUT != INPUT || streams.len() != 1 {
            return Err(DENIED.into());
        }
        let (id, props) = streams.pop().ok_or(DENIED)?;
        let logical = props.logical_size.or(props.size);
        if props.source_type.unwrap_or(MONITOR) != MONITOR
            || logical.is_some_and(|(w, h)| w <= 0 || h <= 0)
        {
            return Err(DENIED.into());
        }
        Ok(Stream {
            id,
            logical,
            serial: props.serial,
        })
    }
}

enum Request<'a> {
    Create,
    Devices(&'a OwnedObjectPath),
    Sources(&'a OwnedObjectPath),
    Start(&'a OwnedObjectPath),
}

async fn ask(bus: &Connection, request: Request<'_>) -> Result<Response> {
    let token = match request {
        Request::Create => "create",
        Request::Devices(_) => "devices",
        Request::Sources(_) => "sources",
        Request::Start(_) => "start",
    };
    let sender = bus
        .unique_name()
        .ok_or(DENIED)?
        .as_str()
        .trim_start_matches(':')
        .replace('.', "_");
    let path = format!("{ROOT}/request/{sender}/{token}");
    let expected = Proxy::new(
        bus,
        SERVICE,
        path.as_str(),
        "org.freedesktop.portal.Request",
    )
    .await
    .map_err(|_| DENIED)?;
    let mut responses = expected
        .receive_signal("Response")
        .await
        .map_err(|_| DENIED)?;
    let interface = if matches!(request, Request::Sources(_)) {
        CAST
    } else {
        REMOTE
    };
    let proxy = Proxy::new(bus, SERVICE, ROOT, interface)
        .await
        .map_err(|_| DENIED)?;
    let mut options = Options::from([("handle_token", Value::from(token))]);
    let actual: OwnedObjectPath = match request {
        Request::Create => {
            options.insert("session_handle_token", Value::from("yoke"));
            proxy.call("CreateSession", &(options,)).await
        }
        Request::Devices(session) => {
            options.insert("types", Value::from(INPUT));
            proxy.call("SelectDevices", &(session, options)).await
        }
        Request::Sources(session) => {
            options.insert("types", Value::from(MONITOR));
            options.insert("multiple", Value::from(false));
            proxy.call("SelectSources", &(session, options)).await
        }
        Request::Start(session) => proxy.call("Start", &(session, "", options)).await,
    }
    .map_err(|_| DENIED)?;
    if actual.as_str() != path {
        return Err(DENIED.into());
    }
    let msg = responses.next().await.ok_or(DENIED)?;
    let (code, response): (u32, Response) = msg.body().deserialize().map_err(|_| DENIED)?;
    if code != 0 {
        return Err(DENIED.into());
    }
    Ok(response)
}

struct Grant {
    session: OwnedObjectPath,
    close: Proxy<'static>,
    closed: SignalStream<'static>,
    input: Proxy<'static>,
    stream: Stream,
    remote: PipeWireRemote,
}

#[derive(Clone)]
pub struct PipeWireRemote {
    cast: Proxy<'static>,
    session: OwnedObjectPath,
    pub node: u32,
    pub serial: Option<u64>,
}

impl PipeWireRemote {
    pub async fn connect(&self) -> Result<OwnedFd> {
        // Each pipewiresrc owns a connection to the already authorized node.
        // Duplicating a connected socket would share its protocol stream.
        let fd: BusFd = self
            .cast
            .call("OpenPipeWireRemote", &(&self.session, Options::new()))
            .await
            .map_err(|_| DENIED)?;
        Ok(fd.into())
    }
}

async fn authorize() -> Result<Grant> {
    // A dedicated bus connection owns the session. Dropping it on any failure
    // or timeout also abandons outstanding portal prompts.
    let bus = Connection::session().await.map_err(|_| DENIED)?;
    let handle = ask(&bus, Request::Create)
        .await?
        .session_handle
        .ok_or(DENIED)?;
    let session = OwnedObjectPath::try_from(handle).map_err(|_| DENIED)?;
    let close = Proxy::new_owned(
        bus.clone(),
        SERVICE,
        session.clone(),
        "org.freedesktop.portal.Session",
    )
    .await
    .map_err(|_| DENIED)?;
    let closed = close.receive_signal("Closed").await.map_err(|_| DENIED)?;
    ask(&bus, Request::Devices(&session)).await?;
    ask(&bus, Request::Sources(&session)).await?;
    let stream = ask(&bus, Request::Start(&session)).await?.authorized()?;
    let cast = Proxy::new_owned(bus.clone(), SERVICE, ROOT, CAST)
        .await
        .map_err(|_| DENIED)?;
    let remote = PipeWireRemote {
        cast,
        session: session.clone(),
        node: stream.id,
        serial: stream.serial,
    };
    let input = Proxy::new_owned(bus.clone(), SERVICE, ROOT, REMOTE)
        .await
        .map_err(|_| DENIED)?;
    Ok(Grant {
        session,
        close,
        closed,
        input,
        stream,
        remote,
    })
}

pub(super) struct Portal {
    revoked: Cell<bool>,
    session: OwnedObjectPath,
    close: Proxy<'static>,
    closed: SignalStream<'static>,
    input: Proxy<'static>,
    stream: Stream,
    size: Size,
    pipeline: Arc<Mutex<pipewire::Pipeline>>,
    runtime: Runtime,
}

pub(super) fn open() -> Result<(Size, Portal, pipewire::Frames, PipeWireRemote)> {
    let runtime = Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .map_err(|_| DENIED)?;
    let grant = wait(&runtime, Duration::from_secs(75), authorize())?;
    let remote = grant.remote;
    let fd = wait(&runtime, Duration::from_secs(5), remote.connect())?;
    let (size, pipeline, frames) = pipewire::open(fd, remote.node, remote.serial)?;
    let mut portal = Portal {
        revoked: Cell::new(false),
        runtime,
        size,
        pipeline,
        input: grant.input,
        session: grant.session,
        stream: grant.stream,
        close: grant.close,
        closed: grant.closed,
    };
    if !portal.active() {
        return Err(DENIED.into());
    }
    Ok((size, portal, frames, remote))
}

impl Drop for Portal {
    fn drop(&mut self) {
        let _ = wait(&self.runtime, Duration::from_secs(1), async {
            self.close
                .call::<_, _, ()>("Close", &())
                .await
                .map_err(|_| UNAVAILABLE.into())
        });
    }
}

impl Portal {
    fn notify(&self, method: &'static str, args: impl serde::Serialize + Type) -> Result<()> {
        wait(&self.runtime, Duration::from_secs(1), async {
            self.input
                .call::<_, _, ()>(method, &args)
                .await
                .map_err(|_| UNAVAILABLE.into())
        })
        .inspect_err(|_| self.revoked.set(true))
    }

    fn type_keys(&self, keys: &[u32]) -> Result<()> {
        chord(keys, |sym, pressed| {
            self.notify(
                "NotifyKeyboardKeysym",
                (&self.session, Options::new(), sym as i32, pressed as u32),
            )
        })
    }
}

fn position(v: u32, pixels: u32, logical: i32) -> f64 {
    (v as f64 + 0.5) * logical as f64 / pixels as f64
}

impl Input for Portal {
    fn active(&mut self) -> bool {
        let active = !self.revoked.get()
            && self
                .runtime
                .block_on(poll_once(self.closed.next()))
                .is_none()
            && self.pipeline.lock().is_ok_and(|p| p.active(self.size));
        self.revoked.set(!active);
        active
    }

    fn move_to(&mut self, x: u32, y: u32) -> Result<()> {
        let (w, h) = self.size;
        let (lw, lh) = self.stream.logical.unwrap_or((w as i32, h as i32));
        self.notify(
            "NotifyPointerMotionAbsolute",
            (
                &self.session,
                Options::new(),
                self.stream.id,
                position(x, w, lw),
                position(y, h, lh),
            ),
        )
    }

    fn button(&mut self, button: Button, pressed: bool) -> Result<()> {
        let code: i32 = match button {
            Button::Left => 272,
            Button::Right => 273,
            Button::Middle => 274,
        };
        self.notify(
            "NotifyPointerButton",
            (&self.session, Options::new(), code, pressed as u32),
        )
    }

    fn modifier(&mut self, m: Modifier, pressed: bool) -> Result<()> {
        self.notify(
            "NotifyKeyboardKeysym",
            (
                &self.session,
                Options::new(),
                modifier(&m) as i32,
                pressed as u32,
            ),
        )
    }

    fn scroll(&mut self, dx: f64, dy: f64) -> Result<()> {
        let options = Options::from([("finish", Value::from(true))]);
        self.notify("NotifyPointerAxis", (&self.session, options, dx, dy))
    }

    fn key(&mut self, key: &str, modifiers: &[Modifier]) -> Result<()> {
        let mut keys: Vec<_> = modifiers.iter().map(modifier).collect();
        keys.push(keysym(key)?);
        self.type_keys(&keys)
    }

    fn text(&mut self, text: &str) -> Result<()> {
        for ch in text.chars() {
            if !self.active() {
                return Err(UNAVAILABLE.into());
            }
            self.type_keys(&[character(ch)])?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_portal_dictionary_with_stream_properties() {
        let properties = Options::from([
            ("source_type", Value::from(1u32)),
            ("logical_size", Value::from((1920i32, 1080i32))),
            ("pipewire-serial", Value::from(123u64)),
        ]);
        let fields = Options::from([
            ("devices", Value::from(3u32)),
            ("streams", Value::from(vec![(11u32, properties)])),
        ]);
        let signal = zbus::Message::signal(ROOT, "org.freedesktop.portal.Request", "Response")
            .unwrap()
            .build(&(0u32, fields))
            .unwrap();
        let (_, response): (u32, Response) = signal.body().deserialize().unwrap();
        let stream = response.authorized().unwrap();
        assert_eq!(stream.id, 11);
        assert_eq!(stream.serial, Some(123));
        assert_eq!(stream.logical, Some((1920, 1080)));
    }

    #[test]
    fn requires_both_devices_and_one_monitor() {
        for (devices, sources) in [
            (1, vec![1]),
            (2, vec![1]),
            (3, vec![]),
            (3, vec![1, 1]),
            (3, vec![2]),
        ] {
            let result = Response {
                devices: Some(devices),
                streams: Some(
                    sources
                        .into_iter()
                        .map(|kind| {
                            (
                                42,
                                Properties {
                                    source_type: Some(kind),
                                    ..Default::default()
                                },
                            )
                        })
                        .collect(),
                ),
                ..Default::default()
            };
            assert!(result.authorized().is_err());
        }
    }

    #[test]
    fn maps_pixel_centers_into_shared_logical_extent() {
        let grant = Response {
            devices: Some(3),
            streams: Some(vec![(
                15,
                Properties {
                    size: Some((3840, 2160)),
                    logical_size: Some((1920, 1080)),
                    ..Default::default()
                },
            )]),
            ..Default::default()
        }
        .authorized()
        .unwrap();
        assert_eq!(grant.logical, Some((1920, 1080)));
        assert_eq!(position(3839, 3840, 1920), 1919.75);
    }
}
