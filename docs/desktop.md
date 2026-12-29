# Yoke Desktop

Yoke Desktop 面向 Windows x64 和使用 glibc 的 Linux x64 桌面。安装包附带 Node.js、执行节点、Studio、Agent SDK 及本平台的执行依赖。使用者无需安装 Node.js 或 npm。选择模型前，请在这台设备上完成对应账号登录。Git、浏览器、用户自行安装的 agy 和插件指定的其他外部程序仍由使用者按需准备。

## 首次使用

Windows 可使用当前用户 EXE 安装器或 MSI。缺少 WebView2 时，安装器使用内置引导程序联网补齐。Linux 可以安装 deb，或把 AppImage 放到固定目录，赋予执行权限后直接打开。

- **加入已有中心**。在支持动态注册的中心打开 Studio 的设备注册页，为这台机器生成独立的设备凭证。点击桌面端的“扫码”，或读取二维码图片、粘贴完整配对码。采用静态注册的[自托管中心](distributed-hosts.md#注册设备)可以手填中心地址、设备 ID 和令牌。核对地址后保存。只有回环地址允许 HTTP，其他中心必须使用 HTTPS。
- **创建本地中心**。设置用户名和至少 12 个字符的密码。本地中心使用系统分配的回环端口，点击“打开 Studio”即可登录。勾选“同时在本机执行 Agent 任务”可将本机作为执行设备，取消勾选则只运行中心。
- **控制和执行**。加入中心后，本机运行便携执行节点。打开 Studio 并使用中心账号登录，即可控制中心管理的设备。设备令牌只用于设备连接。注册到中心意味着允许该中心调度本机任务，请仅加入信任的中心，并保护好二维码和令牌。

整桌面投屏和控制默认关闭。只有本机执行设备可在首次设置或“状态与设置”中显式开放。扫码只请求摄像头权限，不需要麦克风。设备任务、权限、审批和记录都使用同一个 Studio。系统授权和本机急停见[桌面控制](desktop-control.md)。

关闭窗口后应用留在托盘。托盘可以打开 Studio、查看状态、启停服务和安全退出。停止服务或退出会结束本应用管理的任务。重新配置前会停止服务，并把整个数据目录移动到同级的 `archive-*`，包含原凭证和工作区。请同时在原中心撤销旧令牌。

| 平台    | 默认数据目录                                                                                        |
| ------- | --------------------------------------------------------------------------------------------------- |
| Windows | `%LOCALAPPDATA%\fogsong.yoke.desktop\data`                                                          |
| Linux   | `$XDG_DATA_HOME/fogsong.yoke.desktop/data`，未设置时使用 `~/.local/share/fogsong.yoke.desktop/data` |

可用绝对路径 `YOKE_DESKTOP_DATA_DIR` 指定上级目录。配置保存在其中的 `data/config.toml`。不要让不同进程共用同一个配置目录。Linux 桌面可在状态页启用 `yoke-desktop.service`，它在下次启动 systemd 用户图形会话时以 `--background` 运行。移动 AppImage 或卸载前先关闭此选项。没有托盘扩展的桌面可再次启动应用，唤回状态窗口。

**无头部署**继续使用 [CLI 角色配置](distributed-hosts.md#启动角色)。`dist/node`、`dist/server` 和合并包均可独立使用，不要求 Tauri、WebView 或图形会话。

## 构建与校验

在目标操作系统上准备 Node.js 26、npm、稳定版 Rust 和原生桌面辅助程序的构建工具。Windows 建议使用 MSVC、Windows SDK 和 WebView2。Linux 需要 WebKitGTK 4.1、GTK 3、Ayatana AppIndicator、librsvg 的开发包，以及应用打包工具。构建前确认可访问 npm、crates.io 和各签名工具或 SDK 的官方下载地址。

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

`scripts/desktop/build.mjs` 使用独立节点锁文件装配 SDK，核对各平台原生包，并调用 Qoder SDK 的安装器下载和校验 Worker 与进程模式所需的 CLI。正式打包前需在 `dist/node/bin` 中提供 `yoke-desktop-native` 和同级的 `ffmpeg`，Windows 文件名带 `.exe`。前端静态资源取自 `dist/server/webview`，桌面引导页只负责本机设置。Tauri 只管理子进程和窗口，设备身份、重连、传输和 Agent 回合由现有节点加载 `wire/rust` 生成的 Wasm 驱动。登录、授权和审计仍由中心负责。

Windows 安装器默认位于 `frontend/desktop/src-tauri/target/release/bundle/nsis` 和 `bundle/msi`，Linux 位于 `bundle/appimage` 和 `bundle/deb`。如设置 `CARGO_TARGET_DIR`，以上路径从该目录的 `release` 起算。安装和卸载验收应使用独立测试账号，确认系统应用列表、托盘启动、关闭与重开、退出后进程回收，以及配置目录在升级后仍可读取。

正式构建会校验 `native-manifest.json` 中的平台、版本、发布模式以及两个文件的 SHA-256，完成后在 `bundle/SHA256SUMS` 写入安装包摘要。在 `bundle` 下运行 `sha256sum -c SHA256SUMS`，或用 PowerShell 的 `Get-FileHash` 逐个核对。摘要用于检查文件完整性，发布更新还需要独立的签名。

仅验证 Node.js 运行包时，执行 `npm run build:desktop -- --stage`，随后运行 `npm run smoke:desktop`。此模式不需要原生辅助程序、Rust 编译器或 GUI。运行 `node --test scripts/desktop/preview.mjs` 可用隔离的无头 Edge 验证打包后的设置页，模拟数据截图写到 `.agent-team/desktop/screenshots`。

烟测仅使用临时目录、随机令牌和回环端口。测试清空外部 PATH，登录本地中心，连接便携设备并重连，创建远端工作区，使用仓库内已有的 Codex 录制回放，检查任务回执和中心收到的消息。它不会调用线上模型，也不请求屏幕或摄像头权限。

验收已安装的应用时，先关闭普通桌面实例，再把 `YOKE_TEST_RUNTIME` 指向安装目录中的 `runtime` 文件夹，把 `YOKE_TEST_SHELL` 指向应用程序可执行文件，再运行同一烟测。这样重连和回放会由桌面壳接管，结束后通过 `--quit` 安全退出。Linux 需要可用的图形会话和用户 D-Bus。原生投屏、输入和系统授权另用授权的测试机验证。

## 更新

发行版本读取仓库根目录的 `package.json`。配置发布时同时设置 `YOKE_UPDATE_URL` 和 `YOKE_UPDATE_PUBKEY`，使用 HTTPS 更新源和对应的 Tauri 公钥。构建机通过 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 提供签名信息。密钥留在发布环境。未配置更新源时，“检查更新”只提示当前状态，不会发起网络请求。

用户检查更新后可确认安装。安装前核对下载地址协议、版本及包签名，校验成功后才停止服务。deb 用户应通过系统软件包管理器升级。更新包签名与 Windows 安装器的代码签名各自配置。
