// Compiled once by the in-box Windows PowerShell host. Only the fixed source
// below is compiled. Every subsequent request is deserialized as data.
export const windowsHelper = String.raw`
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;

public static class YokeDesktop {
    [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32")] static extern bool CloseDesktop(IntPtr handle);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(
        IntPtr handle, int index, StringBuilder name, uint length, out uint required);
    [DllImport("user32")] static extern int GetSystemMetrics(int index);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern bool RegisterHotKey(IntPtr win, int id, uint mods, uint vk);
    [DllImport("user32")] static extern bool UnregisterHotKey(IntPtr win, int id);
    [DllImport("user32")] static extern bool PeekMessage(out Message msg, IntPtr win, uint first, uint last, uint remove);
    [DllImport("user32")] static extern uint SendInput(uint count, Input[] input, int size);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern short VkKeyScan(char ch);
    [DllImport("wtsapi32")] static extern bool WTSQuerySessionInformation(
        IntPtr server, int session, int infoClass, out IntPtr data, out int size);
    [DllImport("wtsapi32")] static extern void WTSFreeMemory(IntPtr data);

    [StructLayout(LayoutKind.Sequential)] struct Message {
        public IntPtr hwnd;
        public uint message;
        public UIntPtr wp;
        public IntPtr lp;
        public uint time;
        public int x, y;
        public uint privateData;
    }
    [StructLayout(LayoutKind.Sequential)] struct Mouse {
        public int x, y, data;
        public uint flags, time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)] struct Keyboard {
        public ushort key, scan;
        public uint flags, time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit)] struct Union {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public Keyboard key;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input {
        public uint type;
        public Union data;
    }

    static readonly object OutputLock = new object(), InputLock = new object();
    static readonly Stream Output = Console.OpenStandardOutput();
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly ManualResetEvent Ready = new ManualResetEvent(false);
    static volatile bool stopped, hotkey;
    static int width, height;
    static bool dragging;
    static Task<object[]> previous;
    static ImageCodecInfo jpeg;

    static void Reply(object meta, byte[] frame = null) {
        lock (OutputLock) {
            byte[] header = Encoding.UTF8.GetBytes(Json.Serialize(meta) + "\n");
            Output.Write(header, 0, header.Length);
            if (frame != null) Output.Write(frame, 0, frame.Length);
            Output.Flush();
        }
    }

    static bool Interactive() {
        if (!Environment.UserInteractive) return false;
        IntPtr data;
        int count;
        if (!WTSQuerySessionInformation(IntPtr.Zero, -1, 8, out data, out count)) return false;
        try { if (count < 4 || Marshal.ReadInt32(data) != 0) return false; }
        finally { WTSFreeMemory(data); }
        IntPtr h = OpenInputDesktop(0, false, 1);
        if (h == IntPtr.Zero) return false;
        try {
            uint needed;
            var name = new StringBuilder(128);
            return GetUserObjectInformation(h, 2, name, 256, out needed)
                && String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
        } finally { CloseDesktop(h); }
    }

    static bool Active() {
        return !stopped && Interactive() && width == GetSystemMetrics(0) && height == GetSystemMetrics(1);
    }

    static void Stop() {
        stopped = true;
        Release();
        Reply(new {stop=true, error="Windows control stopped locally or screen unavailable"});
        Environment.Exit(0);
    }

    static void MonitorDesktop() {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        // MOD_NOREPEAT | MOD_CONTROL | MOD_SHIFT, VK_F11
        hotkey = RegisterHotKey(IntPtr.Zero, 1, 0x4006, 0x7a);
        Ready.Set();
        if (!hotkey) return;
        try {
            int tick = 0;
            while (!stopped) {
                Message msg;
                if (PeekMessage(out msg, IntPtr.Zero, 0x312, 0x312, 1) || (++tick % 8 == 0 && !Active())) Stop();
                Thread.Sleep(25);
            }
        } finally { UnregisterHotKey(IntPtr.Zero, 1); }
    }

    static Input MouseEvent(uint flags, int data = 0, int x = 0, int y = 0) {
        var ev = new Input();
        ev.data.mouse = new Mouse { flags=flags, data=data, x=x, y=y };
        return ev;
    }

    static Input Key(int key, bool release, bool unicode = false) {
        var ev = new Input { type=1 };
        bool extended = (key >= 0x21 && key <= 0x2e) || key == 0x5b || key == 0x5c;
        ev.data.key = new Keyboard {
            key=unicode ? (ushort)0 : (ushort)key, scan=unicode ? (ushort)key : (ushort)0,
            flags=(release ? 2u : 0u) | (unicode ? 4u : (extended ? 1u : 0u))
        };
        return ev;
    }

    static readonly Dictionary<string,int> Keys = new Dictionary<string,int>(StringComparer.OrdinalIgnoreCase) {
        {"Backspace",8}, {"Tab",9}, {"Enter",13}, {"Shift",16}, {"Control",17},
        {"Alt",18}, {"Pause",19}, {"CapsLock",20}, {"Escape",27}, {"Space",32},
        {"PageUp",33}, {"PageDown",34}, {"End",35}, {"Home",36}, {"ArrowLeft",37},
        {"ArrowUp",38}, {"ArrowRight",39}, {"ArrowDown",40}, {"PrintScreen",44},
        {"Insert",45}, {"Delete",46}, {"Meta",91}, {"ContextMenu",93}
    };

    static void Shortcut(List<Input> events, string name, IEnumerable modifiers) {
        var codes = new List<int>();
        foreach (string mod in modifiers) codes.Add(Keys[mod]);
        int code, n;
        if (!Keys.TryGetValue(name, out code)) {
            if (name.StartsWith("F") && Int32.TryParse(name.Substring(1), out n) && n > 0 && n <= 24)
                code = 111 + n;
            else {
                if (name.Length != 1) throw new ArgumentException();
                short mapped = VkKeyScan(name[0]);
                if (mapped == -1) throw new ArgumentException();
                code = mapped & 255;
                if ((mapped & 256) != 0 && !codes.Contains(16)) codes.Add(16);
                if ((mapped & 512) != 0 && !codes.Contains(17)) codes.Add(17);
                if ((mapped & 1024) != 0 && !codes.Contains(18)) codes.Add(18);
            }
        }
        foreach (int mod in codes) events.Add(Key(mod, false));
        events.Add(Key(code, false));
        events.Add(Key(code, true));
        for (int i = codes.Count - 1; i >= 0; --i) events.Add(Key(codes[i], true));
    }

    static void Release() {
        lock (InputLock) {
            if (dragging) {
                SendInput(1, new [] {MouseEvent(4)}, Marshal.SizeOf(typeof(Input)));
                dragging = false;
            }
        }
    }

    static int Wheel(double delta) {
        return Math.Sign(delta) * Math.Max(1, (int)Math.Round(Math.Abs(delta) * 1.2));
    }

    static void Act(Dictionary<string,object> req, string op) {
        var inputs = new List<Input>();
        if (op == "key") {
            Shortcut(inputs, (string)req["key"], (IEnumerable)req["modifiers"]);
        } else if (op == "text") {
            foreach (char ch in (string)req["text"]) {
                int key = ch == '\n' ? 13 : ch;
                bool unicode = ch != '\n' && ch != '\t';
                inputs.Add(Key(key, false, unicode));
                inputs.Add(Key(key, true, unicode));
            }
        } else if (op == "up") {
            Release();
            return;
        } else {
            int x = (int)req["x"], y = (int)req["y"];
            if (x < 0 || x >= width || y < 0 || y >= height) throw new ArgumentException();
            inputs.Add(MouseEvent(0x8001, 0, (int)((x + .5) * 65536 / width), (int)((y + .5) * 65536 / height)));
            if (op == "down") inputs.Add(MouseEvent(2));
            else if (op == "click") {
                string button = (string)req["button"];
                uint flags = button == "right" ? 8u : button == "middle" ? 32u : 2u;
                inputs.Add(MouseEvent(flags));
                inputs.Add(MouseEvent(flags << 1));
            } else if (op == "scroll") {
                int dx = Wheel(Convert.ToDouble(req["dx"])), dy = Wheel(Convert.ToDouble(req["dy"]));
                if (dx != 0) inputs.Add(MouseEvent(0x1000, dx));
                if (dy != 0) inputs.Add(MouseEvent(0x800, -dy));
            } else if (op != "move") throw new ArgumentException();
        }
        lock (InputLock) {
            if (!Active()) Stop();
            if (SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(Input))) != inputs.Count)
                throw new InvalidOperationException();
            if (op == "down") dragging = true;
        }
    }

    // Only include visible foreground controls, never ValuePattern or protected
    // text. A slow or hung accessibility provider must not block the Stop key.
    static object[] Controls(IntPtr hwnd) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        var result = new List<object>();
        try {
            var walker = TreeWalker.ControlViewWalker;
            var queue = new Queue<AutomationElement>();
            queue.Enqueue(AutomationElement.FromHandle(hwnd));
            int visited = 0;
            while (queue.Count > 0 && result.Count < 80 && visited++ < 300 && !stopped) {
                var item = queue.Dequeue();
                var info = item.Current;
                if (info.IsOffscreen || info.IsPassword) continue;
                var r = info.BoundingRectangle;
                if (!r.IsEmpty && r.Left >= 0 && r.Top >= 0 && r.Right <= width && r.Bottom <= height &&
                    r.Width >= 1 && r.Height >= 1 && info.IsEnabled && (info.IsKeyboardFocusable ||
                    info.ControlType == ControlType.Button || info.ControlType == ControlType.Hyperlink ||
                    info.ControlType == ControlType.MenuItem)) {
                    string name = info.Name ?? "";
                    result.Add(new {
                        role=info.ControlType.ProgrammaticName.Replace("ControlType.", ""),
                        name=name.Substring(0, Math.Min(name.Length, 120)),
                        x=(int)r.Left, y=(int)r.Top, width=(int)r.Width, height=(int)r.Height
                    });
                }
                var child = walker.GetFirstChild(item);
                while (child != null && visited + queue.Count < 300) {
                    queue.Enqueue(child);
                    child = walker.GetNextSibling(child);
                }
            }
        } catch { }
        return result.ToArray();
    }

    // Reuse the full-resolution GDI bitmap. Do not send or encode the
    // original when a viewer only requested a scaled image.
    static Bitmap screen;
    static Bitmap Grab() {
        if (screen == null) screen = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        using (var g = Graphics.FromImage(screen))
            g.CopyFromScreen(0, 0, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
        return screen;
    }

    static Bitmap video;
    static byte[] rgba;
    static void Video(int w, int h) {
        if (w < 2 || h < 2 || w > 1280 || h > 1280 || w % 2 != 0 || h % 2 != 0 ||
            w * h > 1280 * 800) throw new ArgumentException();
        if (video == null || w != video.Width || h != video.Height) {
            if (video != null) video.Dispose();
            video = new Bitmap(w, h, PixelFormat.Format32bppArgb);
            rgba = new byte[w * h * 4];
        }
        var rect = new Rectangle(0, 0, w, h);
        using (var g = Graphics.FromImage(video))
        using (var attributes = new ImageAttributes()) {
            // GDI+ stores BGRA. Swap red/blue in the same pass as scaling
            // for libyuv's native rgbaToI420 conversion.
            var matrix = new ColorMatrix();
            matrix.Matrix00 = matrix.Matrix22 = 0;
            matrix.Matrix02 = matrix.Matrix20 = 1;
            attributes.SetColorMatrix(matrix);
            g.CompositingMode = System.Drawing.Drawing2D.CompositingMode.SourceCopy;
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
            g.DrawImage(Grab(), rect, 0, 0, width, height, GraphicsUnit.Pixel, attributes);
        }
        var bits = video.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try {
            if (bits.Stride != w * 4) throw new InvalidOperationException();
            Marshal.Copy(bits.Scan0, rgba, 0, rgba.Length);
        } finally { video.UnlockBits(bits); }
        if (!Active()) Stop();
        Reply(new {width=w, height=h, bytes=rgba.Length}, rgba);
    }

    static void Capture(int limit, int quality, bool semantics) {
        IntPtr hwnd = GetForegroundWindow();
        Task<object[]> tree = null;
        if (semantics && hwnd != IntPtr.Zero && (previous == null || previous.IsCompleted))
            tree = previous = Task.Run(() => Controls(hwnd));
        var original = Grab();
        {
            for (int w = Math.Min(limit, width); w > 0; w = w * 3 / 4) {
                int h = Math.Max(1, (int)Math.Round((double)height * w / width));
                using (var image = new Bitmap(w, h, PixelFormat.Format24bppRgb))
                using (var buf = new MemoryStream())
                using (var args = new EncoderParameters(1)) {
                    using (var g = Graphics.FromImage(image)) {
                        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                        g.DrawImage(original, 0, 0, w, h);
                    }
                    args.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
                    image.Save(buf, jpeg, args);
                    if (buf.Length > 254 * 1024) {
                        quality = Math.Max(25, quality - 10);
                        continue;
                    }
                    object[] elements = new object[0];
                    if (tree != null && tree.Wait(180) && hwnd == GetForegroundWindow()) elements = tree.Result;
                    if (!Active()) Stop();
                    Reply(new {width=w, height=h, bytes=buf.Length, elements=elements}, buf.ToArray());
                    return;
                }
            }
        }
        throw new InvalidOperationException();
    }

    public static void Run() {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        width = GetSystemMetrics(0);
        height = GetSystemMetrics(1);
        foreach (var codec in ImageCodecInfo.GetImageEncoders())
            if (codec.FormatID == ImageFormat.Jpeg.Guid) jpeg = codec;
        if (!Interactive() || width < 1 || height < 1 || width > 16384 || height > 16384 ||
            (long)width * height > 64000000 || jpeg == null) {
            Reply(new {error="An unlocked Windows user desktop is required"});
            return;
        }
        var watch = new Thread(MonitorDesktop) {IsBackground=true};
        watch.Start();
        try {
            if (!Ready.WaitOne(3000) || !hotkey) {
                Reply(new {error="Could not register the Ctrl+Shift+F11 desktop emergency stop"});
                return;
            }
            string line;
            while (!stopped && (line = Console.ReadLine()) != null) {
                if (!Active()) Stop();
                var req = Json.Deserialize<Dictionary<string,object>>(line);
                string op = (string)req["op"];
                try {
                    if (op == "size") Reply(new {width=width, height=height});
                    else if (op == "rgba") Video((int)req["width"], (int)req["height"]);
                    else if (op == "capture") Capture((int)req["maxWidth"], (int)req["quality"], (bool)req["semantics"]);
                    else {
                        Act(req, op);
                        Reply(new {});
                    }
                } catch {
                    Release();
                    if (op == "capture") Stop();
                    if (op == "rgba") { Reply(new {error="Desktop video unavailable"}); continue; }
                    Reply(new {error="Windows rejected desktop input or the key is unsupported"});
                }
            }
        } finally {
            stopped = true;
            Release();
            watch.Join(250);
            if (screen != null) screen.Dispose();
            if (video != null) video.Dispose();
        }
    }
}
`;
