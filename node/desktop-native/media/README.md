# 桌面 WebRTC 视频

`yoke-media` 在原生辅助程序内为每个观看者创建独立的 GStreamer 管线和 `webrtcbin`。节点收发既有 SDP 和 ICE 信令，Web 和 Android 接收同一种 H.264 RTP 轨。每条管线等 ICE 和 DTLS 就绪后开启采集。退订回执等该管线释放，系统急停同时撤销全部观看。

| 来源        | 优先使用的路径                                                                       | 兼容路径                                                 |
| ----------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| Windows SDR | WGC 或 DXGI → D3D11 纹理 → `d3d11convert` → NVENC、AMF、QSV 或 Media Foundation 硬编 | 下载已缩放的 NV12 帧 → x264 或 Media Foundation 软件编码 |
| Windows HDR | DXGI → `d3d12screencapturesrc` 色调映射 → D3D12 纹理 → NVENC 或 Direct3D12 硬编      | 下载色调映射后的 NV12 帧 → 软件编码                      |
| Wayland     | Portal 批准节点 → PipeWire DMA-BUF → VA VPP → VA H.264                               | PipeWire 兼容内存经 VA、VAAPI、CUDA 或 x264 编码         |
| X11         | `ximagesrc` → VA 或 CUDA 上传、缩放和硬编                                            | x264                                                     |

Wayland 的每条管线通过同一个 Portal 会话独立建立 PipeWire 连接。DMA-BUF 路径要求 `pipewiresrc` 提供 `DMA_DRM`，且合成器、驱动和 VA VPP 能共享对应缓冲区。Ubuntu 24.04 的 PipeWire 1.0.5 使用兼容内存路径。X11 的采集接口返回系统内存。

`rtph264pay` 随 IDR 发送 SPS/PPS。接收端协商 NACK、PLI 和 TWCC 时，`webrtcbin` 和 RTP 插件处理重传及关键帧请求。上游 `rtpgccbwe` 将 TWCC 反馈转换为发送节奏和编码目标码率。浏览器协商的 H.264 level 限制输出尺寸和帧率。Relay 设置 TURN 专用 ICE 策略，并校验应答里的候选类型。

`YOKE_DESKTOP_ENCODER` 可选 `auto`、`hardware` 或 `software`。自动模式以插件能力和实际首帧作为选用依据。Windows 上 `YOKE_DESKTOP_CAPTURE=dxgi` 也可固定 D3D11 视频的采集接口。截图的 D3D11/GDI 配置见[平台库](../platform/README.md)。

## 测试

```sh
cargo test --locked --workspace --manifest-path node/desktop-native/Cargo.toml
npm run gate -- --layer L2 --repeat 3
```

环回测试使用本机测试图案、真实 H.264 解码和独立 ICE 连接。覆盖 PLI、两名观看者分别关闭、急停、UDP 端口释放，以及 Linux 的 coturn Relay 路径。Edge 旅程通过 `offscreen` 辅助程序走标准输入输出和浏览器原生解码。软编测试需要开发环境提供 x264。

Windows 实机验收可在 `cargo build --locked --manifest-path node/desktop-native/Cargo.toml --example offscreen` 后设置 `YOKE_TEST_DESKTOP_PRIMARY=1`，运行 `node --import tsx --test scripts/desktop/stream.test.mjs`。此入口读取当前主显示器并记录 HDR 状态、协商尺寸、解码帧率以及浏览器提供的捕获至呈现样本。Android 接收端使用独立图形会话和真实设备验收。
