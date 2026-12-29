# 原生桌面视频

`yoke-media` 由 `yoke-desktop-native` 在 Tokio 运行时内调用。每名观看者各有一条单向 H.264 视频轨、一份撤权标志和一个 FFmpeg 编码进程。调用方负责鉴权、信令和系统采集。库只在 WebRTC 连接就绪后调用采集闭包，输入必须是指定宽高、无行填充的 RGBA8。帧只在本机 Rust 内存、FFmpeg 管道和 WebRTC 媒体通道间传递。

## 运行依赖

- Rust 1.95 或更高版本，编译主程序时使用上一级的 Cargo.lock。WebRTC 由 Rust 依赖提供。
- 在执行节点安装 FFmpeg，放入 `PATH` 或用 `YOKE_FFMPEG` 指定可执行文件路径。需要 `rawvideo` 输入、像素格式转换、`tee`、`framecrc` 和 `h264` 输出，以及至少一个下表中的编码器。没有 FFmpeg 开发库或头文件依赖。
- `YOKE_DESKTOP_ENCODER` 默认使用 `auto`。协商时先用黑色合成帧检查编码器能否逐帧输出，运行中编码失败也会按顺序尝试后续编码器。硬件模式依赖对应显卡、驱动和设备访问权限。Linux VAAPI 使用 `/dev/dri/renderD128`。

| 模式       | Windows                                       | Linux                                |
| ---------- | --------------------------------------------- | ------------------------------------ |
| `hardware` | NVENC → AMF → QSV → Media Foundation 硬件编码 | NVENC → QSV → VAAPI                  |
| `auto`     | 按硬件模式依次尝试，最后使用 libx264          | 按硬件模式依次尝试，最后使用 libx264 |
| `software` | libx264                                       | libx264                              |

## 接口约定

`answer(offer, capture, stop)` 接受单条 `recvonly` 视频轨的完整 SDP，要求 H.264 Baseline 或 Constrained Baseline 并支持 `packetization-mode=1`。返回值包含控制订阅生命周期的 `Stream` 和收齐 ICE 候选的 `sendonly` SDP。每次调用使用独立的 `Arc<AtomicBool>`。调用方将其置为 `true` 或释放 `Stream` 即可停止。采集闭包应尽快返回，并在实际取图前再次检查设备授权。正在进行的同步采集无法强制打断，返回的过期帧会被丢弃。

- `direct` 允许空服务器列表或 STUN，最大 1920 × 1080、30 帧/秒、6500 kbit/s。
- `relay` 要求带短期凭据的 TURN 或 TURNS，ICE 仅使用中继，最大 1280 × 720、15 帧/秒、1500 kbit/s。
- 宽高必须为正偶数，竖屏交换上限。H.264 Level 3.0 的画面按比例缩小至 640 × 360 以内，3.1 和 3.2 缩小至 1280 × 720 以内，4.0 及以上使用路由上限。
- 采集、编码和发送按每名观看者串行处理，错过的采集时间直接跳过。RTCP 丢包率和接收端带宽估计用于调整码率。变更码率或收到关键帧请求时重启该观看者的编码器。
- 连接暂时中断时暂停采集，6.5 秒内恢复连接就从新的关键帧继续播放。撤权、取消订阅或连接失败会直接结束本次订阅。

## 测试

从仓库根目录运行以下命令，需在测试机安装上述 FFmpeg 并允许本地 UDP 回环。指定 `YOKE_DESKTOP_ENCODER=software` 可在没有显卡的机器上测试。

```sh
cargo test --locked --manifest-path node/desktop-native/Cargo.toml -p yoke-media -j 2
```

集成测试生成纯红色 RGBA 帧，建立两条本机 WebRTC 连接，将收到的 RTP 数据重组并交给 FFmpeg 解码，再分别验证撤权和释放订阅。测试不读屏、不注册热键，也不访问外部 STUN 或 TURN 服务。
