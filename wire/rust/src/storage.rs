// The host resolves each CLI, environment and bootstrap candidate to a config
// file before calling. Only presence flags and the selected index cross the ABI.
rule!(configSource(config, explicit, yokeConfig, yoke, legacy, bootstrap) {
    [config, explicit, yokeConfig, yoke, legacy, bootstrap]
        .iter()
        .position(|&present| present == 1)
        .unwrap_or(6) as i32
});

pub const STATE_CURRENT: &str = ".yoke";
pub const STATE_LEGACY: &str = ".agent-team";
pub const STATE_INBOX: &str = "inbox";
pub const STATE_NEW: i32 = 0;
pub const STATE_EXISTING: i32 = 1;
pub const STATE_COMPATIBLE: i32 = 2;
pub const STATE_CONFLICT: i32 = 3;

rule!(stateLayout(current, legacy) {
    match (current != 0, legacy != 0) {
        (false, false) => STATE_NEW,
        (true, false) => STATE_EXISTING,
        (false, true) => STATE_COMPATIBLE,
        (true, true) => STATE_CONFLICT,
    }
});

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_present_config_source_wins() {
        for mask in 0u32..64 {
            let flag = |i: u32| ((mask >> i) & 1) as i32;
            let selected = configSource(flag(0), flag(1), flag(2), flag(3), flag(4), flag(5));
            assert_eq!(selected, (mask | 64).trailing_zeros() as i32);
        }
    }

    #[test]
    fn state_directories_are_mutually_exclusive() {
        assert_eq!(stateLayout(0, 0), STATE_NEW);
        assert_eq!(stateLayout(1, 0), STATE_EXISTING);
        assert_eq!(stateLayout(0, 1), STATE_COMPATIBLE);
        assert_eq!(stateLayout(1, 1), STATE_CONFLICT);
    }
}
