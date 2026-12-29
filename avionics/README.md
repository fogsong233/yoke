# Avionics

`avionics` 是 Node.js 26+ 的多 Harness 驱动库。驱动可以独立使用。运行 `npm run build -w avionics` 生成 CommonJS 入口和 TypeScript 声明。

- `avionics` 提供驱动、会话、MCP、代理配置和更新 API。
- `avionics/models` 提供静态模型目录和模型参数查询。
- `avionics/compat` 提供原生会话及其工具接口，供从面板原有会话适配器迁移的调用方使用。

## 目录

- `src/drivers/` 按 Harness 存放 SDK 或 CLI 适配、会话和续传实现，通用的工具事件格式及会话转换放在 `drivers/shared/`。
- `src/scheduler.ts` 在同一 Avionics 实例内分配运行名额，协调多个驱动和会话的排队与取消。
- `src/acp/` 实现 ACP 握手和通用驱动。JSON-RPC 请求管理位于 `src/transport/`。
- `src/mcp/` 管理上游 MCP、回环和 socket 入口，以及会话期间的桥接生命周期。
- `src/platform/` 封装子进程、进程组和 IPC 路径的跨平台差异。各 Harness 自己定位可执行文件。
- `src/update/` 管理发布源、槽位、探针和会话切换。`src/compat/` 提供面板迁移所需的兼容接口，项目工具权限和呈现细节由 `node/` 注入。

## 会话与代理

```ts
import { createBuiltinDrivers, createAvionics } from "avionics";

const avionics = createAvionics({
  drivers: createBuiltinDrivers(),
  proxy: { url: "http://127.0.0.1:7897" },
  harnessProxies: {
    cursor: { url: "http://127.0.0.1:7898", noProxy: ["internal.example.com"] },
    agy: false,
  },
});

const session = avionics.open({ driver: "codex", cwd: process.cwd() });
const turn = session.send({ text: "阅读这个仓库并概述其结构。" });
for await (const event of turn) {
  if (event.kind === "text_delta") process.stdout.write(event.content);
}
const result = await turn.result;
const snapshot = session.snapshot();
await avionics.dispose();
```

每次启动可用 `open(spec, { proxy })` 或 `resume(snapshot, { proxy })` 覆盖配置。优先级为会话、按 Harness 配置、统一配置、进程环境。设为 `false` 使用直连。指定代理时，Cursor SDK 在独立 Worker 内配置网络。其他驱动通过各自的子进程环境或 SDK 进程选项传递代理。面板执行节点可以在 `config.toml` 的 `[harness_proxy]` 设置默认值和单个驱动的代理。

`Session.on()` 订阅整个会话，其中包括驱动在用户 Turn 之外发出的事件。快照通过 `SessionSnapshot.opaque` 持久化驱动的续传状态。恢复时重新注入 MCP 服务，代理配置也通过启动选项提供。

显式请求执行策略时，驱动会拒绝自己无法强制执行的设置。宿主可通过受约束的启动环境运行子进程。

## 多 Agent 调度

用 `dispatch` 给同一实例打开或恢复的会话派发工作。它在驱动接受输入后返回原始 `TurnHandle`，可立即读取事件。等待 `turn.result` 才表示这一轮结束。

```ts
const team = createAvionics({
  drivers: createBuiltinDrivers(),
  scheduling: { concurrency: 4, perDriver: { codex: 2 }, maxQueued: 32 },
});
const reviewer = team.open({ driver: "codex", cwd: process.cwd() });
const tester = team.open({ driver: "claude", cwd: process.cwd() });
const stop = new AbortController();
try {
  const turns = await Promise.all([
    team.dispatch(reviewer, { text: "检查接口变更。" }, { signal: stop.signal }),
    team.dispatch(tester, { text: "运行相关单测。" }),
  ]);
  const results = await Promise.all(turns.map((turn) => turn.result));
  console.log(results);
} finally {
  await team.dispose();
}
```

同一会话按提交顺序执行。多个驱动和同驱动的不同会话轮流获得空闲名额，一个驱动达到上限时其他驱动仍可执行。默认不限制跨会话并发，最多等待 256 项。设置 `maxQueued: 0` 可让无法立即运行的请求直接失败。直接调用 `session.send` 和 `dispatch` 共享名额，`send` 保持同步返回，名额已满时抛错。

调用 `stop.abort()` 只影响传入该信号的请求。排队时取消会拒绝对应的 `dispatch`，已经开始时会中止该轮并等待驱动清理。调用 `session.abort()` 或 `session.close()` 也会取消该会话的等待项。`team.dispose()` 关闭实例跟踪的全部会话。队列仅存于内存，实际执行时沿用目标会话的工具和权限配置。

## ACP 与 MCP

`createAcpDriver(spec)` 接收命令、参数和能力声明，运行 ACP v1 初始化、创建或恢复会话、流式输出以及取消。agy 与通用驱动复用同一个 JSON-RPC 进程传输和 ACP 握手。 [ACP 会话协议](https://agentclientprotocol.com/protocol/v1/session-setup)

ACP 和 stdio MCP 直接启动子进程。Windows 的 JavaScript 入口使用 `command: process.execPath` 并将脚本路径放在 `args` 首项。

`SessionSpec.mcpServers` 是按名称索引的服务表。每个服务可以是 `in_process` 回调、`stdio` 程序或 Streamable HTTP 地址。驱动按能力选择传输。比如 Codex 和 agy 通过 stdio 接入，Claude、Cursor、Qoder 也可使用 HTTP。桥接为各 MCP 服务生成独立凭据。网络入口绑定 IPv4 loopback，校验 Host，拒绝携带 Origin 的请求。stdio 桥接在 Linux 使用私有 Unix socket，在 Windows 使用具名管道。调用超时、取消和连接关闭会通知本地工具或向上游传播中断。 [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

## 静默更新

向 `createHarnessUpdater` 提供 `SlotStore`、各 Harness 的 `ReleaseSource`，再把更新器传给 `createAvionics`。发布源提供目标版本、工件地址、SHA-256 和安装入口，并可注入下载、额外校验、安装和握手函数。默认下载使用 HTTPS，默认安装处理单个可执行文件。ACP 命令可使用 `createAcpSmokeProbe`。

更新器定期检查发布源，也支持主动调用 `check` 和 `apply`。通过摘要校验和隔离目录握手后才提交版本槽位。空闲会话随即重新连接，运行中的会话等待当前 Turn 结束，超时后停止该 Harness 的当前 Turn。新槽位连续启动失败达到阈值后恢复 N-1，并发出 `rolled_back`。首次安装失败时回到原来的启动路径。会话切换按驱动持有的进程句柄管理。

仅 `managed` 托管槽位模式支持自动更新。宿主通过 `harnesses` 为选定驱动提供可信发布源，更新器只安装和切换 `SlotStore` 下的版本槽位。`system` 模式继续使用宿主提供的本机 CLI，Avionics 绝不自动改写其可执行文件。Cursor SDK 随应用依赖更新。Android 可以使用 `NoopUpdater`。宿主关闭时先调用 `avionics.dispose()`，再对自行创建的后台更新器调用 `stop()`。
