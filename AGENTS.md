# Yoke

Yoke is a self-hosted Studio for running Claude, Codex, Cursor, Qoder and Antigravity agents in local and remote workspaces. Read the [architecture](docs/architecture.md) before changing package boundaries.

## Engineering rules

- Keep the root `package.json` free of `"type": "module"`. `dist/server.js` is CommonJS. Put ESM settings in the package that owns them.
- Use typed schemas, discriminated unions, enums or sealed classes for protocol fields, transitions, routes, errors and events. Keep driver-specific normalization in Avionics. Business logic may not synthesize strings to reparse, rewrite them with `.replace()`, or infer behavior from error prose, prefixes or serialized JSON. Parsing an external format belongs at its typed boundary.
- Put shared platform-independent rules in `wire/rust`. Keep filesystem, networking and UI adapters thin. Verify Wasm and JNI against shared scenarios. `bootstrap.toml` contains exactly `config_path`. Put install and data paths in `config.toml` under `[storage]`. When replacing a path or API, remove its implementation and obsolete references throughout the repository.
- Use typed messages in `en` and `zh-CN` for user-facing controls, statuses, errors, empty views and accessibility labels. Test identical keys and interpolation placeholders. Protocol values, logs and user-authored content stay in their original form.
- Read event changes end to end, from adapter and workspace aggregation through WebSocket, client aggregation and rendering. The replay asserts convergence. Capture an actual SDK stream before depending on a new frame shape or order. Keep pinned transcripts intact unless every changed line is explained.
- Add regression tests for behavior changes and fixes. Cover every UI change with a render test. Use shared scenario vectors for shared state transitions. Fix failing tests without skipping, weakening or quarantining them.
- Real SDK calls use the user's accounts. Use an existing capture when possible. Record only necessary scenarios, sequentially, spaced apart. Never batch or parallelize real agent sessions.
- Preserve the existing layout unless the task requests a redesign. Add comments only for non-obvious invariants and external quirks.

## Deployment and branding

- Use Yoke, `fogsong233/yoke`, `.yoke/`, the `yoke` CLI and `YOKE_*` in new code and documentation.
- Keep the Cloudflare Worker name `agent-team-center`, persisted authentication namespaces, existing user data, and the `.agent-team/` and `AGENT_TEAM_*` compatibility readers. The resolver prefers current names and explicitly rejects simultaneous state directories. Preserve the user's `~/.claude/`, Claude CLI skill locations, and the fixture and replay contracts under `node/tests/snap/`.
- Never kill, restart or redeploy production directly. The live service on port 9800 can be the parent of the active session. Use the authorized deferred workflow only when the user explicitly requests a restart in the current turn. Never use `pkill -f` with patterns that can match the invoking shell. Stop isolated test processes by their verified PID.
- Keep `frontend/android/gradlew` executable in Git (`100755`). Use an isolated checkout and data root for smoke tests. Run `npm ci` in that checkout and use no cross-checkout dependency links.

## Task-specific skills

- [Capture SDK](.agents/skills/capture-sdk/SKILL.md) before relying on a new provider stream.
- [Stream debug](.agents/skills/stream-debug/SKILL.md) before editing stream aggregation or rendering.
- [Add model](.agents/skills/add-model/SKILL.md) before editing the Avionics model catalog.
- [Deploy](.agents/skills/deploy/SKILL.md) before operating any deployed service.
- [Review](.agents/skills/review/SKILL.md) for non-trivial changes, with an independent pass and reproduced findings.

## Verification

Use Node.js 26+ and install from the root. Desktop has its own lockfile and is installed with `npm ci --prefix frontend/desktop`. Build generated kernel bindings with `npm run build:kernel` after editing Rust.

- Local gate: `npm run check` (kernel generation check, strict TypeScript, ESLint and Prettier), `npm test`, `cargo test --manifest-path wire/rust/Cargo.toml` and `npm run build`. Keep lint active. Only `react-hooks/exhaustive-deps` may be disabled with the reason at the call site.
- Release gate: also run `npm run build:node`, `npm run build:server`, `npm run smoke:builds`, `npm run cf:verify` with `WRANGLER_SEND_METRICS=false`, `npm run test:desktop`, `node --test scripts/installer/installer.test.mjs scripts/installer/runtime.test.mjs`, `npm run build:desktop -- --stage` and `npm run smoke:desktop`. Validate native packages on Windows and Linux and run Android `./gradlew testDebugUnitTest` with SDK 34, JDK 21 and the kernel Rust targets.
- Recheck the current release-workflow version, artifact names and checksums, the clean worktree and Git executable mode before publishing. Commit and push only when requested. Run check, test and build before every push.

Use lowercase imperative Conventional Commits (`feat:`, `fix:`, `test:`, `chore:`, `docs:`). Keep each commit focused on one logical change.
