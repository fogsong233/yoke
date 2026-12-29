//! File descriptors, byte buffers and hash implementations belong to the host.
//! This session owns ordering, replay slots, route fencing and the publication gate.
use crate::transfer::*;

pub const FILE_OPEN: i32 = 1;
pub const FILE_ATTACH: i32 = 2;
pub const FILE_BLOCK: i32 = 3;
pub const FILE_COMPLETE: i32 = 4;
pub const FILE_MATCH: i32 = 5;
pub const FILE_COMMIT: i32 = 6;
pub const FILE_CHECKSUM: i32 = 7;
pub const FILE_PUBLISHED: i32 = 8;
pub const FILE_CANCEL: i32 = 9;
pub const FILE_FAIL: i32 = 10;
pub const FILE_DELIVER: i32 = 20;
pub const FILE_ACK: i32 = 21;

pub const FILE_IDLE_MS: i32 = 120000;
pub const FILE_MAX_ACTIVE: i32 = 64;

pub const FILE_DIRECT: i32 = 0;
pub const FILE_PEER: i32 = 1;
pub const FILE_POOL: i32 = 2;
pub const FILE_RELAY: i32 = 3;

pub const FILE_READY: i32 = 11;
pub const FILE_READ: i32 = 12;
pub const FILE_WRITE: i32 = 13;
pub const FILE_REPLAY: i32 = 14;
pub const FILE_DIGEST: i32 = 15;
pub const FILE_PUBLISH: i32 = 16;
pub const FILE_DONE: i32 = 17;
pub const FILE_CANCELLED: i32 = 18;
pub const FILE_FAILED: i32 = 19;
pub const FILE_BUSY: i32 = -11;
pub const FILE_OPERATION: i32 = -12;
pub const FILE_OFFSET: i32 = -13;
pub const FILE_CHUNK: i32 = -14;
pub const FILE_MISMATCH: i32 = -15;
pub const FILE_INCOMPLETE: i32 = -16;
pub const FILE_BAD_CHECKSUM: i32 = -17;
pub const FILE_LOST: i32 = -18;
pub const FILE_LIMIT: i32 = -19;
pub const FILE_RECEIPT: i32 = -20;

machine!(FileSession {
    size,
    writing,
    cursor,
    mode,
    phase,
    count,
    end,
    slot,
    next,
    receipt0,
    receipt1,
    receipt2,
    receipt3
});

impl FileSession {
    fn enter(&mut self, phase: i32) -> i32 {
        self.phase = phase as i64;
        phase
    }

    fn fail(&mut self, error: i32) -> i32 {
        self.enter(FILE_FAILED);
        error
    }

    // OPEN(size, writing), ATTACH(mode, relay writing), BLOCK(offset, request bytes, mode, writing).
    // Peer frames have no explicit operation and use writing = -1. Only COMPLETE
    // can advance the cursor. A replay must be re-authorized and matched first.
    pub fn step(&mut self, event: i32, a: i64, b: i64, c: i64, d: i64) -> i32 {
        let phase = self.phase as i32;
        match (phase, event) {
            (0, FILE_OPEN) => {
                if !(0..=fileLimit() as i64).contains(&a) || !(0..=1).contains(&b) {
                    return self.fail(FILE_LIMIT);
                }
                self.size = a;
                self.writing = b;
                self.slot = -1;
                self.enter(FILE_READY)
            }
            (0, _) => FILE_OPERATION,
            (FILE_CANCELLED | FILE_FAILED | FILE_DONE, _) => phase,
            (_, FILE_FAIL) => self.enter(FILE_FAILED),
            // Once the atomic publication has started its result wins cancellation.
            (FILE_PUBLISH, FILE_CANCEL) => FILE_PUBLISH,
            (_, FILE_CANCEL) => self.enter(FILE_CANCELLED),
            (_, FILE_ATTACH) => {
                if !(FILE_PEER as i64..=FILE_RELAY as i64).contains(&a) {
                    return FILE_OPERATION;
                }
                if a == FILE_RELAY as i64 && b != self.writing {
                    return FILE_OPERATION;
                }
                if self.mode != 0 && self.mode != a && a != FILE_RELAY as i64 {
                    return FILE_LOST;
                }
                // Fence stale callbacks before waiting for the in-flight receipt.
                if phase != FILE_READY
                    && !(a == FILE_RELAY as i64
                        && self.mode != 0
                        && matches!(phase, FILE_READ | FILE_WRITE | FILE_REPLAY))
                {
                    return FILE_BUSY;
                }
                self.mode = a;
                FILE_READY
            }
            (FILE_READY, FILE_BLOCK) => self.block(a, b, c, d),
            (FILE_REPLAY, FILE_MATCH) => {
                self.enter(FILE_READY);
                match receivedBlock(self.writing as i32, self.count as i32, 1, i32::from(a == 1)) {
                    REPLAY => FILE_READY,
                    _ => FILE_MISMATCH,
                }
            }
            (FILE_READ | FILE_WRITE, FILE_COMPLETE) => {
                if a != self.count {
                    return self.fail(FILE_INCOMPLETE);
                }
                if self.slot >= 0 {
                    // Store offset+1 so that zero marks an unused slot.
                    let key = self.cursor + 1;
                    match self.slot {
                        0 => self.receipt0 = key,
                        1 => self.receipt1 = key,
                        2 => self.receipt2 = key,
                        _ => self.receipt3 = key,
                    }
                    self.next = (self.slot + 1) % maxWindow() as i64;
                }
                self.cursor = self.end;
                if phase == FILE_READ && self.cursor == self.size {
                    // A peer may need the last response again after a lost ACK.
                    self.enter(if self.mode == 0 {
                        FILE_DONE
                    } else {
                        FILE_READY
                    });
                    return FILE_DIGEST;
                }
                self.enter(FILE_READY)
            }
            (FILE_READY, FILE_COMMIT) => {
                if self.writing != 1 {
                    return FILE_OPERATION;
                }
                if self.cursor != self.size {
                    return self.fail(FILE_INCOMPLETE);
                }
                self.enter(FILE_DIGEST)
            }
            (FILE_DIGEST, FILE_CHECKSUM) => {
                if a != 1 {
                    return self.fail(FILE_BAD_CHECKSUM);
                }
                self.enter(FILE_PUBLISH)
            }
            (FILE_PUBLISH, FILE_PUBLISHED) => self.enter(FILE_DONE),
            _ => FILE_BUSY,
        }
    }

