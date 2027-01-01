import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { peImports } from "./pe-imports.mjs";

const version = "1.28.10";
const installer = `gstreamer-1.0-msvc-x86_64-${version}.exe`;
export const windowsSdk = {
  version,
  installer,
  url: `https://gstreamer.freedesktop.org/data/pkg/windows/${version}/msvc/${installer}`,
  sha256: "7c43ad886d746267f818e84aeaddafca1f7d41099a35ef0762b7bef181d3df11",
};

const pkg = "gstreamer-webrtc-1.0";
const scan = "libexec/gstreamer-1.0/gst-plugin-scanner.exe";
const plugins = "lib/gstreamer-1.0";
const windowsPlugins = [
  "coreelements",
  "debug",
  "d3d11",
  "d3d12",
  "nvcodec",
  "amfcodec",
  "qsv",
  "mediafoundation",
  "x264",
  "videoconvertscale",
  "videoparsersbad",
  "rtp",
  "rtpmanager",
  "webrtc",
  "nice",
  "dtls",
  "srtp",
  "sctp",
];

export function windowsSdkPath() {
  const configured = process.env.YOKE_GSTREAMER_ROOT;
  if (configured) {
    if (!isAbsolute(configured) || !existsSync(join(configured, "bin", "pkg-config.exe")))
      throw Error("YOKE_GSTREAMER_ROOT must point to the GStreamer MSVC x64 developer SDK");
    return configured;
  }
  const prefixes = [
    process.env.GSTREAMER_1_0_ROOT_MSVC_X86_64,
    process.env.LOCALAPPDATA &&
      join(process.env.LOCALAPPDATA, "Programs", "gstreamer", "1.0", "msvc_x86_64"),
    process.env.ProgramFiles && join(process.env.ProgramFiles, "gstreamer", "1.0", "msvc_x86_64"),
  ];
  const sdk = prefixes.find((path) => path && existsSync(join(path, "bin", "pkg-config.exe")));
  if (!sdk)
    throw Error("Install the GStreamer MSVC x64 SDK with scripts/desktop/install-gstreamer.mjs");
  return sdk;
}

export function developmentEnvironment(sdk) {
  if (!sdk) return process.env;
  const bin = join(sdk, "bin");
  return {
    ...process.env,
    PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter),
    PKG_CONFIG: join(bin, "pkg-config.exe"),
    PKG_CONFIG_PATH: join(sdk, "lib", "pkgconfig"),
  };
}

export function sdkVersion(env) {
  const config = env.PKG_CONFIG ?? "pkg-config";
  try {
    execFileSync(config, ["--atleast-version=1.24", pkg], { env, windowsHide: true });
    return execFileSync(config, ["--modversion", pkg], {
      env,
      windowsHide: true,
      encoding: "utf8",
    }).trim();
  } catch (err) {
    throw new Error("GStreamer 1.24+ development files with GstWebRTC are required", {
      cause: err,
    });
  }
}

export async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function vcRuntimeDirectory() {
  if (process.env.YOKE_VC_REDIST) return process.env.YOKE_VC_REDIST;
  const home = process.env["ProgramFiles(x86)"];
  const vswhere = home && join(home, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const visualStudio =
    vswhere && existsSync(vswhere)
      ? execFileSync(
          vswhere,
          [
            "-latest",
            "-products",
            "*",
            "-requires",
            "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
            "-property",
            "installationPath",
          ],
          { windowsHide: true, encoding: "utf8" },
        ).trim()
      : undefined;
  const versions = visualStudio && join(visualStudio, "VC", "Redist", "MSVC");
  const folders = process.env.VCToolsRedistDir ? [process.env.VCToolsRedistDir] : [];
  if (versions && existsSync(versions)) {
    for (const version of readdirSync(versions, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))) {
      folders.push(join(versions, version));
    }
  }
  for (const folder of folders) {
    const x64 = join(folder, "x64");
    if (!existsSync(x64)) continue;
    const crt = readdirSync(x64).find((name) => /^Microsoft\.VC\d+\.CRT$/.test(name));
    if (crt) return join(x64, crt);
  }
}

export function stageWindowsRuntime(sdk, folder, helper, { release = false } = {}) {
  // Keep the SDK layout so the loader can find the helper, its DLLs and
  // the plugin scanner from the installed location.
  const srcBin = join(sdk, "bin");
  const binFiles = new Map(
    readdirSync(srcBin)
      .filter((file) => file.endsWith(".dll"))
      .map((file) => [file.toLowerCase(), join(srcBin, file)]),
  );
  const crt = vcRuntimeDirectory();
  if (crt)
    for (const file of readdirSync(crt).filter((name) => name.endsWith(".dll"))) {
      binFiles.set(file.toLowerCase(), join(crt, file));
    }
  const files = new Map([
    [join("bin", basename(helper)), helper],
    [scan, join(sdk, scan)],
  ]);
  for (const name of windowsPlugins) {
    const path = join(plugins, `gst${name}.dll`);
    files.set(path, join(sdk, path));
  }
  const dlls = new Set();
  for (const source of files.values()) {
    for (const dependency of peImports(readFileSync(source))) {
      const file = binFiles.get(dependency.toLowerCase());
      if (file && !dlls.has(file)) {
        dlls.add(file);
        files.set(join("bin", basename(file)), file);
      } else if (
        release &&
        !file &&
        /^(?:msvcp|vcruntime|concrt|vccorlib|vcomp)\d+(?:_[a-z0-9_]+)?\.dll$/i.test(dependency)
      ) {
        throw Error(
          `Missing app-local ${dependency} from the Visual C++ redistributable CRT directory`,
        );
      }
    }
  }
  for (const [path, source] of files) {
    const output = join(folder, path);
    mkdirSync(dirname(output), { recursive: true });
    copyFileSync(source, output);
  }
  // Cerbero provides component-specific license texts with this SDK.
  for (const component of [
    "glib",
    "gstreamer-1.0",
    "gst-plugins-base-1.0",
    "gst-plugins-bad-1.0",
    "libffi",
    "libnice",
    "libsrtp",
    "openssl",
    "orc",
    "pcre2",
    "proxy-libintl",
    "x264",
    "zlib",
  ]) {
    cpSync(join(sdk, "share", "licenses", component), join(folder, "licenses", component), {
      recursive: true,
    });
  }
}
