# Yoke Desktop

Yoke Desktop 面向 Windows x64 和使用 glibc 的 Linux x64 桌面。安装包附带 Node.js、执行节点、Studio、Agent SDK 及本平台的执行依赖。使用者无需安装 Node.js 或 npm。选择模型前，请在这台设备上完成对应账号登录。Git、浏览器、用户自行安装的 agy 和插件指定的其他外部程序仍由使用者按需准备。

## 首次使用

Windows 可使用当前用户 EXE 安装器或 MSI。缺少 WebView2 时，安装器使用内置引导程序联网补齐。Linux 可以安装 deb，或把 AppImage 放到固定目录，赋予执行权限后直接打开。需要同时设置终端里的 `yoke` 命令时，请使用[一键安装脚本](install.md)。

首次启动时先选择数据目录。可以浏览本机目录或直接输入绝对路径，例如 `D:\Yoke Data`。选择“在此创建配置”后再设置运行模式。已有配置的用户选择“使用已有数据目录”，也可直接选择原 TOML 文件。安装器已绑定配置时，启动后会继续使用该配置。未设置登录认证的中心只允许监听本机。

- **加入已有中心**。在支持动态注册的中心打开 Studio 的设备注册页，为这台机器生成独立的设备凭证。点击桌面端的“扫码”，或读取二维码图片、粘贴完整配对码。采用静态注册的[自托管中心](distributed-hosts.md#注册设备)可以手填中心地址、设备 ID 和令牌。核对地址后保存。只有回环地址允许 HTTP，其他中心必须使用 HTTPS。
- **创建本地中心**。设置用户名和至少 12 个字符的密码。本地中心使用系统分配的回环端口，点击“打开 Studio”即可登录。勾选“同时在本机执行 Agent 任务”可将本机作为执行设备，取消勾选则只运行中心。
- **控制和执行**。加入中心后，本机运行便携执行节点。打开 Studio 并使用中心账号登录，即可控制中心管理的设备。设备令牌只用于设备连接。注册到中心意味着允许该中心调度本机任务，请仅加入信任的中心，并保护好二维码和令牌。

整桌面投屏和控制默认关闭。只有本机执行设备可在首次设置或“状态与设置”中显式开放。Windows 和 X11 可按 Ctrl + Shift + F11 急停，Wayland 请用系统共享指示器停止共享。扫码只请求摄像头权限，不需要麦克风。设备任务、权限、审批和记录都使用同一个 Studio。详见[桌面控制](desktop-control.md)。

关闭桌面授权时，执行端立即断开桌面媒体和控制通道，等待采集程序退出。设置页收到当前请求的运行时回执后才更新开关。若保存配置失败，本次共享仍会停止，重启前请检查配置文件中的 `live_browser.desktop`。无法确认运行时状态时，桌面应用会停止本机服务并提示用户。

关闭窗口后应用留在托盘。托盘可以打开 Studio、查看状态、启停服务、重启 Yoke 和安全退出。切换目录、停止服务、重启或退出前请结束正在运行的任务。切换前会检查目标配置、路径和访问权限。校验失败时，原服务继续运行，未提交的配对信息仍保留在表单中。切换目录会保留原处的工作区和凭证。要迁移数据，请使用 `yoke data migrate <目标目录>`。不再使用旧设备时，请在原中心撤销令牌。

## 存储和启动

| 平台    | 桌面、终端和启动服务共用的引导文件                                                   |
| ------- | ------------------------------------------------------------------------------------ |
| Windows | `%LOCALAPPDATA%\Yoke\bootstrap.toml`                                                 |
| Linux   | `$XDG_CONFIG_HOME/yoke/bootstrap.toml`，未设置时使用 `~/.config/yoke/bootstrap.toml` |

引导文件只保存 `config_path`。安装位置和数据目录由配置文件中的 `[storage]` 管理。可用 `yoke data show` 查看当前路径。在 Windows 原生安装目录也可运行 `.\runtime\node.exe .\runtime\cli.cjs data show`。命令行的 `--config`、`--data-dir` 及环境变量 `YOKE_CONFIG`、`YOKE_DATA_DIR`、`AGENT_TEAM_BASE_DIR` 优先于引导文件。同一数据目录一次只允许一个运行实例，切换到托盘前请停止对应终端进程。通过 CLI 迁移或切换目录后，在托盘中重新启动服务会读取当前生效路径。

Windows 和 Linux 桌面可在状态页启用登录自启。Windows 使用当前用户的启动项，Linux 使用 systemd 用户图形会话，应用以 `--background` 进入托盘。脚本安装的版本在执行 `yoke uninstall` 时清理本实例的启动项。移动或删除独立应用前可关闭此选项。没有托盘扩展的 Linux 桌面可再次启动应用，唤回状态窗口。图形文件选择需要桌面门户服务，也可直接输入完整路径。

**无头部署**继续使用 [CLI 角色配置](distributed-hosts.md#启动角色)。`dist/node`、`dist/server` 和合并包均可独立使用，不要求 Tauri、WebView 或图形会话。

## 构建与校验

在目标操作系统上准备 Node.js 26、npm、Rust 1.97 或更新版本和原生桌面辅助程序的构建工具。Windows 使用 MSVC、Windows SDK 和 WebView2。Linux 需要 WebKitGTK 4.1、GTK 3、Ayatana AppIndicator、librsvg 的开发包，以及应用打包工具。构建前确认可访问 npm、crates.io 和各签名工具或 SDK 的官方下载地址。

Windows 运行 `node scripts/desktop/install-gstreamer.mjs` 下载并校验项目固定的 GStreamer MSVC x64 SDK。将脚本输出的路径设为 `YOKE_GSTREAMER_ROOT`。Debian 或 Ubuntu 使用发行版提供的 GStreamer 1.24 以上版本。更新 APT 索引后运行 `bash scripts/desktop/install-gstreamer-linux.sh development`，测试机使用 `test` 安装 coturn 和 X11 测试依赖。

在仓库根目录依次执行以下命令。桌面端有独立 npm 锁文件，根目录的 `package.json` 保持 CommonJS。

```sh
npm ci
npm ci --prefix frontend/desktop
npm run build:server
npm run build:node
npm run build:desktop-native
npm run build:desktop
npm run test:desktop
npm run smoke:desktop
```

`scripts/desktop/build.mjs` 根据节点锁文件装配核心依赖、WebRTC 原生包和 Claude、Qoder 的 JavaScript 适配依赖。Agent CLI 和 Cursor SDK 按节点配置接入。`npm run build:desktop-native` 生成 `dist/node/bin`，包含辅助程序、媒体运行时来源和完整性清单。前端静态资源取自 `dist/server/webview`，桌面引导页负责本机设置。Tauri 管理子进程和窗口，设备身份、重连、传输和 Agent 回合由节点及 `wire/rust` 的 Wasm 驱动。登录、授权和审计由中心负责。[Harness 配置](harnesses.md)

Windows 安装器默认位于 `frontend/desktop/src-tauri/target/release/bundle/nsis` 和 `bundle/msi`，Linux 位于 `bundle/appimage` 和 `bundle/deb`。如设置 `CARGO_TARGET_DIR`，以上路径从该目录的 `release` 起算。安装和卸载验收应使用独立测试账号，确认系统应用列表、托盘启动、关闭与重开、退出后进程回收，以及配置目录在升级后仍可读取。

正式构建会校验 `native-manifest.json` 中的平台、版本、发布模式和随包文件的 SHA-256，完成后在 `bundle/SHA256SUMS` 写入安装包摘要。在 `bundle` 下运行 `sha256sum -c SHA256SUMS`，或用 PowerShell 的 `Get-FileHash` 逐个核对。摘要用于检查文件完整性，发布更新还需要独立的签名。

GitHub Releases 采用不含空格的平台安装包名。Windows 的媒体文件位于 `runtime/bin/gstreamer`，包含核心库、插件扫描器、D3D11/D3D12、硬编码、H.264 解析和 RTP/WebRTC/ICE/DTLS/SRTP 插件及其依赖。Windows 软件编码使用系统 Media Foundation。自行安装 x264 插件后，可通过 `GST_PLUGIN_PATH_1_0` 指向插件目录。Windows 发布构建从 Visual Studio 取用应用本地 VC++ CRT，独立 SDK 环境可通过 `YOKE_VC_REDIST` 指定官方 CRT 文件目录。[GStreamer 下载与构建](https://gstreamer.freedesktop.org/download/) [Microsoft VC++ 文件分发](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files)

Linux 媒体辅助程序使用 GStreamer 1.24 以上版本，发布构建基于 Ubuntu 24.04。`.deb` 通过发行版安装媒体依赖。AppImage 与便携节点使用以下命令准备媒体插件。

```sh
sudo apt-get update
sudo apt-get install gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-nice gstreamer1.0-x gstreamer1.0-pipewire
```

许可证和精确来源保存在 `runtime/bin/licenses` 与 Windows 的 `runtime/bin/gstreamer/licenses`，包括上游 SDK、Cerbero 构建配方以及随辅助程序链接的 Rust 依赖。Linux 运行库依发行版的更新和许可资料分发。

仅验证 Node.js 运行包时，执行 `npm run build:desktop -- --stage`，随后运行 `npm run smoke:desktop`。此模式不需要原生辅助程序、Rust 编译器或 GUI。运行 `node --test scripts/desktop/preview.mjs` 可用隔离的无头 Edge 验证打包后的设置页，模拟数据截图写到 `.yoke/desktop/screenshots`。

烟测仅使用临时用户目录、随机令牌和回环端口。测试清空外部 PATH，检查原生 SDK 文件、独立配置路径、目录预检、进程互斥和关闭桌面授权的回执，并验证配置损坏时能报告保存失败。随后登录本地中心，连接便携设备并重连，创建远端工作区，使用仓库内已有的 Codex 录制回放，检查任务回执和中心收到的消息。它不会调用线上模型，也不请求屏幕或摄像头权限。

验收已安装的应用时，把 `YOKE_TEST_RUNTIME` 指向安装目录中的 `runtime` 文件夹，把 `YOKE_TEST_SHELL` 指向应用程序可执行文件，再运行同一烟测。桌面壳使用独立的 `--smoke` 应用标识运行，跳过可见托盘，接管重连和回放，结束后通过 `--quit` 安全退出。Linux 需要可用的图形会话和用户 D-Bus。原生投屏、输入和系统授权另用授权的测试机验证。

互联验收时请同步更新中心、桌面执行节点和 Android 端。连接池使用 `owner.kind` 和 `owner.id` 共同标识连接归属。浏览器和设备即使 ID 相同也不能互用连接。传输回执 `{ "op": "lost", "scope": "channel" }` 只触发通道重新绑定，`{ "op": "lost" }` 表示连接失效。执行 `npm run test -w wire -- peer-owner` 和 `npm run test -w node -- peer-pool.test.ts rtc.test.ts transfer-http.test.ts` 可验证协议和恢复行为。

## 更新

使用一键安装脚本管理的桌面版本从已有安装目录启动更新器，沿用原安装源和安装位置。确认更新后，安装器会识别并重启当前安装的托盘及服务。也可在终端运行 `yoke update`。

原生安装包的发行版本读取仓库根目录的 `package.json`。配置发布时同时设置 `YOKE_UPDATE_URL` 和 `YOKE_UPDATE_PUBKEY`，使用 HTTPS 更新源和对应的 Tauri 公钥。构建机通过 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 提供签名信息。密钥留在发布环境。未配置更新源时，“检查更新”只提示当前状态，不会发起网络请求。

用户检查更新后可确认安装。安装前核对下载地址协议、版本及包签名，校验成功后才停止服务。deb 用户应通过系统软件包管理器升级。更新包签名与 Windows 安装器的代码签名各自配置。
