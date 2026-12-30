---
name: deploy
description: Verify or schedule an explicitly authorized Yoke production restart, and run isolated local smoke checks.
---

# Deploy Yoke

Production uses `node dist/server.js` on port 9800. The active request may be running in a child of that process. Confirm the service manager and the live child count before planning any operation. On systemd, check the service's `MainPID` and `pgrep -P "$pid"`. A busy agent may be the active request.

Never restart production inline. Only when requested in the current turn, finish the edits, run `npm run check && npm test`, and schedule `scripts/deploy-deferred.sh` detached outside the current command runner and server cgroup. The script supports the existing service name and manager during cutover.

```sh
systemd-run --user --collect --unit="yoke-deploy-$(date +%s)" \
  --setenv="PATH=$PATH" --working-directory="$PWD" \
  /bin/bash scripts/deploy-deferred.sh 8
```

Without a user bus, use `setsid nohup scripts/deploy-deferred.sh 10 >/dev/null 2>&1 < /dev/null &`. End the turn before the detached restart runs. On a subsequent turn, check `~/.cache/yoke-deploy.log`, then compare the build revision, `dist/server.js` timestamp, service PID and startup time.

For a smoke run, use an independent checkout, build and data directory. Pin the config file explicitly and confirm that its `[storage].data_dir` resolves inside the test root. For example, with an isolated configuration in `.yoke/dev/config.toml`:

```sh
npm run build
YOKE_HOST=127.0.0.1 YOKE_PORT=9801 node dist/server.js --config "$PWD/.yoke/dev/config.toml"
```

Stop the isolated process by PID or Ctrl+C. Never use a command-line pattern that can match its own shell. Sending a prompt in the UI starts a real model call.
