import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const windows = process.platform === "win32";
const runtime = import.meta.dirname;
const payload = dirname(runtime);
const shell = windows ? "yoke-desktop.exe" : "yoke-desktop";
const binary = windows ? "node.exe" : "node";
const manifest = ".yoke-install.json";
const receipt = ".yoke-version.json";
const cli = join(runtime, "cli.cjs");
const ps = windows
  ? join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  : "";
const winArgs = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];
const integer = "(?:0|[1-9][0-9]*)";
const prerelease = `(?:${integer}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const semver = new RegExp(
  `^(${integer})\\.(${integer})\\.(${integer})(?:-(${prerelease}(?:\\.${prerelease})*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
);
const launcher = windows ? "yoke.cmd" : "yoke";

function execute(file, args, capture = false) {
  const result = spawnSync(file, args, {
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${basename(file)} exited with ${result.status}`);
  return result.stdout?.trim();
}
function platform(action, ...args) {
  return execute(ps, [...winArgs, join(runtime, "windows.ps1"), action, ...args], true);
}
function bootstrap(action, ...args) {
  return JSON.parse(execute(process.execPath, [cli, "bootstrap", action, ...args], true));
}
function version() {
  const value = readJson(join(runtime, "package.json")).version;
  parseVersion(value);
  return value;
}
export function parseVersion(value) {
  const parts = typeof value === "string" && semver.exec(value);
  if (!parts || parts[0] !== value) throw Error("Invalid version");
  return { core: parts.slice(1, 4).map(BigInt), pre: parts[4]?.split(".") ?? [] };
}
function newer(release, current) {
  for (let i = 0; i < 3; i++) {
    if (release.core[i] !== current.core[i]) return release.core[i] > current.core[i];
  }
  if (!release.pre.length || !current.pre.length) return release.pre.length < current.pre.length;
  for (let i = 0; i < Math.min(release.pre.length, current.pre.length); i++) {
    const a = release.pre[i];
    const b = current.pre[i];
    if (a === b) continue;
    const aNumber = /^[0-9]+$/.test(a);
    const bNumber = /^[0-9]+$/.test(b);
    if (aNumber && bNumber) return BigInt(a) > BigInt(b);
    if (aNumber !== bNumber) return bNumber;
    return a > b;
  }
  return release.pre.length > current.pre.length;
}

function releaseSource(source) {
  if (/^https:\/\//i.test(source)) {
    const url = new URL(source);
    if (url.username || url.password || url.search || url.hash)
      throw Error("Invalid release source");
    return url.href;
  }
  if (source.includes("://")) throw Error("Remote releases require HTTPS");
  return resolve(source);
}

function latestVersion(source) {
  if (source.endsWith(".tar.gz")) return;
  if (source.startsWith("https://")) {
    const curl = windows ? join(process.env.SystemRoot, "System32", "curl.exe") : "curl";
    const result = spawnSync(
      curl,
      [
        "--disable",
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-time",
        "10",
        "--max-filesize",
        "4096",
        `${source.replace(/\/+$/, "")}/LATEST`,
      ],
      { encoding: "utf8", windowsHide: true, maxBuffer: 8192 },
    );
    if (result.error || result.status !== 0) throw Error("Release version download failed");
    return result.stdout.trim();
  }
  const pointer = join(source, "LATEST");
  const info = statSync(pointer, { throwIfNoEntry: false });
  if (!info && existsSync(join(source, "runtime", "installer.mjs"))) {
    const latest = readJson(join(source, "runtime", "package.json")).version;
    parseVersion(latest);
    return latest;
  }
  if (!info?.isFile() || info.size > 4096) throw Error("Invalid LATEST release file");
  return readFileSync(pointer, "utf8").trim();
}
function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
function atomic(path, value, mode = 0o600) {
  const temp = join(dirname(path), randomUUID());
  try {
    writeFileSync(temp, value, { flag: "wx", mode, flush: true });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
function inside(parent, path) {
  const name = relative(parent, path);
  return !isAbsolute(name) && name !== ".." && !name.startsWith(".." + sep);
}
function plainDirectory(path) {
  const st = lstatSync(path);
  if (st.isSymbolicLink() || !st.isDirectory()) throw Error("Expected a directory: " + path);
}
function rootPath(input) {
  if (!input || !isAbsolute(input) || /[\r\n\0]/.test(input) || input.includes(windows ? ";" : ":"))
    throw Error("Choose an absolute installation directory");
  const root = resolve(input);
  if (root === parse(root).root || !relative(root, homedir()))
    throw Error("Choose a dedicated installation directory");
  if (windows && !/^[A-Za-z]:\\/.test(root)) throw Error("Choose a local drive");
  return root;
}
function separateData(root, settings) {
  for (const dir of [settings.bootstrap, settings.config_path, settings.data_dir].filter(Boolean)) {
    for (const leaf of ["versions", "current", "bin"]) {
      const area = join(root, leaf);
      if (
        inside(area, dir) ||
        (existsSync(area) && existsSync(dir) && inside(realpathSync(area), realpathSync(dir)))
      ) {
        throw Error("Keep data outside the managed program directories");
      }
    }
  }
}
function owned(root) {
  const metadata = join(root, manifest);
  if (!existsSync(metadata)) return;
  const state = readJson(metadata);
  if (
    state.product !== "Yoke" ||
    typeof state.owner !== "string" ||
    typeof state.version !== "string" ||
    !["desktop", "cli"].includes(state.mode) ||
    typeof state.source !== "string"
  )
    throw Error("Invalid installation record");
  parseVersion(state.version);
  const versions = join(root, "versions");
  plainDirectory(versions);
  plainDirectory(join(root, "bin"));
  const active = join(root, "current");
  if (state.pending && !lstatSync(active, { throwIfNoEntry: false })) return state;
  if (!lstatSync(active).isSymbolicLink()) throw Error("Invalid current link");
  const target = realpathSync(active);
  if (relative(dirname(target), realpathSync(versions)))
    throw Error("The active version belongs to another installation");
  const published = readJson(join(target, receipt));
  if (published.owner !== state.owner) throw Error("Unrecognized version owner");
  // A power loss may have interrupted the bookkeeping just after switching current.
  if (
    published.version !== state.version ||
    published.digest !== state.digest ||
    published.mode !== state.mode
  )
    return { ...state, ...published, target };
  return { ...state, target };
}
function switchTo(root, target) {
  const current = join(root, "current");
  if (windows) {
    if (existsSync(current)) platform("Switch", current, target);
    else symlinkSync(target, current, "junction");
  } else {
    const next = join(root, randomUUID());
    try {
      symlinkSync(relative(root, target), next, "dir");
      renameSync(next, current);
    } finally {
      rmSync(next, { force: true });
    }
  }
}
function checkUserFile(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw Error("Not a regular file: " + path);
  return info;
}
function putLauncher(root) {
  const file = join(root, "bin", launcher);
  const text = windows
    ? [
        "@echo off",
        "setlocal DisableDelayedExpansion",
        'set "NODE_OPTIONS="',
        'set "NODE_PATH="',
        'set "YOKE_RUNTIME=%~dp0..\\current\\runtime"',
        'if /I "%~1"=="uninstall" goto remove',
        '"%YOKE_RUNTIME%\\node.exe" "%YOKE_RUNTIME%\\installer.mjs" %*',
        "exit /b %errorlevel%",
        ":remove",
        'set "PURGE="',
        'if /I "%~2"=="--purge-data" set "PURGE=-PurgeData"',
        'if not "%~2"=="" if not defined PURGE exit /b 2',
        'if not "%~3"=="" exit /b 2',
        // Pop the batch context before uninstalling. EXIT /B would reopen a deleted script.
        '(goto) 2>nul & "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%YOKE_RUNTIME%\\uninstall.ps1" %PURGE%',
        "",
      ].join("\r\n")
    : [
        "#!/bin/sh",
        "set -eu",
        "unset NODE_OPTIONS NODE_PATH",
        'runtime=$(CDPATH="" cd -P -- "$(dirname "$0")/../current/runtime" && pwd)',
        'exec "$runtime/node" "$runtime/installer.mjs" "$@"',
        "",
      ].join("\n");
  if (checkUserFile(file) && readFileSync(file, "utf8") === text) return;
  atomic(file, text, 0o755);
}
function profiles(bin, add, prior) {
  if (windows) {
    if (!add && !prior) return false;
    const status = platform(add ? "AddPath" : "RemovePath", bin);
    return JSON.parse(status).changed === true || Boolean(prior);
  }
  const name = bin.split("'").join("'\\''");
  const token = createHash("sha256").update(bin).digest("hex").slice(0, 16);
  const start = "# Yoke " + token;
  const content = `case ":$PATH:" in
  *:'${name}':*) ;;
  *) export PATH='${name}':"$PATH" ;;
esac`;
  const fish = `if not contains -- '${name}' $PATH
  set -gx PATH '${name}' $PATH
end`;
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  for (const file of [
    join(homedir(), ".profile"),
    join(homedir(), ".bashrc"),
    join(process.env.ZDOTDIR || homedir(), ".zshrc"),
    join(config, "fish", "conf.d", "yoke.fish"),
  ]) {
    if (!isAbsolute(file)) throw Error("Expected an absolute shell profile path");
    const info = checkUserFile(file);
    const value = info ? readFileSync(file, "utf8") : "";
    const block = `\n${start}\n${file.endsWith(".fish") ? fish : content}\n# End Yoke ${token}\n`;
    const at = value.indexOf(block);
    if (add && at === -1) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      atomic(file, value + block, info?.mode);
    }
    if (!add && at !== -1) {
      const next = value.slice(0, at) + value.slice(at + block.length);
      if (!next.length) unlinkSync(file);
      else atomic(file, next, info.mode);
    }
  }
  return true;
}
function shortcut(root, add) {
  const entry = join(root, "current", shell);
  if (windows) return platform(add ? "Shortcut" : "RemoveShortcut", entry);
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  const file = join(data, "applications", "yoke-desktop-portable.desktop");
  if (!isAbsolute(file)) throw Error("Expected an absolute XDG data directory");
  const arg = [...entry]
    .map((c) => {
      if (c === "%") return "%%";
      if (c === "\\") return "\\\\\\\\";
      if (['"', "$", "`"].includes(c)) return "\\\\" + c;
      return c;
    })
    .join("");
  const content = [
    "[Desktop Entry]",
    "Name=Yoke Desktop",
    "Type=Application",
    'Exec="' + arg + '"',
    "Categories=Development;",
    "Terminal=false",
    "",
  ].join("\n");
  const exists = checkUserFile(file);
  if (exists && readFileSync(file, "utf8") !== content) return;
  if (!add) {
    if (exists) unlinkSync(file);
    return;
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  atomic(file, content, 0o644);
}
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}
async function stopDesktop(active, settings, beforeStop) {
  if (active?.mode !== "desktop" || !active.target) return false;
  const file = join(dirname(settings.bootstrap), "desktop.json");
  if (!existsSync(file)) return false;
  const app = readJson(file);
  if (!Number.isSafeInteger(app.pid) || app.pid < 1 || !running(app.pid)) return false;
  const executable = join(active.target, shell);
  if (
    !isAbsolute(app.executable) ||
    relative(realpathSync(app.executable), realpathSync(executable))
  )
    return false;
  beforeStop?.();
  execute(executable, ["--quit"]);
  for (let i = 0; i < 200; ++i) {
    if (!running(app.pid)) return true;
    await delay(100);
  }
  throw Error("Please stop Yoke Desktop before upgrading");
}
async function openDesktop(executable, args) {
  const child = spawn(executable, args, { detached: true, stdio: "ignore", windowsHide: true });
  await new Promise((ok, fail) => {
    child.once("spawn", ok);
    child.once("error", fail);
  });
  child.unref();
}
function verifyPayload(root, mode) {
  const dir = join(root, "runtime");
  for (const file of [
    binary,
    "installer.mjs",
    "cli.cjs",
    "package.json",
    windows ? "install.ps1" : "install.sh",
    windows ? "uninstall.ps1" : "uninstall.sh",
    ...(windows ? ["windows.ps1"] : []),
  ]) {
    if (!lstatSync(join(dir, file)).isFile()) throw Error("Missing required runtime file: " + file);
  }
  if (mode === "desktop" && !lstatSync(join(root, shell)).isFile())
    throw Error("Missing desktop executable");
}
function stage(versions, state, extracted) {
  const first = join(versions, state.version);
  const firstInfo = existsSync(first) ? readJson(join(first, receipt)) : undefined;
  const target =
    firstInfo && (firstInfo.digest !== state.digest || firstInfo.mode !== state.mode)
      ? join(versions, `${state.version}-${state.mode}-${state.digest.slice(0, 12)}`)
      : first;
  if (existsSync(target)) {
    plainDirectory(target);
    const previous = readJson(join(target, receipt));
    if (
      previous.owner !== state.owner ||
      previous.mode !== state.mode ||
      previous.digest !== state.digest
    )
      throw Error("Version directory collision");
    verifyPayload(target, state.mode);
    return target;
  }
  const next = mkdtempSync(join(versions, ".stage-"));
  try {
    atomic(join(next, receipt), JSON.stringify(state));
    const destination = join(next, "runtime");
    mkdirSync(destination);
    for (const entry of readdirSync(runtime, { withFileTypes: true })) {
      const { name } = entry;
      if (state.mode === "cli" && (name === "bin" || name === "sidecar.cjs")) continue;
      const from = join(runtime, name);
      const to = join(destination, name);
      if (extracted && (entry.isDirectory() || name === binary)) {
        try {
          // The installer and `bootstrap` may still need to run the bundled Node.
          if (name === binary) linkSync(from, to);
          else renameSync(from, to);
          continue;
        } catch (error) {
          if (!["EXDEV", "EPERM", "ENOTSUP", "EACCES"].includes(error.code)) throw error;
        }
      }
      cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    }
    if (state.mode === "desktop") {
      copyFileSync(join(payload, shell), join(next, shell));
      const loader = join(payload, "WebView2Loader.dll");
      if (windows && existsSync(loader)) copyFileSync(loader, join(next, basename(loader)));
    }
    if (!windows) {
      chmodSync(join(next, "runtime", binary), 0o755);
      if (state.mode === "desktop") chmodSync(join(next, shell), 0o755);
    }
    verifyPayload(next, state.mode);
    renameSync(next, target);
    return target;
  } finally {
    rmSync(next, { force: true, recursive: true });
  }
}
function settingsLocation(settings) {
  if (!isAbsolute(settings.bootstrap)) throw Error("No bootstrap location");
  return dirname(settings.bootstrap);
}
export async function locked(settings, callback) {
  const directory = settingsLocation(settings);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Keep a stable inode. The OS releases this lock on exit, including crashes.
  const file = join(directory, "install.lock.sqlite");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("Invalid installer lock");
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    try {
      db.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      throw Error("Another installer is running or the lock is unavailable", { cause: error });
    }
    return await callback();
  } finally {
    db.close();
  }
}
function installLocation(settings, data, installDir) {
  if (data !== undefined && !isAbsolute(data)) throw Error("Choose an absolute data directory");
  const selected = data ? bootstrap("get", "--data-dir", data) : settings;
  const preferred = installDir ?? selected.install_dir ?? settings.install_dir;
  const root = rootPath(
    preferred ??
      (windows
        ? join(process.env.LOCALAPPDATA, "Programs", "Yoke")
        : join(homedir(), ".local", "opt", "yoke")),
  );
  return { root, selected };
}
async function install(args) {
  const { values } = parseArgs({
    args,
    options: {
      source: { type: "string" },
      version: { type: "string" },
      digest: { type: "string" },
      "install-dir": { type: "string" },
      "data-dir": { type: "string" },
      "cli-only": { type: "boolean" },
    },
  });
  const requested = version();
  if (values.version && values.version !== requested) throw Error("Unexpected release version");
  const mode = values["cli-only"] ? "cli" : "desktop";
  const origin = values.source ?? payload;
  const source = releaseSource(origin);
  const digest =
    values.digest ??
    createHash("sha256")
      .update(readFileSync(cli))
      .update(readFileSync(import.meta.filename))
      .update(mode === "desktop" ? readFileSync(join(payload, shell)) : Buffer.alloc(0))
      .digest("hex");
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("Invalid release digest");
  verifyPayload(payload, mode);
  const extracted = Boolean(
    values.digest &&
    process.env.YOKE_INSTALL_STAGING &&
    resolve(process.env.YOKE_INSTALL_STAGING) === payload &&
    basename(dirname(payload)).startsWith(windows ? ".yoke-install-" : ".yoke-install.") &&
    basename(payload) === "release",
  );
  if (extracted) {
    plainDirectory(dirname(payload));
    plainDirectory(payload);
    plainDirectory(runtime);
  }
  await locked(bootstrap("get"), async () => {
    const settings = bootstrap("get");
    const data = values["data-dir"];
    const { root, selected } = installLocation(settings, data, values["install-dir"]);
    if (inside(runtime, root)) throw Error("Cannot install inside the runtime");
    separateData(root, settings);
    if (data) separateData(root, selected);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    plainDirectory(root);
    const previous = owned(root);
    const versions = join(root, "versions");
    const bin = join(root, "bin");
    if (!previous) {
      for (const dir of [bin, versions]) {
        if (existsSync(dir)) {
          plainDirectory(dir);
          if (readdirSync(dir).length) throw Error("Directory is already in use: " + dir);
        } else mkdirSync(dir, { mode: 0o700 });
      }
      if (lstatSync(join(root, "current"), { throwIfNoEntry: false }))
        throw Error("Refusing to replace an unmanaged current path");
    }
    const state = {
      product: "Yoke",
      owner: previous?.owner ?? randomUUID(),
      version: requested,
      mode,
      source,
      digest,
    };
    const save = (record) => atomic(join(root, manifest), JSON.stringify(record));
    if (!previous) save({ ...state, pending: true });
    const reuse =
      previous?.target &&
      previous.version === requested &&
      previous.mode === mode &&
      previous.digest === digest;
    const target = reuse ? previous.target : stage(versions, state, extracted);
    const restart =
      ((!reuse || data !== undefined) &&
        (await stopDesktop(previous, settings, () => save({ ...previous, restart: true })))) ||
      previous?.restart === true;
    let changed = false;
    try {
      putLauncher(root);
      state.pathOwned = profiles(bin, true, previous?.pathOwned);
      if (!previous?.target) save({ ...state, pending: true });
      if (!reuse) {
        switchTo(root, target);
        changed = true;
      }
      save({ ...state, restart, pending: true });
      shortcut(root, mode === "desktop");
      const result =
        reuse &&
        !previous?.pending &&
        !data &&
        settings.install_dir &&
        !relative(settings.install_dir, root)
          ? settings
          : bootstrap("set", "--install-dir", root, ...(data ? ["--data-dir", data] : []));
      save({ ...state, restart });
      console.log(
        JSON.stringify({
          version: requested,
          install_dir: root,
          config_path: result.config_path,
          data_dir: result.data_dir,
          mode,
        }),
      );
    } catch (error) {
      if (changed) {
        if (previous?.target) switchTo(root, previous.target);
        else unlinkSync(join(root, "current"));
      }
      if (previous?.target) save({ ...previous, restart: false });
      else {
        profiles(bin, false, state.pathOwned);
        rmSync(join(root, manifest), { force: true });
        rmSync(join(bin, launcher), { force: true });
        rmSync(target, { recursive: true, force: true });
      }
      shortcut(root, previous?.mode === "desktop");
      if (restart) await openDesktop(join(previous.target, shell), ["--background"]);
      throw error;
    }
    if (restart) {
      if (mode === "desktop") await openDesktop(join(target, shell), ["--background"]);
      save(state);
    }
  });
}
function installed() {
  const root = rootPath(resolve(runtime, "../../.."));
  const state = owned(root);
  if (!state || relative(state.target, payload))
    throw Error("Use the active installation to manage this release");
  return { root, state };
}
function update(args) {
  const { root, state } = installed();
  const { values } = parseArgs({
    args,
    options: { version: { type: "string" }, source: { type: "string" } },
  });
  const option = (name) => (windows ? "-" + name : "--" + name.toLowerCase());
  if (values.version !== undefined) parseVersion(values.version);
  const file = join(runtime, windows ? "install.ps1" : "install.sh");
  execute(windows ? ps : "/bin/sh", [
    ...(windows ? winArgs : []),
    file,
    option("Source"),
    releaseSource(values.source ?? state.source),
    windows ? "-InstallDir" : "--install-dir",
    root,
    ...(values.version ? [option("Version"), values.version] : []),
    ...(state.mode === "cli" ? [windows ? "-CliOnly" : "--cli-only"] : []),
  ]);
}

