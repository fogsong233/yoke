//! Bidirectional, sequenced RPC. Hosts retain opaque payloads, correlation
//! callbacks and epoch strings. This machine owns both sequence spaces and
//! decides which work can cross a socket, registration or process boundary.

pub const CH_OPEN: i32 = 1;
pub const CH_HELLO: i32 = 2;
pub const CH_ACK: i32 = 3;
pub const CH_PACKET: i32 = 4;
pub const CH_SEND: i32 = 5;
pub const CH_DROP: i32 = 6;
pub const CH_CLEAR: i32 = 7;

pub const CH_IGNORE: i32 = 0;
pub const CH_RESET: i32 = 1;
pub const CH_RESUME: i32 = 2;
pub const CH_REGISTERED: i32 = 3;
pub const CH_DEFER: i32 = 4;
pub const CH_DISPATCH: i32 = 5;
pub const CH_RESOLVE: i32 = 6;
pub const CH_KEEP: i32 = 7;
pub const CH_PLACEHOLDER: i32 = 8;
pub const CH_INVALID: i32 = -1;
pub const CH_FULL: i32 = -2;

pub const CH_WINDOW: i32 = 128;
pub const CH_RECOVERY: &str = "restore/restore_task/action.tools";
pub const CH_EPHEMERAL: i32 = 0;
pub const CH_DURABLE: i32 = 1;
pub const CH_SETTINGS: i32 = 2;
pub const CH_RESTORE: i32 = 2;
const MAX_SEQ: i64 = (1 << 53) - 1;

machine!(DeviceChannel {
    sent,
    received,
    acknowledged,
    negotiated,
    registered,
    settingsSeq,
    needSettings,
    canStream,
    windowFull,
    capacity,
    persistent,
    barrier,
    deferred
});

impl DeviceChannel {
    fn refresh(&mut self) {
        let pending = self.sent - self.acknowledged;
        self.windowFull = i64::from(self.capacity > 0 && pending >= self.capacity);
        // Leave space for replies even while an agent is streaming deltas.
        self.canStream = i64::from(self.capacity == 0 || pending + 32 < self.capacity);
        self.needSettings = i64::from(
            self.negotiated == 1
                && self.barrier == 1
                && self.settingsSeq == 0
                && self.windowFull == 0,
        );
    }

    fn disconnect(&mut self) {
        self.negotiated = 0;
        self.registered = 0;
        self.settingsSeq = 0;
        // We already acknowledged these frames. A surviving process must
        // retain them through another reconnect until registration succeeds.
        if self.persistent == 0 {
            self.deferred = 0;
        }
        self.refresh();
    }

