use super::{node::*, routing::*, transfer::*, workspace::*};

#[test]
fn input_credit_waits_for_driver_completion_even_when_delivery_is_fast() {
    use super::surface::*;
    let mut sender = InputSender::default();
    let mut receiver = InputOrder::default();
    for seq in 1..=32 {
        assert_eq!(sender.step(INPUT_READY, 0, 0, 0, 0), INPUT_COMMIT);
        assert_eq!(sender.step(INPUT_SENT, seq, 0, 0, 0), INPUT_COMMIT);
        assert_eq!(receiver.step(INPUT_ARRIVE, seq, 0, 0, 0), INPUT_COMMIT);
    }
    assert_eq!(sender.step(INPUT_READY, 8, 0, 0, 0), INPUT_HOLD);
    assert_eq!(receiver.step(INPUT_ARRIVE, 33, 0, 0, 0), INPUT_OVERFLOW);
    for seq in 1..=40 {
        assert_eq!(receiver.step(INPUT_TAKE, 0, 0, 0, 0), INPUT_COMMIT);
        assert_eq!(receiver.running, seq);
        let epoch = i64::from(seq > 1);
        let expected = if seq == 2 { INPUT_STALE } else { INPUT_COMMIT };
        assert_eq!(receiver.step(INPUT_CHECK, seq, i64::from(seq > 2), epoch, 0), expected);
        assert_eq!(receiver.step(INPUT_DONE, seq, 0, 0, 0), INPUT_COMMIT);
        assert_eq!(sender.step(INPUT_ACK, seq, 0, 0, 0), INPUT_COMMIT);
        if seq <= 8 {
            assert_eq!(sender.step(INPUT_READY, 0, 0, 0, 0), INPUT_COMMIT);
            assert_eq!(sender.step(INPUT_SENT, seq + 32, 0, 0, 0), INPUT_COMMIT);
            assert_eq!(receiver.step(INPUT_ARRIVE, seq + 32, 0, 0, 0), INPUT_COMMIT);
        }
    }
    assert_eq!(sender.completed, 40);
    assert_eq!(receiver.completed, 40);
}

#[test]
fn a_deeper_offline_or_archived_root_cannot_steal_a_file() {
    let ranks = [
        workspaceRank(0, 0, 1, 1, i32::MAX, 1),
        workspaceRank(1, 1, 1, 1, i32::MAX, 1),
        workspaceRank(1, 0, 0, 1, i32::MAX, 1),
        workspaceRank(1, 0, 1, 0, i32::MAX, 1),
        workspaceRank(1, 0, 1, 1, 2, 0),
        workspaceRank(1, 0, 1, 1, 2, 1),
        workspaceRank(1, 0, 1, 1, 3, 0),
    ];
    assert!(ranks.windows(2).all(|pair| pair[0] < pair[1]));
}

#[test]
fn every_window_can_be_reconstructed_from_its_blocks() {
    for width in 1..=maxWindow() {
        for size in [
            0,
            1,
            blockSize() - 1,
            blockSize(),
            blockSize() + 1,
            fileLimit(),
        ] {
            let mut start = 0;
            loop {
                let end = windowEnd(size, start, width);
                let count = blockCount(size, start, width);
                assert!((1..=width).contains(&count));
                let mut cursor = start;
                for _ in 0..count {
                    let bytes = (size - cursor).min(blockSize());
                    let last = i32::from(cursor + bytes == size);
                    assert_eq!(
                        readEnd(size, cursor, 1, cursor, bytes, last),
                        cursor + bytes
                    );
                    assert!(readEnd(size, cursor, 1, cursor, bytes, 1 - last) < 0);
                    if bytes > 0 {
                        cursor = writeEnd(size, cursor, cursor, bytes);
                    }
                }
                assert_eq!(end, cursor);
                assert_eq!(validAck(end, cursor, 0, 0), 1);
                if end == size {
                    break;
                }
                assert!(end > start);
                start = end;
            }
        }
    }
}

#[test]
fn missing_gateway_responses_allow_only_bounded_peer_recovery() {
    for status in 100..=599 {
        let retry = retryEmptyHttp(status);
        let gateway = [502, 503, 504].contains(&status);
        assert_eq!(
            recoverRoute(DIRECT, retry, 1, 1, 0),
            if gateway { RELAY } else { STOP }
        );
        assert_eq!(
            recoverRoute(RELAY, retry, 1, 1, 0),
            if gateway { CENTER } else { STOP }
        );
        assert_eq!(recoverRoute(RELAY, retry, 1, 1, 1), STOP);
        assert_eq!(recoverRoute(CENTER, retry, 1, 1, 0), STOP);
    }
}

#[test]
fn terminal_errors_and_peer_only_transfers_never_fall_back_to_the_center() {
    for route in [LOCAL, DIRECT, RELAY, CENTER, REOPEN, STOP] {
        for resume in 0..=1 {
            assert_eq!(recoverRoute(route, 0, resume, 1, 0), STOP);
            assert!(!matches!(
                recoverRoute(route, 1, resume, 1, 1),
                CENTER | REOPEN
            ));
        }
    }
}

#[test]
fn idle_budgets_cover_mobile_probes_and_backoff_stays_bounded() {
    assert_eq!(nodeHeartbeatMs(NODE_ACTIVE), 30_000);
    assert_eq!(nodeHeartbeatMs(NODE_BACKGROUND), 90_000);
    assert_eq!(nodeHeartbeatMs(NODE_QUIET), 120_000);
    assert_eq!(nodeRetryDelay(NODE_ACTIVE, 1, 1000), 500);
    assert_eq!(nodeRetryDelay(NODE_ACTIVE, 2, 500), 750);
    assert_eq!(nodeRetryDelay(NODE_ACTIVE, i32::MAX, 0), 7500);
    assert_eq!(nodeRetryDelay(NODE_ACTIVE, 20, 1000), 15_000);
    assert_eq!(nodeRetryDelay(NODE_BACKGROUND, 1, 1000), 4000);
    assert_eq!(nodeRetryDelay(NODE_BACKGROUND, 20, 0), 60_000);
    assert_eq!(nodeRetryDelay(NODE_QUIET, 20, 1000), 300_000);
    for profile in [NODE_ACTIVE, NODE_BACKGROUND, NODE_QUIET] {
        assert!(centerIdleTimeoutMs() > nodeHeartbeatMs(profile) + nodeProbeTimeoutMs());
        for failures in [i32::MIN, 0, 1, 2, 9, i32::MAX] {
            let low = nodeRetryDelay(profile, failures, i32::MIN);
            let high = nodeRetryDelay(profile, failures, i32::MAX);
            assert!(0 < low && low <= high && high <= 300_000);
        }
    }
}
