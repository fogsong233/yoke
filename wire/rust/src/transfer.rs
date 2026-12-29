// Raw file previews switch to peer download at this size.
pub const RAW_LIMIT: i32 = 10485760;
const FRAME: i32 = 16 * 1024;
const BLOCK: i32 = 256 * 1024;
const WINDOW: i32 = 4;
const LIMIT: i32 = 1024 * 1024 * 1024;
const INVALID: i32 = -1;

rule!(frameSize() { FRAME });
rule!(blockSize() { BLOCK });
rule!(maxWindow() { WINDOW });
rule!(fileLimit() { LIMIT });

fn valid_cursor(size: i32, offset: i32) -> bool {
    (0..=LIMIT).contains(&size) && (0..=size).contains(&offset)
}

// One empty read supplies the digest of a zero-byte file.
rule!(windowEnd(size, offset, width) {
    if !valid_cursor(size, offset) || !(1..=WINDOW).contains(&width) {
        return INVALID;
    }
    size.min(offset + width * BLOCK)
});

rule!(blockCount(size, offset, width) {
    let end = windowEnd(size, offset, width);
    if end < 0 { return INVALID; }
    ((end - offset + BLOCK - 1) / BLOCK).max(1)
});

rule!(writeEnd(size, cursor, offset, bytes) {
    if cursor != offset || !valid_cursor(size, cursor) || !(1..=BLOCK).contains(&bytes) || bytes > size - cursor {
        return INVALID;
    }
    cursor + bytes
});

// An offset or a tag out of place must never advance the confirmed cursor.
rule!(readEnd(size, cursor, width, offset, bytes, tagged) {
    let end = windowEnd(size, cursor, width);
    if end < 0 || offset != cursor || bytes != end - cursor || tagged != i32::from(end == size) {
        return INVALID;
    }
    end
});

rule!(validAck(expected, offset, bytes, tagged) {
    i32::from((0..=LIMIT).contains(&expected) && offset == expected && bytes == 0 && tagged == 0)
});

// Both endpoints must retain at least one outstanding window to replay under the same handles.
rule!(resumeOffset(size, confirmed, reader, writer) {
    if !valid_cursor(size, confirmed) || reader != WINDOW || writer != WINDOW { return INVALID; }
    confirmed
});

pub const INVALID_CHUNK: i32 = -3;
pub const MISMATCH: i32 = -2;
pub const REFUSE: i32 = -1;
pub const ADVANCE: i32 = 0;
pub const REPLAY: i32 = 1;

rule!(receivedBlock(writing, bytes, cached, identical) {
    if !(0..=BLOCK).contains(&bytes) { return INVALID_CHUNK; }
    if writing != i32::from(bytes > 0) { return REFUSE; }
    if cached == 0 { return ADVANCE; }
    if identical == 1 { REPLAY } else { MISMATCH }
});

rule!(frameEnd(size, cursor, bytes) {
    if !(0..=BLOCK).contains(&size) || !(0..=size).contains(&cursor) || !(1..=FRAME).contains(&bytes) || bytes > size - cursor {
        return INVALID;
    }
    cursor + bytes
});
