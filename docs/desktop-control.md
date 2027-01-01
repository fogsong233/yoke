# 在执行设备上启用桌面控制

`desktop:primary` 允许用户或指定的 Agent 查看桌面、移动指针、单击、拖拽、滚动、输入文字和组合键。它和浏览器标签页有各自的授权、画面和租约。完整桌面可能显示通知、密码管理器、工作以外的应用和其他私密内容。只在可信的个人中心开启，优先使用专门的桌面账户或虚拟机。

## 配置与停用

在**目标执行设备**的 `config.toml` 中设置下列选项。如果已有 `[live_browser]` 段，只在原段中添加 `desktop = true`。

```toml
[live_browser]
desktop = true
enabled = false
```

`desktop` 默认关闭。`enabled` 控制独立浏览器，保留 `true` 可同时提供浏览器和桌面。启动执行设备后，从设备列表打开 Desktop。目录注册只检查平台和环境，实际打开时才检查辅助程序、显示器、权限和急停能力。

- Windows 和 X11 上，在目标机器按 **Ctrl+Shift+F11** 紧急停用。注册快捷键失败时拒绝打开桌面控制。
- Wayland 上，使用系统提供的共享指示器停止这次远程桌面会话。
- 紧急停止会取消排队操作并结束共享。本机进程保持停用，确认环境安全后可重启执行设备恢复。如果要长期停用，删除 `desktop` 或改成 `false` 并重启。
- 停止观看只结束画面订阅。已经获得控制租约的 Agent 仍可按需观察和操作，直到撤销授权、租约失效或任务结束。手动接管会阻止后续 Agent 操作。已经注入操作系统的输入无法撤回。

### 局域网快车道

在执行设备配置 `[direct]`，即可让同网 Web 和 Android 使用一个 TLS 端口接收画面和发送输入。

```toml
[direct]
port = 46991
certificate = 'D:\yoke-tls\desktop.crt'
key = 'D:\yoke-tls\desktop.key'
hostname = "desktop.example.net"
origin = "https://studio.example.net"
```

- `certificate` 和 `key` 指向设备本机的 TLS 文件。证书须包含客户端所用的 DNS 名或 IP。Web 使用浏览器已经信任的证书，可将 `hostname` 设置为在局域网解析到目标节点的域名。Android 使用已配对中心回传的节点证书建立专用信任。
- `origin` 匹配控制端使用的中心源地址，独立节点默认使用已配对的中心 URL。无配对 URL 的本地中心要显式配置 `origin`。节点在回环和过滤后的 IPv4 局域网或已识别的覆盖网络地址监听。物理局域网连接校验来源子网。
- 中心核对观看权限，为当前观看端签发一次性票据。连接晋升、续权、控制租约、撤权和输入回执仍由中心协调。授权结束后节点关闭对应媒体连接。系统急停同时结束全部直连和 WebRTC 画面。

## 安装

Yoke Desktop 使用随安装程序分发的本机程序。在[独立执行节点](distributed-hosts.md)上先构建节点，再运行下列命令。无头模式和纯中心无需安装图形依赖。

```sh
npm run build:node
npm run build:desktop-native
```

