[简体中文](README.zh-CN.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/yoke-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/yoke-logo-light.svg" />
    <img alt="Yoke" src="docs/assets/yoke-logo-light.svg" width="144" />
  </picture>
</p>

# Yoke

Self-hosted Studio for working with coding agents across your computers and Android devices. Keep conversations, projects, files, permissions and remote screens in one place.

## Install

**Linux x64**

```sh
curl -fsSL https://github.com/fogsong233/yoke/releases/latest/download/install.sh | sh
```

Set separate installation and data paths, or add `--cli-only` for a headless host.

```sh
curl -fsSL https://github.com/fogsong233/yoke/releases/latest/download/install.sh |
  sh -s -- --install-dir "$HOME/apps/yoke" --data-dir "$HOME/yoke-data" --cli-only
```

**Windows x64** (PowerShell)

```powershell
irm https://github.com/fogsong233/yoke/releases/latest/download/install.ps1 | iex
```

With `curl.exe` and both the program and data on another drive:

```powershell
$url = 'https://github.com/fogsong233/yoke/releases/latest/download/install.ps1'
curl.exe -fsSL $url -o "$env:TEMP\install-yoke.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-yoke.ps1" -InstallDir 'D:\Apps\Yoke' -DataDir 'D:\Yoke Data'
```

**Android ARM64**. Download the signed APK from [Yoke Android 2.0.5](https://github.com/fogsong233/yoke/releases/tag/android-v2.0.5).

The [desktop releases](https://github.com/fogsong233/yoke/releases/latest) also offer Windows EXE and MSI, Linux AppImage and deb, and checksummed desktop and CLI archives. The CLI and desktop bundles include the Node.js runtime. The Linux desktop requires WebKitGTK 4.1 and the system tray libraries. See the [installation guide](docs/install.md) for offline installation.

## Start using Yoke

Open a new terminal and run `yoke desktop`. Create a loopback-only center and open Studio from the tray, or pair the device with a center you trust. On Windows the tray keeps the service running after the settings window closes. For LAN or remote access, configure the center and connect the devices over HTTPS and WSS. See the [distributed setup guide](docs/distributed-hosts.md). Sign in to the agent providers you plan to use on each execution device.

- **Studio** brings chat, workspaces, project boards, file navigation, Git changes and usage into one browser UI. Choose English or Simplified Chinese in **Settings → Appearance**.
- **Devices** share approved folders and transfer files over WebRTC. Preview and control a registered desktop, browser or Android screen with the appropriate grants.
- **Permissions** govern device access, file search, project tools, screen viewing and remote input. Grants can be revoked from the same Studio.
- **Agent collaboration** supports Claude, Codex, Cursor, Qoder and Antigravity. A project lead can delegate work across devices. Each device keeps its own agent runtime and credentials.

## CLI and configuration

| Command                         | Purpose                                                                |
| ------------------------------- | ---------------------------------------------------------------------- |
| `yoke desktop`                  | Open the local tray and setup window                                   |
| `yoke start --config <file>`    | Run a configured center, execution node or both in the terminal        |
| `yoke data show`                | Inspect the active configuration, install and data paths               |
| `yoke data use <directory>`     | Bind an existing configuration directory                               |
| `yoke data migrate <directory>` | Copy and verify data, then bind the new location                       |
| `yoke upgrade [--dry-run]`      | Verify and upgrade the state directory format with the service stopped |
| `yoke update`                   | Update an installation managed by the release installer                |
| `yoke uninstall`                | Remove the installed app and keep its configuration and data           |

For a headless host, configure its role in `config.toml` before running `yoke start`. See the [example configuration](config.example.toml). The per-user `bootstrap.toml` stores only the absolute `config_path`. Set `[storage].install_dir` and `[storage].data_dir` in the configuration file to move the bulk of the installation and data off the system drive.

Configure each execution device under `[harnesses.<id>]`. Yoke looks for local, signed-in agent CLIs by default. You can point to a specific executable, install a managed runtime, or add a custom ACP agent. Web and Android show runtime status under **Settings → Node**. [Harness configuration](docs/harnesses.md)

New installations store history, projects and logs under `.yoke/`. An existing installation can continue to use its older state directory. Stop the tray and standalone processes, then run `yoke upgrade --dry-run` before migrating. [State upgrade and path resolution](docs/install.md#状态目录升级).

## Build from source

Use Node.js 26+, npm and Rust. Build the Android application separately with the [Android toolchain](frontend/android/README.md).

```sh
git clone https://github.com/fogsong233/yoke.git
cd yoke
npm ci
rustup target add wasm32-unknown-unknown
npm run check
npm test
npm run build
```

Use `npm run build:node` for an execution node, `npm run build:server` for a center, or follow the [desktop build guide](docs/desktop.md#构建与校验) for native installers. See the [testing guide](docs/testing.md) for PR gates and verification reports and the [development guide](AGENTS.md) for release checks.

## Documentation

- [Install, update and move data](docs/install.md)
- [Desktop](docs/desktop.md) and [Android](frontend/android/README.md)
- [Run a center and pair devices](docs/distributed-hosts.md)
- [Device workbench](docs/device-workbench.md), [desktop control](docs/desktop-control.md) and [browser control](docs/browser-control.md)
- [Project plugins](docs/project-plugins.md) and [architecture](docs/architecture.md)
- [Agent performance](docs/agent-performance.md) and [node idle performance](docs/node-idle-performance.md)
- [Cloudflare center](server/cloudflare/README.md)

## License

[GNU General Public License v3.0](LICENSE).
