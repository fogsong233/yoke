//! Ordered peer data channels share one duplex state machine. The host keeps
//! the byte buffers, async operations, timers and the native WebRTC handle.
use crate::transfer::{blockSize, frameEnd, frameSize, maxWindow};

pub const PEER_CONFIGURE: i32 = 1;
pub const PEER_EXCHANGE: i32 = 2;
pub const PEER_SEND: i32 = 3;
pub const PEER_REQUEST: i32 = 4;
pub const PEER_RESPONSE: i32 = 5;
pub const PEER_FRAME: i32 = 6;
pub const PEER_SENT: i32 = 7;
pub const PEER_HEADER: i32 = 8;
pub const PEER_BODY: i32 = 9;
pub const PEER_POLL: i32 = 10;
pub const PEER_CLOSE: i32 = 11;

pub const PEER_OK: i32 = 0;
pub const PEER_PARTIAL: i32 = 1;
pub const PEER_NOTIFY: i32 = 2;
pub const PEER_REPLY: i32 = 3;
pub const PEER_COMPLETE: i32 = 4;
pub const PEER_QUEUE: i32 = 5;
pub const PEER_RESPOND: i32 = 6;
pub const PEER_REFLECT: i32 = 7;
pub const PEER_NEXT: i32 = 8;
pub const PEER_WAIT: i32 = 9;
pub const PEER_LOST: i32 = -1;
pub const PEER_BUSY: i32 = -2;
pub const PEER_INVALID: i32 = -3;

pub const PEER_IDLE_MS: i32 = 7000;
pub const PEER_OPEN_MS: i32 = 5500;
pub const PEER_ECHO_WIRE: i32 = -1;
pub const PEER_NOTIFY_WIRE: i32 = -2;

machine!(PeerStream {
    phase,
    responder,
    notify,
    skipAck,
    route,
    size,
    received,
    width,
    sent,
    replies,
    offset0,
    offset1,
    offset2,
    offset3,
    queued,
    echoes,
    sending,
    outgoing,
    cursor
});

const HEADER: i64 = 1;
const BODY: i64 = 2;
const CLOSED: i64 = -1;
const ECHO: i64 = PEER_ECHO_WIRE as u32 as i64;
const NOTIFY: i64 = PEER_NOTIFY_WIRE as u32 as i64;

// Hosts decode the ASCII hex tag as absent (0), valid (1) or malformed (-1).
// The reserved offsets belong to the channel, never to file data.
fn header_size(offset: i64, bytes: i64, tag: i64) -> i32 {
    if !(0..=u32::MAX as i64).contains(&offset) || !(0..=blockSize() as i64).contains(&bytes) {
        return PEER_INVALID;
    }
    if offset == NOTIFY && !(1..=frameSize() as i64).contains(&bytes) {
        return PEER_INVALID;
    }
    match tag {
        0 => 8,
        1 if offset != ECHO && offset != NOTIFY => 72,
        _ => PEER_INVALID,
    }
}

impl PeerStream {
    fn step(&mut self, event: i32, a: i64, b: i64, c: i64, d: i64) -> i32 {
        if self.phase == CLOSED {
            return PEER_LOST;
        }
        if self.phase == 0 && event == PEER_CONFIGURE {
            self.phase = HEADER;
            self.responder = a;
            self.notify = b;
            self.skipAck = c;
            return PEER_OK;
        }
        if self.phase == 0 || event == PEER_CLOSE {
            return self.close();
        }
        match event {
            PEER_EXCHANGE => {
                if !(1..=maxWindow() as i64).contains(&a) {
                    return PEER_INVALID;
                }
                if self.width != 0 || self.sending != 0 {
                    return PEER_BUSY;
                }
                self.width = a;
                PEER_OK
            }
            PEER_SEND | PEER_REQUEST | PEER_RESPONSE => self.send(event, a, b, c, d),
            PEER_FRAME if self.sending != 0 && self.cursor < self.outgoing => {
                self.cursor = (self.cursor + frameSize() as i64).min(self.outgoing);
                self.cursor as i32
            }
            // Commit immediately before handing the last frame to WebRTC:
            // a native transport may synchronously deliver its reply in send().
            PEER_SENT if self.sending != 0 && self.cursor == self.outgoing => {
                let operation = self.sending as i32;
                self.sending = 0;
                self.outgoing = 0;
                self.cursor = 0;
                match operation {
                    PEER_REQUEST => {
                        self.sent += 1;
                        if self.sent < self.width {
                            PEER_NEXT
                        } else {
                            PEER_OK
                        }
                    }
                    PEER_RESPONSE => {
                        self.queued -= 1;
                        self.echoes >>= 1;
                        self.next_response()
                    }
                    _ => PEER_OK,
                }
            }
            PEER_HEADER if self.phase == HEADER => self.header(a, b, c, d),
            PEER_BODY if self.phase == BODY && (1..=frameSize() as i64).contains(&a) => {
                let end = frameEnd(self.size as i32, self.received as i32, a as i32);
                if end < 0 {
                    return self.close();
                }
                self.received = end as i64;
                self.receive()
            }
            PEER_POLL if a <= frameSize() as i64 && self.sending == 0 => PEER_OK,
            PEER_POLL if b < PEER_IDLE_MS as i64 => PEER_WAIT,
            _ => self.close(),
        }
    }