构建需要 Rust 1.95 或更新版本和 GStreamer 1.24 以上的开发文件。Windows 使用固定版本的 MSVC x64 SDK，Linux 使用发行版包。构建脚本把辅助程序、适用的运行时和 SHA-256 清单放在 `dist/node/bin/`，部署时保留目录结构。自定义部署可通过 `YOKE_DESKTOP_NATIVE` 指定辅助程序，使用 `--check-media` 检查依赖和编码器。[构建与校验](desktop.md#构建与校验)

### 视频协商与输入顺序

WebRTC 控制通道就绪后，视频按 `start → offer → answer → ready` 交换。Wire 在系统 SDP 解析边界校验单条视频轨及方向。编码器按原始宽高和协商的 H.264 等级上限计算偶数尺寸与帧率。桌面帧匹配允许偶数取整偏差，手机硬件编解码器另外允许宏块填充。

Web 和 Android 每次发送 `surface_watch` 都分配新的 `requestId`。[中心](../server/core/surface/sessions.ts)在 `surface_error` 中回显这个标识。控制端先核对目标和请求，再按 `operation` 与 `code` 处理错误。结束直连时立即作废原请求，迟到的媒体错误不会取消正在建立的 TURN 或同一目标重新打开的观看。中心撤权和设备停止共享独立于请求标识，立即中断观看。HTTP 401、403 和当前请求的 `denied` 终止本次观看。

控制端并行建立可用的 LAN、Direct 和 TURN 候选。第一条收到与当前画幅匹配的可显示帧的链路接管媒体，其余候选立即关闭。全部失败时显示中心快照，恢复间隔为 1、3、9 秒。撤销观看、断线或拒绝授权会取消待重试任务。Web 的多个播放器可以共用一条媒体流，各自报告画面是否匹配。

视频轨解除静音时仍保留首帧计时器。Android 可以显示正在协商时到达的中心快照。快照按实测往返耗时安排下一次请求，共享观看的全景快照只保留一个在途请求。

Android 打开独立画面时，直连控制通道有 8 秒建链预算，TURN 有 18 秒。浏览器画面成功收到当前尺寸的首帧后，静止画面可继续显示，连接状态由数据通道报告。中心在独立投屏连接最后一个通道结束后回收其资源。桌面停用时回收该画面的订阅和控制租约。

`surface_human_input` 必须带 `leaseId` 和从 1 开始的 `inputSeq`。同一份租约的粘贴、输入法、按键、触摸和鼠标操作共用序列。键鼠走高优先级有序通道，显式粘贴可经中心传输。设备按连续序号出队，执行前核对原始画幅代次。旧坐标被丢弃，并结清对应序号。

设备通过中心向持有人回送 `surface_input_receipt`。每份租约最多有 32 条未完成输入，其余操作在控制端排队，收到完成回执后再取号发送。等待队列上限为 128 条。超过上限、设备收到超窗序号或连续 10 秒没有完成进展时，控制端放弃当前租约，需要重新接管。交还、到期或撤权时立即清空待执行项，后续租约重新编号。紧急停止独立于输入排序和采集操作。

### Windows

使用已登录且已解锁的普通用户启动节点。视频从主显示器采集。SDR 使用 WGC 或 DXGI 和 D3D11 硬编，HDR 优先使用 D3D12 捕获及 GPU 色调映射。静态截图可用 `YOKE_DESKTOP_CAPTURE=dxgi` 固定 DXGI，或用 `gdi` 选择 GDI。默认 `auto` 可在会话有效且画幅未变时兼容回退。对 D3D11 视频设置 `dxgi` 也会固定采集接口。

- 截图和坐标覆盖主显示器。鼠标、快捷键和 Unicode 文本使用 [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)。系统权限隔离可能阻止输入到更高权限的窗口。
- 不支持 Windows 服务会话、断开的远程桌面、锁屏或 UAC 安全桌面。切换到不可操作的桌面或改变分辨率会停止共享。
- AI 观察会尝试读取前台窗口可见控件的位置、类型和名称。跳过密码控件及其子树，不读取编辑框的值。系统无障碍接口无响应时仍可返回截图。

### Linux X11

从目标图形会话启动执行节点。X11 需要有效的 `DISPLAY`、会话凭据以及 XTEST 扩展。可通过 AT-SPI 获取控件信息。X11 坐标覆盖默认 X 屏幕的根窗口，多显示器可能共用一个根窗口。键盘输入使用当前键盘映射，无法映射的字符会明确报错。不会改写全局键盘映射或占用剪贴板。

若环境提供 `XDG_SESSION_ID`，辅助程序通过 logind 检查活动与锁定状态。X11 还检查可用的屏幕保护扩展。独立 X 服务器和部分第三方锁屏器没有统一的锁定信号。无法确认锁屏行为时，应在离开设备前主动停止共享。

### Linux Wayland

需要图形会话的 D-Bus、PipeWire 以及实现 [RemoteDesktop](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html) 和 [ScreenCast](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html) 的桌面 Portal 后端。Debian / Ubuntu 上安装以下组件并使用与当前桌面匹配的 Portal 后端。

```sh
sudo apt-get update
bash scripts/desktop/install-gstreamer-linux.sh runtime
sudo apt-get install xdg-desktop-portal
```

- 首次打开时在目标设备上按系统提示选择一个显示器并授予键盘和指针权限。每次新建 Portal 会话都要经过系统授权，不保存恢复令牌。
- 只采集所选显示器，按流的逻辑尺寸映射坐标。Wayland 不枚举其他窗口的控件。字符输入取决于合成器和应用对键符的支持。
- 系统拒绝、只同意部分权限或缺少 Portal 时停止请求。不会自动改用 XWayland 或直接访问输入设备。

## 画面、坐标与性能

中心确认观看后，执行端为观看者建立独立媒体任务。LAN 使用经授权的二进制 JPEG 帧流，WebRTC 使用 GStreamer 编码的 H.264 视频轨。Direct 和 Relay 遵守同一解码器协商上限。Relay 使用 TURN 专用候选。支持 TWCC 的接收端通过 RTCP 反馈驱动 GCC 调节编码码率和发包节奏。

`YOKE_DESKTOP_ENCODER` 默认 `auto`，按注册能力和首帧结果选择硬编或软件编码。`hardware` 只尝试硬编，`software` 直接选择软件编码。短暂掉线时暂停采集，恢复连接后从关键帧开始。协商了 PLI 的接收端可以请求新的关键帧。[视频管线与环回](../node/desktop-native/media/README.md)

画质可选自动、原画、清晰和流畅。放大或平移停稳后，控制端提交归一化可见区域和实际视口像素尺寸。执行端从原始桌面裁剪区域并编码补帧。JPEG 仍限制为 254 KiB，复杂场景会缩小输出满足大小限制。鼠标、手势和控件矩形始终映射到完整桌面的坐标，画幅代次改变时丢弃旧坐标。

Web 可用鼠标滚轮缩放，手动接管时用 Ctrl+滚轮缩放。放大后可用中键、Space+拖拽或触控板平移。手机端双指可平移缩放，手动接管后可选触摸和虚拟触控板。Android 浮条支持横屏与恢复默认方向。系统权限页提供全屏授权提醒、通知渠道和悬浮急停的设置入口。

## 验证

根目录下运行以下检查。离屏示例使用 Rust 生成的动态图案，拒绝输入，不访问桌面。它与发布的辅助程序共用视频协商、编码、取消和收发代码。

```sh
npm run test -w yoke-node -- tests/unit/desktop-driver.test.ts tests/unit/desktop-video.test.ts tests/unit/lan-surface.test.ts
cargo test --workspace --locked --manifest-path node/desktop-native/Cargo.toml
cargo build --locked --example offscreen --manifest-path node/desktop-native/Cargo.toml
```

Linux 安装 `xvfb xauth` 后可将 `YOKE_DESKTOP_NATIVE` 指向本机辅助程序并以 `YOKE_TEST_DESKTOP_X11=1` 运行节点测试。自动化输入仅发送到测试临时创建的虚拟显示器。Wayland 需要在真实桌面手动确认 Portal 权限，验收时检查拒绝授权、缩放后的点击位置、撤销共享和重新连接。
