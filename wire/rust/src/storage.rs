// The host resolves each CLI, environment and bootstrap candidate to a config
// file before calling. Only presence flags and the selected index cross the ABI.
rule!(configSource(config, explicit, yokeConfig, yoke, legacy, bootstrap) {
    [config, explicit, yokeConfig, yoke, legacy, bootstrap]
        .iter()
        .position(|&present| present == 1)
        .unwrap_or(6) as i32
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
}
