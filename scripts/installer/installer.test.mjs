import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const scripts = resolve(import.meta.dirname, "..");
const windows = process.platform === "win32";
const node = windows ? "node.exe" : "node";
const install = join(scripts, windows ? "install.ps1" : "install.sh");
const ps = windows
  ? join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  : "/bin/sh";
const psArgs = windows ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"] : [];
const fileArgs = windows ? [...psArgs, "-File"] : [];
const fixture = String.raw`
const fs=require("node:fs"),path=require("node:path");
const temp=process.env.YOKE_INSTALL_PROFILE;
if(!temp)throw Error("Missing private test profile");
const [command,verb,...args]=process.argv.slice(2);
if(command!=="bootstrap"){console.log(JSON.stringify(process.argv.slice(2)));process.exit(0);}
const file=path.join(temp,"state.json");
const bootstrap=path.join(temp,"bootstrap.toml");
const defaults={config_dir:path.join(temp,"settings"),config_path:path.join(temp,"settings","config.toml"),data_dir:path.join(temp,"data"),configured:false,bootstrap};
const settings=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):defaults;
if(verb==="get"&&args[0]==="--data-dir"){
  settings.data_dir=args[1];
  const pathFile=path.join(settings.data_dir,"install-dir");
  if(fs.existsSync(pathFile))settings.install_dir=fs.readFileSync(pathFile,"utf8");
}
if(verb==="set"){
  if(process.env.YOKE_TEST_INSTALL_FAIL)process.exit(10);
  const options=Object.fromEntries(Array.from({length:args.length/2},(_,i)=>[args[2*i],args[2*i+1]]));
  settings.install_dir=options["--install-dir"];
  if(options["--data-dir"])settings.data_dir=options["--data-dir"];
  fs.writeFileSync(bootstrap,"config_path = "+JSON.stringify(settings.config_path)+"\n");
  fs.writeFileSync(file,JSON.stringify(settings));
}
if(verb==="purge"&&args.includes("--purge-data"))fs.writeFileSync(path.join(temp,"purged"),"yes");
console.log(JSON.stringify(settings));
`;

function workspace(t) {
  const home = mkdtempSync(join(tmpdir(), "yoke install "));
  const root = join(home, "App Files");
  const data = join(home, "Existing Data");
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: home,
    APPDATA: home,
    TMP: home,
    TEMP: home,
    TMPDIR: home,
    ZDOTDIR: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    YOKE_INSTALL_PROFILE: home,
    NODE_PATH: "",
    NODE_OPTIONS: "",
    YOKE_RELEASES: "",
  };
  t.after(() => rmSync(home, { force: true, recursive: true, maxRetries: 6 }));
  mkdirSync(data);
  const config = join(data, "config.toml");
  writeFileSync(config, "# Do not overwrite\n");
  const profile = join(home, windows ? "UserPath" : ".profile");
  writeFileSync(profile, windows ? "C:\\Custom;C:\\bin" : "export AN_EXISTING_VARIABLE=1\n");
  const profileText = readFileSync(profile, "utf8");
  const packageDir = join(home, "Local release");
  const runtime = join(packageDir, "runtime");
  mkdirSync(runtime, { recursive: true });
  for (const item of [
    "installer/installer.mjs",
    "installer/windows.ps1",
    "install.ps1",
    "install.sh",
    "uninstall.ps1",
    "uninstall.sh",
  ]) {
    copyFileSync(join(scripts, item), join(runtime, item.split("/").at(-1)));
  }
  copyFileSync(process.execPath, join(runtime, node));
  writeFileSync(join(runtime, "cli.cjs"), fixture);
  writeFileSync(join(runtime, "sidecar.cjs"), "");
  writeFileSync(join(packageDir, windows ? "yoke-desktop.exe" : "yoke-desktop"), "fixture");
  const version = (v) =>
    writeFileSync(join(runtime, "package.json"), JSON.stringify({ version: v }));
  version("1.0.0");
  const call = (file, args, overrides = {}) => {
    const result = spawnSync(file, args, {
      cwd: home,
      env: { ...env, ...overrides.env },
      input: overrides.input,
      encoding: "utf8",
      windowsHide: true,
      timeout: 90000,
    });
    assert.ifError(result.error);
    const log = JSON.stringify(args) + "\n" + result.stdout + "\n" + result.stderr;
    if (overrides.fail) assert.notEqual(result.status, 0, log);
    else assert.equal(result.status, 0, log);
    overrides.inspect?.(result);
    return result.stdout.trim();
  };
  const invoke = (args, options = {}) => call(ps, [...fileArgs, install, ...args], options);
  const run = (args, options = {}) =>
    windows
      ? call(
          ps,
          [
            ...psArgs,
            "-Command",
            `& './App Files/bin/yoke.cmd' ${args.map((x) => "'" + x + "'").join(" ")}; exit $LASTEXITCODE`,
          ],
          options,
        )
      : call(join(root, "bin", "yoke"), args, options);
  const argsFor = (source) => [windows ? "-Source" : "--source", source];
  const paths = [
    windows ? "-InstallDir" : "--install-dir",
    root,
    windows ? "-DataDir" : "--data-dir",
    data,
  ];
  return {
    home,
    root,
    data,
    config,
    profile,
    profileText,
    packageDir,
    runtime,
    env,
    version,
    call,
    invoke,
    run,
    argsFor,
    paths,
  };
}

