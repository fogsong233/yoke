# 本机桌面平台库

父包通过 `yoke_platform::open` 打开一个交互会话。采集接口返回原生内存中的紧密 RGBA 帧，长边最多 1920 像素、短边最多 1080 像素，宽高都为偶数。媒体层负责按协商结果选择尺寸和帧率。单次截图按请求的宽度与质量生成 JPEG，超过 254 KiB 时依次降低尺寸和质量。输入坐标、控件矩形都基于原屏。

输入线程独立检查本机会话和急停事件。Windows 和 X11 必须能注册 **Ctrl+Shift+F11**。Wayland 使用系统共享指示器终止会话。急停、锁定、尺寸变化或采集中断后，本次会话停止返回图像并尝试释放已按下的鼠标键。正常关闭由调用方释放最后一个 `Desktop` 引用。外层负责控制授权、停止订阅和急停后禁用新会话。

## 运行环境

- **Windows 10/11** 使用已登录、已解锁的普通交互用户。主显示器默认使用 DXGI Desktop Duplication。`YOKE_DESKTOP_CAPTURE=auto` 可在初始化不支持、静止桌面首帧超时或 HDR 返回不兼容纹理时使用 GDI，前提是桌面仍可操作且画幅未变。`dxgi` 禁止降级，`gdi` 固定使用 GDI。访问被拒绝或采集开始后会话失效时直接停止。输入使用 SendInput。仅在显式请求控件信息时使用 UI Automation，跳过密码控件及其子树。
- **Linux X11** 使用当前用户的 `DISPLAY` 和 X11 认证信息。需要 XTEST 和小端序、每像素占 32 位的真彩色根窗口。使用当前键盘映射，可选的 AT-SPI 通过 D-Bus 提供前台窗口控件。检测到 XWayland 扩展时拒绝独立 X11 采集。
- **Linux Wayland** 需要图形会话 D-Bus、PipeWire、实现 RemoteDesktop 和 ScreenCast 的桌面 Portal 后端，以及 GStreamer 1.0 的 appsink、videoconvert 和 pipewiresrc 插件。Debian 或 Ubuntu 可安装 `xdg-desktop-portal pipewire gstreamer1.0-plugins-base gstreamer1.0-pipewire` 及对应桌面的 Portal 后端。每次会话都要求授权键盘、指针和一个显示器，使用 Portal 返回的文件描述符与流标识。拒绝或撤销授权时不会尝试 X11。仅用共享流的逻辑坐标注入输入，不枚举其他应用的控件。
- 两种 Linux 会话都在环境提供 `XDG_SESSION_ID` 时通过 logind 核实活动及锁定状态。X11 另外检查可用的屏幕保护扩展。第三方锁屏器若没有提供锁定信号，应在离开前主动停止共享。

## 离屏验证

在仓库根目录执行以下命令，使用父包的工具链与锁文件。

```sh
cargo test --locked --manifest-path node/desktop-native/Cargo.toml -p yoke-platform
cargo clippy --locked --manifest-path node/desktop-native/Cargo.toml -p yoke-platform --all-targets -- -D warnings
```

安装 GStreamer 基础插件的 Linux 环境可运行额外的合成画面测试。测试只在内存中接收纯红色测试图，不建立 Portal 会话或访问设备。

```sh
cargo test --locked --manifest-path node/desktop-native/Cargo.toml -p yoke-platform --features offscreen-gstreamer
```
