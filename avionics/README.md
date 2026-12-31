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
  const turn = await session.dispatch({ text: "概括项目的模块边界。" });
  const result = await turn.result;
  if (result.error) throw new Error(result.error);
  console.log(result.content, turn.state().tools, turn.metrics, session.state().usage);
} finally {
  await app.dispose();
}
```

`createAvionics()` 默认注册内置驱动。显式传入 `drivers` 可只启用需要的驱动或接入自定义驱动。`open({ model, cwd })` 按完整名称查找已注册后端的内置模型，自定义 `routes` 优先。找不到时直接报错。显式传入 `driver` 可以使用驱动自己的模型标识，跳过别名解析。快照保存解析后的驱动和模型，别名改动不会把旧会话转到其他驱动。快照可能包含环境变量，须按敏感数据保管。

同一会话调用 `configure` 时使用驱动实际模型名。驱动支持时，内置驱动直接在运行中的进程上应用模型、思考强度和快速模式；目标、环境变量和系统提示改动会在下一轮前重启驱动进程。更换驱动需新开会话。可通过 `app.driver(id).capabilities` 和 `await app.driver(id).models()` 查询驱动能力与声明的模型。

## 工具、回合和会话

新应用从 `createAvionics().open()` 或 `resume()` 获得 `AvionicsSession`，调用 `session.dispatch(input, options)` 即可使用实例的调度器。需要马上取得句柄时用 `session.send(input)`。自定义驱动可以返回 `BaseTurnHandle`，或实现包含 `state()` 和 `on()` 的 `TurnHandle`。

- `turn.on(listener)` 同步回放缓冲事件，再按到达顺序通知。返回值用于取消订阅。也可用 `for await` 异步消费。接收过增量的完整文本和思考块会带 `streamed: true`，追加显示时跳过这些汇总块。只取最终答案可直接等 `turn.result`。
- `turn.state()` 返回本轮状态、`tools` 和递归的 `agents`。工具以每个 Agent 内的 `toolUseId` 关联开始、进度和结束，缺失 ID 的事件仅供回放。`isToolActive(call)` 判断工具是否尚未结束。`incomplete` 表示本轮没有观察到终态。跨回合任务以会话的 `backgroundTasks` 为准。
- `toolName` 供界面展示，`sourceName`、`rawInput`、`rawOutput` 取决于上游提供的结构化信息。原始对象按只读、敏感数据处理。工具名或展示内容都不能独立作为授权依据。
- `session.state()` 提供运行状态、等待调度的数量 `queued`、已派发的 `turns`、待审批的 `pendingApprovals`、用量、后台任务和唤醒时间。`session.snapshot()` 只用于恢复驱动，排队项、工具原始数据和审批回调不会随之恢复。

用 `defineTool` 从一份 Zod 4 定义生成声明并严格校验参数。可选的 `maxResultBytes` 限制该工具返回的 UTF-8 文本字节数，包括截断标记。它不计算模型 token，也不会限制其他服务或内置工具。需要完整返回值时省略上限。

```ts
import { defineTool } from "avionics";
import { z } from "zod";