test("managed check resolves LATEST from the recorded source and compares SemVer", (t) => {
  const f = workspace(t);
  f.invoke([...f.argsFor(f.packageDir), ...f.paths]);
  const manifest = join(f.root, ".yoke-install.json");
  const initialRecord = readFileSync(manifest, "utf8");
  const pointer = join(f.packageDir, "LATEST");
  const check = (latest, current) => {
    writeFileSync(pointer, latest + "\r\n");
    return JSON.parse(f.run(["check-update", "--current", current]));
  };
  assert.deepEqual(JSON.parse(f.run(["check-update"])), { kind: "upToDate" });
  f.version("1.1.0");
  assert.deepEqual(JSON.parse(f.run(["check-update"])), {
    kind: "managedUpdate",
    version: "1.1.0",
  });
  assert.deepEqual(check("2.0.1+new", "2.0.1+old"), { kind: "upToDate" });
  assert.deepEqual(check("2.0.1-rc.10", "2.0.1"), { kind: "upToDate" });
  assert.deepEqual(check("2.0.1-rc.10", "2.0.1-rc.2"), {
    kind: "managedUpdate",
    version: "2.0.1-rc.10",
  });
  assert.deepEqual(check("2.10.0", "2.9.99"), { kind: "managedUpdate", version: "2.10.0" });
  for (const invalid of ["v2.0.2", "02.0.2", "2.0.2-01", "2.0.2+.."]) {
    writeFileSync(pointer, invalid);
    f.run(["check-update"], { fail: true });
  }
  assert.equal(readFileSync(manifest, "utf8"), initialRecord);
  writeFileSync(
    manifest,
    JSON.stringify({ ...JSON.parse(initialRecord), source: "http://127.0.0.1/" }),
  );
  f.run(["check-update"], {
    fail: true,
    inspect: ({ stderr }) => assert.match(stderr, /require HTTPS/),
  });
});

test("an approved LATEST installs its archive even when the source also contains an older runtime", (t) => {
  const f = workspace(t);
  f.invoke([...f.argsFor(f.packageDir), ...f.paths, windows ? "-CliOnly" : "--cli-only"]);
  const next = "1.1.0+bundle";
  f.version(next);
  f.call(process.execPath, [
    join(scripts, "installer", "package.mjs"),
    "--runtime",
    f.runtime,
    "--cli-only",
    "--out",
    f.packageDir,
  ]);
  f.version("1.0.0");
  assert.deepEqual(JSON.parse(f.run(["check-update"])), { kind: "managedUpdate", version: next });
  f.run(["update", "--version", next]);
  assert.equal(f.run(["--version"]), next);
  assert.deepEqual(JSON.parse(f.run(["check-update"])), { kind: "upToDate" });
});

