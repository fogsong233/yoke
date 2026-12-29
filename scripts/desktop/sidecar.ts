import { Console } from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isSetupPending } from "../../server/local/config/config";
import { writePrivateFile } from "../../server/local/platform/private-files";
import { baseDir, configPath, run } from "../../server/local/runtime";
import { ExecutionNode } from "../device-runtime";
import { Server } from "../local-center";
import { initialConfig, validateDesktopProfile } from "./profile";
import { changeDesktop, desktopCommand, type DesktopReceipt, type DesktopRuntime } from "./access";

// Only this protocol writes to stdout. SDK and center logs belong on stderr.
globalThis.console = new Console(process.stderr);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.once("close", () => {
  if (!process.emit("SIGTERM", "SIGTERM")) process.exit(0);
});

let status: object = {};
let desktop = false;
function report(next: object, receipt?: DesktopReceipt) {
  status = next;
  process.stdout.write(JSON.stringify({ ...status, desktop, receipt }) + "\n");
}

function control(runtime: DesktopRuntime) {
  desktop = runtime.desktopEnabled;
  let busy = false;
  async function handle(record: string) {
    let command;
    try {
      command = desktopCommand.parse(JSON.parse(record));
    } catch {
      return;
    }
    if (busy) return;
    busy = true;
    let outcome: DesktopReceipt["outcome"];
    try {
      outcome = await changeDesktop(configPath, runtime, command.enabled);
    } catch {
      outcome = "unconfirmed";
    }
    desktop = runtime.desktopEnabled;
    report(status, { request: command.request, enabled: desktop, outcome });
    busy = false;
  }
  input.on("line", (record) => void handle(record));
  runtime.onDesktopChanged = (enabled) => {
    if (!busy && desktop !== enabled) {
      desktop = enabled;
      report(status);
    }
  };
}

input.once("line", (line) => {
  const file = configPath;
  try {
    const request: unknown = JSON.parse(line);
    const raw = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    if (request !== null) {
      const merged = initialConfig(raw, request);
      writePrivateFile(file, merged, () => {
        if ((existsSync(file) ? readFileSync(file, "utf8") : undefined) !== raw)
          throw Error("Configuration changed");
      });
    } else if (raw === undefined || isSetupPending(raw)) {
      report({ phase: "setup" });
      process.exit(0);
    }
    if (!validateDesktopProfile(readFileSync(file, "utf8"))) {
      report({ phase: "unsafe" });
      process.exit(1);
    }
    process.env.AGENT_TEAM_HOST = "127.0.0.1";
  } catch {
    report({ phase: "invalid" });
    process.exit(1);
  }
  run((config, ice) => {
    if (config.serverEnabled) {
      const center = new Server(config.server.port ?? 0, baseDir, join(__dirname, "webview"), ice);
      control(center);
      const host = config.server.host ?? "127.0.0.1";
      const address = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host;
      void center.listening.then((port) =>
        report({
          phase: "online",
          mode: "local",
          execute: config.node.enabled,
          origin: `http://${address.includes(":") && !address.startsWith("[") ? "[" + address + "]" : address}:${port}`,
        }),
      );
      return center;
    }
    const node = new ExecutionNode(baseDir);
    control(node);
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
