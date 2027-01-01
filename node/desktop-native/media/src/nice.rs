use gst::glib::{
    self,
    prelude::*,
    translate::{from_glib_borrow, from_glib_none, ToGlibPtr},
};
use std::{ffi::c_void, ptr};
use tokio::sync::oneshot;

type ReadyCallback =
    unsafe extern "C" fn(*mut glib::gobject_ffi::GObject, *mut c_void, *mut c_void);

#[link(name = "nice")]
unsafe extern "C" {
    fn nice_agent_close_async(
        agent: *mut glib::gobject_ffi::GObject,
        callback: ReadyCallback,
        user_data: *mut c_void,
    );
}

fn receipt_key() -> glib::Quark {
    glib::Quark::from_str("yoke-turn-close-receipt")
}

unsafe extern "C" fn closed(
    agent: *mut glib::gobject_ffi::GObject,
    _: *mut c_void,
    _: *mut c_void,
) {
    // GAsyncReadyCallback is invoked with the same live NiceAgent as its source.
    let agent: glib::translate::Borrowed<glib::Object> = unsafe { from_glib_borrow(agent) };
    if let Some(done) = unsafe { agent.steal_qdata::<oneshot::Sender<()>>(receipt_key()) } {
        let _ = done.send(());
    }
}

// GStreamer 1.24 and 1.26 can drop their local ICE sockets without sending
// TURN Refresh(lifetime=0). Retire the allocations on libnice's ICE context
// before taking the pipeline to NULL. In 1.28 webrtcbin::close handles this.
pub(crate) fn close(peer: &gst::Element) -> Option<(glib::Source, oneshot::Receiver<()>)> {
    let ice = peer.property::<gst_webrtc::WebRTCICE>("ice-agent");
    let agent = ice.property_value("agent").get::<glib::Object>().ok()?;
    let context = agent.property::<glib::types::Pointer>("main-context");
    if context.is_null() {
        return None;
    }
    // NiceAgent owns the context returned by its construct-only property.
    let context: glib::MainContext =
        unsafe { from_glib_none(context.cast::<glib::ffi::GMainContext>()) };
    let (done, receipt) = oneshot::channel();
    let mut done = Some(done);
    let source = glib::source::idle_source_new(
        Some("yoke-turn-close"),
        glib::Priority::DEFAULT,
        move || {
            let agent = ice.property::<glib::Object>("agent");
            // The GTask keeps its source alive through the callback. GObject
            // also owns the receipt if the task is destroyed during shutdown.
            unsafe {
                agent.set_qdata(receipt_key(), done.take().unwrap());
                nice_agent_close_async(agent.to_glib_none().0, closed, ptr::null_mut());
            }
            glib::ControlFlow::Break
        },
    );
    source.attach(Some(&context));
    Some((source, receipt))
}
