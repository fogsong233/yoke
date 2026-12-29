import { Console } from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { loadConfig } from "../../server/local/config/config";
import { writePrivateFile, restrictDirectory } from "../../server/local/platform/private-files";
import { baseDir, run } from "../../server/local/runtime";
import { ExecutionNode } from "../device-runtime";
import { Server } from "../local-center";
import { desktopAccess, profile } from "./profile";

// Only this protocol writes to stdout. SDK and center logs belong on stderr.
globalThis.console = new Console(process.stderr);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.once("close", () => {
  if (!process.emit("SIGTERM", "SIGTERM")) process.exit(0);
});

let status: object = {};
let desktop = false;
function report(next: object, fault = false) {
  status = next;
  process.stdout.write(JSON.stringify({ ...status, desktop, fault }) + "\n");
}

input.once("line", (line) => {
  const file = join(baseDir, "config.toml");
  try {
    restrictDirectory(baseDir);
    const request: unknown = JSON.parse(line);
    if (request !== null) {
      if (existsSync(file)) throw Error("Already configured");
      writePrivateFile(file, profile(request));
    }
    if (!existsSync(file)) {
      report({ phase: "setup" });
      process.exit(0);
    }
    const config = loadConfig(baseDir);
    if (config.serverEnabled && (config.server.host !== "127.0.0.1" || !config.auth))
      throw Error("Desktop center requires private login");
    if (!config.serverEnabled && !config.node.enabled) throw Error("No execution node");
  } catch {
    report({ phase: "invalid" });
    process.exit(1);
  }
  run((config, ice) => {
    desktop = config.liveBrowser?.desktop ?? false;
    input.on("line", (record) => {
      try {
        const enabled: unknown = JSON.parse(record);
        if (typeof enabled !== "boolean") return;
        const raw = readFileSync(file, "utf8");
        writePrivateFile(file, desktopAccess(raw, enabled), () => {
          if (readFileSync(file, "utf8") !== raw) throw Error("Configuration changed");
        });
        desktop = enabled;
        report(status);
      } catch {
        report(status, true);
      }
    });
    if (config.serverEnabled) {
      const center = new Server(0, baseDir, join(__dirname, "webview"), ice);
      void center.listening.then((port) =>
        report({
          phase: "online",
          mode: "local",
          execute: config.node.enabled,
          origin: `http://127.0.0.1:${port}`,
        }),
      );
      return center;
    }
    const node = new ExecutionNode(baseDir);
    const origin = new URL(config.node.url);
    origin.protocol = origin.protocol === "wss:" ? "https:" : "http:";
    let previous: boolean | undefined;
    function publish() {
      if (previous === node.connected) return;
      previous = node.connected;
      report({
        phase: previous ? "online" : "connecting",
        mode: "join",
        id: config.node.id,
        origin: origin.origin,
        execute: true,
      });
    }
    publish();
    setInterval(publish, 500).unref();
    return node;
  });
});
