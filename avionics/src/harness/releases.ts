import { execFile } from "node:child_process";
import { chmod, mkdir, readdir, rename, rm } from "node:fs/promises";
import { dirname, extname, join, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { downloadArtifact, verifyArtifact, type ReleaseSource } from "../update/updater";
import { claudePlatform, codexEntrypoint, exe, platform, sdkPackages } from "./executables";
import releaseData from "./npm-releases.json";

const run = promisify(execFile);
const tar =
  process.platform === "win32"
    ? win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";

const cliSmoke: ReleaseSource["smoke"] = async ({ executable, cwd, env, signal }) => {
  await run(executable, ["--version"], { cwd, env, signal, windowsHide: true });
};

async function unpack(file: string, dest: string, signal: AbortSignal, strip = 0) {
  await mkdir(dest, { recursive: true });
  await run(tar, ["-xf", file, "-C", dest, "--no-same-owner", `--strip-components=${strip}`], {
    signal,
    windowsHide: true,
  });
}

type Package = { version: string; url: string; sha512: string; dependencies: readonly string[] };
const releases: Readonly<Partial<Record<string, Package>>> = releaseData;

function nativePackage(name: string, entrypoint: string | undefined): ReleaseSource | undefined {
  const release = releases[name];
  if (!release || !entrypoint) return;
  return {
    latest: () => Promise.resolve({ ...release, entrypoint }),
    install: (_release, file, dest, signal) => unpack(file, dest, signal, 1),
    smoke: cliSmoke,
  };
}

const cursorEntry = join("node_modules", sdkPackages.cursor, "dist", "esm", "index.js");
function cursor(): ReleaseSource | undefined {
  const sdk = releases[sdkPackages.cursor];
  const native = `${sdkPackages.cursor}-${platform}`;
  if (!sdk || !releases[native]) return;
  return {
    latest: () => Promise.resolve({ ...sdk, entrypoint: cursorEntry }),
    async install(_release, file, dest, signal) {
      const packages = join(dest, "node_modules");
      await unpack(file, join(packages, sdkPackages.cursor), signal, 1);
      const pending = new Set([...sdk.dependencies, native]);
      const artifact = join(dirname(file), "dependency.tgz");
      for (const name of pending) {
        const dependency = releases[name];
        if (!dependency) throw new Error(`Missing pinned dependency ${name}`);
        await downloadArtifact(dependency, artifact, signal);
        await verifyArtifact(dependency, artifact, signal);
        await unpack(artifact, join(packages, name), signal, 1);
        await rm(artifact);
        for (const child of dependency.dependencies) pending.add(child);
      }
    },
    async smoke({ executable, cwd, env, signal }) {
      const code = `const { Agent, Cursor } = await import(${JSON.stringify(pathToFileURL(executable).href)}); process.exit(typeof Agent === "function" && typeof Cursor === "function" ? 0 : 1);`;
      await run(process.execPath, ["--input-type=module", "--eval", code], {
        cwd,
        env,
        signal,
        windowsHide: true,
      });
    },
  };
}

async function manifest<T>(url: URL, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Harness manifest request failed (${response.status})`);
  }
  return schema.parse(await response.json());
}

const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const https = z.url({ protocol: /^https$/ });
const agyManifest = z.object({ version, url: https, sha512: z.hex().length(128) });
const agyTargets: Readonly<Partial<Record<string, string>>> = {
  "win32-x64": "windows_amd64",
  "win32-arm64": "windows_arm64",
  "linux-x64": "linux_amd64",
  "linux-arm64": "linux_arm64",
  "darwin-x64": "darwin_amd64",
  "darwin-arm64": "darwin_arm64",
};

function agy(): ReleaseSource | undefined {
  const target = agyTargets[platform];
  if (!target) return;
  return {
    async latest({ signal }) {
      const url = new URL(
        `/manifests/${target}.json`,
        "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app",
      );
      return { ...(await manifest(url, agyManifest, signal)), entrypoint: exe("agy") };
    },
    async install(release, file, dest, signal) {
      const executable = join(dest, release.entrypoint);
      const url = new URL(release.url);
      if (url.pathname.endsWith(".tar.gz")) {
        await unpack(file, dest, signal);
        await rename(join(dest, "antigravity"), executable);
      } else await rename(file, executable);
      if (process.platform !== "win32") await chmod(executable, 0o700);
    },
    smoke: cliSmoke,
  };
}

const qoderManifest = z.object({
  latest: version,
  files: z.array(
    z.object({
      os: z.string(),
      arch: z.string(),
      variant: z.string().optional(),
      url: https,
      sha256: z.hex().length(64),
    }),
  ),
});

function qoder(): ReleaseSource | undefined {
  if (!codexEntrypoint()) return;
  const os = process.platform === "win32" ? "windows" : process.platform;
  const arches = process.arch === "x64" ? ["amd64", "x64"] : [process.arch];
  const name = exe("qoderclicn");
  return {
    async latest({ signal }) {
      // The process runtime and Qoder's JS SDK are released as a paired version.
      const pinned = "1.1.111";
      const url = new URL(
        `/qoder-cli-cn/channels/${pinned}/manifest.json`,
        "https://static.qoder.com.cn",
      );
      const data = await manifest(url, qoderManifest, signal);
      const candidates = data.files.filter((file) => file.os === os && arches.includes(file.arch));
      const release = candidates.find((file) => file.variant !== "legacy") ?? candidates[0];
      if (!release || data.latest !== pinned) return null;
      return { version: pinned, url: release.url, sha256: release.sha256, entrypoint: name };
    },
    async install(_release, file, dest, signal) {
      const scratch = join(dirname(file), "qoder");
      await unpack(file, scratch, signal);
      const listing = await readdir(scratch, { recursive: true, withFileTypes: true });
      const names = /^(?:qoderclicn|qodercn|qodercli|qoder)(?:-[a-z0-9_.-]+)?$/i;
      const extension = os === "windows" ? ".exe" : "";
      const binaries = listing.filter(
        (item) =>
          item.isFile() &&
          extname(item.name) === extension &&
          names.test(extension ? item.name.slice(0, -extension.length) : item.name),
      );
      const binary =
        binaries.find((item) => item.name === name) ??
        (binaries.length === 1 ? binaries[0] : undefined);
      if (!binary) throw new Error("Qoder archive has no unambiguous CLI entrypoint");
      const folder = binary.parentPath;
      for (const item of await readdir(folder)) await rename(join(folder, item), join(dest, item));
      if (binary.name !== name) await rename(join(dest, binary.name), join(dest, name));
      if (process.platform !== "win32") await chmod(join(dest, name), 0o700);
    },
    smoke: cliSmoke,
  };
}

export const managedReleases = {
  agy: agy(),
  claude: nativePackage(`${sdkPackages.claude}-${claudePlatform}`, exe("claude")),
  codex: nativePackage(`@openai/codex-${platform}`, codexEntrypoint()),
  cursor: cursor(),
  qoder: qoder(),
};
