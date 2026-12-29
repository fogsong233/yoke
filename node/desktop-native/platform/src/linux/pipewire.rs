use crate::{check_size, Result, Size, UNAVAILABLE};
use libloading::Library;
use std::{
    ffi::{c_char, c_void, CStr, CString},
    os::fd::{AsRawFd, OwnedFd},
    ptr::{null, null_mut},
    sync::{Arc, Mutex, OnceLock},
};

const MISSING: &str = "Wayland requires the GStreamer app and PipeWire plugins";
type Ptr = *mut c_void;
type Text = *const c_char;
const NULL: i32 = 1;
const PLAYING: i32 = 4;
const ERROR_OR_EOS: u32 = 3;

// Load the stable GStreamer 1.0 C ABI only for a portal-authorized session.
// gstapp pulls in GStreamer, GObject and GLib, including their public symbols.
macro_rules! bindings {
    ($($name:ident: $signature:ty),+ $(,)?) => {
        struct Api {
            _library: Library,
            $( $name: $signature, )+
        }

        impl Api {
            unsafe fn load() -> Result<Self> {
                let library = Library::new("libgstapp-1.0.so.0").map_err(|_| MISSING)?;
                let api = Self {
                    $( $name: *library.get::<$signature>(stringify!($name).as_bytes()).map_err(|_| MISSING)?, )+
                    _library: library,
                };
                if (api.gst_init_check)(null_mut(),null_mut(),null_mut()) == 0 { return Err(MISSING.into()); }
                Ok(api)
            }
        }
    };
}

bindings! {
    gst_init_check: unsafe extern "C" fn(*mut i32, *mut *mut *mut c_char, *mut Ptr) -> i32,
    gst_parse_launch: unsafe extern "C" fn(Text, *mut Ptr) -> Ptr,
    gst_element_set_state: unsafe extern "C" fn(Ptr,i32) -> i32,
    gst_bin_get_by_name: unsafe extern "C" fn(Ptr,Text) -> Ptr,
    gst_element_get_bus: unsafe extern "C" fn(Ptr) -> Ptr,
    gst_bus_pop_filtered: unsafe extern "C" fn(Ptr,u32) -> Ptr,
    gst_element_get_static_pad: unsafe extern "C" fn(Ptr,Text) -> Ptr,
    gst_pad_get_current_caps: unsafe extern "C" fn(Ptr) -> Ptr,
    gst_caps_get_structure: unsafe extern "C" fn(Ptr,u32) -> Ptr,
    gst_structure_get_int: unsafe extern "C" fn(Ptr,Text,*mut i32) -> i32,
    gst_app_sink_try_pull_sample: unsafe extern "C" fn(Ptr,u64) -> Ptr,
    gst_app_sink_is_eos: unsafe extern "C" fn(Ptr) -> i32,
    gst_sample_get_caps: unsafe extern "C" fn(Ptr) -> Ptr,
    gst_sample_get_buffer: unsafe extern "C" fn(Ptr) -> Ptr,
    gst_buffer_get_size: unsafe extern "C" fn(Ptr) -> usize,
    gst_buffer_extract: unsafe extern "C" fn(Ptr,usize,Ptr,usize) -> usize,
    gst_mini_object_unref: unsafe extern "C" fn(Ptr),
    gst_object_unref: unsafe extern "C" fn(Ptr),
    g_object_set: unsafe extern "C" fn(Ptr,Text,...),
    g_object_get: unsafe extern "C" fn(Ptr,Text,...),
    g_object_class_find_property: unsafe extern "C" fn(Ptr,Text) -> Ptr,
    g_error_free: unsafe extern "C" fn(Ptr),
}

pub(super) struct Pipeline {
    api: &'static Api,
    pipeline: Ptr,
    sink: Ptr,
    pad: Ptr,
    bus: Ptr,
    fd: OwnedFd,
}

// GstElement, GstBus and GstPad are thread-safe reference-counted objects.
// All references are owned here and accesses are serialized by the mutex.
unsafe impl Send for Pipeline {}

impl Drop for Pipeline {
    fn drop(&mut self) {
        unsafe {
            (self.api.gst_element_set_state)(self.pipeline, NULL);
            for ptr in [self.pad, self.bus, self.sink, self.pipeline] {
                if !ptr.is_null() {
                    (self.api.gst_object_unref)(ptr);
                }
            }
        }
    }
}