const lookup = defineTool({
  name: "lookup",
  description: "查询项目条目",
  shape: { id: z.string().min(1) },
  maxResultBytes: 2048,
  call: ({ id }, signal) => project.lookup(id, signal),
});
await session.setMcpServers({ project: { transport: "in_process", tools: [lookup] } });
```

示例中的 `project.lookup` 由宿主实现，负责校验当前用户对该条目的访问权限，并返回文本。

## 性能与用量

`turn.metrics` 提供从创建回合句柄到首事件、首段非空文本、首次工具调用及完成的毫秒数，尚未发生的指标留空。排队发生在句柄创建之前，调用方可单独记录等待调度的时间。`session.state().usage` 是会话累计用量，可按回合前后差值分别观察输入、缓存读取、缓存写入和输出。没有驱动报告的数据无法用于推算实际账单。

原生驱动和 ACP 驱动重复应用相同配置时复用进程。Qoder 跨回合及用量查询复用同一个常驻 daemon，直到会话关闭、中止或空闲回收。Codex 或 agy 空闲回收后若恢复时会话已丢失，当轮报错，下一轮自动开启新对话。通过兼容层启用 agy 宿主后台任务时，成功通知在完整日志可用的情况下最多附带 512 字节 UTF-8 输出。主动查询、失败和停止通知依然提供原有的输出尾部。

## 目录

- `src/drivers/` 按 Harness 存放 SDK 或 CLI 适配、会话和续传实现，通用的工具事件格式及会话转换放在 `drivers/shared/`。
- `src/fingerprint/` 提供被动路由/异常检测（`route`、`anomalies`）、基于 `Ikaleio/dubias`（`lmfpd-sdk`）的参考库同步与缓存 `DubiasDetectorStore`、以及隔离无工具会话探针 `probeHarnessModel`。
- `src/scheduler.ts` 在同一 Avionics 实例内分配运行名额，协调多个驱动和会话的排队与取消。
- `src/turn-state.ts` 在收到事件时更新工具和子 Agent 状态。会话状态由驱动和调度器提供。
- `src/acp/` 实现 ACP 握手、通用驱动、审批和服务端适配。JSON-RPC 请求管理位于 `src/transport/`。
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

内置驱动和 ACP 驱动的回合如果超过 `turnIdleTimeoutMs` 没有任何事件，且没有工具、子 Agent 或待处理的审批，就会被停止。默认 15 分钟，设为 `0` 关闭。可在 `createAvionics()` 或 `open`、`resume` 的启动选项中设置。被停止的回合返回 `result.errorCode === "timeout"`，会话可以继续接收下一轮。

## ACP 与 MCP

`session.capabilities.approval === "prompt"` 表示驱动可转交交互审批。通用 ACP 和独立 agy 使用同一套审批接口。在 `createAvionics({ approve })` 配置默认处理器，或在 `open`、`resume` 的第二个参数中单独提供。处理器接收 `(request, signal)`，从 `request.options` 选择并返回一个选项，或返回 `null` 取消。未配置、选项无效、回调出错、工具结束、参数变化或回合取消都会取消审批。界面应在信号中止时关闭提示。审批只覆盖驱动主动提出的请求，文件、网络和命令隔离仍由宿主和驱动负责。

`createAcpServer(transport, { avionics: app, spec })` 把同一实例挂到已解析的双向 JSON-RPC 连接。宿主负责传输、身份认证和访问控制。支持初始化、新建会话、文本提示、流式文本与工具更新、取消和关闭。客户端必须使用 `spec.cwd` 的绝对路径，传入空的 `mcpServers`。模型和工具都由宿主指定。默认保留本地审批，仅对可信对端设置 `forwardPermissions: true`。每条连接默认最多 32 个会话，可用 `maxSessions` 调整。结束时调用 `await server.close()`，实例另行释放。服务端暂不提供加载历史、文件系统、终端或图像提示。

传入 `session.dispatch(input, { signal, cancellation: "interrupt" })` 可以在运行中优先中断本轮，驱动拒绝后才终止，便于复用不支持加载历史的 ACP 连接。默认取消方式为 `"abort"`。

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

## 模型指纹

被动回合遥测会附带 `route`（仅保留 origin 的端点地址、代理标记与上游上报的 provider）和 `anomalies`（`model-id-mismatch`、`inline-think-markup`、`missing-thinking-signature`），不产生额外请求。主动检测直接集成 [Ikaleio/dubias](https://github.com/Ikaleio/dubias)（`lmfpd-sdk@0.4.0`）：在 `createAvionics({ fingerprintCachePath, fingerprintDataUrls, fingerprintTtlSeconds })` 中配置缓存路径与上游源（`fingerprintDataUrls` 默认先尝试 `https://lm.ikale.io/data/`，再回退到中国镜像 `https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`，也可传入单个本地目录用于离线加载）。`DubiasDetectorStore` 在 `getDetector()` 时按 TTL（默认 24 小时）懒触发后台刷新：校验 `bundle.json` 中的 `shared_detector.bin` SHA-256 并通过原子替换更新缓存；也可调用 `app.syncFingerprintData({ force, signal })` 手动同步。调用 `app.probeModel({ driver, model, effort }, { signal })` 或 `probeHarnessModel(...)` 会按 Dubias 协议打开 3 个相互独立的 `probeMode: true` 隔离临时目录会话（关闭内置工具、用户设置、审批与面板 MCP，不附带自定义系统提示词；Cursor 同时开启沙箱，agy 跳过 `--dangerously-skip-permissions`），分别发送多语言 1–355 随机整数挑战（每次 292–332 个整数），再由 `detector.analyze` 计算闭集排名、置信概率与非模型序列判定（`replay` 字段为新版上游兼容预留）。对于直连 HTTP API，`probeEndpointFingerprint(...)` 复用同一 Dubias 协议，并在 Anthropic `messages` 响应含签名思考块时发送合法 Base64 篡改签名校验上游是否返回与签名相关的 `400`/`422` 拒绝。

## 静默更新

默认关闭自动更新。配置发布源后，可设置 `policy: { enabled: true, background: "idle" }`，让定时更新在驱动忙碌时延后。默认的 `"drain"` 策略以及手动 `apply` 和 `rollback` 按等待期限处理。宿主负责提供可信发布源、选择可兼容的版本及验证 SDK 组合。

向 `createHarnessUpdater` 提供 `SlotStore`、各 Harness 的 `ReleaseSource`，再把更新器传给 `createAvionics`。发布源提供目标版本、工件地址、SHA-256 和安装入口，并可注入下载、额外校验、安装和握手函数。默认下载使用 HTTPS，默认安装处理单个可执行文件。ACP 命令可使用 `createAcpSmokeProbe`。

更新器定期检查发布源，也支持主动调用 `check` 和 `apply`。通过摘要校验和隔离目录握手后才提交版本槽位。使用 `idle` 时，驱动仍有工作会延后自动切换，包括 Codex 遗留的子 Agent、命令和持续目标。使用 `drain` 时，运行中的会话等待当前回合结束，超时后会中止该回合。新槽位连续启动失败达到阈值后恢复 N-1，并发出 `rolled_back`。首次安装失败时回到原来的启动路径。

`createAvionics({ harnesses, harnessDirectory })` 可配置来源、自定义 ACP 和受管运行时位置。`managed` 模式按需安装，`auto_update` 开启定期检查。调用者也可向 `BackgroundUpdater` 注入可信发布源。更新器在 `SlotStore` 内校验、试运行并切换版本。系统 CLI 由其原安装工具维护。宿主关闭时调用 `avionics.dispose()`，自行创建的更新器另行调用 `stop()`。

Windows 的 Codex `auto` 和 `system` 模式支持发现 Codex Desktop 的原生程序。Avionics 从 `CODEX_HOME` 或用户目录中的 app-server daemon 发行目录选择可用版本，也可读取当前用户的 `OpenAI.Codex` 应用安装记录。
