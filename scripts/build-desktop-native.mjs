import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  developmentEnvironment,
  sdkVersion,
  stageWindowsRuntime,
  windowsSdk,
  windowsSdkPath,
} from "./desktop/gstreamer.mjs";
import { helperRelativePath, nativeFiles, fileHash, probeNative } from "./desktop/native.mjs";

const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const windows = process.platform === "win32";
if ((!windows && process.platform !== "linux") || process.arch !== "x64")
  throw Error("Build desktop media on the target Windows or Linux x64 host");
const crate = join(root, "node", "desktop-native", "Cargo.toml");
const target = resolve(process.env.CARGO_TARGET_DIR ?? join(root, ".yoke", "desktop-native"));
const profile = process.argv.includes("--dev") ? "debug" : "release";
const sdk = windows ? windowsSdkPath() : undefined;
const env = developmentEnvironment(sdk);
const mediaVersion = sdkVersion(env);
if (windows && profile === "release" && mediaVersion !== windowsSdk.version)
  throw Error(`Use the pinned GStreamer ${windowsSdk.version} SDK for release artifacts`);

const cargo = (args, options) =>
  execFileSync("cargo", args, { cwd: root, env, windowsHide: true, ...options });
cargo(
  [
    "build",
    "--locked",
    "--manifest-path",
    crate,
    "--target-dir",
    target,
    ...(profile === "release" ? ["--release"] : []),
  ],
  { stdio: "inherit" },
);

const parent = join(root, "dist", "node");
mkdirSync(parent, { recursive: true });
if (realpathSync(parent) !== parent)
  throw Error("Expected a checkout-local desktop media output directory");
const destination = join(parent, "bin");
const stage = mkdtempSync(join(parent, "native-stage-"));
const built = join(target, profile, windows ? "yoke-desktop-native.exe" : "yoke-desktop-native");
try {
  if (windows)
    stageWindowsRuntime(sdk, join(stage, "gstreamer"), built, { release: profile === "release" });
  else copyFileSync(built, join(stage, helperRelativePath));

  const cargoMetadata = JSON.parse(
    cargo(["metadata", "--locked", "--format-version", "1", "--manifest-path", crate], {
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
  const licenseDir = join(stage, "licenses");
  mkdirSync(licenseDir, { recursive: true });
  const packages = new Map(cargoMetadata.packages.map((pkg) => [pkg.id, pkg]));
  const dependencies = new Map(cargoMetadata.resolve.nodes.map((node) => [node.id, node.deps]));
  const linked = new Set([cargoMetadata.resolve.root]);
  const sources = {};
  for (const id of linked) {
    for (const dep of dependencies.get(id)) {
      if (dep.dep_kinds.some(({ kind }) => kind === null)) linked.add(dep.pkg);
    }
    const pkg = packages.get(id);
    if (!pkg.source?.startsWith("registry+")) continue;
    const key = `${pkg.name}-${pkg.version}`;
    sources[key] = {
      license: pkg.license,
      source: `https://crates.io/api/v1/crates/${pkg.name}/${pkg.version}/download`,
    };
    const packageRoot = dirname(pkg.manifest_path);
    const texts = new Set(
      readdirSync(packageRoot, { withFileTypes: true })
        .filter(
          (entry) => entry.isFile() && /^(?:LICENSE|COPYING|NOTICE)(?:[.-]|$)/i.test(entry.name),
        )
        .map((entry) => join(packageRoot, entry.name)),
    );
    if (pkg.license_file) texts.add(join(packageRoot, pkg.license_file));
    for (const text of texts) {
      const folder = join(licenseDir, "rust", key);
      mkdirSync(folder, { recursive: true });
      copyFileSync(text, join(folder, basename(text)));
    }
  }
  writeFileSync(
    join(licenseDir, "sources.json"),
    JSON.stringify(
      {
        rust: sources,
        ...(windows && {
          gstreamer: {
            sdk: windowsSdk.url,
            sha256: windowsSdk.sha256,
            source: "https://gstreamer.freedesktop.org/src/",
            recipes: `https://gitlab.freedesktop.org/gstreamer/cerbero/-/tree/${mediaVersion}`,
          },
          visualCpp:
            "https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files",
        }),
      },
      null,
      2,
    ) + "\n",
  );

  const probe = probeNative(stage);
  const hashes = Object.fromEntries(
    nativeFiles(stage).map((file) => [file, fileHash(join(stage, file))]),
  );
  writeFileSync(
    join(stage, "native-manifest.json"),
    JSON.stringify(
      {
        version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version,
        platform: process.platform,
        arch: process.arch,
        profile,
        gstreamer: probe.version,
        hashes,
      },
      null,
      2,
    ) + "\n",
  );

  if (existsSync(destination)) {
    if (realpathSync(destination) !== destination)
      throw Error("Expected a checkout-local desktop media directory");
    rmSync(destination, { recursive: true });
  }
  renameSync(stage, destination);
  console.log(`GStreamer ${probe.version} desktop media built in dist/node/bin`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
