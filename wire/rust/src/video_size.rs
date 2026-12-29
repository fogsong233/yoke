// Apply route and negotiated codec limits to the original source in one pass.
pub fn fit(width: u32, height: u32, relay: bool, level: u8) -> (u32, u32) {
    let (long, short) = if level <= 30 {
        (640, 360)
    } else if relay {
        (960, 540)
    } else if level < 40 {
        (1280, 720)
    } else {
        (1920, 1080)
    };
    let (w, h) = if width >= height { (long, short) } else { (short, long) };
    let (num, den) = if width <= w && height <= h {
        (1, 1)
    } else if w * height <= h * width {
        (w, width)
    } else {
        (h, height)
    };
    let even = |n: u32| ((n * num / den) & !1).max(2);
    (even(width), even(height))
}
