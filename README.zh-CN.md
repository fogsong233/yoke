[English](README.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/yoke-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/yoke-logo-light.svg" />
    <img alt="Yoke" src="docs/assets/yoke-logo-light.svg" width="144" />
  </picture>
</p>

# Yoke

自托管的跨设备 Agent 工作台。在同一个 Studio 管理对话、项目、文件、权限和远程画面，可连接电脑与 Android 设备。

## 安装

**Linux x64**

```sh
curl -fsSL https://github.com/fogsong233/yoke/releases/latest/download/install.sh | sh
```

可分别指定安装位置和数据目录。无头部署追加 `--cli-only`，即可仅安装命令行。

```sh
curl -fsSL https://github.com/fogsong233/yoke/releases/latest/download/install.sh |
  sh -s -- --install-dir "$HOME/apps/yoke" --data-dir "$HOME/yoke-data" --cli-only
```

**Windows x64**（PowerShell）

```powershell
irm https://github.com/fogsong233/yoke/releases/latest/download/install.ps1 | iex
```

也可用 `curl.exe` 下载安装脚本，并把程序和数据都放到其他盘。

```powershell
$url = 'https://github.com/fogsong233/yoke/releases/latest/download/install.ps1'
curl.exe -fsSL $url -o "$env:TEMP\install-yoke.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-yoke.ps1" -InstallDir 'D:\Apps\Yoke' -DataDir 'D:\Yoke Data'
```

**Android ARM64**。从 [Yoke Android 2.0.5](https://github.com/fogsong233/yoke/releases/tag/android-v2.0.5) 下载签名 APK。

[桌面发布页](https://github.com/fogsong233/yoke/releases/latest)也提供 Windows EXE、MSI，Linux AppImage、deb，以及附校验值的桌面和 CLI 归档。桌面包和 CLI 包自带 Node.js。Linux 桌面需要 WebKitGTK 4.1 和系统托盘运行库。离线安装参见[安装指南](docs/install.md)。

## 开始使用

打开新终端，运行 `yoke desktop`。可创建仅监听本机的中心，从托盘打开 Studio，也可将设备配对到信任的已有中心。Windows 关闭设置窗口后，服务仍在托盘运行。局域网和跨设备访问请按[分布式部署指南](docs/distributed-hosts.md)为中心配置 HTTPS 与 WSS，并在各执行设备登录所需的 Agent 账号。

- **Studio 工作台**集中管理聊天、工作区、项目看板、文件、Git 变更和用量。通过**设置 → 外观**选择简体中文或英文。
- **多设备**可浏览已授权的共享目录、通过 WebRTC 传文件，并在授权后查看和控制电脑、浏览器或 Android 画面。
- **统一权限**覆盖设备访问、文件搜索、项目工具、屏幕观看和远程输入。授权可在 Studio 中撤销。
- **多 Agent 协作**支持 Claude、Codex、Cursor、Qoder 和 Antigravity。项目负责人可跨设备派工，各设备独立保存 Agent 运行环境和登录凭证。

## CLI 和配置

| 命令                         | 用途                                   |
| ---------------------------- | -------------------------------------- |
| `yoke desktop`               | 打开托盘和本机设置                     |
| `yoke start --config <文件>` | 在终端运行已配置的中心、执行节点或两者 |
| `yoke data show`             | 查看生效的配置、安装与数据路径         |
| `yoke data use <目录>`       | 绑定已有配置目录                       |
| `yoke data migrate <目录>`   | 复制并验证数据，再切换位置             |
| `yoke upgrade [--dry-run]`   | 停止服务后验证或升级状态目录           |
| `yoke update`                | 更新由发布脚本管理的安装               |
| `yoke uninstall`             | 卸载程序并保留配置与数据               |

无头部署先在 `config.toml` 中配置运行角色，再执行 `yoke start`。参见[配置示例](config.example.toml)。用户级 `bootstrap.toml` 只保存配置文件的绝对路径 `config_path`。在 `config.toml` 的 `[storage]` 中指定 `install_dir` 和 `data_dir`，即可将主体程序和数据都放在其他磁盘。

使用 `[harnesses.<id>]` 配置每台执行设备。Yoke 默认探测本机已登录的 Agent CLI，也可指定可执行路径、安装受管运行时或添加自定义 ACP。Web 和 Android 控制端可从**设置 → 节点**查看运行状态。[Harness 配置](docs/harnesses.md)

新安装使用 `.yoke/` 保存历史、项目和日志。已有数据目录可继续沿用旧布局。需要升级时，先退出托盘和独立进程，再运行 `yoke upgrade --dry-run`。详见[状态目录升级](docs/install.md#状态目录升级)。

## 从源码构建

准备 Node.js 26+、npm 和 Rust。Android 应用使用[独立构建环境](frontend/android/README.md)。

```sh
git clone https://github.com/fogsong233/yoke.git
cd yoke
npm ci
rustup target add wasm32-unknown-unknown
npm run check
npm test
npm run build
```

独立执行节点用 `npm run build:node`，独立中心用 `npm run build:server`。原生安装包参见[桌面构建指南](docs/desktop.md#构建与校验)。完整发版门禁见 [AGENTS.md](AGENTS.md)。

## 文档

- [安装、更新与迁移](docs/install.md)
- [桌面端](docs/desktop.md)与 [Android](frontend/android/README.md)
- [部署中心与配对设备](docs/distributed-hosts.md)
- [设备工作台](docs/device-workbench.md)、[桌面控制](docs/desktop-control.md)和[浏览器控制](docs/browser-control.md)
- [项目插件](docs/project-plugins.md)与[架构](docs/architecture.md)
- [Agent 性能](docs/agent-performance.md)与[节点空闲性能](docs/node-idle-performance.md)
- [Cloudflare 中心](server/cloudflare/README.md)

## 许可证

[GNU 通用公共许可证 v3.0（GPL-3.0-or-later）](LICENSE)。
