import { parseArgs } from "node:util";
import { directory } from "../../server/local/config/storage";
import { bindDirectory, bootstrap, installation, purge } from "./bootstrap";
import { migrate } from "./migrate";
import { upgrade } from "./upgrade";
import { preflight } from "../desktop/preflight";

function output(data: unknown) {
  process.stdout.write(JSON.stringify(data) + "\n");
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string" },
      "data-dir": { type: "string" },
      "install-dir": { type: "string" },
      "purge-data": { type: "boolean" },
      "dry-run": { type: "boolean" },
      existing: { type: "boolean" },
      active: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, action, argument] = positionals;
  const options = { config: values.config, explicit: values["data-dir"] };
  if (values.help) {
    console.log(
      "yoke [start] [--config <file> | --data-dir <dir>]\nyoke data [show | use <dir> | migrate <dir>]\nyoke upgrade [--config <file> | --data-dir <dir>] [--dry-run]\nyoke desktop | update | uninstall",
    );
    return;
  }
  if (command === "upgrade" && positionals.length === 1)
    return output(upgrade(installation(options), values["dry-run"]));
  if (command === "bootstrap" && positionals.length === 2) {
    if (action === "check" && options.config)
      return output(preflight(options.config, !!values.existing, values.active));
    if (action === "get") return output(bootstrap(options));
    if (action === "set")
      return output(
        bindDirectory({
          ...options,
          existing: values.existing,
          installDir: directory.optional().parse(values["install-dir"]),
        }),
      );
    if (action === "purge" && values["purge-data"]) {
      purge(options);
      return output({ purged: true });
    }
  }
  if (command === "data") {
    if (positionals.length <= 2 && (!action || action === "show"))
      return output(bootstrap(options));
    if (positionals.length === 3 && action === "use")
      return output(bindDirectory({ explicit: directory.parse(argument), existing: true }));
    if (positionals.length === 3 && action === "migrate")
      return output(migrate(installation(options), argument));
  }
  if ((!command || command === "start") && positionals.length <= 1) {
    const location = bootstrap(options);
    if (!location.configured)
      throw Error("Set up a center or node in config.toml before starting Yoke");
    // Pin the exact file checked above, including the installed CLI default.
    process.argv = [...process.argv.slice(0, 2), "--config", location.config_path];
    await import("../start-combined");
    return;
  }
  throw Error("Invalid command. Run yoke --help");
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Yoke operation failed");
  process.exitCode = 1;
});
