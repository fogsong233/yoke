import { spawn } from "node:child_process";
import readline from "node:readline";

// Stands in for a native harness that starts a helper which never exits on its own.
// Node puts its own children in a kill-on-close job; detached opts out the way a native
// harness's children are, while the helper keeps this process as its parent.
const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], {
  stdio: "ignore",
  windowsHide: true,
  detached: true,
});
process.stdout.write(JSON.stringify({ method: "helper", params: { pid: helper.pid } }) + "\n");
readline.createInterface({ input: process.stdin }).on("line", () => {});
setInterval(() => {}, 1 << 30);