test("portable install, in-place update, rollback, PATH idempotence and uninstall preserve user data", (t) => {
  const f = workspace(t);
  const from = f.argsFor(f.packageDir);
  f.invoke([...from, ...f.paths]);
  const current = join(f.root, "current");
  const state = () => JSON.parse(readFileSync(join(f.home, "state.json"), "utf8"));
  assert.equal(state().install_dir, f.root);
  assert.equal(state().data_dir, f.data);
  assert.equal(
    readFileSync(state().bootstrap, "utf8"),
    "config_path = " + JSON.stringify(state().config_path) + "\n",
  );
  assert.equal(realpathSync(current), realpathSync(join(f.root, "versions", "1.0.0")));
  assert.equal(f.run(["--version"]), "1.0.0");
  assert.deepEqual(JSON.parse(f.run(["data", "use", "folder with spaces"])), [
    "data",
    "use",
    "folder with spaces",
  ]);
  const saved = readFileSync(f.profile, "utf8");
  assert.ok(saved.includes(join(f.root, "bin")));
  f.invoke(from);
  assert.equal(readFileSync(f.profile, "utf8"), saved);
  f.version("1.1.0");
  f.run(["update"], { env: { YOKE_TEST_INSTALL_FAIL: "1" }, fail: true });
  assert.equal(f.run(["--version"]), "1.0.0");
  f.run(["update"]);
  assert.equal(f.run(["--version"]), "1.1.0");
  const manifest = join(f.root, ".yoke-install.json");
  const updated = JSON.parse(readFileSync(manifest, "utf8"));
  // Re-open after power loss between the junction switch and the receipt write.
  writeFileSync(manifest, JSON.stringify({ ...updated, version: "1.0.0", pending: true }));
  f.invoke(from);
  assert.equal(JSON.parse(readFileSync(manifest, "utf8")).version, "1.1.0");
  const settings = state();
  const fixtureSettings = join(f.home, "state.json");
  writeFileSync(
    fixtureSettings,
    JSON.stringify({ ...settings, data_dir: join(f.root, "versions", "1.1.0") }),
  );
  f.run(["uninstall"], { fail: true });
  assert.ok(existsSync(current));
  writeFileSync(fixtureSettings, JSON.stringify(settings));
  assert.equal(state().data_dir, f.data);
  assert.equal(readFileSync(f.profile, "utf8"), saved);
  assert.equal(readFileSync(f.config, "utf8"), "# Do not overwrite\n");
  f.run(["uninstall"]);
  assert.equal(existsSync(f.root), false);
  assert.equal(readFileSync(f.profile, "utf8"), f.profileText);
  assert.ok(existsSync(f.config));
  assert.ok(existsSync(state().bootstrap));
  assert.equal(existsSync(join(f.home, "purged")), false);
  f.invoke([...from, windows ? "-CliOnly" : "--cli-only"]);
  assert.ok(!existsSync(join(f.root, "current", windows ? "yoke-desktop.exe" : "yoke-desktop")));
  f.run(["uninstall", "--purge-data"]);
  assert.ok(existsSync(join(f.home, "purged")));
});
test("piped installer and archive checksum against an offline release directory", (t) => {
  const f = workspace(t);
  const releases = join(f.home, "releases");
  f.call(process.execPath, [
    join(scripts, "installer", "package.mjs"),
    "--runtime",
    f.runtime,
    "--cli-only",
    "--out",
    releases,
  ]);
  const archive = join(releases, `yoke-1.0.0-${process.platform}-x64-cli.tar.gz`);
  const checksum = archive + ".sha256";
  const digest = readFileSync(checksum, "utf8");
  writeFileSync(checksum, "0".repeat(64));
  const args = [...f.argsFor(releases), ...f.paths, windows ? "-CliOnly" : "--cli-only"];
  f.invoke(args, {
    fail: true,
    inspect: ({ stderr }) => {
      assert.match(stderr, /Yoke: Verifying SHA-256/);
      assert.match(stderr, /Archive checksum mismatch/);
      assert.doesNotMatch(stderr, /Yoke: Extracting/);
    },
  });
  assert.equal(existsSync(f.root), false);
  writeFileSync(checksum, digest);
  const temp = join(f.home, "system temporary directory");
  mkdirSync(temp);
  const shadowedEnv = { TEMP: temp, TMP: temp, TMPDIR: temp };
  if (windows) {
    // PowerShell 7 puts an incompatible Microsoft.PowerShell.Utility ahead of PS 5.1 modules.
    const modules = join(temp, "pwsh-modules");
    const utility = join(modules, "Microsoft.PowerShell.Utility");
    mkdirSync(utility, { recursive: true });
    writeFileSync(
      join(utility, "Microsoft.PowerShell.Utility.psd1"),
      "@{ ModuleVersion = '7.0.0.0'; PowerShellVersion = '7.0' }\n",
    );
    shadowedEnv.PSModulePath = modules;
  }
  f.invoke(args, {
    env: shadowedEnv,
    inspect: ({ stderr }) => {
      assert.match(stderr, /Yoke: Downloading .*\.tar\.gz/);
      const extraction = /^Yoke: Extracting to (.+)$/m.exec(stderr)?.[1]?.trim();
      assert.ok(extraction);
      assert.equal(resolve(extraction, "../.."), f.home);
      assert.equal(existsSync(resolve(extraction, "..")), false);
      assert.match(stderr, /Yoke: Installing/);
    },
  });
  assert.equal(f.run(["--version"]), "1.0.0");
  f.run(["uninstall"]);
  // A piped script has no reliable filesystem location.
  const input = readFileSync(install, "utf8");
  f.call(ps, windows ? [...psArgs, "-"] : ["-s", "--"], {
    input,
    env: { YOKE_RELEASES: f.packageDir },
  });
  assert.equal(f.run(["--version"]), "1.0.0");
  f.run(["uninstall"]);
});

