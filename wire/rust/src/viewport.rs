const UNITS: i64 = 1_000_000;

// A normalized viewport edge maps to the same half-open desktop rect in both
// orientations. Trailing edges round outward so they include partially visible pixels.
rule!(viewportEdge(units, extent, trailing) {
    if !(0..=UNITS as i32).contains(&units) || !(1..=16384).contains(&extent) {
        return -1;
    }
    let scaled = i64::from(units) * i64::from(extent);
    match trailing {
        0 => (scaled / UNITS) as i32,
        1 => ((scaled + UNITS - 1) / UNITS) as i32,
        _ => -1,
    }
});
