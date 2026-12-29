//! The host owns the authenticated lease and payloads. Never advance across a
//! gap, replay a duplicate, or retain buffered input after the lease ends.
pub const INPUT_SENT: i32 = 1;
pub const INPUT_ARRIVE: i32 = 2;
pub const INPUT_REVOKE: i32 = 3;
pub const INPUT_TAKE: i32 = 4;
pub const INPUT_DONE: i32 = 5;
pub const INPUT_ACK: i32 = 6;
pub const INPUT_READY: i32 = 7;
pub const INPUT_CHECK: i32 = 8;
pub const INPUT_REJECT: i32 = -1;
pub const INPUT_STALE: i32 = -2;
pub const INPUT_OVERFLOW: i32 = -3;
pub const INPUT_HOLD: i32 = 0;
pub const INPUT_COMMIT: i32 = 1;
pub const INPUT_CLEAR: i32 = 2;
pub const INPUT_TIMEOUT_MS: i32 = 10000;
const WINDOW: i64 = 32;

machine!(InputSender { through, completed, closed });

impl InputSender {
    pub fn step(&mut self, event: i32, seq: i64, _: i64, _: i64, _: i64) -> i32 {
        if self.closed != 0 {
            return INPUT_REJECT;
        }
        match event {
            INPUT_REVOKE => {
                self.closed = 1;
                INPUT_CLEAR
            }
            INPUT_ACK if seq > self.completed && seq <= self.through => {
                self.completed = seq;
                INPUT_COMMIT
            }
            // READY takes the number of payloads retained by the host.
            INPUT_READY if seq >= 4 * WINDOW || self.through == i32::MAX as i64 => INPUT_OVERFLOW,
            INPUT_READY if self.through - self.completed >= WINDOW => INPUT_HOLD,
            INPUT_READY => INPUT_COMMIT,
            INPUT_SENT
                if self.through - self.completed < WINDOW
                    && seq == self.through + 1
                    && seq <= i32::MAX as i64 =>
            {
                self.through = seq;
                INPUT_COMMIT
            }
            _ => INPUT_REJECT,
        }
    }
}

machine!(InputOrder { through, pending, closed, completed, running });

impl InputOrder {
    pub fn step(&mut self, event: i32, seq: i64, original: i64, current: i64, stale: i64) -> i32 {
        if event == INPUT_REVOKE {
            self.closed = 1;
            self.pending = 0;
            self.running = 0;
            return INPUT_CLEAR;
        }
        if self.closed != 0 {
            return INPUT_REJECT;
        }
        if event == INPUT_TAKE {
            if self.running != 0 || self.completed == self.through {
                return INPUT_HOLD;
            }
            self.running = self.completed + 1;
            return INPUT_COMMIT;
        }
        if event == INPUT_CHECK || event == INPUT_DONE {
            if seq == 0 || seq != self.running {
                return INPUT_REJECT;
            }
            if event == INPUT_CHECK {
                return if stale == 0 && original == current {
                    INPUT_COMMIT
                } else {
                    INPUT_STALE
                };
            }
            self.completed = seq;
            self.running = 0;
            return INPUT_COMMIT;
        }
        if !(1..=i32::MAX as i64).contains(&seq) {
            return INPUT_REJECT;
        }
        let offset = seq - self.through - 1;
        match event {
            INPUT_ARRIVE if seq - self.completed > WINDOW => return INPUT_OVERFLOW,
            INPUT_ARRIVE if (0..WINDOW).contains(&offset) => {
                let bit = 1_i64 << offset;
                if self.pending & bit != 0 {
                    return INPUT_REJECT;
                }
                self.pending |= bit;
                if offset != 0 {
                    return INPUT_HOLD;
                }
                let count = self.pending.trailing_ones();
                self.pending >>= count;
                self.through += count as i64;
            }
            _ => return INPUT_REJECT,
        }
        INPUT_COMMIT
    }
}

// Authorization failures are terminal until an explicit new watch. Only a
// failed direct media leg warrants a TURN trial. A live stream that stalls
// gets bounded redials while the adapter keeps the server snapshot visible.
pub const VIDEO_OPEN: i32 = 1;
pub const VIDEO_FRAME: i32 = 2;
pub const VIDEO_FAILED: i32 = 3;
pub const VIDEO_DENIED: i32 = 4;
pub const VIDEO_CLOSE: i32 = 5;
pub const VIDEO_TIMER: i32 = 6;
pub const VIDEO_MISMATCH: i32 = 7;

pub const VIDEO_STOP: i32 = 0;
pub const VIDEO_DIAL: i32 = 1;
pub const VIDEO_TURN: i32 = 2;
pub const VIDEO_STILL: i32 = 3;
pub const VIDEO_WAIT: i32 = 4;
pub const VIDEO_LIVE: i32 = 5;

machine!(MediaRecovery { active, valid, relay, recover, attempts, delayMs });

impl MediaRecovery {
    pub fn step(&mut self, event: i32, via_relay: i64, _: i64, _: i64, _: i64) -> i32 {
        match event {
            VIDEO_OPEN => {
                *self = Self { active: 1, ..Self::default() };
                VIDEO_DIAL
            }
            VIDEO_DENIED | VIDEO_CLOSE => {
                *self = Self::default();
                VIDEO_STOP
            }
            _ if self.active == 0 => VIDEO_STOP,
            VIDEO_FRAME => {
                self.valid = 1;
                self.recover = 1;
                self.attempts = 0;
                VIDEO_LIVE
            }
            VIDEO_TIMER if self.delayMs > 0 => {
                self.delayMs = 0;
                self.relay = 0;
                VIDEO_DIAL
            }
            VIDEO_FAILED | VIDEO_MISMATCH => {
                if event == VIDEO_MISMATCH {
                    self.recover = 1;
                }
                if self.valid == 0 && via_relay == 0 && self.relay == 0 {
                    self.relay = 1;
                    return VIDEO_TURN;
                }
                self.valid = 0;
                let delay = crate::video::videoRetryMs(self.attempts as i32);
                if self.recover == 0 || delay < 0 {
                    return VIDEO_STILL;
                }
                self.delayMs = delay as i64;
                self.attempts += 1;
                VIDEO_WAIT
            }
            _ => VIDEO_STOP,
        }
    }
}
