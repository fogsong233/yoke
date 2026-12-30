# 项目插件

每个目录项目可以在主目录的 `.yoke/plugin.toml` 定义一个插件。已有插件目录继续由原路径读写，项目中两种状态目录同时存在时需先整理为一份。添加其他设备或目录不会部署第二份插件，也不会把主机的 MCP 配置和登录凭据复制到其他设备。示例目录包含 `/status`、原生计数器、沙箱仪表盘、本地 MCP、门控触发器和角色问询。[完整示例](../node/tests/fixtures/project-plugin/)

## 部署与审批

1. 将示例目录中的 `plugin.toml`、`scripts/`、`mcp/` 和 `widgets/` 放入项目的 `.yoke/`。Leader 可以直接编辑仓库文件，也可以用 `plugin_stage_write` 原子暂存一组插件文件。暂存内容由执行节点保管，并优先于同路径的工作树文件。
2. 让 Leader 调用 `plugin_validate` 校验候选快照，再用 `plugin_preview` 查看静态视图或静态命令。用 `post = true` 可在 Lead 对话发出带 PREVIEW 标记的卡片。
3. 用 `plugin_apply` 提交校验结果，可传入校验得到的 `hash` 锁定候选版本。执行代码、MCP、环境映射、探针、触发器和 `widgets/` 的改动需要登录客户端批准。审批卡包含候选 SHA-256、基础 SHA-256、逐文件哈希和可显示的文本差异。Approve 切换到审批卡锁定的快照，Reject 保留当前版本。`plugin_rollback` 切回上一份已批准快照。
4. 用 `plugin_bind_workspace` 将已批准的视图绑定到工作区，或创建一个纯视图工作区。待处理的审批与触发器控制显示在 Project Lead 工作区。审批完成后，卡片从顶部移除。

以 `portable = true` 运行时，插件与视图状态保存在便携节点，登录客户端通过 Center 访问。审批、触发器控制和操作确认使用有效的登录会话。

## 工作区视图

`[[views]]` 可以声明默认 `mode`。绑定时可显式覆盖它。两处均省略时，新建工作区使用 `standalone`，已有工作区使用 `fullscreen`。

| 模式         | 用法                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `launcher`   | 对话保持原样。工具栏的 View 图标与 Board、Files、Changes 并排，打开全屏视图后可返回原对话。支持 Project Lead 和普通工作区。 |
| `standalone` | 进入工作区即显示全屏视图。工作区没有 Agent、聊天输入框或斜杠命令。可在侧栏打开、归档、恢复和删除。                          |
| `fullscreen` | 保留全屏视图和 View / Chat 切换。                                                                                           |
| `split`      | 保留分屏视图和对话。                                                                                                        |

给已有工作区绑定入口视图时传入如下参数。用 `{ "workspaceId": "…", "view": null }` 清除绑定。

```json
{ "workspaceId": "…", "view": { "viewId": "dashboard", "mode": "launcher" } }
```

传入 `title` 可直接在当前项目创建纯视图工作区，工具返回新 `workspaceId`。创建由 Center 完成，`agents` 为空，不调用 `start_session`，也不启动模型进程。已有的无 Agent 工作区也可绑定 `standalone`。

```json
{ "title": "服务仪表盘", "view": { "viewId": "dashboard", "mode": "standalone" } }
```

## 清单与脚本

`plugin_schema` 返回清单 JSON Schema、组件目录、沙箱桥接和触发器契约。`[[commands]]` 声明 `/cmd`，可使用静态 `content` 或配置 `run.script`。命令默认由插件直接处理，回复可通过 Quote 放入 AI 对话草稿。`silent_to_agent = false` 会将命令输出交给当前会话的默认代理。`[[views]]` 默认使用 `kind = "ui"`，可以内联 `ui`、引用 `widgets/` 中的 JSON，或使用脚本生成声明式树。

在 `plugin.toml` 顶层设置 `hide_agent_commands = true` 后，当前项目的 Web 和 Android 输入框只提供插件自定义的 `/` 命令补全。默认值为 `false`，补全同时包含插件和代理命令。该选项只影响补全显示，单独修改时可自动应用。

`run.script` 指向部署目录中已批准的 `.mjs` 文件。Node 执行命令、视图和操作时，通过标准输入传入一份 JSON，通过标准输出读取一份 JSON。操作响应的 `operations` 可替换指定 ID 的组件，或向 `log_stream` 追加日志。需要二次确认的操作可在积木或 `[[actions]]` 中填写 `confirm`。操作执行器在响应不确定时保留原 ID 的记录，避免重试造成重复执行。

