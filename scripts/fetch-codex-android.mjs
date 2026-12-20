import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const version = "0.177.3-linux-arm64";
const integrity =
  "UKpOueFYuSQzb9g004tLHgrGbTTBSQ9NVU5AOLxI+urQkaXayKKrEUj5SJtnmdmm8ADSboSICNIT3EUplwoXPA==";
const member = "package/vendor/aarch64-unknown-linux-musl/bin/codex";
const destination = fileURLToPath(
  new URL("../frontend/android/app/src/main/jniLibs/arm64-v8a/libcodex.so", import.meta.url),
);

async function verifyArchive(path) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("base64") !== integrity) throw new Error("Codex archive SHA-512 mismatch");
}

async function verifyExecutable(path) {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(64);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (
      bytesRead !== header.length ||
      header.readUInt32BE(0) !== 0x7f454c46 ||
      header[4] !== 2 ||
      header[5] !== 1 ||
      ![2, 3].includes(header.readUInt16LE(16)) ||
      header.readUInt16LE(18) !== 183
    ) {
      throw new Error("Codex executable is not an AArch64 ELF");
    }
    const offset = Number(header.readBigUInt64LE(32));
    const size = header.readUInt16LE(54);
    const count = header.readUInt16LE(56);
    if (size !== 56 || count < 1 || count > 256 || offset < 64 || !Number.isSafeInteger(offset)) {
      throw new Error("Invalid ELF program header");
    }
    const entries = Buffer.alloc(size * count);
    const table = await file.read(entries, 0, entries.length, offset);
    if (table.bytesRead !== entries.length) throw new Error("Truncated ELF program header");
    for (let entry = 0; entry < count; entry++) {
      if (entries.readUInt32LE(entry * size) === 3) {
        throw new Error("Codex executable requires an external ELF interpreter");
      }
    }
  } finally {
    await file.close();
  }
}

async function extract(archive, output) {
  const tar = spawn("tar", ["-xOf", basename(archive), member], {
    cwd: dirname(archive),
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exit = new Promise((resolve, reject) => {
    tar.once("error", reject);
    tar.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`tar exited with status ${code}`)),
    );
  });
  await Promise.all([exit, pipeline(tar.stdout, createWriteStream(output))]);
}

const temp = await mkdtemp(join(tmpdir(), "arteam-codex-android-"));
try {
  const args = [
    "pack",
    `@openai/codex@${version}`,
    "--registry=https://registry.npmjs.org",
    "--prefer-offline",
    "--ignore-scripts",
    "--json",
  ];
  const packed =
    process.platform === "win32"
      ? spawnSync("cmd.exe", ["/d", "/c", "npm", ...args], { cwd: temp, encoding: "utf8" })
      : spawnSync("npm", args, { cwd: temp, encoding: "utf8" });
  if (packed.error) throw packed.error;
  if (packed.status !== 0)
    throw new Error(packed.stderr || `npm exited with status ${packed.status}`);
  const archive = join(temp, `openai-codex-${version}.tgz`);
  await verifyArchive(archive);
  const binary = join(temp, "codex");
  await extract(archive, binary);
  await verifyExecutable(binary);
  await mkdir(dirname(destination), { recursive: true });
  const stage = await mkdtemp(join(dirname(destination), ".codex-"));
  try {
    const stagedBinary = join(stage, "libcodex.so");
    await copyFile(binary, stagedBinary);
    await chmod(stagedBinary, 0o755);
    await rename(stagedBinary, destination);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  console.log(`Packaged @openai/codex@${version} at ${destination}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
