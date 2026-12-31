// Routes are actions returned to the host. A peer may negotiate TURN internally,
// in which case it reports RELAY only after all peer routes are exhausted.
pub const STOP: i32 = -1;
pub const DIRECT: i32 = 1;
pub const RELAY: i32 = 2;
pub const CENTER: i32 = 3;
pub const REOPEN: i32 = 4;
pub const LOCAL: i32 = 5;
pub const PEER_SETUP_MS: i32 = 18000;
pub const LEGACY_RELAY_GRANTS: i32 = 5;

rule!(peerDialMs(route) {
    match route { DIRECT => 8_000, RELAY => PEER_SETUP_MS, _ => STOP }
});

use super::transfer::fileLimit;

rule!(startRoute(size, peer, local, cooling, peerOnly, centerAllowed) {
    if size < 0 || size > fileLimit() { return STOP; }
    if size > 0 && peer == 1 {
        if local == 1 { return LOCAL; }
        if peerOnly == 1 || cooling == 0 { return DIRECT; }
    }
    if peerOnly == 0 && centerAllowed == 1 { CENTER } else { STOP }
});

// Without an error body only transient gateway failures can change peer routes.
// A reported failure must go through the protocol's code/status checks instead.
rule!(retryEmptyHttp(status) {
    i32::from(matches!(status, 502..=504))
});

rule!(recoverRoute(route, retryable, resumable, reopen, peerOnly) {
    if retryable != 1 { return STOP; }
    match route {
        DIRECT => RELAY,
        RELAY if peerOnly == 0 && resumable == 1 => CENTER,
        RELAY if peerOnly == 0 && reopen == 1 => REOPEN,
        _ => STOP,
    }
});

rule!(retryDelay(attempt) {
    if !(0..8).contains(&attempt) { return STOP; }
    (250 << attempt).min(5000)
});

rule!(cooldownMs() { 60_000 });
