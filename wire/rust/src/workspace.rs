// A positive sort key avoids sending paths or project IDs through the ABI.
// Higher priority criteria dominate every possible combination of lower ones.
// Lengths are UTF-16 code units on both hosts. Preserve input order on ties.
rule!(workspaceRank(online, archived, sameProject, sameHost, rootLength, source) {
    let depth = rootLength.clamp(0, (1 << 26) - 1);
    (i32::from(online == 1) << 30)
        | (i32::from(archived == 0) << 29)
        | (i32::from(sameProject == 1) << 28)
        | (i32::from(sameHost == 1) << 27)
        | (depth << 1)
        | i32::from(source == 1)
});
