# Avionics

[English](README.en.md)

`avionics` 是 Node.js 26+ 的多 Harness 驱动库。驱动可以独立使用。运行 `npm run build -w avionics` 生成 CommonJS 入口和 TypeScript 声明。

- `avionics` 提供驱动、会话、MCP、代理配置和更新 API。
- `avionics/models` 提供静态模型目录和模型参数查询。
- `avionics/compat` 提供原生会话及其工具接口，供从面板原有会话适配器迁移的调用方使用。

## 从外部应用试用

在主仓根目录用 `npm ci` 安装开发依赖。在独立源码目录中可用 `npm install --workspaces=false`。以下命令都在 Avionics 包目录执行。

1. 运行 `npm run verify:package`。它在临时目录安装真实 tarball，用独立 TypeScript 应用验证模型路由、调度、耗时和会话恢复。示例驱动使用本地 ACP 测试进程，无需账号。
2. 运行 `npm pack --workspaces=false`。在使用方目录安装生成的包，例如 `npm install /path/to/avionics-0.1.0.tgz @openai/codex@0.177.3`。运行真实任务前需要在本机完成对应的账号登录。
3. 按需安装 Claude、Cursor 或 Qoder 的可选依赖 `@anthropic-ai/claude-agent-sdk`、`@cursor/sdk`、`@qodercn-ai/qodercn-agent-sdk`。agy 使用本机 CLI。自定义 ACP 驱动可独立运行。直接引用兼容层类型的应用可能还需要对应 SDK 的类型声明。

```ts
import { createAvionics } from "avionics";

const app = createAvionics({
  routes: { reviewer: { driver: "codex", model: "gpt-6.2-sol" } },
});
try {
  const session = app.open({ model: "reviewer", cwd: process.cwd() });
  const turn = await app.dispatch(session, { text: "概括项目的模块边界。" });
  const result = await turn.result;
  if (result.error) throw new Error(result.error);
  console.log(result.content, turn.metrics, session.state().usage);
} finally {
  await app.dispose();
}
```

`createAvionics()` 默认注册内置驱动。显式传入 `drivers` 可只启用需要的驱动或接入自定义驱动。`open({ model, cwd })` 按完整名称查找已注册后端的内置模型，自定义 `routes` 优先。找不到时直接报错。显式传入 `driver` 可以使用驱动自己的模型标识，跳过别名解析。快照保存解析后的驱动和模型，别名改动不会把旧会话转到其他驱动。快照可能包含环境变量，须按敏感数据保管。

同一会话调用 `configure` 时使用驱动实际模型名。更换驱动需新开会话。可通过 `app.driver(id).capabilities` 和 `await app.driver(id).models()` 查询驱动能力与声明的模型。

## 性能与用量

`turn.metrics` 提供从创建回合句柄到首事件、首段非空文本、首次工具调用及完成的毫秒数，尚未发生的指标留空。排队发生在句柄创建之前，调用方可单独记录等待调度的时间。`session.state().usage` 是会话累计用量，可按回合前后差值分别观察输入、缓存读取、缓存写入和输出。没有驱动报告的数据无法用于推算实际账单。

原生驱动和 ACP 驱动重复应用相同配置时复用进程。通过兼容层启用 agy 宿主后台任务时，成功通知在完整日志可用的情况下最多附带 512 字节 UTF-8 输出。主动查询、失败和停止通知依然提供原有的输出尾部。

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

用 `allowedTools` 按会话精简工具说明。省略时暴露全部工具，空数组表示不暴露工具。内置驱动和 ACP 使用的 MCP 桥按原始工具名精确筛选每一页清单，并在转发调用前检查同一份名单。服务端仍须对每次调用授权。

```ts
await session.setMcpServers({
  project: {
    transport: "stdio",
    command: "project-mcp",
    allowedTools: ["current_task", "report_progress", "finish_task"],
  },
});
```

`SessionSpec.mcpServers` 是按名称索引的服务表。每个服务可以是 `in_process` 回调、`stdio` 程序或 Streamable HTTP 地址。驱动按能力选择传输。比如 Codex 和 agy 通过 stdio 接入，Claude、Cursor、Qoder 也可使用 HTTP。桥接为各 MCP 服务生成独立凭据。网络入口绑定 IPv4 loopback，校验 Host，拒绝携带 Origin 的请求。stdio 桥接在 Linux 使用私有 Unix socket，在 Windows 使用具名管道。调用超时、取消和连接关闭会通知本地工具或向上游传播中断。 [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

## 静默更新

默认关闭自动更新。配置发布源后，可设置 `policy: { enabled: true, background: "idle" }`，让定时更新在驱动忙碌时延后。默认的 `"drain"` 策略以及手动 `apply` 和 `rollback` 按等待期限处理。宿主负责提供可信发布源、选择可兼容的版本及验证 SDK 组合。

向 `createHarnessUpdater` 提供 `SlotStore`、各 Harness 的 `ReleaseSource`，再把更新器传给 `createAvionics`。发布源提供目标版本、工件地址、SHA-256 和安装入口，并可注入下载、额外校验、安装和握手函数。默认下载使用 HTTPS，默认安装处理单个可执行文件。ACP 命令可使用 `createAcpSmokeProbe`。

更新器定期检查发布源，也支持主动调用 `check` 和 `apply`。通过摘要校验和隔离目录握手后才提交版本槽位。使用 `idle` 时，驱动仍有工作会延后自动切换，包括 Codex 遗留的子 Agent、命令和持续目标。使用 `drain` 时，运行中的会话等待当前回合结束，超时后会中止该回合。新槽位连续启动失败达到阈值后恢复 N-1，并发出 `rolled_back`。首次安装失败时回到原来的启动路径。

仅 `managed` 托管槽位模式支持自动更新。宿主通过 `harnesses` 为选定驱动提供可信发布源，更新器只安装和切换 `SlotStore` 下的版本槽位。`system` 模式继续使用宿主提供的本机 CLI，Avionics 绝不自动改写其可执行文件。Cursor SDK 随应用依赖更新。Android 可以使用 `NoopUpdater`。宿主关闭时先调用 `avionics.dispose()`，再对自行创建的后台更新器调用 `stop()`。