    fn block(&mut self, offset: i64, bytes: i64, mode: i64, writing: i64) -> i32 {
        if mode != self.mode && !(mode == FILE_PEER as i64 && self.mode == FILE_POOL as i64) {
            return if mode == 0 { FILE_BUSY } else { FILE_LOST };
        }
        if writing != -1 && writing != self.writing {
            return FILE_OPERATION;
        }
        if !(0..=blockSize() as i64).contains(&bytes) {
            return if mode == 0 {
                self.fail(FILE_CHUNK)
            } else {
                FILE_CHUNK
            };
        }
        if receivedBlock(self.writing as i32, bytes as i32, 0, 0) != ADVANCE {
            return if mode == 0 {
                self.fail(FILE_CHUNK)
            } else if writing == -1 {
                FILE_LOST
            } else {
                FILE_CHUNK
            };
        }
        if !(0..=self.size).contains(&offset) {
            return self.fail(FILE_OFFSET);
        }
        self.count = bytes;
        self.slot = -1;
        if mode != 0 {
            let receipts = [self.receipt0, self.receipt1, self.receipt2, self.receipt3];
            if let Some(slot) = receipts.iter().position(|key| *key == offset + 1) {
                self.slot = slot as i64;
                self.end = if self.writing == 1 {
                    offset + bytes
                } else {
                    windowEnd(self.size as i32, offset as i32, 1) as i64
                };
                return self.enter(FILE_REPLAY);
            }
            self.slot = self.next;
        }
        if self.cursor != offset {
            return self.fail(FILE_OFFSET);
        }
        if self.writing == 1 {
            let end = writeEnd(
                self.size as i32,
                self.cursor as i32,
                offset as i32,
                bytes as i32,
            );
            if end < 0 {
                return self.fail(FILE_CHUNK);
            }
            self.end = end as i64;
            self.enter(FILE_WRITE)
        } else {
            // The digest was consumed by the previous read at EOF. Only a
            // cached final response can satisfy a subsequent retry.
            if self.cursor == self.size && (self.size != 0 || self.receipt0 != 0) {
                return self.fail(FILE_OFFSET);
            }
            self.end = windowEnd(self.size as i32, offset as i32, 1) as i64;
            self.count = self.end - self.cursor;
            self.enter(FILE_READ)
        }
    }
}

// An outbound window waits for a remote ACK after the descriptor has already
// advanced. Keep it independent so a lost channel cannot stall a relay retry.
machine!(FileDelivery {
    size,
    cursor,
    phase,
    width,
    loaded,
    expected,
    acked
});