    pub fn step(&mut self, event: i32, a: i64, b: i64, c: i64, d: i64) -> i32 {
        match event {
            // OPEN(capacity or zero for unbounded, requires settings, process survives socket)
            CH_OPEN if (0..=CH_WINDOW as i64).contains(&a) => {
                self.capacity = a;
                self.barrier = b;
                self.persistent = c;
                self.disconnect();
                CH_IGNORE
            }
            // HELLO(same peer, peer recognizes us, peer's receive watermark).
            CH_HELLO if self.negotiated == 0 && (0..=MAX_SEQ).contains(&c) => {
                let resume = a == 1 && b == 1;
                if resume {
                    // Discarded payloads cannot be reconstructed from an older watermark.
                    if c < self.acknowledged || c > self.sent {
                        return CH_INVALID;
                    }
                    self.acknowledged = c;
                } else {
                    self.deferred = 0;
                    self.received = 0;
                    self.sent = 0;
                    self.acknowledged = 0;
                }
                self.negotiated = 1;
                self.registered = i64::from(self.barrier == 0);
                self.refresh();
                if resume {
                    CH_RESUME
                } else {
                    CH_RESET
                }
            }
            CH_ACK if self.negotiated == 1 && (0..=self.sent).contains(&a) => {
                self.acknowledged = self.acknowledged.max(a);
                self.refresh();
                if self.registered == 0
                    && self.settingsSeq > 0
                    && self.acknowledged >= self.settingsSeq
                {
                    self.registered = 1;
                    self.deferred = 0;
                    return CH_REGISTERED;
                }
                CH_IGNORE
            }
            // PACKET(sequence, has method, has ID, recoverable or durable).
            CH_PACKET if self.negotiated == 1 && (1..=MAX_SEQ).contains(&a) => {
                if a <= self.received {
                    return CH_IGNORE;
                }
                if a != self.received + 1 {
                    return CH_INVALID;
                }
                let action = if self.registered == 1 {
                    if b == 1 {
                        CH_DISPATCH
                    } else if c == 1 {
                        CH_RESOLVE
                    } else {
                        CH_IGNORE
                    }
                } else if d == CH_RESTORE as i64 || (d == CH_DURABLE as i64 && self.persistent == 1)
                {
                    // A restore can arrive before the settings ACK. Never execute
                    // control from a previous socket while registering.
                    if self.deferred >= 4096 {
                        return CH_FULL;
                    }
                    self.deferred += 1;
                    CH_DEFER
                } else {
                    CH_IGNORE
                };
                self.received = a;
                action
            }
            CH_SEND => {
                if self.windowFull == 1 || self.sent >= MAX_SEQ {
                    return CH_FULL;
                }
                self.sent += 1;
                if a == CH_SETTINGS as i64 && self.needSettings == 1 {
                    self.settingsSeq = self.sent;
                }
                self.refresh();
                if a == CH_DURABLE as i64 && self.persistent == 1 {
                    CH_KEEP
                } else {
                    CH_PLACEHOLDER
                }
            }
            CH_DROP => {
                self.disconnect();
                CH_IGNORE
            }
            CH_CLEAR => {
                *self = Self::default();
                CH_IGNORE
            }
            _ => CH_INVALID,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acked_work_follows_a_surviving_process_until_registration() {
        let mut ch = DeviceChannel::default();
        ch.step(CH_OPEN, 0, 1, 1, 0);
        ch.step(CH_HELLO, 0, 0, 0, 0);
        assert_eq!(
            ch.step(CH_SEND, CH_SETTINGS.into(), 0, 0, 0),
            CH_PLACEHOLDER
        );
        assert_eq!(ch.step(CH_PACKET, 1, 1, 0, CH_DURABLE.into()), CH_DEFER);
        assert_eq!(ch.step(CH_PACKET, 2, 1, 1, CH_EPHEMERAL.into()), CH_IGNORE);
        ch.step(CH_DROP, 0, 0, 0, 0);
        ch.step(CH_OPEN, 0, 1, 1, 0);
        assert_eq!(ch.step(CH_HELLO, 1, 1, 0, 0), CH_RESUME);
        assert_eq!((ch.received, ch.deferred), (2, 1));
        ch.step(CH_SEND, CH_SETTINGS.into(), 0, 0, 0);
        assert_eq!(ch.step(CH_ACK, 1, 0, 0, 0), CH_IGNORE);
        assert_eq!(ch.step(CH_ACK, 2, 0, 0, 0), CH_REGISTERED);
        assert_eq!(ch.deferred, 0);
        assert_eq!(ch.step(CH_ACK, 2, 0, 0, 0), CH_IGNORE);
        ch.step(CH_DROP, 0, 0, 0, 0);
        assert_eq!(ch.step(CH_HELLO, 1, 1, 1, 0), CH_INVALID);
    }

    #[test]
    fn window_capacity_reserves_control_space_and_delays_registration() {
        let mut ch = DeviceChannel::default();
        ch.step(CH_OPEN, 128, 1, 0, 0);
        ch.step(CH_HELLO, 0, 0, 0, 0);
        for i in 0..128 {
            assert_eq!(ch.canStream, i64::from(i < 96));
            assert_eq!(ch.step(CH_SEND, CH_DURABLE.into(), 0, 0, 0), CH_PLACEHOLDER);
        }
        assert_eq!(ch.step(CH_SEND, CH_SETTINGS.into(), 0, 0, 0), CH_FULL);
        ch.step(CH_OPEN, 128, 1, 0, 0);
        ch.step(CH_HELLO, 1, 1, 0, 0);
        assert_eq!(ch.needSettings, 0);
        ch.step(CH_ACK, 1, 0, 0, 0);
        assert_eq!(ch.needSettings, 1);
    }
}
