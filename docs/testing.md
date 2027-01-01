# 测试与工程闭环

每项行为改动先写可执行的验收旅程或复现测试。修复前确认回归测试能抓住缺陷，交付和独立复核都附 `npm run gate` 的 JSON 报告。新功能与门禁改造并行。最多同时推进 2 个 high 目标、3 个 worker，新需求入队，当前工作收尾后再领。

## 测试层

| 层      | 验证边界                                        | 当前入口                                                                                       |
| ------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| L0 内核 | 确定性的共享规则、状态机和边界值                | `wire/rust` 的 Rust 测试。Wasm 与 Android JNI 复用 `wire/rust/scenarios.json` 等共享场景       |
| L1 契约 | 序列化、协议与 SDK 帧、平台路径语义、聚合与渲染 | 工作区 Vitest、录制回放、桌面前端与 Tauri 单测、Android JVM 与 Robolectric                     |
| L2 黑盒 | 真实子进程、回环网络、浏览器与资源释放          | 构建包烟测、安装器与 Windows 节点管理器、原生媒体回环、Studio 无头浏览器、Android 到中心的探针 |

协议夹具保留真实来源、字段、编号和事件顺序。涉及多主机时提供实际形状的多主机包，涉及 Windows 路径时覆盖反斜杠、盘符和适用的 UNC 形状。共享规则的变更同时验证 Wasm 与 JNI。独立复核在受影响的平台运行相应层级，进程、网络或界面边界用对应的 L2 旅程验收。

## Trace 回放

供应商事件优先复用 `node/tests/snap/` 的录制。依赖新帧形状或顺序时，先用 [capture-sdk](../.agents/skills/capture-sdk/SKILL.md) 录制当前场景，再以回放覆盖适配层、中心、WebSocket 与客户端聚合。更新快照前解释每项行为差异。

真机故障应保留可复现的协议事件、顺序、连接来源、状态转移和资源释放结果。转为夹具前去除凭证与私人数据。协议和状态差异写成 L1 回放，涉及真实连接、进程或清理的故障补 L2 旅程。真机在发版前按需人工抽检，长期 ADB 连接无需纳入 PR 门禁。运行态结构化 trace 导出与回放转换随 P3 实现。

## PR 门禁矩阵

| 平台面     | 触发条件                                                                   | 验证内容                                                                                                      |
| ---------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Linux      | 每个 PR 和 `main`                                                          | `check`、全工作区测试、Rust 内核、桌面 JS、Tauri 和原生媒体 Cargo、安装器、构建包与 Cloudflare 验证           |
| Windows    | 每个 PR 和 `main`                                                          | `check`、全工作区测试、Rust 内核、桌面 JS、Tauri 和原生媒体 Cargo、安装器、构建包和 `test-yoke-node.ps1`      |
| Studio Web | 随 Linux 与 Windows 门禁                                                   | Edge 与 Firefox 运行构建后的 Studio，验证主题、宽窄布局、刷新稳定性和插件沙盒                                 |
| Android    | `main` 每次运行，PR 改动 Android、wire、协议、共享夹具或相关构建输入时运行 | SDK 34、JDK 21 和 Rust Android 目标下运行 `./gradlew testDebugUnitTest`，涵盖 JNI、Robolectric 和回环中心探针 |

Linux 和 Windows 作业上传门禁 JSON。Android 作业上传 Gradle 的 JUnit XML。安装依赖与触发路径见 [CI 工作流](../.github/workflows/ci.yml)。

## 本地运行

使用 Node.js 26+，在当前 checkout 安装根依赖 `npm ci`，桌面端另运行 `npm ci --prefix frontend/desktop`。准备 Rust 与 `wasm32-unknown-unknown` 目标。全量桌面检查需要 [GStreamer SDK 和平台开发依赖](desktop.md#构建与校验)。Linux 的媒体环回还使用 coturn。Windows 的进程组测试需要 PATH 中有 MSYS2 工具。浏览器可执行文件可通过 `YOKE_EDGE` 和 `YOKE_FIREFOX` 指定。Android 的本地设置见 [Android 测试说明](../frontend/android/README.md#命令行构建)。

```sh
npm run gate
npm run gate -- --base origin/main --layer L1,L2 --repeat 3
npm run gate -- --all --out .yoke/gate-reports/full.json
```

默认比较本地 `main` 与当前分支的共同祖先，选中提交和工作区中的改动，以及 Git 未忽略的新增文件。`--base` 指定比较引用。`--all` 运行当前操作系统的全量门禁，未给 `--base` 时以 `HEAD` 记录基线。改动共享规则或全局配置时扩大到全量。`--layer` 限定测试层，静态检查与测试所需的构建仍执行。仅改文档时执行静态检查。改动 Android 或跨端输入时，按矩阵补 Android 门禁。

默认报告位置为 `.yoke/gate-reports/<timestamp>.json`，`--out` 可指定路径。报告记录基线、当前提交、平台、选层、每条命令的退出码、耗时与通过数。构建和静态检查的通过数为 `null`。准备步骤失败时，依赖它的测试记为 `blocked`。构建包烟测检查自己启动的子进程是否全部退出，报告用 `leakDetected` 表示检测结果，未取得泄漏检测结果时值为 `null`。`passed: false` 对应非零退出码。

## Flaky 与逃逸层

- flaky 按 P1 缺陷修根因。时序、并发或资源清理改动用 `--repeat` 重跑涉及的测试。`repetitionFailed` 记录参与重复运行的套件是否有任一轮失败。单轮门禁的失败同样使 `passed` 为 `false`。
- 等待可观测的状态或回执，用可控时钟推进时间。禁止把长 sleep 后的否定式断言作为证据。修复时保留断言及真实平台或协议边界。
- 复盘在缺陷上标记本应拦截它的层 `escape:L0`、`escape:L1` 或 `escape:L2`，确无适用层时标记 `escape:none` 并记录原因。复现应在该层失败，修复后在同一层通过。每周汇总逃逸层，确定下一批补测范围。
