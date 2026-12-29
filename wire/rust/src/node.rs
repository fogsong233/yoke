// Build-time protocol constants. Hosts keep the native URL and header APIs.
pub const NODE_PATH: &str = "/api/node";
pub const NODE_ID_HEADER: &str = "x-agent-node";
pub const NODE_KEEPALIVE_HEADER: &str = "x-agent-node-keepalive";
pub const NODE_KEEPALIVE: &str = "channel-ack";
pub const NODE_CONNECT_MS: i32 = 10000;
pub const NODE_ACTIVE: i32 = 0;
pub const NODE_BACKGROUND: i32 = 1;
pub const NODE_QUIET: i32 = 2;

// Milliseconds. The desktop and foreground mobile client share profile 0.
// Background and quiet mobile clients keep their longer idle budgets.
fn timing(profile: i32) -> (i32, i32, i32) {
    match profile {
        NODE_BACKGROUND => (90_000, 4_000, 120_000),
        NODE_QUIET => (120_000, 10_000, 300_000),
        _ => (30_000, 500, 15_000),
    }
}

pub fn nodeHeartbeatMs(profile: i32) -> i32 {
    timing(profile).0
}

pub fn nodeProbeTimeoutMs() -> i32 {
    12_000
}

// A center must outlive the longest mobile heartbeat and a delayed reply.
pub fn centerIdleTimeoutMs() -> i32 {
    nodeHeartbeatMs(NODE_QUIET) + 60_000
}
rule!(centerHandshakeMs() { 15_000 });

// Failures are one-based. Jitter is a host-provided sample in thousandths.
// Cap first, then jitter over the upper half to avoid synchronized retries.
pub fn nodeRetryDelay(profile: i32, failures: i32, jitter: i32) -> i32 {
    let (_, base, cap) = timing(profile);
    let exponent = failures.clamp(1, 11) - 1;
    let delay = (base << exponent).min(cap);
    delay * (1_000 + jitter.clamp(0, 1_000)) / 2_000
}
