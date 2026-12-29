//! The device-side session protocol. A send starts a turn, but resolving the
//! send RPC need not end it. A backend can also go idle before that RPC returns.
//! Keep the center's turn number separate from the lifetime of host callbacks.

// Index by the exact wire name. Unknown commands map to -1 on both hosts.
pub const AGENT_ACTIONS: &str = "send/steer/interrupt/abort/sessionId/usage/model/effort/fast/goal/tools/context/info/stopTask/cancelWake";
pub const AGENT_SEND: i32 = 0;
pub const AGENT_STEER: i32 = 1;
pub const AGENT_INTERRUPT: i32 = 2;
pub const AGENT_ABORT: i32 = 3;
pub const AGENT_SESSION_ID: i32 = 4;
pub const AGENT_USAGE: i32 = 5;
pub const AGENT_MODEL: i32 = 6;
pub const AGENT_EFFORT: i32 = 7;
pub const AGENT_FAST: i32 = 8;
pub const AGENT_GOAL: i32 = 9;
pub const AGENT_TOOLS: i32 = 10;
pub const AGENT_CONTEXT: i32 = 11;
pub const AGENT_INFO: i32 = 12;
pub const AGENT_STOP_TASK: i32 = 13;
pub const AGENT_CANCEL_WAKE: i32 = 14;

pub const AGENT_RESTORE: i32 = 20;
pub const AGENT_DESTROY: i32 = 21;
pub const AGENT_STATUS: i32 = 22;
pub const AGENT_SETTLED: i32 = 23;
pub const AGENT_CURRENT: i32 = 24;
pub const AGENT_REPLY: i32 = 25;
pub const AGENT_EMIT: i32 = 30;
pub const AGENT_IGNORE: i32 = 31;
pub const AGENT_TRUE: i32 = 32;
pub const AGENT_FALSE: i32 = 33;
pub const AGENT_INVALID: i32 = -1;
pub const AGENT_BUSY: i32 = -2;
pub const AGENT_LIMIT: i32 = -3;
pub const AGENT_MODEL_UNAVAILABLE: i32 = -4;
pub const AGENT_INVALID_TURN: i32 = -5;
pub const AGENT_STEER_LIMIT: i32 = -6;
pub const AGENT_STEER_QUEUE: i32 = 16;

const NEW: i64 = 0;
const IDLE: i64 = 1;
const STARTING: i64 = 2;
const ACTIVE: i64 = 3;
const CLOSED: i64 = 4;

machine!(AgentSession {
    phase,
    task,
    turn,
    generation,
    running,
    interrupting
});

impl AgentSession {
    fn enter(&mut self, phase: i64) {
        self.phase = phase;
        self.running = matches!(phase, STARTING | ACTIVE) as i64;
        if self.running == 0 {
            self.interrupting = 0;
        }
    }