当节点配置了 `[node] proxy`（或运行环境设置了 `HTTPS_PROXY`/`HTTP_PROXY`）时，Node 会在执行允许联网的插件脚本、本地 MCP 与非回环 HTTP 探针时自动注入 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`（包含 `127.0.0.1,localhost,::1`）和 `NODE_USE_ENV_PROXY=1`，并支持 `config.toml` 热重载同步；`network = false` 的触发器门控与只读任务严禁注入代理或放开网络。脚本超时或非零退出时会收集最多 4 KiB 的 `stderr` 并经环境变量与代理凭据脱敏后返回简短诊断信息。

`[[mcp]]` 可注册多个本地 stdio MCP 服务，分别以 `plugin:<name>` 接入项目会话。`[[probes]]` 支持 `http`、`tcp` 和 `command`；命令探针以脚本退出码判定服务状态。状态灯支持立即检查。

`[env_refs]` 将插件内的变量名映射到节点上的变量名。节点进程的 `YOKE_PLUGIN_ENV_ALLOWLIST` 用逗号分隔允许引用的变量名。清单只保存引用名。节点为插件子进程单独构建环境，并拒绝返回包含白名单密钥原值的脚本、MCP 和差异输出。`plugin_inspect` 只显示允许引用的变量名称。

审批决定和高危操作需要人类客户端的登录凭据。插件脚本由项目管理员审批后运行。Node 的权限模型为已信任的脚本限制文件和子进程访问，其保护范围参见 [Node.js Permissions](https://nodejs.org/api/permissions.html)。

## 沙箱 Web 应用

```toml
[[views]]
id = "dashboard"
title = "Operations dashboard"
kind = "web_app"
mode = "launcher"
entry = "widgets/dashboard/index.html"
actions = ["set-count"]
allow_origins = ["https://api.example.com"]
```

`entry` 指向 `.yoke/widgets/<name>/` 下的 HTML。`actions` 列出应用可调用的 `[[actions]]` ID。可选的 `allow_origins` 声明允许应用经由主机代发请求的精确公网 `https://` origin 白名单（禁止通配符、明文 `http://`、路径、凭据以及回环/私网/元数据地址），任何增删改都会触发 SHA-256 用户审批并在审批原因与差异中明确提示。在审批、回滚或重新绑定后，Center 根据已批准哈希为当前工作区发放入口所属目录的资产包。

单个资产限 512 KiB，插件快照总大小限 4 MiB。支持 HTML、JavaScript、CSS、JSON、纯文本、SVG、PNG、JPEG、GIF、WebP、AVIF、ICO 和字体。入口通过相对路径引用本目录的脚本、样式表和图片。脚本使用普通 JavaScript 或预先打包的 classic bundle。样式表用本地 `<link rel="stylesheet">` 引入，CSS 的 `url()` 可指向本地图片或字体。应用用 `fetch("./data.json")` 读取已批准的资产。校验会拒绝外链、CSS `@import` 和内联 `on*` 属性。

已批准的脚本在沙箱文档主线程执行，可使用原生 HTML、SVG、Canvas 2D、`document.documentElement`、`classList`、`innerHTML`、`querySelectorAll` 和 `ResizeObserver`。用 `addEventListener` 注册点击、鼠标、指针、触摸和键盘事件。脚本和样式表在入口声明。动态页面内容可创建普通 DOM 元素，资源提示、子框架及脚本文档写入由沙箱拦截。

