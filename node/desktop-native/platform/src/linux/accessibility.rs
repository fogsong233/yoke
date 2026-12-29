use super::{runtime, wait};
use crate::{Element, Size};
use atspi_common::{CoordType, ObjectRef, Role, State, StateSet};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use zbus::{Connection, Proxy};

const ACCESSIBLE: &str = "org.a11y.atspi.Accessible";

async fn proxy(
    bus: &Connection,
    item: &ObjectRef,
    interface: &'static str,
) -> zbus::Result<Proxy<'static>> {
    Proxy::new_owned(bus.clone(), item.name.clone(), item.path.clone(), interface).await
}

async fn active_window(bus: &Connection) -> zbus::Result<Option<ObjectRef>> {
    let root = Proxy::new(
        bus,
        "org.a11y.atspi.Registry",
        "/org/a11y/atspi/accessible/root",
        ACCESSIBLE,
    )
    .await?;
    let apps: Vec<ObjectRef> = root.call("GetChildren", &()).await?;
    for app in apps.iter().take(80) {
        let app = proxy(bus, app, ACCESSIBLE).await?;
        let windows: Vec<ObjectRef> = app.call("GetChildren", &()).await?;
        for window in windows.into_iter().take(20) {
            let item = proxy(bus, &window, ACCESSIBLE).await?;
            let state: StateSet = item.call("GetState", &()).await?;
            if state.contains(State::Active) {
                return Ok(Some(window));
            }
        }
    }
    Ok(None)
}

async fn inspect(size: Size, stop: Arc<AtomicBool>) -> zbus::Result<Vec<Element>> {
    let session = Connection::session().await?;
    let desktop = Proxy::new(&session, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus").await?;
    let address: String = desktop.call("GetAddress", &()).await?;
    let bus = zbus::connection::Builder::address(address.as_str())?
        .build()
        .await?;
    let Some(window) = active_window(&bus).await? else {
        return Ok(vec![]);
    };
    let mut queue = VecDeque::from([window.clone()]);
    let mut result = Vec::new();
    let mut seen = 0;
    while let Some(item) = queue.pop_front() {
        if stop.load(Ordering::Acquire) || result.len() >= 80 {
            break;
        }
        seen += 1;
        let obj = proxy(&bus, &item, ACCESSIBLE).await?;
        let role: Role = obj.call("GetRole", &()).await?;
        if role == Role::PasswordText {
            continue;
        }
        let states: StateSet = obj.call("GetState", &()).await?;
        if states.contains(State::Showing) && states.contains(State::Focusable) {
            let component = proxy(&bus, &item, "org.a11y.atspi.Component").await?;
            if let Ok((x, y, width, height)) = component
                .call::<_, _, (i32, i32, i32, i32)>("GetExtents", &(CoordType::Screen,))
                .await
            {
                let mut element = Element {
                    x,
                    y,
                    width,
                    height,
                    role: role.name().into(),
                    name: String::new(),
                };
                if element.visible(size) {
                    element.name = obj
                        .get_property::<String>("Name")
                        .await?
                        .chars()
                        .take(120)
                        .collect();
                    result.push(element);
                }
            }
        }
        let children: Vec<ObjectRef> = obj.call("GetChildren", &()).await?;
        queue.extend(children.into_iter().take(300 - seen - queue.len()));
    }
    let state: StateSet = proxy(&bus, &window, ACCESSIBLE)
        .await?
        .call("GetState", &())
        .await?;
    Ok(if state.contains(State::Active) {
        result
    } else {
        vec![]
    })
}

pub(super) fn controls(size: Size, stop: Arc<AtomicBool>) -> Vec<Element> {
    let Ok(runtime) = runtime() else {
        return vec![];
    };
    wait(&runtime, Duration::from_millis(175), async {
        inspect(size, stop)
            .await
            .map_err(|_| "Accessibility unavailable".into())
    })
    .unwrap_or_default()
}