    fn send(&mut self, operation: i32, offset: i64, bytes: i64, tag: i64, buffered: i64) -> i32 {
        if self.sending != 0 || buffered > blockSize() as i64 + 72 {
            return PEER_BUSY;
        }
        let header = header_size(offset, bytes, tag);
        if header < 0 || (offset == NOTIFY && operation != PEER_SEND) {
            return PEER_INVALID;
        }
        if operation == PEER_REQUEST {
            if self.sent >= self.width {
                return self.close();
            }
            match self.sent {
                0 => self.offset0 = offset,
                1 => self.offset1 = offset,
                2 => self.offset2 = offset,
                3 => self.offset3 = offset,
                _ => return self.close(),
            }
        } else if operation == PEER_RESPONSE && self.queued == 0 {
            return self.close();
        }
        self.sending = operation as i64;
        self.outgoing = bytes;
        header
    }

    fn expected(&self, offset: i64) -> bool {
        if self.replies >= self.sent {
            return false;
        }
        match self.replies {
            0 => offset == self.offset0,
            1 => offset == self.offset1,
            2 => offset == self.offset2,
            3 => offset == self.offset3,
            _ => false,
        }
    }

    // Classify once, before allocating a payload. A concurrent send must not
    // change the meaning of a message while its remaining fragments arrive.
    fn header(&mut self, offset: i64, bytes: i64, length: i64, tag: i64) -> i32 {
        let header = header_size(offset, bytes, tag);
        if header < 0 || header as i64 != length {
            return self.close();
        }
        let route = if offset == NOTIFY {
            if self.notify == 0 {
                return self.close();
            }
            PEER_NOTIFY
        } else if self.expected(offset) && (self.responder == 0 || offset != 0 || bytes == 0) {
            PEER_REPLY
        } else if self.skipAck != 0 && self.width == 0 && offset == 0 && bytes == 0 && tag == 0 {
            PEER_OK
        } else if self.responder != 0 && tag == 0 && self.queued < maxWindow() as i64 {
            if offset == ECHO {
                PEER_REFLECT
            } else {
                PEER_RESPOND
            }
        } else {
            return self.close();
        };
        self.route = route as i64;
        self.size = bytes;
        self.receive()
    }

    fn receive(&mut self) -> i32 {
        if self.received < self.size {
            self.phase = BODY;
            return PEER_PARTIAL;
        }
        let route = self.route as i32;
        self.phase = HEADER;
        self.route = 0;
        self.size = 0;
        self.received = 0;
        match route {
            PEER_REPLY => {
                self.replies += 1;
                if self.replies < self.width {
                    return PEER_REPLY;
                }
                self.width = 0;
                self.sent = 0;
                self.replies = 0;
                PEER_COMPLETE
            }
            PEER_REFLECT | PEER_RESPOND => {
                if route == PEER_REFLECT {
                    self.echoes |= 1 << self.queued;
                }
                self.queued += 1;
                if self.queued == 1 {
                    self.next_response()
                } else {
                    PEER_QUEUE
                }
            }
            _ => route,
        }
    }

    // Echoes share the responder FIFO so probes never overtake disk writes.
    fn next_response(&self) -> i32 {
        if self.queued == 0 {
            PEER_OK
        } else if self.echoes & 1 != 0 {
            PEER_REFLECT
        } else {
            PEER_RESPOND
        }
    }

