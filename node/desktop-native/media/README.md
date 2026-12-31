# 原生桌面视频

`yoke-media` 由 `yoke-desktop-native` 在 Tokio 运行时内调用。每名观看者各有一条单向 H.264 视频轨、一份撤权标志和一个 FFmpeg 编码进程。调用方负责鉴权、信令和系统采集。库只在 WebRTC 连接就绪后调用采集闭包，输入必须是指定宽高、无行填充的 RGBA8。帧只在本机 Rust 内存、FFmpeg 管道和 WebRTC 媒体通道间传递。

## 运行依赖

- Rust 1.95 或更高版本，编译主程序时使用上一级的 Cargo.lock。WebRTC 由 Rust 依赖提供。
- 在执行节点安装 FFmpeg，放入 `PATH` 或用 `YOKE_FFMPEG` 指定可执行文件路径。需要 `rawvideo` 输入、像素格式转换、`tee`、`framecrc` 和 `h264` 输出，以及至少一个下表中的编码器。没有 FFmpeg 开发库或头文件依赖。
- `YOKE_DESKTOP_ENCODER` 默认使用 `auto`。第一名观看者并行探测可用编码器，后续观看者复用进程内的能力结果。编码失败时作废结果并尝试其他设备。硬件模式依赖对应显卡、驱动和设备访问权限。

| 模式       | Windows                                    | Linux                    |
| ---------- | ------------------------------------------ | ------------------------ |
| `hardware` | NVENC、AMF、QSV、Media Foundation 硬件编码 | NVENC、QSV、VAAPI        |
| `auto`     | 硬件失败后回退到 libx264                   | 硬件失败后回退到 libx264 |
| `software` | libx264                                    | libx264                  |

硬件探测共用 1.7 秒的预热预算。libx264 每名观看者使用两个编码线程，保留协商尺寸，采集节拍跟随实际编码耗时及网络反馈。

## 接口约定

`answer(offer, capture, stop)` 接受单条 `recvonly` 视频轨的完整 SDP，要求 H.264 Baseline 或 Constrained Baseline 并支持 `packetization-mode=1`。返回值包含控制订阅生命周期的 `Stream` 和收齐 ICE 候选的 `sendonly` SDP。

每次调用用 `Cancellation::new` 绑定同一桌面的急停标志。调用该对象的 `revoke()` 或释放 `Stream` 只停止这名观看者，平台急停对全部观看者生效。取消订阅独立于同步快照。采集闭包应尽快返回，并在实际取图前再次检查设备授权。正在进行的同步采集无法强制打断。媒体任务在采集后、编码后及每次轮询发送时检查这两个停止条件，丢弃过期帧。

- `direct` 允许空服务器列表或 STUN。`relay` 要求带短期凭据的 TURN 或 TURNS，ICE 仅使用中继。两条路由共享相同的解码器协商逻辑。
- 传入原始屏幕宽高，各为 2 至 16384。编码宽高使用 H.264 等级的帧尺寸和宏块数上限计算，帧率受协商的宏块处理速率和采集耗时限制。
- 每个观看者在前一帧完成后采集下一帧。RTCP RTT、丢包率和带宽估计结合实际压缩帧大小调整节拍。节拍调整保留预测链，解码器明确请求关键帧时才启动限频恢复。
- 连接暂时中断时暂停采集，6.5 秒内恢复连接就从新的关键帧继续播放。撤权、取消订阅或连接失败会直接结束本次订阅。

## 测试

从仓库根目录运行以下命令，需在测试机安装上述 FFmpeg 并允许本地 UDP 回环。指定 `YOKE_DESKTOP_ENCODER=software` 可在没有显卡的机器上测试。

```sh
cargo test --locked --manifest-path node/desktop-native/Cargo.toml -p yoke-media -j 2
```

集成测试让两条本机 WebRTC 连接共享一个纯红色 RGBA 采集源，将收到的 RTP 数据重组并交给 FFmpeg 解码。测试在采集阻塞时撤销一名观看者，恢复采集后核对两端完整帧计数，再对同一采集源触发急停，核对计数停止增长。测试不读屏、不注册热键，也不访问外部 STUN 或 TURN 服务。
