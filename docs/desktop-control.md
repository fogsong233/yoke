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

## 安装

Yoke Desktop 使用随安装程序分发的本机程序。在[独立执行节点](distributed-hosts.md)上先构建节点，再运行下列命令。无头模式和纯中心无需安装图形依赖。

```sh
npm run build:node
npm run build:desktop-native
```

构建需要 Rust 1.95 或更新版本和带 libx264 的 FFmpeg。可以设置 `YOKE_FFMPEG` 指向目标系统的 FFmpeg 绝对路径。打包脚本将本机程序、FFmpeg、构建信息和 SHA-256 清单放到 `dist/node/bin/`。将该目录与 Node 产物一同部署。自定义部署可设置 `YOKE_DESKTOP_NATIVE` 指向本机可执行文件。对外发布前需核对所选编码器的分发条件。

### 视频协商与输入顺序

首个控制通道就绪后，视频按 `start → offer → answer → ready` 交换。Wire 在系统 SDP 解析边界校验单条视频轨及方向。编码器依据原始宽高、路由和协商的 H.264 等级一次计算偶数尺寸。1920×1980 在直连 Level 3.1 下输出 720×742。桌面帧匹配只允许偶数取整偏差，手机硬件编解码器另外允许宏块填充。Android 遇到不匹配的帧时保留可显示的 JPEG，只有可显示帧能刷新视频超时。

Web 和 Android 每次发送 `surface_watch` 都分配新的 `requestId`。[中心](../server/core/surface/sessions.ts)在 `surface_error` 中回显这个标识。控制端先核对目标和请求，再按 `operation` 与 `code` 处理错误。结束直连时立即作废原请求，迟到的媒体错误不会取消正在建立的 TURN 或同一目标重新打开的观看。中心撤权和设备停止共享独立于请求标识，立即中断观看。HTTP 401、403 和当前请求的 `denied` 终止本次观看。

首帧到达前的直连媒体故障触发一次独立 TURN 协商，中继也失败时显示中心快照。成功出帧后丢流或尺寸连续不符时，恢复间隔为 1、3、9 秒。撤销观看、断线或拒绝授权会取消待重试任务。Web 的多个播放器可以共用一条媒体流，各自报告画面是否匹配。只要仍有播放器确认可显示，其他播放器的尺寸错配不会中断共享流。退出播放会移除该播放器的报告。

Web 在选定直连路径后即跟踪建链结果，包含控制通道尚未就绪的阶段。视频轨解除静音时仍保留首帧计时器。当前播放器解码出尺寸匹配的画面后才结束等待。Android 同样保留首图请求直到有可显示的视频帧，视频协商期间仍可显示迟到的快照。

Android 打开独立画面时，直连控制通道有 8 秒建链预算，TURN 有 18 秒。浏览器画面成功收到当前尺寸的首帧后，静止画面可继续显示，连接状态由数据通道报告。中心在独立投屏连接最后一个通道结束后回收其资源。桌面停用时回收该画面的订阅和控制租约。

`surface_human_input` 必须带 `leaseId` 和从 1 开始的 `inputSeq`。同一份租约的粘贴、输入法、按键、触摸和鼠标操作共用序列。键鼠走高优先级有序通道，显式粘贴可经中心传输。设备按连续序号出队，执行前核对原始画幅代次。旧坐标被丢弃，并结清对应序号。

设备通过中心向持有人回送 `surface_input_receipt`。每份租约最多有 32 条未完成输入，其余操作在控制端排队，收到完成回执后再取号发送。等待队列上限为 128 条。超过上限、设备收到超窗序号或连续 10 秒没有完成进展时，控制端放弃当前租约，需要重新接管。交还、到期或撤权时立即清空待执行项，后续租约重新编号。紧急停止独立于输入排序和采集操作。

### Windows

使用已登录且已解锁的普通用户启动节点。Rust 驱动在主显示器上优先使用 DXGI Desktop Duplication。可用 `YOKE_DESKTOP_CAPTURE=dxgi` 要求 DXGI，或用 `gdi` 选择兼容采集。会话保持可操作且画幅未变时，默认 `auto` 可在初始化不支持、静止桌面首帧超时或 HDR 返回不兼容纹理时改用 GDI。

- 截图和坐标覆盖主显示器。鼠标、快捷键和 Unicode 文本使用 [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)。系统权限隔离可能阻止输入到更高权限的窗口。
- 不支持 Windows 服务会话、断开的远程桌面、锁屏或 UAC 安全桌面。切换到不可操作的桌面或改变分辨率会停止共享。
- AI 观察会尝试读取前台窗口可见控件的位置、类型和名称。跳过密码控件及其子树，不读取编辑框的值。系统无障碍接口无响应时仍可返回截图。

