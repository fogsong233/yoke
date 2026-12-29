import { waylandHelper } from "./wayland";

// This helper runs in the interactive user's Python interpreter in isolated
// mode. Request data is only parsed as JSON and never evaluated by a shell.
const common = String.raw`
import io, json, os, select, sys, time

def reply(info, data=b""):
    out = sys.stdout.buffer
    out.write((json.dumps(info, ensure_ascii=False) + "\n").encode("utf8"))
    if data:
        out.write(data)
    out.flush()

try:
    from PIL import Image
except ImportError:
    reply({"error": "Install python3-pil for desktop capture"})
    sys.exit(1)

class Stopped(Exception):
    pass

class Unsupported(Exception):
    pass

def check_size(width, height):
    if not (0 < width <= 16384 and 0 < height <= 16384 and width * height <= 64000000):
        raise Stopped()

# X11 keysyms are also used by the RemoteDesktop portal. No global keymap
# changes and no clipboard ownership are needed for either backend.
KEYS = {
    "Backspace": 0xff08, "Tab": 0xff09, "Enter": 0xff0d, "Pause": 0xff13,
    "Escape": 0xff1b, "Space": 32, "Home": 0xff50, "ArrowLeft": 0xff51,
    "ArrowUp": 0xff52, "ArrowRight": 0xff53, "ArrowDown": 0xff54,
    "PageUp": 0xff55, "PageDown": 0xff56, "End": 0xff57, "PrintScreen": 0xff61,
    "Insert": 0xff63, "ContextMenu": 0xff67, "Delete": 0xffff,
    "Shift": 0xffe1, "Control": 0xffe3, "CapsLock": 0xffe5, "Alt": 0xffe9,
    "Meta": 0xffeb, "\n": 0xff0d, "\t": 0xff09,
    **{"F" + str(i): 0xffbd + i for i in range(1, 25)}
}

def keysym(name):
    if name in KEYS:
        return KEYS[name]
    if len(name) != 1 or 0xd800 <= ord(name) <= 0xdfff:
        raise Unsupported()
    code = ord(name)
    return code if code <= 255 else code | 0x1000000

class SessionGuard:
    def __init__(self):
        self.properties = None
        sid = os.environ.get("XDG_SESSION_ID")
        if not sid:
            return
        # If the desktop identifies a login session, never proceed after its
        # lock state becomes unknown, even if the display socket remains open.
        import dbus
        bus = dbus.SystemBus()
        service = "org.freedesktop.login1"
        manager = dbus.Interface(bus.get_object(service, "/org/freedesktop/login1"), service + ".Manager")
        path = manager.GetSession(sid, timeout=1)
        self.properties = dbus.Interface(bus.get_object(service, path), "org.freedesktop.DBus.Properties")
        self.check()

    def check(self):
        if self.properties is not None:
            interface = "org.freedesktop.login1.Session"
            try:
                if not self.properties.Get(interface, "Active", timeout=1) or \
                        self.properties.Get(interface, "LockedHint", timeout=1):
                    raise Stopped()
            except Exception:
                raise Stopped()

def accessible_controls(width, height):
    # Limit both the cost and the returned data. Never ask for a text value,
    # and never traverse a password field or any background window.
    from collections import deque
    try:
        import gi
        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
        Atspi.set_timeout(80, 100)
        deadline = time.monotonic() + .16
        desktop = Atspi.get_desktop(0)
        queue = deque()
        result = []
        for i in range(min(60, desktop.get_child_count())):
            if time.monotonic() >= deadline:
                break
            app = desktop.get_child_at_index(i)
            for j in range(min(20, app.get_child_count())):
                if time.monotonic() >= deadline:
                    break
                window = app.get_child_at_index(j)
                if window.get_state_set().contains(Atspi.StateType.ACTIVE):
                    queue.append(window)
                    break
            if queue:
                break
        count = 0
        while queue and len(result) < 80 and count < 300 and time.monotonic() < deadline:
            count += 1
            item = queue.popleft()
            if item is None or item.get_role() == Atspi.Role.PASSWORD_TEXT:
                continue
            state = item.get_state_set()
            if state.contains(Atspi.StateType.SHOWING) and state.contains(Atspi.StateType.FOCUSABLE):
                component = item.get_component_iface()
                if component:
                    r = component.get_extents(Atspi.CoordType.SCREEN)
                    if 0 <= r.x < r.x + r.width <= width and 0 <= r.y < r.y + r.height <= height:
                        result.append(dict(role=item.get_role_name()[:120], name=(item.get_name() or "")[:120],
                                           x=r.x, y=r.y, width=r.width, height=r.height))
            for i in range(min(300 - len(queue) - count, item.get_child_count())):
                if time.monotonic() >= deadline:
                    break
                queue.append(item.get_child_at_index(i))
        return result
    except Exception:
        return []

class X11:
    def __init__(self):
        from Xlib import X, display, error
        from Xlib.ext import xtest, screensaver
        self.X = X
        self.d = display.Display()
        self.root = self.d.screen().root
        if not self.d.has_extension("XTEST"):
            raise RuntimeError("XTEST is unavailable")
        geometry = self.root.get_geometry()
        self.width, self.height = geometry.width, geometry.height
        check_size(self.width, self.height)
        self.saver = self.d.has_extension(screensaver.extname)
        self.stop_key = self.d.keysym_to_keycode(KEYS["F11"])
        if not self.stop_key:
            raise RuntimeError("No emergency key")
        failures = []
        # Caps Lock, Num Lock and Scroll Lock may change the modifier mask.
        for extra in [0, X.LockMask, X.Mod2Mask, X.Mod2Mask | X.LockMask]:
            for scroll in (0, X.Mod5Mask):
                errors = error.CatchError(error.BadAccess)
                failures.append(errors)
                self.root.grab_key(self.stop_key, X.ControlMask | X.ShiftMask | extra | scroll, False,
                                   X.GrabModeAsync, X.GrabModeAsync, onerror=errors)
        self.d.sync()
        if any(e.get_error() for e in failures):
            raise RuntimeError("Emergency key unavailable")
        self.dragging = False
        self.check()

    def check(self):
        while self.d.pending_events():
            event = self.d.next_event()
            if event.type == self.X.KeyPress and event.detail == self.stop_key:
                raise Stopped()
            if event.type == self.X.MappingNotify:
                self.d.refresh_keyboard_mapping(event)
        if self.saver and self.root.screensaver_query_info().state in (1, 2):
            raise Stopped()
        size = self.root.get_geometry()
        if (size.width, size.height) != (self.width, self.height):
            raise Stopped()

    def capture(self, semantics):
        from PIL import ImageGrab, features
        if features.check_feature("xcb"):
            # Explicit xdisplay disables ImageGrab's external command fallback.
            image = ImageGrab.grab(xdisplay=os.environ["DISPLAY"])
        else:
            data = self.root.get_image(0, 0, self.width, self.height, self.X.ZPixmap, 0xffffffff)
            if data.depth != 24 or len(data.data) != self.width * self.height * 4:
                raise Stopped()
            image = Image.frombytes("RGB", (self.width, self.height), data.data, "raw", "BGRX")
        elements = accessible_controls(self.width, self.height) if semantics else []
        return image, elements

    def move(self, x, y):
        self.d.xtest_fake_input(self.X.MotionNotify, root=self.root.id, x=x, y=y)

    def button(self, name, pressed):
        code = {"left": 1, "middle": 2, "right": 3}[name]
        if name == "left":
            self.dragging = pressed
        self.d.xtest_fake_input(self.X.ButtonPress if pressed else self.X.ButtonRelease, code)

    def scroll(self, dx, dy):
        for delta, code in [(dy, 4 if dy < 0 else 5), (dx, 6 if dx < 0 else 7)]:
            if delta:
                for _ in range(min(32, max(1, round(abs(delta) / 100)))):
                    self.d.xtest_fake_input(self.X.ButtonPress, code)
                    self.d.xtest_fake_input(self.X.ButtonRelease, code)

    def key(self, key, modifiers):
        slots = [(code, index) for code, index in self.d.keysym_to_keycodes(key) if index <= 1]
        if not slots:
            raise Unsupported()
        code, index = slots[0]
        mods = list(modifiers)
        if index and KEYS["Shift"] not in mods:
            mods.append(KEYS["Shift"])
        codes = [self.d.keysym_to_keycode(m) for m in mods] + [code]
        if not all(codes):
            raise Unsupported()
        for c in codes:
            self.d.xtest_fake_input(self.X.KeyPress, c)
        for c in reversed(codes):
            self.d.xtest_fake_input(self.X.KeyRelease, c)

    def text(self, text):
        # Only send characters available on the user's active keymap. Avoid
        # globally remapping a live keyboard or typing IME commands into an app.
        symbols = [keysym(ch) for ch in text]
        for key in symbols:
            if not any(idx <= 1 for _, idx in self.d.keysym_to_keycodes(key)):
                raise Unsupported()
        for key in symbols:
            self.key(key, [])

    def sync(self):
        self.d.sync()

    def close(self):
        try:
            if self.dragging:
                self.button("left", False)
            self.d.sync()
        finally:
            self.d.close()

`;

