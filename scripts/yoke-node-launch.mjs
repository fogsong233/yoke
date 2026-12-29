import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync, writeFileSync } from "node:fs";
import { delimiter, dirname } from "node:path";

const [entry, owner, config, log, receipt] = process.argv.slice(2);
const base = dirname(config);
process.env.PATH = [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter);
const stdout = openSync(log + ".stdout.log", "wx");
let stderr;
try {
  stderr = openSync(log + ".stderr.log", "wx");
  // Give the detached node its own streams so it never holds the caller's output pipe open.
  const node = spawn(process.execPath, [entry, "--yoke-node-owner=" + owner, config], {
    cwd: base,
    env: { ...process.env, YOKE_CONFIG: config, AGENT_TEAM_BASE_DIR: base },
    detached: true,
    windowsHide: true,
    stdio: ["ignore", stdout, stderr],
  });
  await once(node, "spawn");
  node.unref();
  writeFileSync(receipt, JSON.stringify({ pid: node.pid, executable: process.execPath }), {
    flag: "wx",
  });
} catch (error) {
  if (stderr !== undefined) writeFileSync(stderr, String(error) + "\n");
  throw error;
} finally {
  closeSync(stdout);
  if (stderr !== undefined) closeSync(stderr);
}