    pub fn step(&mut self, event: i32, a: i64, b: i64, c: i64, d: i64) -> i32 {
        match event {
            // RESTORE(requested task scope, persisted task scope, has usage).
            AGENT_RESTORE => {
                if a != b || c == 0 || (self.phase != NEW && a != self.task) {
                    return AGENT_INVALID;
                }
                if self.phase != NEW {
                    return AGENT_IGNORE;
                }
                self.task = a;
                self.enter(IDLE);
                AGENT_RESTORE
            }
            _ if self.phase == CLOSED || self.phase == NEW => AGENT_IGNORE,
            AGENT_DESTROY | AGENT_ABORT => {
                self.generation += 1;
                self.enter(if event == AGENT_DESTROY { CLOSED } else { IDLE });
                event
            }
            // SEND(turn, active turns on device, capacity or zero, unavailable model).
            // Validate before reserving a slot or changing the outgoing turn label.
            AGENT_SEND => {
                if self.running != 0 {
                    return AGENT_BUSY;
                }
                if c > 0 && b >= c {
                    return AGENT_LIMIT;
                }
                if d != 0 {
                    return AGENT_MODEL_UNAVAILABLE;
                }
                if !(1..=9_007_199_254_740_991).contains(&a) {
                    return AGENT_INVALID_TURN;
                }
                self.turn = a;
                self.generation += 1;
                self.enter(STARTING);
                AGENT_SEND
            }
            // STEER(compact command, unavailable, pending messages).
            AGENT_STEER => {
                if self.running == 0 || self.interrupting != 0 || a != 0 || b != 0 {
                    AGENT_FALSE
                } else if c >= AGENT_STEER_QUEUE as i64 {
                    AGENT_STEER_LIMIT
                } else {
                    AGENT_STEER
                }
            }
            // INTERRUPT(unavailable). Repeated Stop is acknowledged without
            // launching another request. A failed interrupt can be retried.
            AGENT_INTERRUPT => {
                if self.running == 0 || a != 0 {
                    AGENT_FALSE
                } else if self.interrupting != 0 {
                    AGENT_TRUE
                } else {
                    self.interrupting = 1;
                    AGENT_INTERRUPT
                }
            }
            AGENT_SESSION_ID if self.running != 0 => AGENT_BUSY,
            AGENT_SESSION_ID..=AGENT_CANCEL_WAKE => event,
            AGENT_CURRENT if a == self.generation && self.running != 0 => AGENT_TRUE,
            AGENT_CURRENT => AGENT_IGNORE,
            // STATUS/SETTLED/REPLY(generation, running, interrupt pending or -1, command).
            // While starting, unrelated status reads cannot release the slot.
            // SETTLED carries an explicit state transition from the backend.
            AGENT_STATUS | AGENT_SETTLED | AGENT_REPLY => {
                if a != self.generation {
                    return AGENT_IGNORE;
                }
                // Neither tool grants nor steer acknowledgements change the
                // public state. Consumption and unread messages are events.
                if event == AGENT_REPLY && matches!(d as i32, AGENT_TOOLS | AGENT_STEER) {
                    return AGENT_IGNORE;
                }
                if b != 0 {
                    self.enter(ACTIVE);
                    if c >= 0 {
                        self.interrupting = c;
                    }
                } else if self.phase != STARTING
                    || event == AGENT_SETTLED
                    || (event == AGENT_REPLY && d == AGENT_SEND as i64)
                {
                    self.enter(IDLE);
                }
                AGENT_EMIT
            }
            _ => AGENT_INVALID,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> AgentSession {
        let mut s = AgentSession::default();
        assert_eq!(s.step(AGENT_RESTORE, 0, 0, 1, 0), AGENT_RESTORE);
        s
    }

    #[test]
    fn wire_action_identifiers_match_host_adapters() {
        let actions = AGENT_ACTIONS.split('/').collect::<Vec<_>>();
        let commands = [
            (AGENT_SEND, "send"),
            (AGENT_STEER, "steer"),
            (AGENT_INTERRUPT, "interrupt"),
            (AGENT_ABORT, "abort"),
            (AGENT_SESSION_ID, "sessionId"),
            (AGENT_USAGE, "usage"),
            (AGENT_MODEL, "model"),
            (AGENT_EFFORT, "effort"),
            (AGENT_FAST, "fast"),
            (AGENT_GOAL, "goal"),
            (AGENT_TOOLS, "tools"),
            (AGENT_CONTEXT, "context"),
            (AGENT_INFO, "info"),
            (AGENT_STOP_TASK, "stopTask"),
            (AGENT_CANCEL_WAKE, "cancelWake"),
        ];
        assert_eq!(actions.len(), commands.len());
        for (id, name) in commands {
            assert_eq!(actions[id as usize], name);
        }
    }

    #[test]
    fn restore_is_idempotent_only_for_the_same_scope() {
        let mut s = AgentSession::default();
        assert_eq!(s.step(AGENT_RESTORE, 0, 1, 1, 0), AGENT_INVALID);
        assert_eq!(s.step(AGENT_RESTORE, 1, 1, 0, 0), AGENT_INVALID);
        assert_eq!(s.step(AGENT_RESTORE, 1, 1, 1, 0), AGENT_RESTORE);
        assert_eq!(s.task, 1);
        assert_eq!(s.step(AGENT_SEND, 3, 0, 0, 0), AGENT_SEND);
        assert_eq!(s.step(AGENT_RESTORE, 1, 1, 1, 0), AGENT_IGNORE);
        assert_eq!(s.step(AGENT_RESTORE, 0, 0, 1, 0), AGENT_INVALID);
        assert_eq!(s.step(-1, 0, 0, 0, 0), AGENT_INVALID);
        assert_eq!((s.running, s.turn), (1, 3));
    }

    #[test]
    fn failed_admission_never_occupies_a_slot_or_relabels_events() {
        let mut s = session();
        assert_eq!(s.step(AGENT_SEND, 0, 0, 4, 0), AGENT_INVALID_TURN);
        assert_eq!(s.step(AGENT_SEND, 1, 0, 4, 1), AGENT_MODEL_UNAVAILABLE);
        assert_eq!(s.step(AGENT_SEND, 1, 4, 4, 0), AGENT_LIMIT);
        assert_eq!((s.running, s.turn, s.generation), (0, 0, 0));
        assert_eq!(s.step(AGENT_SEND, 1, 3, 4, 0), AGENT_SEND);
        assert_eq!(s.step(AGENT_REPLY, 1, 0, 0, AGENT_INFO.into()), AGENT_EMIT);
        assert_eq!(s.step(AGENT_SEND, 2, 0, 0, 0), AGENT_BUSY);
        assert_eq!(s.step(AGENT_SESSION_ID, 0, 0, 0, 0), AGENT_BUSY);
        assert_eq!((s.running, s.turn), (1, 1));
        assert_eq!(s.step(AGENT_REPLY, 1, 0, 0, AGENT_SEND.into()), AGENT_EMIT);
        assert_eq!(s.running, 0);
    }

    #[test]
    fn interrupt_blocks_steering_and_can_be_retried_after_failure() {
        let mut s = session();
        assert_eq!(s.step(AGENT_STEER, 0, 0, 0, 0), AGENT_FALSE);
        assert_eq!(s.step(AGENT_INTERRUPT, 0, 0, 0, 0), AGENT_FALSE);
        assert_eq!(s.step(AGENT_SEND, 42, 0, 0, 0), AGENT_SEND);
        assert_eq!(s.step(AGENT_REPLY, 1, 1, 0, AGENT_SEND.into()), AGENT_EMIT);
        assert_eq!(s.step(AGENT_STEER, 1, 0, 0, 0), AGENT_FALSE);
        assert_eq!(s.step(AGENT_STEER, 0, 1, 0, 0), AGENT_FALSE);
        assert_eq!(s.step(AGENT_STEER, 0, 0, 16, 0), AGENT_STEER_LIMIT);
        assert_eq!(s.step(AGENT_STEER, 0, 0, 1, 0), AGENT_STEER);
        assert_eq!(s.step(AGENT_INTERRUPT, 0, 0, 0, 0), AGENT_INTERRUPT);
        assert_eq!(s.step(AGENT_INTERRUPT, 0, 0, 0, 0), AGENT_TRUE);
        assert_eq!(s.step(AGENT_STEER, 0, 0, 0, 0), AGENT_FALSE);
        assert_eq!(
            s.step(AGENT_REPLY, 1, 1, 0, AGENT_INTERRUPT.into()),
            AGENT_EMIT
        );
        assert_eq!(s.step(AGENT_INTERRUPT, 0, 0, 0, 0), AGENT_INTERRUPT);
        assert_eq!(s.step(AGENT_SETTLED, 1, 0, -1, 0), AGENT_EMIT);
        assert_eq!((s.running, s.interrupting), (0, 0));
    }

    #[test]
    fn only_the_current_turn_can_settle_or_emit() {
        let mut s = session();
        assert_eq!(s.step(AGENT_SEND, 7, 0, 0, 0), AGENT_SEND);
        let first = s.generation;
        assert_eq!(s.step(AGENT_CURRENT, first, 0, 0, 0), AGENT_TRUE);
        assert_eq!(s.step(AGENT_SETTLED, first, 0, 0, 0), AGENT_EMIT);
        assert_eq!(s.step(AGENT_SEND, 8, 0, 0, 0), AGENT_SEND);
        assert_eq!(
            s.step(AGENT_REPLY, first, 0, 0, AGENT_SEND.into()),
            AGENT_IGNORE
        );
        assert_eq!(s.step(AGENT_CURRENT, first, 0, 0, 0), AGENT_IGNORE);
        assert_eq!((s.running, s.turn), (1, 8));
        let second = s.generation;
        assert_eq!(s.step(AGENT_ABORT, 0, 0, 0, 0), AGENT_ABORT);
        assert_eq!(s.step(AGENT_STATUS, second, 1, 0, 0), AGENT_IGNORE);
        assert_eq!(s.step(AGENT_DESTROY, 0, 0, 0, 0), AGENT_DESTROY);
        assert_eq!(s.step(AGENT_STATUS, s.generation, 1, 0, 0), AGENT_IGNORE);
        assert_eq!(s.step(AGENT_SEND, 9, 0, 0, 0), AGENT_IGNORE);
    }
}
