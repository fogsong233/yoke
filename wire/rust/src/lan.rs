fn class(ip: u32) -> i32 {
    match ip.to_be_bytes() {
        [127, 0, 0, 1] => 1,
        [10, ..] | [172, 16..=31, ..] | [192, 168, ..] => 2,
        [100, 64..=127, ..] => 3,
        _ => 0,
    }
}

rule!(lanAddress(address, virtualInterface) {
    if virtualInterface == 0 { class(address as u32) } else { 0 }
});

rule!(lanSameSubnet(local, remote, prefix) {
    let (local, remote) = (local as u32, remote as u32);
    match class(local) {
        1 => (local == remote) as i32,
        2 if class(remote) == 2 && (8..=32).contains(&prefix) => {
            ((local ^ remote) >> (32 - prefix) == 0) as i32
        }
        3 => (class(remote) == 3) as i32,
        _ => 0,
    }
});
pub const SURFACE_LAN_LEASE_MS: i32 = 20000;