    fn close(&mut self) -> i32 {
        *self = Self::default();
        self.phase = CLOSED;
        PEER_LOST
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stream(responder: bool) -> PeerStream {
        let mut s = PeerStream::default();
        assert_eq!(s.step(PEER_CONFIGURE, responder as i64, 1, 0, 0), PEER_OK);
        s
    }

    #[test]
    fn independent_directions_preserve_window_order_and_commit_only_complete_replies() {
        let mut s = stream(false);
        let frame = frameSize() as i64;
        assert_eq!(s.step(PEER_EXCHANGE, 5, 0, 0, 0), PEER_INVALID);
        assert_eq!(s.step(PEER_EXCHANGE, 2, 0, 0, 0), PEER_OK);
        assert_eq!(s.step(PEER_EXCHANGE, 1, 0, 0, 0), PEER_BUSY);
        assert_eq!(s.step(PEER_REQUEST, 0, 0, 0, 0), 8);
        assert_eq!(s.step(PEER_SENT, 0, 0, 0, 0), PEER_NEXT);
        assert_eq!(s.step(PEER_REQUEST, frame, frame + 1, 0, 0), 8);
        assert_eq!(s.step(PEER_FRAME, 0, 0, 0, 0), frame as i32);
        assert_eq!(s.step(PEER_SEND, NOTIFY, 1, 0, 0), PEER_BUSY);
        assert_eq!(s.step(PEER_HEADER, NOTIFY, 3, 8, 0), PEER_PARTIAL);
        assert_eq!(s.step(PEER_BODY, 3, 0, 0, 0), PEER_NOTIFY);
        assert_eq!(s.step(PEER_HEADER, 0, 0, 8, 0), PEER_REPLY);
        assert_eq!(s.step(PEER_FRAME, 0, 0, 0, 0), frame as i32 + 1);
        assert_eq!(s.step(PEER_SENT, 0, 0, 0, 0), PEER_OK);
        assert_eq!(s.step(PEER_HEADER, frame, 3, 72, 1), PEER_PARTIAL);
        assert_eq!(s.step(PEER_BODY, 1, 0, 0, 0), PEER_PARTIAL);
        assert_eq!((s.replies, s.received), (1, 1));
        assert_eq!(s.step(PEER_BODY, 2, 0, 0, 0), PEER_COMPLETE);
        assert_eq!((s.width, s.sent, s.replies, s.received), (0, 0, 0, 0));
        assert_eq!(s.step(PEER_EXCHANGE, 1, 0, 0, 0), PEER_OK);
    }

    #[test]
    fn rejects_receipts_for_prepared_but_unsent_bytes_and_wrong_offsets() {
        for (sent, offset) in [(false, 10), (true, 11)] {
            let mut s = stream(false);
            assert_eq!(s.step(PEER_EXCHANGE, 1, 0, 0, 0), PEER_OK);
            assert_eq!(s.step(PEER_REQUEST, 10, 2, 0, 0), 8);
            assert_eq!(s.step(PEER_FRAME, 0, 0, 0, 0), 2);
            if sent {
                assert_eq!(s.step(PEER_SENT, 0, 0, 0, 0), PEER_OK);
            }
            assert_eq!(s.step(PEER_HEADER, offset, 0, 8, 0), PEER_LOST);
            assert_eq!((s.width, s.sending, s.phase), (0, 0, CLOSED));
            assert_eq!(s.step(PEER_EXCHANGE, 1, 0, 0, 0), PEER_LOST);
        }
    }

    #[test]
    fn bounded_fifo_serializes_echoes_and_slow_handlers() {
        let mut s = stream(true);
        assert_eq!(s.step(PEER_HEADER, 0, 0, 8, 0), PEER_RESPOND);
        for offset in [ECHO, 2, ECHO] {
            assert_eq!(s.step(PEER_HEADER, offset, 0, 8, 0), PEER_QUEUE);
        }
        let mut overflow = s.clone();
        assert_eq!(overflow.step(PEER_HEADER, 4, 0, 8, 0), PEER_LOST);
        assert_eq!(overflow.queued, 0);
        for (offset, next) in [
            (0, PEER_REFLECT),
            (ECHO, PEER_RESPOND),
            (2, PEER_REFLECT),
            (ECHO, PEER_OK),
        ] {
            assert_eq!(s.step(PEER_RESPONSE, offset, 0, 0, 0), 8);
            assert_eq!(s.step(PEER_SENT, 0, 0, 0, 0), next);
        }
        assert_eq!((s.queued, s.echoes), (0, 0));
    }

    #[test]
    fn malformed_or_oversized_frames_close_before_any_host_copy() {
        for (offset, bytes, length, tag) in [
            (0, u32::MAX as i64, 8, 0),
            (1, 1, 9, 0),
            (0, 0, 72, -1),
            (ECHO, 0, 72, 1),
            (NOTIFY, 0, 8, 0),
            (NOTIFY, 1, 72, 1),
            (NOTIFY, frameSize() as i64 + 1, 8, 0),
        ] {
            assert_eq!(
                stream(true).step(PEER_HEADER, offset, bytes, length, tag),
                PEER_LOST
            );
        }
        for bytes in [0, 3, 1 << 32] {
            let mut s = stream(true);
            assert_eq!(s.step(PEER_HEADER, 9, 2, 8, 0), PEER_PARTIAL);
            assert_eq!(s.step(PEER_BODY, bytes, 0, 0, 0), PEER_LOST);
            assert_eq!((s.size, s.received, s.phase), (0, 0, CLOSED));
        }
    }

    #[test]
    fn a_stalled_native_send_queue_is_terminal() {
        let mut s = stream(false);
        let buffered = frameSize() as i64 + 1;
        assert_eq!(s.step(PEER_POLL, buffered, 0, 0, 0), PEER_WAIT);
        assert_eq!(s.step(PEER_POLL, buffered - 1, 10, 0, 0), PEER_OK);
        assert_eq!(
            s.step(PEER_POLL, buffered, PEER_IDLE_MS as i64, 0, 0),
            PEER_LOST
        );
        assert_eq!(s.step(PEER_SEND, NOTIFY, 1, 0, 0), PEER_LOST);
    }
}