test("disposable extraction moves runtime directories into the staged version", (t) => {
  const f = workspace(t);
  const extraction = join(
    f.home,
    windows ? ".yoke-install-fixture" : ".yoke-install.fixture",
    "release",
  );
  const runtime = join(extraction, "runtime");
  mkdirSync(extraction, { recursive: true });
  renameSync(f.runtime, runtime);
  const webview = join(runtime, "webview");
  mkdirSync(webview);
  const file = join(webview, "index.html");
  writeFileSync(file, "fixture");
  const inode = statSync(file, { bigint: true }).ino;
  f.call(
    process.execPath,
    [
      join(runtime, "installer.mjs"),
      "install",
      "--cli-only",
      "--digest",
      "1".repeat(64),
      "--install-dir",
      f.root,
    ],
    { env: { YOKE_INSTALL_STAGING: extraction } },
  );
  assert.equal(existsSync(webview), false);
  assert.equal(
    statSync(join(f.root, "current/runtime/webview/index.html"), { bigint: true }).ino,
    inode,
  );
  f.run(["uninstall"]);
});

test("native assets keep stable download names and checksums", (t) => {
  const f = workspace(t);
  const bundles = join(f.home, "native bundles");
  const releases = join(f.home, "releases");
  const formats = windows
    ? [
        ["nsis", ".exe", "-setup.exe"],
        ["msi", ".msi", ".msi"],
      ]
    : [
        ["appimage", ".AppImage", ".AppImage"],
        ["deb", ".deb", ".deb"],
      ];
  for (const [folder, extension] of formats) {
    mkdirSync(join(bundles, folder), { recursive: true });
    writeFileSync(join(bundles, folder, "Yoke Desktop_1.0.0" + extension), folder);
  }
  f.call(process.execPath, [
    join(scripts, "installer", "package.mjs"),
    "--runtime",
    f.runtime,
    "--desktop",
    join(f.packageDir, windows ? "yoke-desktop.exe" : "yoke-desktop"),
    "--desktop-only",
    "--out",
    releases,
    "--bundles",
    bundles,
    "--release-url",
    "https://github.com/fogsong233/yoke/releases/latest/download",
  ]);
  const checksums = readFileSync(join(releases, `SHA256SUMS-${process.platform}.txt`), "utf8");
  for (const [folder, , suffix] of formats) {
    const name = `yoke-1.0.0-${process.platform}-x64${suffix}`;
    assert.equal(readFileSync(join(releases, name), "utf8"), folder);
    assert.match(
      checksums,
      new RegExp(createHash("sha256").update(folder).digest("hex") + "  " + name),
    );
  }
  assert.equal(readFileSync(join(releases, "LATEST"), "utf8"), "1.0.0\n");
  for (const script of ["install.sh", "install.ps1"]) {
    assert.ok(
      readFileSync(join(releases, script), "utf8").includes(
        "https://github.com/fogsong233/yoke/releases/latest/download",
      ),
    );
  }
});