### Linux X11

从目标图形会话启动执行节点。X11 需要有效的 `DISPLAY`、会话凭据以及 XTEST 扩展。可通过 AT-SPI 获取控件信息。X11 坐标覆盖默认 X 屏幕的根窗口，多显示器可能共用一个根窗口。键盘输入使用当前键盘映射，无法映射的字符会明确报错。不会改写全局键盘映射或占用剪贴板。

若环境提供 `XDG_SESSION_ID`，辅助程序通过 logind 检查活动与锁定状态。X11 还检查可用的屏幕保护扩展。独立 X 服务器和部分第三方锁屏器没有统一的锁定信号。无法确认锁屏行为时，应在离开设备前主动停止共享。

### Linux Wayland

需要图形会话的 D-Bus、PipeWire 以及实现 [RemoteDesktop](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html) 和 [ScreenCast](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html) 的桌面 Portal 后端。Debian / Ubuntu 上安装以下组件并使用与当前桌面匹配的 Portal 后端。

```sh
sudo apt-get install gstreamer1.0-plugins-base gstreamer1.0-pipewire xdg-desktop-portal
```

- 首次打开时在目标设备上按系统提示选择一个显示器并授予键盘和指针权限。每次新建 Portal 会话都要经过系统授权，不保存恢复令牌。
- 只采集所选显示器，按流的逻辑尺寸映射坐标。Wayland 不枚举其他窗口的控件。字符输入取决于合成器和应用对键符的支持。
- 系统拒绝、只同意部分权限或缺少 Portal 时停止请求。不会自动改用 XWayland 或直接访问输入设备。

## 画面、坐标与性能

只有中心确认观看后，执行端才会在与该观看者绑定的控制通道上协商独立的视频连接。采集和编码运行在本机进程内及其 FFmpeg 子进程，WebRTC 将 H.264 视频轨交给控制端解码。每个观看者有独立的媒体任务和取消信号。直连最高 1920 × 1080、每秒 30 帧，中继最高 960 × 540、每秒 15 帧，具体取决于屏幕方向、接收端编解码能力及带宽。RTCP 接收报告和带宽估计用于调节码率，编码落后时丢弃过时的帧。

`YOKE_DESKTOP_ENCODER` 默认 `auto`，依次尝试可用硬件和 libx264 软件编码。选择 `hardware` 禁止软件回退，选择 `software` 跳过硬件探测。视频短暂掉线会暂停采集。6.5 秒内恢复时重新发送关键帧。已播放的桌面视频中断后，Studio 会在快照模式下有限次重拨，可手动刷新静态画面。首次授权失败时停止自动打开，避免反复弹出系统授权框。用户输入走单独的高优先级 DataChannel，中心仍负责观看者、控制租约、撤权与急停。普通文件传输复用设备连接池，视频轨与控制使用独立连接。

软件编码保留协商尺寸，每名观看者使用两个编码线程，最高每秒 15 帧，像素处理量上限为每秒 1280 × 720 × 15。以 1920 × 1080 画面为例，软件编码最高每秒 6 帧，码率上限随帧率降低。取消订阅和急停独立于截图与控件查询。系统急停对同一桌面的所有视频轨生效，撤销一名观看者的权限只停止该观看者的视频轨。

初始画面与按需快照可返回单张 JPEG。单张 JPEG 最大 254 KiB。Agent 观察按需生成 JPEG 和可用的控件列表。输入坐标、控件矩形均使用 `sourceSize` 的原屏像素，从缩略图定位时分别按 `sourceSize.width / width` 和 `sourceSize.height / height` 换算。尺寸变化后旧坐标失效，请重新授权并观察界面。

## 验证

根目录下运行以下检查。离屏示例使用 Rust 生成的动态图案，拒绝输入，不访问桌面。它与发布的辅助程序共用视频协商、编码、取消和收发代码。

```sh
npm run test -w yoke-node -- tests/unit/desktop-driver.test.ts tests/unit/desktop-video.test.ts
cargo test --workspace --locked --manifest-path node/desktop-native/Cargo.toml
cargo build --locked --example offscreen --manifest-path node/desktop-native/Cargo.toml
```

Linux 安装 `xvfb xauth` 后可将 `YOKE_DESKTOP_NATIVE` 指向本机辅助程序并以 `YOKE_TEST_DESKTOP_X11=1` 运行节点测试。自动化输入仅发送到测试临时创建的虚拟显示器。Wayland 需要在真实桌面手动确认 Portal 权限，验收时检查拒绝授权、缩放后的点击位置、撤销共享和重新连接。
