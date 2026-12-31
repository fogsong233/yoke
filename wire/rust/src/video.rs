use super::video_size;

rule!(videoExtent(width, height, relay, level, axis) {
    if !(2..=16384).contains(&width) || !(2..=16384).contains(&height)
        || !(30..=255).contains(&level) || !(0..=1).contains(&relay) {
        return -1;
    }
    let (w, h) = video_size::fit(width as u32, height as u32, level as u8);
    match axis { 0 => w as i32, 1 => h as i32, _ => -1 }
});

rule!(videoFrameRate(width, height, level) {
    if !(2..=16384).contains(&width) || !(2..=16384).contains(&height)
        || !(30..=255).contains(&level) {
        return -1;
    }
    video_size::frame_rate(width as u32, height as u32, level as u8) as i32
});

rule!(snapshotDelayMs(roundTrip, interactive) {
    if !(0..=12000).contains(&roundTrip) || !(0..=1).contains(&interactive) {
        return -1;
    }
    // A request is sent only after its predecessor settles. Leave capture and
    // input capacity on the host, with a shorter recovery gap during interaction.
    (roundTrip / if interactive == 1 { 4 } else { 2 }).clamp(16, 1000)
});

// Desktop/JPEG rectangles only allow rounding to even pixels. A mobile
// hardware codec can additionally expose padded macroblocks.
rule!(frameCompatible(width, height, sourceWidth, sourceHeight, padded) {
    if [width, height, sourceWidth, sourceHeight].iter().any(|n| !(1..=16384).contains(n)) {
        return 0;
    }
    let long = sourceWidth.max(sourceHeight);
    let limit = match padded {
        0 => 2 * long,
        1 => (16 * long).max(width * sourceHeight / 20),
        _ => return 0,
    };
    ((width * sourceHeight - height * sourceWidth).abs() <= limit) as i32
});

pub const VIDEO_SIGNAL_OFFSET: i32 = 1;
pub const VIDEO_SIGNAL_LIMIT: i32 = 98304;
pub const VIDEO_STALL_MS: i32 = 6500;
pub const VIDEO_START: i32 = 1;
pub const VIDEO_OFFER: i32 = 2;
pub const VIDEO_ANSWER: i32 = 3;
pub const VIDEO_READY: i32 = 4;
pub const VIDEO_INVALID: i32 = -1;

machine!(VideoHandshake { phase });

impl VideoHandshake {
    pub fn step(&mut self, event: i32, _: i64, _: i64, _: i64, _: i64) -> i32 {
        if !(VIDEO_START..=VIDEO_READY).contains(&event) || self.phase + 1 != event as i64 {
            return VIDEO_INVALID;
        }
        self.phase += 1;
        event
    }
}

rule!(videoRetryMs(attempt) {
    match attempt { 0 => 1000, 1 => 3000, 2 => 9000, _ => -1 }
});

// Adapters decode their native SDP text. The kernel validates the shape and direction.
rule!(desktopDescription(answer, length, version, sections, video, receive, send) {
    ((1..=65536).contains(&length) && version == 1 && sections == 1 && video == 1
        && matches!((answer, receive, send), (0, 1, 0) | (1, 0, 1))) as i32
});