impl Pipeline {
    unsafe fn parse(fd: OwnedFd, graph: &'static CStr) -> Result<Self> {
        static API: OnceLock<Result<Api>> = OnceLock::new();
        let api = API
            .get_or_init(|| Api::load())
            .as_ref()
            .map_err(Clone::clone)?;
        let mut error = null_mut();
        let pipeline = (api.gst_parse_launch)(graph.as_ptr(), &mut error);
        if !error.is_null() {
            (api.g_error_free)(error);
            if !pipeline.is_null() {
                (api.gst_object_unref)(pipeline);
            }
            return Err(MISSING.into());
        }
        if pipeline.is_null() {
            return Err(MISSING.into());
        }
        let mut result = Self {
            api,
            pipeline,
            fd,
            sink: null_mut(),
            pad: null_mut(),
            bus: null_mut(),
        };
        result.sink = (api.gst_bin_get_by_name)(pipeline, c"out".as_ptr());
        result.bus = (api.gst_element_get_bus)(pipeline);
        if result.sink.is_null() || result.bus.is_null() {
            return Err(MISSING.into());
        }
        result.pad = (api.gst_element_get_static_pad)(result.sink, c"sink".as_ptr());
        if result.pad.is_null() {
            return Err(MISSING.into());
        }
        Ok(result)
    }

    unsafe fn start(fd: OwnedFd, node: u32, serial: Option<u64>) -> Result<Self> {
        let result = Self::parse(fd, c"pipewiresrc name=src ! videoconvert ! video/x-raw,format=BGRx ! appsink name=out max-buffers=1 drop=true sync=false")?;
        let api = result.api;
        let pipeline = result.pipeline;
        let src = (api.gst_bin_get_by_name)(pipeline, c"src".as_ptr());
        if src.is_null() {
            return Err(MISSING.into());
        }
        let bound = result.bind(src, node, serial);
        (api.gst_object_unref)(src);
        bound?;
        if (api.gst_element_set_state)(pipeline, PLAYING) == 0 {
            return Err(MISSING.into());
        }
        Ok(result)
    }

    unsafe fn bind(&self, src: Ptr, node: u32, serial: Option<u64>) -> Result<()> {
        let fd = self.fd.as_raw_fd();
        let mut bound: i32 = -1;
        (self.api.g_object_set)(src, c"fd".as_ptr(), fd, null::<c_char>());
        (self.api.g_object_get)(
            src,
            c"fd".as_ptr(),
            &mut bound as *mut i32,
            null::<c_char>(),
        );
        if fd < 0 || bound != fd {
            return Err(UNAVAILABLE.into());
        }
        // GTypeInstance's first field is its GTypeClass pointer.
        let class = *src.cast::<Ptr>();
        let target = c"target-object".as_ptr();
        let (property, value) = match serial {
            Some(value) if !(self.api.g_object_class_find_property)(class, target).is_null() => {
                (target, value)
            }
            _ => (c"path".as_ptr(), node as u64),
        };
        let value = CString::new(value.to_string()).map_err(|_| UNAVAILABLE)?;
        (self.api.g_object_set)(src, property, value.as_ptr(), null::<c_char>());
        Ok(())
    }

    unsafe fn dimensions(&self, caps: Ptr) -> Result<Size> {
        if caps.is_null() {
            return Err(UNAVAILABLE.into());
        }
        let s = (self.api.gst_caps_get_structure)(caps, 0);
        let (mut w, mut h) = (0, 0);
        if s.is_null()
            || (self.api.gst_structure_get_int)(s, c"width".as_ptr(), &mut w) == 0
            || (self.api.gst_structure_get_int)(s, c"height".as_ptr(), &mut h) == 0
        {
            return Err(UNAVAILABLE.into());
        }
        check_size(w as u32, h as u32)
    }

