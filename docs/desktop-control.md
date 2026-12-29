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

按[分布式执行说明](distributed-hosts.md)安装执行设备。独立节点包和本地执行器内含辅助程序源代码，不需要单独复制脚本。执行设备运行时才加载本机实现。纯中心无需安装图形依赖。

### Windows

使用已登录且已解锁的普通用户启动节点。需要支持按显示器 DPI 感知的 Windows 10 或 11、系统 Windows PowerShell 5.1 和 .NET Framework 的 System.Drawing、WPF、UI Automation。若组织策略禁用 `Add-Type`，本机辅助进程将无法启动。

- 截图和坐标覆盖主显示器。鼠标、快捷键和 Unicode 文本使用 [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)。系统权限隔离可能阻止输入到更高权限的窗口。
- 不支持 Windows 服务会话、断开的远程桌面、锁屏或 UAC 安全桌面。切换到不可操作的桌面或改变分辨率会停止共享。
- AI 观察会尝试读取前台窗口可见控件的位置、类型和名称。跳过密码控件及其子树，不读取编辑框的值。系统无障碍接口无响应时仍可返回截图。

### Linux X11

从目标图形会话中启动 Node。需要有效的 `DISPLAY`、X11 会话凭据、可用的 XTEST 扩展和系统 Python 3。Debian / Ubuntu 上可安装以下软件。

```sh
sudo apt-get install python3-pil python3-xlib python3-dbus
```

可选安装 `python3-gi gir1.2-atspi-2.0` 以提供前台应用的控件信息。X11 坐标覆盖默认 X 屏幕的根窗口，多显示器可能共用一个根窗口。键盘输入使用当前键盘映射，无法映射的字符会明确报错。不会改写全局键盘映射或占用剪贴板。

若环境提供 `XDG_SESSION_ID`，辅助程序通过 logind 检查活动与锁定状态。X11 还检查可用的屏幕保护扩展。独立 X 服务器和部分第三方锁屏器没有统一的锁定信号。无法确认锁屏行为时，应在离开设备前主动停止共享。

### Linux Wayland

需要图形会话的 D-Bus、PipeWire 以及实现 [RemoteDesktop](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html) 和 [ScreenCast](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html) 的桌面 Portal 后端。Debian / Ubuntu 上安装以下组件并使用与当前桌面匹配的 Portal 后端。

```sh
sudo apt-get install python3-pil python3-dbus python3-gi gir1.2-gstreamer-1.0 \
  gir1.2-gst-plugins-base-1.0 gstreamer1.0-plugins-base gstreamer1.0-pipewire \
  xdg-desktop-portal
```

- 首次打开时在目标设备上按系统提示选择一个显示器并授予键盘和指针权限。每次新建 Portal 会话都要经过系统授权，不保存恢复令牌。
- 只采集所选显示器，按流的逻辑尺寸映射坐标。Wayland 不枚举其他窗口的控件。字符输入取决于合成器和应用对键符的支持。
- 系统拒绝、只同意部分权限或缺少 Portal 时停止请求。不会自动改用 XWayland 或直接访问输入设备。

## 画面、坐标与性能

用户观看时，支持媒体协商的客户端优先使用 WebRTC 视频。节点从系统取图并缩放，用本机 `@roamhq/wrtc` 转为 I420。每次采集结果只送给当前绑定的订阅者。视频直连的目标上限为 1280 × 800、操作时每秒 20 帧，中继为 848 × 480、操作时每秒 10 帧。竖屏交换宽高。空闲时降低帧率。实际效果取决于机器性能和链路质量。

已连接的数据通道仍支持低带宽 JPEG 预览，也可以在中心通道按需拉取快照。单张 JPEG 最大 254 KiB。Agent 观察按需生成 JPEG 和可用的控件列表。输入坐标、控件矩形均使用 `sourceSize` 的原屏像素，从缩略图定位时分别按 `sourceSize.width / width` 和 `sourceSize.height / height` 换算。尺寸变化后旧坐标失效，请重新授权并观察界面。

## 验证

在仓库根目录运行以下命令，可检查租约、截图、急停、真实 WebRTC 回环传输和 JPEG 兼容性。

```sh
npm run test -w agent-team-node -- tests/unit/desktop-driver.test.ts tests/unit/desktop-video.test.ts
```

Windows 交互式会话可在测试前设置 `$env:YOKE_TEST_DESKTOP_WINDOWS='1'`，用生成的红色位图检查本机辅助进程、缩放、二进制帧传输、编码、远端解码和停止订阅。测试不会采集实际屏幕内容。

Linux 安装 `xvfb xauth` 后可用 `YOKE_TEST_DESKTOP_X11=1` 运行同一测试命令。自动化输入仅发送到测试临时创建的虚拟显示器。Wayland 需要在真实桌面手动确认 Portal 权限，验收时检查拒绝授权、缩放后的点击位置、撤销共享和重新连接。