impl FileDelivery {
    pub fn step(&mut self, event: i32, a: i64, b: i64, c: i64, d: i64) -> i32 {
        let phase = self.phase as i32;
        let next = match (phase, event) {
            (FILE_DONE | FILE_RECEIPT | FILE_OPERATION, _) => phase,
            // DELIVER(offset, size, requested blocks, writing)
            (0, FILE_DELIVER)
                if (0..=fileLimit() as i64).contains(&b)
                    && (0..=b).contains(&a)
                    && (1..=maxWindow() as i64).contains(&c)
                    && d == 0 =>
            {
                self.size = b;
                self.cursor = a;
                self.expected = a;
                self.width = blockCount(b as i32, a as i32, c as i32) as i64;
                FILE_READ
            }
            // COMPLETE(offset, bytes, tagged)
            (FILE_READ, FILE_COMPLETE)
                if a == self.cursor
                    && (0..=blockSize() as i64).contains(&b)
                    && (0..=1).contains(&c) =>
            {
                let end = readEnd(self.size as i32, a as i32, 1, a as i32, b as i32, c as i32);
                if end < 0 {
                    FILE_OPERATION
                } else {
                    self.cursor = end as i64;
                    self.loaded += 1;
                    if b == 0 {
                        FILE_DONE
                    } else if self.loaded == self.width {
                        FILE_WRITE
                    } else {
                        FILE_READ
                    }
                }
            }
            // ACK(offset, bytes, tagged, total replies)
            (FILE_WRITE, FILE_ACK) => {
                let scalar = |v: i64| i32::try_from(v).unwrap_or(-1);
                if d != self.width
                    || validAck(self.expected as i32, scalar(a), scalar(b), scalar(c)) != 1
                {
                    FILE_RECEIPT
                } else {
                    self.acked += 1;
                    self.expected = windowEnd(self.size as i32, a as i32, 1) as i64;
                    if self.acked == self.width {
                        FILE_DONE
                    } else {
                        FILE_WRITE
                    }
                }
            }
            _ => FILE_OPERATION,
        };
        self.phase = next as i64;
        next
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(size: i64, writing: i64) -> FileSession {
        let mut session = FileSession::default();
        assert_eq!(session.step(FILE_OPEN, size, writing, 0, 0), FILE_READY);
        session
    }

    #[test]
    fn final_read_is_terminal_only_on_plain_requests() {
        for size in [0, 5] {
            for mode in [FILE_DIRECT, FILE_RELAY] {
                let mut s = open(size, 0);
                if mode != FILE_DIRECT {
                    assert_eq!(s.step(FILE_ATTACH, mode.into(), 0, 0, 0), FILE_READY);
                }
                assert_eq!(s.step(FILE_BLOCK, 0, 0, mode.into(), 0), FILE_READ);
                assert_eq!(s.count, size);
                assert_eq!(s.step(FILE_COMPLETE, size, 0, 0, 0), FILE_DIGEST);
                if mode == FILE_DIRECT {
                    assert_eq!(s.step(FILE_BLOCK, 0, 0, 0, 0), FILE_DONE);
                } else {
                    assert_eq!(s.step(FILE_BLOCK, 0, 0, mode.into(), 0), FILE_REPLAY);
                    assert_eq!(s.step(FILE_MATCH, 1, 0, 0, 0), FILE_READY);
                    assert_eq!(s.cursor, size);
                }
            }
        }
    }

    #[test]
    fn relay_fences_late_peer_callbacks_and_replays_only_the_last_window() {
        let mut s = open(5, 1);
        let relay = FILE_RELAY as i64;
        let peer = FILE_PEER as i64;
        assert_eq!(maxWindow(), 4);
        assert_eq!(s.step(FILE_ATTACH, FILE_POOL.into(), 0, 0, 0), FILE_READY);
        for i in 0..5 {
            assert_eq!(s.step(FILE_BLOCK, i, 1, peer, -1), FILE_WRITE);
            assert_eq!(s.step(FILE_COMMIT, 0, 0, 0, 0), FILE_BUSY);
            if i == 4 {
                assert_eq!(s.step(FILE_ATTACH, relay, 1, 0, 0), FILE_READY);
            }
            assert_eq!(s.step(FILE_COMPLETE, 1, 0, 0, 0), FILE_READY);
        }
        assert_eq!(s.step(FILE_ATTACH, peer, 0, 0, 0), FILE_LOST);
        assert_eq!(s.step(FILE_BLOCK, 1, 1, peer, -1), FILE_LOST);
        assert_eq!(s.step(FILE_BLOCK, 1, 1, 0, 1), FILE_BUSY);
        for i in 1..=4 {
            assert_eq!(s.step(FILE_BLOCK, i, 1, relay, 1), FILE_REPLAY);
            assert_eq!(s.slot, i % 4);
            assert_eq!(s.step(FILE_MATCH, 0, 0, 0, 0), FILE_MISMATCH);
            assert_eq!(s.step(FILE_BLOCK, i, 1, relay, 1), FILE_REPLAY);
            assert_eq!(s.step(FILE_MATCH, 1, 0, 0, 0), FILE_READY);
            assert_eq!(s.end, i + 1);
            assert_eq!(s.cursor, 5);
        }
        assert_eq!(s.step(FILE_BLOCK, 0, 1, relay, 1), FILE_OFFSET);
        assert_eq!(s.step(FILE_COMMIT, 0, 0, 0, 0), FILE_FAILED);
    }

    #[test]
    fn invalid_io_cannot_advance_or_publish() {
        let mut s = open(1, 1);
        assert_eq!(s.step(FILE_BLOCK, 0, 0, 0, 1), FILE_CHUNK);
        assert_eq!(s.phase, FILE_FAILED as i64);
        let mut s = open(1, 1);
        assert_eq!(s.step(FILE_BLOCK, 1 << 32, 1, 0, 1), FILE_OFFSET);
        let mut s = open(1, 1);
        assert_eq!(s.step(FILE_BLOCK, 0, 1, 0, 1), FILE_WRITE);
        assert_eq!(s.step(FILE_COMPLETE, 0, 0, 0, 0), FILE_INCOMPLETE);
        assert_eq!(s.cursor, 0);
        assert_eq!(s.step(FILE_COMMIT, 0, 0, 0, 0), FILE_FAILED);
        let mut s = open(1, 1);
        assert_eq!(s.step(FILE_COMMIT, 0, 0, 0, 0), FILE_INCOMPLETE);
        assert_eq!(s.step(FILE_CHECKSUM, 1, 0, 0, 0), FILE_FAILED);
    }

    #[test]
    fn commit_requires_a_live_session_and_matching_digest() {
        let mut s = open(0, 1);
        assert_eq!(s.step(FILE_COMMIT, 0, 0, 0, 0), FILE_DIGEST);
        let mut cancelled = s.clone();
        assert_eq!(cancelled.step(FILE_CANCEL, 0, 0, 0, 0), FILE_CANCELLED);
        assert_eq!(cancelled.step(FILE_CHECKSUM, 1, 0, 0, 0), FILE_CANCELLED);
        let mut mismatch = s.clone();
        assert_eq!(mismatch.step(FILE_CHECKSUM, 0, 0, 0, 0), FILE_BAD_CHECKSUM);
        assert_eq!(mismatch.step(FILE_PUBLISHED, 0, 0, 0, 0), FILE_FAILED);
        assert_eq!(s.step(FILE_CHECKSUM, 1, 0, 0, 0), FILE_PUBLISH);
        assert_eq!(s.step(FILE_CANCEL, 0, 0, 0, 0), FILE_PUBLISH);
        assert_eq!(s.step(FILE_PUBLISHED, 0, 0, 0, 0), FILE_DONE);
        assert_eq!(s.step(FILE_CANCEL, 0, 0, 0, 0), FILE_DONE);
    }

    #[test]
    fn delivery_clips_to_eof_and_requires_ordered_empty_receipts() {
        let mut d = FileDelivery::default();
        let block = blockSize() as i64;
        assert_eq!(d.step(FILE_DELIVER, 0, block + 1, 4, 0), FILE_READ);
        assert_eq!(d.step(FILE_COMPLETE, 0, block, 0, 0), FILE_READ);
        assert_eq!(d.step(FILE_COMPLETE, block, 1, 1, 0), FILE_WRITE);
        assert_eq!(d.clone().step(FILE_ACK, 0, 0, 0, 1), FILE_RECEIPT);
        assert_eq!(d.clone().step(FILE_ACK, block, 0, 0, 2), FILE_RECEIPT);
        assert_eq!(d.clone().step(FILE_ACK, 1 << 32, 0, 0, 2), FILE_RECEIPT);
        assert_eq!(d.clone().step(FILE_ACK, 0, 0, 1, 2), FILE_RECEIPT);
        assert_eq!(d.step(FILE_ACK, 0, 0, 0, 2), FILE_WRITE);
        assert_eq!(d.step(FILE_ACK, block, 0, 0, 2), FILE_DONE);
        assert_eq!(d.cursor, block + 1);
        let mut empty = FileDelivery::default();
        assert_eq!(empty.step(FILE_DELIVER, 0, 0, 4, 0), FILE_READ);
        assert_eq!(empty.step(FILE_COMPLETE, 0, 0, 1, 0), FILE_DONE);
    }
}
