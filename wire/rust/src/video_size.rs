// H.264 Annex A limits in macroblocks per frame and per second.
fn level_limits(level: u8) -> (u32, u32) {
    match level {
        0..=30 => (1620, 40_500),
        31 => (3600, 108_000),
        32..=39 => (5120, 216_000),
        40..=41 => (8192, 245_760),
        42..=49 => (8704, 522_240),
        50 => (22_080, 589_824),
        51 => (36_864, 983_040),
        52..=59 => (36_864, 2_073_600),
        60 => (139_264, 4_177_920),
        61 => (139_264, 8_355_840),
        _ => (139_264, 16_711_680),
    }
}

fn macroblocks(width: u32, height: u32) -> (u32, u32) {
    (width.div_ceil(16), height.div_ceil(16))
}

pub fn fit(width: u32, height: u32, level: u8) -> (u32, u32) {
    let (max_blocks, _) = level_limits(level);
    let long = width.max(height);
    let dimensions = |half: u32| {
        let scaled = |extent: u32| ((extent * half / long) * 2).max(2);
        (scaled(width), scaled(height))
    };
    let mut low = 1;
    let mut high = long / 2;
    while low < high {
        let mid = (low + high).div_ceil(2);
        let (w, h) = dimensions(mid);
        let (cols, rows) = macroblocks(w, h);
        if cols * rows <= max_blocks && cols.max(rows).pow(2) <= max_blocks * 8 {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    dimensions(low)
}

pub fn frame_rate(width: u32, height: u32, level: u8) -> u32 {
    let (_, blocks_per_second) = level_limits(level);
    let (cols, rows) = macroblocks(width, height);
    blocks_per_second / (cols * rows)
}