Web 使用仅授予 `allow-scripts` 的匿名源 iframe。外层文档通过 CSP 阻止子框架导航，并在 Chromium 152 及以上通过 `Connection-Allowlist: ()` 拦截网络连接。Android 使用隔离 WebView，禁用网络访问、Cookie 和本地文件。两端共用运行时、CSP 和 Trusted Types 规则，需要支持 Trusted Types 的浏览器或 WebView。Web 端低于 152 的 Chromium 和缺少 Trusted Types 的客户端会显示更新提示。[浏览器 CSP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy) [Connection Allowlist](https://developer.chrome.com/blog/connection-allowlist-announcement) [Android WebView 设置](https://developer.android.com/reference/android/webkit/WebSettings)

- `window.yoke.call(action, payload?)` 返回解析为动作 JSON `data` 的 Promise，支持多路并发调用（最多 16 路并发请求，按 `actionId` 追踪）。`[[actions]]` 的 `confirm` 经宿主对话框确认。动作脚本返回 `{ data: … }`，并可从 `widget.data` 读取上一次的状态。
- `window.yoke.fetch(url, init?)` 经宿主与执行节点代发受控外网 HTTPS 请求（保持浏览器/WebView 零直连外网），返回贴近原生 `Response` 的只读对象（含 `ok`、`status`、`statusText`、`url`、`headers`、`text()`、`json()`、`arrayBuffer()`、`bytes()`、`clone()`）。Node 侧强制校验精确 `allow_origins` 白名单、安全方法（`GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`HEAD`）与安全请求头白名单、严格 SSRF/DNS/重定向防护（拦截回环/私网/链路本地/云元数据 IP 与跨白名单重定向）、自动复用节点代理、512 KiB 响应上限与 15 秒超时，且自动剥离响应 `Set-Cookie` 与凭据。`window.fetch` 仍仅允许读取本地打包资产。
- `window.yoke.onPatch(fn)` 订阅当前状态与后续 `widget_patch`，回调收到 `{ revision, data, actionId? }`，返回的函数取消订阅。
- `window.yoke.sendChat(text, { send: true })` 经宿主确认后发送到当前工作区。省略 `send` 时，文本追加到草稿并切到 Chat。纯视图工作区会拒绝此调用。
- `window.yoke.theme` 提供 `mode`、`tokens` 和返回取消订阅函数的 `subscribe(fn)`。主题同步到 `document.documentElement.dataset.theme`、`colorScheme` 和完整 CSS 变量 `--yoke-background`、`--yoke-surface`、`--yoke-surface2`、`--yoke-text`、`--yoke-secondary`、`--yoke-muted`、`--yoke-border`、`--yoke-accent`、`--yoke-ok`、`--yoke-danger`、`--yoke-warn`。

`window.arteam` 是同一冻结对象的兼容别名。宿主的消息通道保存在运行时的私有闭包中。未捕获的脚本异常与 `unhandledrejection` 会上报宿主并渲染可关闭/一键重载的错误提示条，不破坏页面 DOM。

运行 `node --import tsx --test frontend/webview/tests/sandbox-browser.mjs`，可用无头 Edge 和 Firefox 检查绘图、DOM 事件、桥接和出站阻断。其他安装路径可通过 `YOKE_EDGE`、`YOKE_FIREFOX` 指定。

## 触发器与只读任务

```toml
[[triggers]]
id = "inspect-outage"
type = "probe_down"
probe = "service"
cooldown_sec = 60
max_concurrency = 1
gate = { script = "scripts/outage-gate.mjs", timeout_ms = 3000 }
worker = { script = "scripts/outage-worker.mjs", timeout_ms = 5000 }
```

`cron` 类型使用同名字段填写 UTC 五段表达式，支持范围、列表、步进及英文月名和星期名。`probe_down` 在首次观测为 down 或之后变为 down 时触发，`probe_change` 在已建立的 up/down 基线变动时触发。两种探针源都需要 `probe` 引用 `[[probes]]` 的 ID。

先执行 gate，输入包括 `triggerId`、`source`、`dryRun` 和 `config`。它在已有 Node 脚本权限模型中运行，可以读取批准快照与映射后的 `env_refs`，网络和文件写权限关闭。返回 `{ "trigger": false }` 时静默结束。返回 `{ "trigger": true, "summary": "…", "payload": {} }` 后进入只读任务。状态页与 `plugin_inspect` 显示最近一次门控、任务结果和冷却状态。登录的 Web 和 Android 客户端可以启用、停用或试跑门控。试跑执行同一 gate，跳过分析与投递。

`cooldown_sec` 必填，`max_concurrency` 默认 1，单项目同时最多运行四项触发器任务。每次开始时持久化冷却与占用状态。执行节点重启后按当前分钟继续调度，保留探针基线和手动开关，将中断任务标为 interrupted。已完成且尚未收到投递确认的结果可以重送。

只读任务从 `worker.script` 加载同步 JavaScript。文件声明 `analyze(input)` 并返回 `{ summary, payload? }`。输入包含门控结果、事件和批准配置。执行器创建独立 Worker 和限时、限内存的 QuickJS 实例，仅传递 JSON，结束即释放。分析使用确定性脚本，运行过程中无模型调用、文件、网络、环境变量或 MCP 工具。

默认把结构化结论作为系统消息送到项目 Lead。也可以设置 `target = { kind = "workspace", workspace_id = "…" }` 投递到同项目的工作区，或设置 `target = { kind = "widget", workspace_id = "…" }` 更新该工作区的 Web 应用。Web 应用从 `onPatch` 收到包含 `triggerId`、`summary` 和 `payload` 的数据。对于原生视图，给 Widget 目标附上 `node_id`，将摘要追加到指定的 `log_stream`。

## 角色问询

```toml
[roles.coordinator]
workspace_id = "lead"

[roles.analyst]
workspace_id = "replace-with-analyst-workspace-id"

[roles.analyst.queries.health]
from = ["coordinator"]
run = { script = "scripts/outage-worker.mjs" }
```

`workspace_id` 绑定项目内的调用方工作区，`"lead"` 指项目 Lead。`role_inquire` 接收 `{ role, query, input? }`。Center 从当前会话确定真实调用工作区，Node 根据已批准的角色声明检查 `from`，用同一只读执行器运行目标角色的查询，并返回结构化结论。角色规则使用通用声明，可以为每个角色配置不同的查询与调用方。