    pub(super) fn active(&self, size: Size) -> bool {
        unsafe {
            let message = (self.api.gst_bus_pop_filtered)(self.bus, ERROR_OR_EOS);
            if !message.is_null() {
                (self.api.gst_mini_object_unref)(message);
                return false;
            }
            if (self.api.gst_app_sink_is_eos)(self.sink) != 0 {
                return false;
            }
            let caps = (self.api.gst_pad_get_current_caps)(self.pad);
            if caps.is_null() {
                return false;
            }
            let same = self.dimensions(caps).ok() == Some(size);
            (self.api.gst_mini_object_unref)(caps);
            same
        }
    }

    fn read(&self, pixels: &mut Vec<u8>, size: Option<Size>) -> Result<Size> {
        unsafe {
            let wait = if size.is_none() { 5_000_000_000 } else { 0 };
            let sample = (self.api.gst_app_sink_try_pull_sample)(self.sink, wait);
            if sample.is_null() {
                // PipeWire may send no new sample while the display is unchanged.
                return size
                    .filter(|&s| self.active(s))
                    .ok_or_else(|| UNAVAILABLE.into());
            }
            let result = self.copy(sample, pixels, size);
            (self.api.gst_mini_object_unref)(sample);
            result
        }
    }

    unsafe fn copy(
        &self,
        sample: Ptr,
        pixels: &mut Vec<u8>,
        expected: Option<Size>,
    ) -> Result<Size> {
        let size = self.dimensions((self.api.gst_sample_get_caps)(sample))?;
        if expected.is_some_and(|s| s != size) {
            return Err(UNAVAILABLE.into());
        }
        let buffer = (self.api.gst_sample_get_buffer)(sample);
        if buffer.is_null() {
            return Err(UNAVAILABLE.into());
        }
        let bytes = (self.api.gst_buffer_get_size)(buffer);
        let row = size.0 as usize * 4;
        let rows = size.1 as usize;
        let stride = bytes / rows;
        if bytes % rows != 0 || !(row..=row + 4096).contains(&stride) {
            return Err(UNAVAILABLE.into());
        }
        pixels.resize(bytes, 0);
        if (self.api.gst_buffer_extract)(buffer, 0, pixels.as_mut_ptr().cast(), bytes) != bytes {
            return Err(UNAVAILABLE.into());
        }
        if row != stride {
            for y in 1..rows {
                pixels.copy_within(y * stride..y * stride + row, y * row);
            }
            pixels.truncate(rows * row);
        }
        Ok(size)
    }
}

#[cfg(all(test, feature = "offscreen-gstreamer"))]
#[test]
fn reads_synthetic_gstreamer_frames_and_rejects_stale_geometry() {
    let (socket, _peer) = std::os::unix::net::UnixStream::pair().unwrap();
    let stream = unsafe {
        let stream = Pipeline::parse(socket.into(),
            c"videotestsrc is-live=true pattern=red ! video/x-raw,format=BGRx,width=16,height=8 ! appsink name=out max-buffers=1 drop=true sync=false").unwrap();
        assert_ne!(
            (stream.api.gst_element_set_state)(stream.pipeline, PLAYING),
            0
        );
        stream
    };
    let mut pixels = vec![];
    assert_eq!(stream.read(&mut pixels, None).unwrap(), (16, 8));
    assert!(stream.active((16, 8)));
    assert!(!stream.active((8, 16)));
    assert_eq!(pixels.len(), 16 * 8 * 4);
    assert_eq!(&pixels[..3], &[0, 0, 255]);
}

pub(crate) struct Frames {
    pipeline: Arc<Mutex<Pipeline>>,
    pixels: Vec<u8>,
}

impl Frames {
    pub(super) fn bgra(&mut self, size: Size) -> Result<&[u8]> {
        self.pipeline
            .lock()
            .map_err(|_| UNAVAILABLE)?
            .read(&mut self.pixels, Some(size))?;
        Ok(&self.pixels)
    }
}

pub(super) fn open(
    fd: OwnedFd,
    node: u32,
    serial: Option<u64>,
) -> Result<(Size, Arc<Mutex<Pipeline>>, Frames)> {
    let stream = unsafe { Pipeline::start(fd, node, serial)? };
    let mut pixels = Vec::new();
    let size = stream.read(&mut pixels, None)?;
    let pipeline = Arc::new(Mutex::new(stream));
    Ok((size, pipeline.clone(), Frames { pipeline, pixels }))
}