test("reinstallation reuses the selected data directory's own installation path", (t) => {
  const f = workspace(t);
  writeFileSync(join(f.data, "install-dir"), f.root);
  f.invoke([...f.argsFor(f.packageDir), windows ? "-DataDir" : "--data-dir", f.data]);
  assert.equal(f.run(["--version"]), "1.0.0");
  f.run(["uninstall"]);
});

test("an archive resolves the selected data directory before full extraction", (t) => {
  const f = workspace(t);
  const releases = join(f.home, "releases");
  f.call(process.execPath, [
    join(scripts, "installer", "package.mjs"),
    "--runtime",
    f.runtime,
    "--cli-only",
    "--out",
    releases,
  ]);
  mkdirSync(join(f.home, windows ? "Programs" : ".local/opt"), { recursive: true });
  writeFileSync(join(f.data, "install-dir"), f.root);
  const args = [
    ...f.argsFor(releases),
    windows ? "-DataDir" : "--data-dir",
    f.data,
    windows ? "-CliOnly" : "--cli-only",
  ];
  f.invoke(args, {
    inspect: ({ stderr }) => {
      const extraction = /^Yoke: Extracting to (.+)$/m.exec(stderr)?.[1]?.trim();
      assert.ok(extraction);
      assert.equal(resolve(extraction, "../.."), f.home);
    },
  });
  assert.equal(f.run(["--version"]), "1.0.0");
  f.run(["uninstall"]);
});

test("installer excludes concurrent installs and recovers from a killed lock holder", async (t) => {
  const f = workspace(t);
  const installer = join(f.runtime, "installer.mjs");
  const bootstrap = join(f.home, "bootstrap.toml");
  const source = `
    import { locked } from ${JSON.stringify(pathToFileURL(installer).href)};
    await locked({bootstrap:${JSON.stringify(bootstrap)}}, async () => {
      console.log("locked");
      await new Promise((resolve) => setTimeout(resolve, 30000));
    });
  `;
  const holder = spawn(process.execPath, ["--input-type=module", "-e", source], {
    cwd: f.home,
    env: f.env,
    windowsHide: true,
    timeout: 35000,
  });
  const closed = once(holder, "close");
  try {
    const ready = await Promise.race([once(holder.stdout, "data"), closed]);
    assert.match(String(ready[0]), /locked/);
    const results = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const other = spawn(process.execPath, [installer, "install", "--install-dir", f.root], {
          cwd: f.home,
          env: f.env,
          windowsHide: true,
          timeout: 10000,
        });
        let stderr = "";
        other.stderr.on("data", (data) => {
          stderr += data;
        });
        const [code] = await once(other, "close");
        return { code, stderr };
      }),
    );
    for (const { code, stderr } of results) {
      assert.equal(code, 1);
      assert.match(stderr, /Another installer is running/);
    }
    assert.ok(!existsSync(f.root));
  } finally {
    holder.kill("SIGKILL");
    await closed;
  }
  f.invoke([...f.argsFor(f.packageDir), ...f.paths]);
  assert.equal(f.run(["--version"]), "1.0.0");
  f.run(["uninstall"]);
});