function checkUpdate(args) {
  const { state } = installed();
  const { values } = parseArgs({ args, options: { current: { type: "string" } } });
  const current = parseVersion(values.current ?? version());
  const latest = latestVersion(releaseSource(state.source));
  if (latest === undefined) return { kind: "noUpdateSource" };
  return newer(parseVersion(latest), current)
    ? { kind: "managedUpdate", version: latest }
    : { kind: "upToDate" };
}
function removeAutostart(root) {
  if (windows) {
    platform("RemoveAutostart", join(root, "current", shell));
    return;
  }
  if (process.platform !== "linux") return;
  const config = process.env.XDG_CONFIG_HOME;
  const directory = join(
    config && isAbsolute(config) ? config : join(homedir(), ".config"),
    "systemd/user",
  );
  const name = "yoke-desktop.service";
  const unit = join(directory, name);
  const stat = lstatSync(unit, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1) return;
  const content = readFileSync(unit, "utf8");
  const command = `ExecStart="${join(root, "current", shell)}" --background`;
  if (!content.startsWith("# Managed by Yoke Desktop\n") || !content.split("\n").includes(command))
    return;
  const wants = join(directory, "graphical-session.target.wants", name);
  if (
    lstatSync(wants, { throwIfNoEntry: false })?.isSymbolicLink() &&
    resolve(dirname(wants), readlinkSync(wants)) === unit
  )
    unlinkSync(wants);
  unlinkSync(unit);
  // Uninstall also works outside a login session with no systemd user bus.
  spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore", timeout: 5000 });
}
async function uninstall(args) {
  const { values } = parseArgs({ args, options: { "purge-data": { type: "boolean" } } });
  await locked(bootstrap("get"), async () => {
    const { root, state } = installed();
    const settings = bootstrap("get");
    separateData(root, settings);
    await stopDesktop(state, settings);
    if (values["purge-data"]) {
      if (!settings.install_dir || relative(root, settings.install_dir))
        throw Error("Cannot purge another installation's data");
      execute(process.execPath, [cli, "bootstrap", "purge", "--purge-data"]);
    }
    const bin = join(root, "bin");
    profiles(bin, false, state.pathOwned);
    shortcut(root, false);
    removeAutostart(root);
    unlinkSync(join(root, "current"));
    rmSync(join(bin, launcher), { force: true });
    const versions = join(root, "versions");
    for (const dir of readdirSync(versions, { withFileTypes: true })) {
      const path = join(versions, dir.name);
      if (!dir.isDirectory() || !existsSync(join(path, receipt))) continue;
      if (readJson(join(path, receipt)).owner === state.owner)
        rmSync(path, { recursive: true, force: true, maxRetries: 6 });
    }
    unlinkSync(join(root, manifest));
    for (const dir of [versions, bin, root]) if (!readdirSync(dir).length) rmdirSync(dir);
  });
}
async function main([command, ...args]) {
  switch (command) {
    case "install":
      return install(args);
    case "staging-root": {
      const { values } = parseArgs({ args, options: { "data-dir": { type: "string" } } });
      console.log(installLocation(bootstrap("get"), values["data-dir"]).root);
      return;
    }
    case "update":
      return update(args);
    case "check-update":
      console.log(JSON.stringify(checkUpdate(args)));
      return;
    case "uninstall":
      return uninstall(args);
    case "desktop": {
      const { state } = installed();
      if (state.mode !== "desktop") throw Error("This is a CLI-only installation");
      return openDesktop(join(state.target, shell), args);
    }
    case "--version":
    case "-v":
      console.log(version());
      return;
    default: {
      const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
        stdio: "inherit",
        windowsHide: true,
      });
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    }
  }
}
if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
