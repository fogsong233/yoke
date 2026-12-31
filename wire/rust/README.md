# 设备共享运行时

桌面 Node、Android 节点以及使用同一协议的中心和 Web 端把事件交给 Rust。一个实例对应一个通道、一段会话或一次传输。Rust 持有游标、阶段和约束，决定要执行的动作。适配器执行系统调用，报告结果，并按实例保存文件内容、套接字、回调和进程句柄。凭据和本机授权留在执行设备上。

## 修改入口

| 要改的行为                             | 唯一实现                                                        | 传给宿主的动作                                                 |
| -------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------- |
| 节点与中心的握手、重放、注册和消息流控 | [DeviceChannel](src/channel.rs)                                 | 重新登记、重放、补占位包、暂存恢复请求、派发或回执             |
| 连接保活、切网、超时和重连             | [NodeLink](src/link.rs) 和 [配置](src/node.rs)                  | 设定下一次唤醒时间、发送探测、关闭或重连                       |
| Agent 回合与命令                       | [AgentSession](src/session.rs)                                  | 恢复、接收或拒绝指令、发布快照、忽略迟到的回执                 |
| 文件读写、续传和发布                   | [FileSession](src/file.rs)                                      | 读写、查找重放缓存、校验、原子发布或取消                       |
| 文件推送和回执                         | [FileDelivery](src/file.rs)                                     | 发起下一块、等待有序回执或结束                                 |
| 每份人工租约的输入顺序                 | [InputSender、InputOrder](src/surface.rs)                       | 按完成回执限制发送窗口、拒绝重放、按序出队、重验画幅和立即清空 |
| 视频信令和恢复                         | [VideoHandshake](src/video.rs)、[MediaRecovery](src/surface.rs) | 校验信令阶段、尝试中继、保留快照、延时重试或终止               |
| 有序 DataChannel 双工传输              | [PeerStream](src/peer.rs)                                       | 收发下一帧、通知、回复、回声、背压等待或关闭                   |

传输窗口与边界计算在 [transfer.rs](src/transfer.rs)，路径选择在 [routing.rs](src/routing.rs)，工作区候选排序在 [workspace.rs](src/workspace.rs)。这些计算也供只需要单步判断的调用者使用。中心授权、项目生命周期与派发集中在 [server/core](../../server/core/)。连接池与信令由 [Wire transport](../src/transport/) 管理其 TypeScript 实现。WebRTC、WebSocket、文件和进程的具体接口按运行环境适配。

[storage.rs](src/storage.rs) 按 `--config`、`--data-dir`、`YOKE_CONFIG`、`YOKE_DATA_DIR`、`AGENT_TEAM_BASE_DIR`、`bootstrap.toml` 的 `config_path`、默认配置的顺序选择配置文件。宿主负责把目录参数换成配置文件路径、校验及读取文件。[storagePlan](../src/kernel/storage.ts) 只把候选项是否存在传给 Rust。数据与安装目录由宿主根据选中的配置文件解析。

[视频规则](src/video.rs)统一约束 H.264 协商方向、帧比例、快照节拍和有限重试。[原生发送器与内核共用尺寸函数](src/video_size.rs)，在 H.264 等级的宏块预算内计算帧尺寸和帧率。[视口](src/viewport.rs)按同一取整规则从归一化边缘计算原屏裁剪范围。[LAN 规则](src/lan.rs)统一分类直连地址和校验子网。

## 重连示例

1. 宿主识别连接双方的 epoch，提交握手事件。只有双方仍认识对方且游标有效，才允许从已确认位置继续。
2. Rust 根据进程能否在断线后存活、窗口容量和消息类型决定保存内容还是保留序号。桌面节点可以保留进程。Android 断链会回收进程和旧通道。画面、控制命令和探测包均不跨连接重放。
3. 中心收到首份配置后再恢复会话。节点收到覆盖配置序号的确认后才放行恢复请求，过期的控制消息不能生效。若再次断线，存活的进程保留已确认但尚未执行的工作，切换中心时清空。
4. 如果需要调整确认策略，改 [channel.rs](src/channel.rs) 并补一组事件。两个端都不需要维护自己的计数器或注册状态。

## 接口和验证

- `machine!` 声明字段顺序。生成器从 Rust 读取字段、常量和导出函数，生成 TypeScript 和 Kotlin 绑定。状态字段是 64 位整数，事件和结果是 32 位整数。JavaScript 在进入 Wasm 前拒绝非安全整数。保留完整序号，避免大偏移截断为合法值。
- [Wasm 适配器](../src/kernel/machine.ts) 用每个实例自己的快照进行同步调用。模块没有宿主回调和线程，临时区只在调用期间使用。Web、桌面 Node 和本地中心按需加载内嵌 Wasm，Cloudflare 通过 `workerd` 条件导入同一份预编译模块。
- Android 通过生成的 [DeviceKernel.kt](../../frontend/android/app/src/main/java/fogsong/yoke/kernel/DeviceKernel.kt) 调用 JNI。每个实例有独立的 `LongArray`，原生库只在一次调用里读写它。两种 ABI 的内存访问集中在 [machine.rs](src/machine.rs)。一个实例的事件和后续读取应由同一执行队列串行处理。
- 对于异步工作，先由状态机决定是否允许执行，宿主完成实际 I/O 后再送回结果。不要在宿主预先推进游标。移动端承载资源的真实生命周期、运行中的底层进程和系统权限仍由适配器判断。

## 新增或修改流程

1. 在对应 Rust 文件实现事件和状态转移，补 Rust 单测。新模块需要在 [lib.rs](src/lib.rs) 注册。只有单步计算才用 `rule!`。
2. 在 [scenarios.json](scenarios.json) 记录一次完整交互，逐步写出事件、输入、预期动作和需要校验的字段。Wasm 和 JNI 测试读取相同的场景。单步计算的样例在 [vectors.json](vectors.json)。
3. 在仓库根目录重新生成绑定并运行测试。普通 Web 和服务端构建直接读取生成文件。日常检查与 Gradle 会核对源码摘要、导出签名、嵌入字节和两套声明。

```sh
rustup target add wasm32-unknown-unknown aarch64-linux-android
cargo test --manifest-path wire/rust/Cargo.toml
npm run build:kernel
npm run test -w wire
npm run check
```

Android 命令见 [Android README](../../frontend/android/README.md)。JVM 和 Robolectric 使用主机原生库，APK 携带 ARM64 目标库。修改网络行为后还应验证中心重连、实际数据通道和不同设备的后台切换。
