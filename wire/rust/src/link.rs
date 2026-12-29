//! One clock for a socket. The host supplies monotonic timestamps, jitter and
//! the actual timer. Traffic cannot postpone a pending probe or registration.
use crate::node::*;

pub const LINK_START: i32 = 1;
pub const LINK_TRAFFIC: i32 = 2;
pub const LINK_TICK: i32 = 3;
pub const LINK_HANDOFF: i32 = 4;
pub const LINK_PROFILE: i32 = 5;
pub const LINK_FAIL: i32 = 6;
pub const LINK_STOP: i32 = 7;

pub const LINK_WAIT: i32 = 0;
pub const LINK_PROBE: i32 = 1;
pub const LINK_EXPIRED: i32 = 2;
pub const LINK_RECONNECT: i32 = 3;
pub const LINK_CENTER: i32 = -1;

const OFF: i64 = 0;
const HANDSHAKE: i64 = 1;
const ONLINE: i64 = 2;
const PROBING: i64 = 3;
const RETRY: i64 = 4;

machine!(NodeLink {
    profile,
    phase,
    since,
    due,
    probe,
    failures,
    jitter
});

impl NodeLink {
    fn schedule(&mut self) {
        let profile = self.profile as i32;
        let delay = match self.phase {
            HANDSHAKE => centerHandshakeMs(),
            ONLINE if profile == LINK_CENTER => centerIdleTimeoutMs(),
            ONLINE => nodeHeartbeatMs(profile),
            PROBING => nodeProbeTimeoutMs(),
            RETRY => nodeRetryDelay(profile, self.failures as i32, self.jitter as i32),
            _ => {
                self.due = 0;
                return;
            }
        };
        self.due = self.since.saturating_add(delay as i64);
    }

    fn enter(&mut self, phase: i64, now: i64) {
        self.since = now;
        self.phase = phase;
        self.schedule();
    }

    pub fn step(&mut self, event: i32, now: i64, a: i64, b: i64, _c: i64) -> i32 {
        match event {
            LINK_START => {
                self.profile = a;
                self.probe = 0;
                self.enter(HANDSHAKE, now);
            }
            // TRAFFIC(now, registered, acknowledged). A partial ACK or an
            // unrelated message cannot satisfy a challenge in flight.
            LINK_TRAFFIC
                if a == 1
                    && matches!(self.phase, HANDSHAKE | ONLINE | PROBING)
                    && b >= self.probe =>
            {
                self.failures = 0;
                self.probe = 0;
                self.enter(ONLINE, now);
            }
            LINK_PROFILE => {
                self.profile = a;
                self.schedule();
            }
            LINK_FAIL => {
                self.probe = 0;
                self.failures = (self.failures + 1).min(11);
                self.jitter = a.clamp(0, 1000);
                self.enter(RETRY, now);
            }
            LINK_STOP => {
                *self = Self::default();
            }
            // TICK/HANDOFF(now, last sent sequence). The adapter emits the
            // probe synchronously so its sequence cannot be taken by another RPC.
            LINK_TICK | LINK_HANDOFF => {
                if self.phase == OFF
                    || (event == LINK_TICK && now < self.due)
                    || (event == LINK_HANDOFF && self.phase != ONLINE)
                {
                    return LINK_WAIT;
                }
                if self.phase == ONLINE && self.profile != LINK_CENTER as i64 {
                    self.probe = a.saturating_add(1);
                    self.enter(PROBING, now);
                    return LINK_PROBE;
                }
                let retry = self.phase == RETRY;
                self.enter(OFF, now);
                return if retry { LINK_RECONNECT } else { LINK_EXPIRED };
            }
            _ => {}
        }
        LINK_WAIT
    }
}
