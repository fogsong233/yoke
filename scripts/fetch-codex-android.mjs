import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const version = "0.177.3-linux-arm64";
const integrity =
  "UKpOueFYuSQzb9g004tLHgrGbTTBSQ9NVU5AOLxI+urQkaXayKKrEUj5SJtnmdmm8ADSboSICNIT3EUplwoXPA==";
const binDir = "package/vendor/aarch64-unknown-linux-musl/bin";
const host = "codex-code-mode-host";
const androidHost = "libcodexmode_host.so";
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

// Android extracts only lib*.so executables. Codex 0.177.3 looks up its stdio
// host beside /proc/self/exe, ignoring PATH. Adapt only the pinned ELF's
// equal-width filename literals, without changing offsets or instructions.
async function adaptHostName(binary) {
  const bytes = await readFile(binary);
  const original = Buffer.from(host);
  const replacement = Buffer.from(androidHost);
  if (original.length !== replacement.length) throw new Error("Invalid host name width");
  let count = 0;
  for (
    let i = bytes.indexOf(original);
    i !== -1;
    i = bytes.indexOf(original, i + original.length)
  ) {
    replacement.copy(bytes, i);
    count++;
  }
  if (
    count !== 3 ||
    createHash("sha256").update(bytes).digest("hex") !==
      "ef161da2c75d77c3f2d87938fc56d0ad4814f52db545e2cefe99593bd8a698a7"
  ) {
    throw new Error("Unexpected Codex ARM64 host lookup layout");
  }
  await writeFile(binary, bytes);
}

async function extract(archive, member, output) {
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

function packCodex(temp) {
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
  return join(temp, `openai-codex-${version}.tgz`);
}

const temp = await mkdtemp(join(tmpdir(), "yoke-codex-android-"));
try {
  const archive =
    process.env.YOKE_CODEX_ARCHIVE || process.env.ARTEAM_CODEX_ARCHIVE || packCodex(temp);
  await verifyArchive(archive);
  await mkdir(dirname(destination), { recursive: true });
  const stage = await mkdtemp(join(dirname(destination), ".codex-"));
  try {
    const stagedBinary = join(stage, "libcodex.so");
    const stagedHost = join(stage, androidHost);
    for (const [name, output] of [
      ["codex", stagedBinary],
      [host, stagedHost],
    ]) {
      await extract(archive, `${binDir}/${name}`, output);
      await verifyExecutable(output);
      await chmod(output, 0o755);
    }
    await adaptHostName(stagedBinary);
    await rename(stagedHost, join(dirname(destination), androidHost));
    await rename(stagedBinary, destination);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  console.log(`Packaged @openai/codex@${version} at ${destination}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
