import { join } from "node:path";
import {
  managerLockName,
  pathOptions,
  resolveStorage,
  statePath,
  upgradePending,
} from "../../server/local/config/storage";

// PowerShell 5.1 may decode stdout using the active console code page.
const { configPath, dataDir } = resolveStorage(pathOptions(process.argv.slice(2)));
if (upgradePending(dataDir))
  throw Error("A Yoke state upgrade is pending. Run yoke upgrade to recover it.");
process.stdout.write(
  Buffer.from(
    JSON.stringify({
      configPath,
      dataDir,
      nodeDir: statePath(dataDir, "yoke-node"),
      managerLock: join(dataDir, managerLockName),
    }),
  ).toString("base64"),
);