if (!windows) {
  test("uninstall removes only autostart entries owned by this installation", (t) => {
    const f = workspace(t);
    const dir = join(f.env.XDG_CONFIG_HOME, "systemd/user");
    const name = "yoke-desktop.service";
    const unit = join(dir, name);
    const wants = join(dir, "graphical-session.target.wants", name);
    mkdirSync(join(dir, "graphical-session.target.wants"), { recursive: true });
    const log = join(f.home, "reloaded");
    writeFileSync(join(f.home, "systemctl"), '#!/bin/sh\necho "$*" > "$HOME/reloaded"\n', {
      mode: 0o755,
    });
    f.env.PATH = f.home + ":" + f.env.PATH;
    const managed = `# Managed by Yoke Desktop\n[Service]\nExecStart="${join(f.root, "current/yoke-desktop")}" --background\n`;
    for (const content of [
      managed.replace(f.root, "/other"),
      managed.replace("# Managed by Yoke Desktop", "# Custom"),
      managed,
    ]) {
      f.invoke([...f.argsFor(f.packageDir), ...f.paths]);
      writeFileSync(unit, content);
      if (!existsSync(wants)) symlinkSync("../" + name, wants);
      f.run(["uninstall"]);
      assert.equal(existsSync(unit), content !== managed);
      assert.equal(existsSync(wants), content !== managed);
      assert.equal(existsSync(log), content === managed);
    }
    assert.equal(readFileSync(log, "utf8").trim(), "--user daemon-reload");
  });
}

if (windows) {
  test("uninstall removes only this installation's managed Windows Run entry", (t) => {
    const f = workspace(t);
    const run = join(f.home, "YokeDesktop.Run");
    const owner = join(f.home, "YokeDesktop.Owner");
    const current = `"${join(f.root, "current", "yoke-desktop.exe")}" --background`;
    const other = `"${join(f.home, "Another Yoke", "current", "yoke-desktop.exe")}" --background`;
    const similar = `"${join(f.root, "cur\u00adrent", "yoke-desktop.exe")}" --background`;
    for (const [value, marker, removed] of [
      [other, other, false],
      [current, null, false],
      [similar, current, false],
      [current, current, true],
    ]) {
      f.invoke([...f.argsFor(f.packageDir), ...f.paths]);
      writeFileSync(run, value);
      if (marker) writeFileSync(owner, marker);
      else rmSync(owner, { force: true });
      f.run(["uninstall"]);
      assert.equal(existsSync(run), !removed);
      assert.equal(existsSync(owner), !removed && marker !== null);
      if (!removed) assert.equal(readFileSync(run, "utf8"), value);
    }
  });
}

if (!windows)
  test("a running tray is asked to quit and only its updated executable restarts", async (t) => {
    const f = workspace(t);
    const tray = join(f.packageDir, "yoke-desktop");
    const running = join(f.home, "started");
    const stopped = join(f.home, "stopped");
    const resume = join(f.home, "resumed");
    writeFileSync(
      tray,
      `#!/bin/sh
set -eu
case "$1" in
  --quit) touch "$HOME/stopped" ;;
  --background) printf '%s' "$0" > "$HOME/resumed" ;;
  --fixture) touch "$HOME/started"; while [ ! -f "$HOME/stopped" ]; do sleep 0.1; done ;;
esac
`,
    );
    f.invoke([...f.argsFor(f.packageDir), ...f.paths]);
    const executable = realpathSync(join(f.root, "current", "yoke-desktop"));
    const child = spawn(executable, ["--fixture"], { cwd: f.home, env: f.env, timeout: 20000 });
    t.after(() => {
      if (existsSync(f.home)) writeFileSync(stopped, "");
    });
    for (let i = 0; i < 100 && !existsSync(running); i++) await sleep(20);
    assert.ok(existsSync(running));
    writeFileSync(join(f.home, "desktop.json"), JSON.stringify({ pid: child.pid, executable }));
    f.version("1.1.0");
    const updater = spawn(join(f.root, "bin", "yoke"), ["update"], {
      cwd: f.home,
      env: f.env,
      timeout: 25000,
    });
    const [status] = await once(updater, "close");
    assert.equal(status, 0);
    assert.ok(existsSync(stopped));
    for (let i = 0; i < 100 && !existsSync(resume); i++) await sleep(20);
    assert.equal(
      readFileSync(resume, "utf8"),
      realpathSync(join(f.root, "current", "yoke-desktop")),
    );
    assert.notEqual(readFileSync(resume, "utf8"), executable);
  });
