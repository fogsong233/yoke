// Portal sharing is explicitly approved and revoked by the compositor.
// Never silently fall back to XWayland, a different monitor or /dev/uinput.
export const waylandHelper = String.raw`
class Wayland:
    SERVICE = "org.freedesktop.portal.Desktop"
    PATH = "/org/freedesktop/portal/desktop"
    PREFIX = "org.freedesktop.portal."

    def __init__(self):
        import uuid
        import dbus
        import gi
        from dbus.mainloop.glib import DBusGMainLoop
        gi.require_version("Gst", "1.0")
        gi.require_version("GstApp", "1.0")
        from gi.repository import GLib, Gst, GstApp
        Gst.init(None)
        self.Gst = Gst
        self.loop = GLib.MainContext.default()
        self.bus = dbus.SessionBus(private=True, mainloop=DBusGMainLoop())
        self.portal = self.bus.get_object(self.SERVICE, self.PATH)
        self.closed = False
        self.dragging = False
        self.session = None
        self.pipeline = None
        self.input = dbus.Interface(self.portal, self.PREFIX + "RemoteDesktop")
        screen = dbus.Interface(self.portal, self.PREFIX + "ScreenCast")
        token = "yoke" + uuid.uuid4().hex
        self.session = dbus.ObjectPath(self.ask(self.input.CreateSession,
            session_handle_token=token)["session_handle"])
        self.bus.add_signal_receiver(self.ended, "Closed", self.PREFIX + "Session",
                                     bus_name=self.SERVICE, path=self.session)
        self.ask(self.input.SelectDevices, self.session, types=dbus.UInt32(3))
        self.ask(screen.SelectSources, self.session, types=dbus.UInt32(1), multiple=dbus.Boolean(False))
        result = self.ask(self.input.Start, self.session, "")
        if int(result.get("devices", 0)) & 3 != 3 or len(result.get("streams", [])) != 1:
            raise Stopped()
        self.stream, prop = result["streams"][0]
        if int(prop.get("source_type", 1)) != 1:
            raise Stopped()
        self.logical = prop.get("logical_size", prop.get("size"))
        remote = screen.OpenPipeWireRemote(self.session, dbus.Dictionary({}, signature="sv"))
        self.fd = remote.take()
        # Keep only one pending frame, in CPU-visible memory. The pipeline
        # never connects to the user's unrestricted default PipeWire server.
        self.pipeline = Gst.parse_launch(
            "pipewiresrc name=src ! videoconvert ! video/x-raw,format=BGRx ! "
            "appsink name=out max-buffers=1 drop=true sync=false")
        src = self.pipeline.get_by_name("src")
        src.set_property("fd", self.fd)
        if "pipewire-serial" in prop and src.find_property("target-object"):
            src.set_property("target-object", str(int(prop["pipewire-serial"])))
        else:
            src.set_property("path", str(int(self.stream)))
        self.sink = self.pipeline.get_by_name("out")
        self.pipeline.set_state(Gst.State.PLAYING)
        self.last = self.frame(5000)
        self.width, self.height = self.last.size
        if self.logical is None:
            self.logical = (self.width, self.height)
        if min(self.logical) <= 0:
            raise Stopped()
        self.check()

    def ask(self, method, *args, **options):
        import dbus, uuid
        token = "req" + uuid.uuid4().hex
        sender = self.bus.get_unique_name()[1:].replace(".", "_")
        expected = self.PATH + "/request/" + sender + "/" + token
        result = []
        hook = self.bus.add_signal_receiver(
            lambda code, data: result.append((code, data)), "Response",
            self.PREFIX + "Request", bus_name=self.SERVICE, path=expected)
        try:
            options["handle_token"] = token
            path = method(*args, dbus.Dictionary(options, signature="sv"), timeout=5)
            if str(path) != expected:
                raise Stopped()
            deadline = time.monotonic() + 75
            while not result:
                self.check()
                if time.monotonic() >= deadline or select.select([sys.stdin.buffer], [], [], 0)[0]:
                    raise Stopped()
                time.sleep(.01)
            code, data = result[0]
            if code != 0:
                raise Stopped()
            return data
        finally:
            hook.remove()

    def ended(self, *args):
        self.closed = True

    def check(self):
        for _ in range(32):
            if not self.loop.iteration(False):
                break
        if self.closed or not self.bus.get_is_connected():
            raise Stopped()
        if self.pipeline is not None:
            # Check negotiated geometry even between two agent-only requests.
            # No viewer or screen encoder is needed to invalidate old coordinates.
            if hasattr(self, "width"):
                caps = self.sink.get_static_pad("sink").get_current_caps()
                if not caps:
                    raise Stopped()
                description = caps.get_structure(0)
                if (description.get_value("width"), description.get_value("height")) != (self.width, self.height):
                    raise Stopped()
            types = self.Gst.MessageType
            if self.pipeline.get_bus().pop_filtered(types.ERROR | types.EOS):
                raise Stopped()

    def frame(self, wait):
        sample = self.sink.emit("try-pull-sample", wait * self.Gst.MSECOND)
        if sample is None:
            self.check()
            # PipeWire may only emit new buffers when the screen changes.
            if not hasattr(self, "last") or self.sink.is_eos():
                raise Stopped()
            return self.last
        caps = sample.get_caps().get_structure(0)
        w, h = caps.get_value("width"), caps.get_value("height")
        check_size(w, h)
        buf = sample.get_buffer()
        if buf.get_size() % h or buf.get_size() > (4 * w + 4096) * h:
            raise Stopped()
        stride = buf.get_size() // h
        image = Image.frombytes("RGB", (w, h), buf.extract_dup(0, buf.get_size()), "raw", "BGRX", stride)
        self.last = image
        return image

    def capture(self, semantics):
        # Other applications' accessibility trees can include unshared windows.
        return self.frame(30), []

    def move(self, x, y):
        self.input.NotifyPointerMotionAbsolute(self.session, {}, self.stream,
            (x + .5) * self.logical[0] / self.width, (y + .5) * self.logical[1] / self.height,
            timeout=1)

    def button(self, name, pressed):
        code = {"left": 272, "middle": 274, "right": 273}[name]
        self.input.NotifyPointerButton(self.session, {}, code, int(pressed), timeout=1)
        if name == "left":
            self.dragging = pressed

    def scroll(self, dx, dy):
        import dbus
        self.input.NotifyPointerAxis(self.session, {"finish": dbus.Boolean(True)}, float(dx), float(dy), timeout=1)

    def key(self, key, modifiers):
        down = []
        try:
            for sym in list(modifiers) + [key]:
                self.input.NotifyKeyboardKeysym(self.session, {}, sym, 1, timeout=1)
                down.append(sym)
        finally:
            for sym in reversed(down):
                self.input.NotifyKeyboardKeysym(self.session, {}, sym, 0, timeout=1)

    def text(self, text):
        for char in text:
            self.check()
            self.key(keysym(char), [])

    def sync(self):
        self.check()

    def close(self):
        import dbus
        try:
            if self.dragging and not self.closed:
                self.button("left", False)
            if self.session and not self.closed:
                dbus.Interface(self.bus.get_object(self.SERVICE, self.session),
                               self.PREFIX + "Session").Close(timeout=1)
        finally:
            if self.pipeline is not None:
                self.pipeline.set_state(self.Gst.State.NULL)
            self.bus.close()

`;