const server = String.raw`
def capture(device, request):
    image, elements = device.capture(request["semantics"])
    if image.size != (device.width, device.height):
        raise Stopped()
    width = min(device.width, request["maxWidth"])
    quality = request["quality"]
    while width > 0:
        height = max(1, round(device.height * width / device.width))
        frame = image if width == device.width else image.resize((width, height), Image.Resampling.BILINEAR)
        output = io.BytesIO()
        frame.save(output, format="JPEG", quality=quality)
        if output.tell() <= 254 * 1024:
            return dict(width=width, height=height, bytes=output.tell(), elements=elements), output.getvalue()
        width = width * 3 // 4
        quality = max(25, quality - 10)
    raise Stopped()

def execute(device, request):
    op = request["op"]
    if op == "capture":
        return capture(device, request)
    if op == "rgba":
        w, h = request["width"], request["height"]
        if w % 2 or h % 2 or not (2 <= w <= 1280 and 2 <= h <= 1280 and w * h <= 1280 * 800):
            raise Unsupported()
        image, _ = device.capture(False)
        if image.size != (device.width, device.height):
            raise Stopped()
        image = image.resize((w, h), Image.Resampling.BILINEAR).convert("RGBA")
        return dict(width=w, height=h, bytes=w * h * 4), image.tobytes()
    if op in ("move", "down", "click", "scroll"):
        x, y = request["x"], request["y"]
        if not 0 <= x < device.width or not 0 <= y < device.height:
            raise Unsupported()
        device.move(x, y)
        if op == "down":
            device.button("left", True)
        elif op == "click":
            device.button(request["button"], True)
            device.button(request["button"], False)
        elif op == "scroll":
            device.scroll(request["dx"], request["dy"])
    elif op == "up":
        if device.dragging:
            device.button("left", False)
    elif op == "key":
        device.key(keysym(request["key"]), [keysym(mod) for mod in request["modifiers"]])
    elif op == "text":
        device.text(request["text"])
    else:
        raise Unsupported()
    device.sync()
    return {}, b""

def run():
    if json.loads(sys.stdin.buffer.readline())["op"] != "size":
        return
    wayland = os.environ.get("XDG_SESSION_TYPE") == "wayland" or bool(os.environ.get("WAYLAND_DISPLAY"))
    try:
        guard = SessionGuard()
        desktop = Wayland() if wayland else X11()
    except ImportError:
        reply({"error": "Install Linux desktop dependencies listed in desktop-control.md"})
        return
    except Exception:
        reply({"error": "Wayland portal unavailable or permission declined" if wayland else
               "Check X11 session, XTEST, logind and Ctrl+Shift+F11 availability"})
        return
    try:
        guard.check()
        desktop.check()
        reply(dict(width=desktop.width, height=desktop.height))
        next_check = time.monotonic()
        while True:
            ready = select.select([sys.stdin.buffer], [], [], .05)[0]
            desktop.check()
            if time.monotonic() >= next_check or ready:
                guard.check()
                next_check = time.monotonic() + .25
            if not ready:
                continue
            line = sys.stdin.buffer.readline()
            if not line:
                return
            try:
                header, data = execute(desktop, json.loads(line))
                desktop.check()
                if data:
                    guard.check()
                reply(header, data)
            except Unsupported:
                reply({"error": "Unsupported desktop key or character for this keyboard layout"})
    except Exception:
        reply({"stop": True, "error": "Desktop control stopped locally or session unavailable"})
    finally:
        desktop.close()

run()
`;

export const linuxHelper = common + waylandHelper + server;
