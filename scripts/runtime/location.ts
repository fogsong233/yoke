import { pathOptions, resolveStorage } from "../../server/local/config/storage";

// PowerShell 5.1 may decode stdout using the active console code page.
const { configPath, dataDir } = resolveStorage(pathOptions(process.argv.slice(2)));
process.stdout.write(Buffer.from(JSON.stringify({ configPath, dataDir })).toString("base64"));
