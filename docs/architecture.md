# 项目结构与依赖

部署和使用见[设备与工作台](device-workbench.md)。修改代码时，先按功能找到入口，再看它属于哪个运行环境。

## 按角色放置逻辑

- **共享运行时**放在 [wire/rust](../wire/rust/README.md)。Rust 处理设备注册与重连、消息确认与重放、Agent 回合、文件读写与发布、窗口回执和 WebRTC 分帧的状态转移。两端用[同一份事件序列](../wire/rust/scenarios.json)校验行为。路径选择和工作区候选排序也由这里提供。桌面 Node、Web 和中心加载 Wasm，Android 编译同一份 Rust 并用 JNI 调用。
- **执行节点**在 [node/src/execution.ts](../node/src/execution.ts) 和 Android 的 [CenterConnection.kt](../frontend/android/app/src/main/java/fogsong/yoke/core/CenterConnection.kt) 接入各自的 WebSocket、事件循环和系统电源状态。设备负责真实的文件句柄、RTC、浏览器、投屏和输入。原生系统授权由本机处理。
- **中心**在 [server/core](../server/core/) 集中处理权限、资源、项目、会话和调度。两个部署环境分别实现登录、套接字、存储和生命周期。[PanelClients](../server/core/panel-clients.ts) 统一绑定在线客户端、可用权限、授权变更通知、插件确认、画面、搜索与设备资料库。
- **控制端**处理展示和本地交互。Web 与 Android 各自保存界面状态，无权代替中心批准跨设备操作。同一台手机可以同时充当控制端和执行节点。
- **Agent 调度**由中心按执行后端分配启动时间。独立 Avionics 实例还能按会话和驱动分配并发名额。测量方法见[多 Agent 调度与上下文开销](agent-performance.md)。

## 桌面客户端与媒体通道

[Yoke Desktop](desktop.md) 的 [Tauri 壳](../frontend/desktop/src-tauri/src/)只管理本机设置、托盘、更新、子进程和窗口。受信任的设置窗口启动[随包 Node 进程](../scripts/desktop/sidecar.ts)，Studio 使用中心提供的网页。设备身份、连接和重放仍由同一执行节点和共享 Rust 核心处理。无头节点无需安装桌面壳。

本地进程共用[配置定位](../server/local/config/storage.ts)与 [Rust 选择规则](../wire/rust/src/storage.rs)。宿主向内核传入候选位置的可用性，文件内容与凭证留在本机。桌面和安装器调用同一套[随包命令](../scripts/runtime/cli.ts)，Windows 节点管理器读取同一构建中的 `storage.js`。引导文件只含绝对路径 `config_path`。选定配置后先解析 `[storage]`，再在数据目录获取[进程锁](../server/local/platform/instance.ts)，复核路径后启动。运行期间的文件监视、设置更新和私有文件检查绑定原配置。切换目录需要停机。[迁移](../scripts/runtime/migrate.ts)锁住源和目标，校验每个文件，最后提交配置。默认卸载保留引导和数据。操作步骤见[安装指南](install.md)。

[桌面控制](desktop-control.md)复用中心的画面权限与租约。中心确认观看关系后，[节点](../node/src/surface/live.ts)按观看者、连接和通道绑定媒体任务。[控制端](../frontend/webview/src/transport/desktop-video.ts)在高优先级控制通道协商单条接收视频轨。[原生程序](../node/desktop-native/)从系统采集画面，经 FFmpeg 编码后通过独立的 WebRTC 连接发送视频，连续帧不经过 Node 或 WebView 的消息桥。输入通过控制通道提交，文件和一般设备事件继续使用各自的既有通道。撤销观看会取消该观看者的媒体任务，撤销控制会让对应的输入租约失效。

## 按功能找代码

| 需要改什么             | 入口                                                                                                                                           | 职责边界                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Agent 后端和模型       | [avionics/src](../avionics/src/)、[node/src/session](../node/src/session/)                                                                     | Avionics 适配各家驱动，Node 注入面板工具、权限和展示信息                                                                                |
| 消息和协议             | [wire/src/protocol](../wire/src/protocol/)                                                                                                     | 设备连接、会话事件、文件、Git、画面与授权的数据契约                                                                                     |
| 项目和工作区           | [server/core/project](../server/core/project/)、[server/core/workspace](../server/core/workspace/)                                             | 项目管理多设备目录、成员、派工和看板，工作区聚合会话事件并维护历史                                                                      |
| 设备与浏览器控制       | [server/core/surface](../server/core/surface/)、[node/src/surface](../node/src/surface/)                                                       | 中心路由和委派，节点管理资源、控制租约和媒体。具体操作由 [browser](../node/src/browser/) 和 [desktop](../node/src/desktop/) 驱动实现    |
| 权限与审批             | [server/core/permissions](../server/core/permissions/)、[project/tool-permissions.ts](../server/core/project/tool-permissions.ts)              | 中心负责策略和临时授权。项目层把每次调用映射到发起者、目标设备与操作                                                                    |
| 连接和传输             | [wire/src/transport](../wire/src/transport/)、[server/core/transport](../server/core/transport/)、[node/src/transport](../node/src/transport/) | Wire 提供协议和连接池。中心核对身份、转发信令，节点提供原生 WebRTC                                                                      |
| 文件和搜索             | [server/core/transfer](../server/core/transfer/)、[server/core/search](../server/core/search/)、[node/src/transfer](../node/src/transfer/)     | 中心协调授权、搜索、复制与 HTTP 请求，设备打开文件、校验和写盘                                                                          |
| Web 工作台             | [frontend/webview/src](../frontend/webview/src/)、[Studio 目录说明](../frontend/webview/README.md)                                             | `studio/` 编排项目、跟随和导航，`layout/` 管理统一面板与标签分组，`panels/`、`chat/` 和 `usage/` 渲染内容，`ui/` 提供设计变量和共用控件 |
| Android 控制端与执行端 | [fogsong.yoke](../frontend/android/app/src/main/java/fogsong/yoke/)、[Android 目录说明](../frontend/android/README.md)                         | `ui/screens/` 放工作台和审批界面，`runtime/` 执行本机任务，`surface/` 提供投屏和 WebRTC，`control/` 对接系统控制与授权                  |

## 运行入口与依赖

| 运行方式        | 入口                                                                                                                                                                                     | 组装方式                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 合并包          | [scripts/start-combined.ts](../scripts/start-combined.ts)                                                                                                                                | 按配置选择角色，`scripts/local-center.ts` 向本地中心提供执行节点的工厂                              |
| 独立执行节点    | [scripts/start-node.ts](../scripts/start-node.ts)                                                                                                                                        | `scripts/device-runtime.ts` 为 `node/src/execution.ts` 装配文件、仓库、便携工作区和 SQLite 历史服务 |
| 独立本地中心    | [server/local/start.ts](../server/local/start.ts)                                                                                                                                        | HTTP、WebSocket、身份认证、设备注册、`config.toml`、本机文件和 SQLite                               |
| Cloudflare 中心 | [server/cloudflare/worker.ts](../server/cloudflare/worker.ts)                                                                                                                            | Worker 请求、Durable Object、WebSocket 休眠和持久化                                                 |
| Web             | [frontend/webview/src/main.tsx](../frontend/webview/src/main.tsx)                                                                                                                        | React 客户端与中心通信，按需与设备建立直连                                                          |
| Android         | [MainActivity.kt](../frontend/android/app/src/main/java/fogsong/yoke/MainActivity.kt)、[AndroidNodeService.kt](../frontend/android/app/src/main/java/fogsong/yoke/AndroidNodeService.kt) | 客户端界面和执行节点服务由 Gradle 独立构建                                                          |

`avionics` 和 `wire` 各自独立。Node 使用 `avionics`、`avionics/compat` 和 Wire。两个中心和 Web 都依赖 Wire。Wire 通过 Web API、Zod 和内置 Wasm 在多个环境运行，宿主负责套接字和 WebRTC 实现。跨包组装在 `scripts/` 完成，独立中心和执行节点在各自入口检查角色配置。

新应用统一通过 `createAvionics()` 按模型打开或恢复会话，使用 `session.dispatch()` 派发回合。ACP 服务端也使用该入口。调度器管理排队和名额，驱动提供后台任务、唤醒及用量，回合句柄按调用 ID 和子 Agent 层级维护工具状态。ACP 和独立 agy 共享交互审批，审批结果只对当前请求有效。项目工具授权仍由中心判断。

Node 的 `LocalHost` 通过 `createNativeHost()` 复用同一套原生驱动注册和恢复逻辑。`node/src/session/panel-sessions.ts` 提供项目特有的展示、任务和模型适配。原生宿主保留图片、动态工具和唤醒事件，由中心统一排队。独立应用消费的原始工具数据只在库内传递，不进入面板的 Wire 事件。新增后端先在 Avionics 声明能力并实现适配，调用方无需复制创建和恢复分支。

两个中心共用 [ServerCore](../server/core/center.ts)，负责初始状态、设备资料库合并、断线恢复和远端 Git 扫描。`remote.ts` 代理远端会话，`libraries.ts` 路由设备资料库请求。本地适配器提供 Git、文件监听和 TOML 存储，Cloudflare 适配器保存项目数据并把仓库请求交给目标节点。

### 模型用量与指纹

Avionics 从回合结束帧提取模型用量。账本按回合 ID 去重，保留实际模型、请求模型及完成时的项目归属。普通输入、缓存读取和缓存写入是三个互斥口径。推理 Token 单独展示，已包含在输出口径的推理 Token 不重复计价。零值与缺失值分别保留。agy 的 ACP 响应可能合计多个后台唤醒，账本标记这条记录的范围。Qoder 归档录制里有 credits 但用量全零的回合标为未上报。

本地中心和便携节点的账本放在 `history.db`。Cloudflare 中心管理的会话放在 Durable Object SQLite。执行远程会话的节点先将用量写入所属中心的待同步队列，收到中心写入回执后移除。中心查询便携节点时合并其聚合结果，离线的节点在响应中单列。查询使用 UTC 日历日，今日按小时分桶，近 7 日和近 30 日按天分桶。图表、分模型汇总与最近 100 个回合共用账本。旧会话中没有回合账单的部分无从补录。

[参考单价目录](../server/core/usage/prices.ts)保存版本和来源。金额使用美元和每百万 Token 的标准 API 参考单价，使用短上下文和最短缓存写入期限的档位。订阅会话沿用 API 等价估算。名为 `usage_pricing` 的 TOML 配置支持模型、已配置的中转服务商、驱动和参考目录服务商覆盖。便携会话使用所属设备配置。中心自有的远程会话保留用量上报时的设备覆盖，中心配置中的覆盖优先。未覆盖或未上报的分项在结果中保留缺失状态。

被动指纹来自现有回合的结构证据。主动检测只响应面板所有者的明确请求。若配置 `model_probes`，执行设备向指定端点发送一条结构检查请求，限制 64 个输出 Token 和 10 秒执行时间。其他模型走 Dubias。执行设备默认并行打开三个隔离 Harness 会话，使用模型声明的最低推理档位。每轮有独立预算，总预算到期后仍将已完成的样本交给 Dubias。评分遵循请求的严格模式。

执行设备以 `runId` 报告检测和指纹库下载进度。便携工作区跨设备执行时，中心校验会话归属并转发给资料库拥有者，资料库在中继前清理诊断字段。中心仅向发起请求的 WebSocket 发送携带 `requestId` 的进度，终态单独返回。取消、断线和设备关闭会撤销请求。指纹库下载优先使用适用的 Harness 代理或通用代理，并可回退到节点代理。配置格式见 [config.example.toml](../config.example.toml)。

## Studio 的状态边界

- [服务端状态](../frontend/webview/src/state/)接收中心快照和增量事件，[控制器](../frontend/webview/src/core/controllers/)组织工作区、会话与资源操作。重连、回合结束或手动刷新时继续展示已有数据。`state/reconcile.ts` 复用未变的记录，`panels/fileResources.ts` 跟踪目录与 Git 刷新。树节点和会话行保持稳定的标识，已有列表的展开、选中与滚动位置随之保留。
- [布局引擎](../frontend/webview/src/layout/)用分割树描述面板内的标签组。`geometry.ts` 计算各组位置，空间不足时把所有标签放到一条可滚动的标签栏中，保留分屏结构。工作区视角与各 Agent 视角分别保存布局。项目、文件、Git 变更和会话四个面板可独立移动与合并，位置、尺寸和显隐随项目切换保留。打开的会话和资源按项目隔离。草稿按工作区保存，图片存入 IndexedDB。
- [布局菜单中的跟随功能](../frontend/webview/src/studio/Follow.tsx)让用户跟随 Agent 当前关注的资源。布局只持久化可校验的标签引用和布局参数。跟随、恢复标签都不会授予输入权限。`devices/` 提供设备入口，`surface/` 协调画面订阅和接管，`permissions/` 处理权限界面。`transport/` 按设备复用 WebRTC 连接，`transfer/` 管理文件收发与续传。

每个可见聊天窗向 `useSessionController` 登记会话。连接代次、设备重连次数或缓存失效时补拉最新页，同一代次内的重复挂载和焦点切换共用请求。

[阅读器](../frontend/webview/src/panels/reading.ts)按视角和标签保留正文、滚动和选区。组内换标签、离开项目后回访会静默校验。通过标签栏、文件树或变更列表显式激活标签时，[画布](../frontend/webview/src/layout/Canvas.tsx)根据上一次实际显示的面板判断目标是否被隐藏。隐藏目标先失效再用缓存展示，等待新响应。单纯最大化、改变窗口宽度或切换跟随视角不会使内容失效。[预览资源](../frontend/webview/src/panels/fileResources.ts)只允许引用当前版本已校验的行，手动刷新和重连也遵守这一规则。相同内容保留选区，变化时清除选区。临时失败时显示缓存和重试入口，授权失效时丢弃正文。

运行 [Studio 浏览器检查](../frontend/webview/README.md#checks)可在独立的回环地址验证深浅主题、宽窄布局、刷新时的节点稳定性和沙盒边界。系统授权、实机接管与交还、跨设备断点续传另用测试设备核验。跨平台门禁、回放和验收见[测试指南](testing.md)。

## 从 Agent 调用到设备执行

1. [项目管理器](../server/core/project/manager.ts) 按角色和工作区选择工具，`project/tool-permissions.ts` 绑定具体 Agent，调用时解析目标。项目角色和隔离条件决定可用工具的上限。
2. [共享权限定义](../wire/src/protocol/permissions.ts) 提供规则标识和范围匹配。`permissions/policy.ts` 合并规则并检查版本，`permissions/service.ts` 处理申请、超时、临时批准与撤销。`permissions/tool-access.ts` 为一次异步工具调用保留其校验条件。持久化只保存策略。
3. 对设备画面，`surface/sessions.ts` 管理客户端连接，`surface/router.ts` 管理订阅和租约，`surface/delegate.ts` 把一次委派绑定到指定 Agent。节点的 `surface/devices.ts` 按资源 ID 分派，`surface/live.ts` 装配驱动，`surface/manager.ts` 协调观察、输入和接管，`surface/media.ts` 发送画面。
4. 对文件查找，`search/tasks.ts` 协调一次授权，`search/delegate.ts` 绑定搜索工具，`search/device.ts` 维护各设备进度。文件内容传输单独走 `transfer/`。

浏览器运行在目标节点，控制端显示同一页面。桌面和手机还需目标系统授权。具体流程见[浏览器](browser-control.md)、[桌面控制](desktop-control.md)和[权限管理](device-workbench.md#管理权限)。

### 设备画面的状态归属

| 责任       | 状态持有者                                                                                | 边界和确认                                                                                                                                                        |
| ---------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 授权与租约 | 中心 `surface/router.ts`、`permissions/`                                                  | 校验观看与控制资格，向执行端发放、释放租约。设备仍执行系统授权检查，可随时停止共享。移除观看者、释放控制和停用整个设备能力是三个独立操作。                        |
| 连接       | `wire/src/transport/` 和两端的 WebRTC 适配器                                              | 主体使用 `PeerOwner {kind, id}`，校验类别和标识。连接池选择直连或 TURN，报告连接关闭、单通道丢失、容量不足等类型化结果。错误文案只用于展示。                      |
| 媒体       | [VideoHandshake](../wire/rust/src/video.rs)、[MediaRecovery](../wire/rust/src/surface.rs) | LAN、Direct 和 TURN 候选并行拨号。控制端确认尺寸兼容的可显示帧后提交 `VIDEO_FRAME` 并回收其余连接。拒绝授权立即结束。全部媒体候选失败时使用按往返耗时节流的快照。 |
| 输入排序   | 每份人工租约的 [InputSender 和 InputOrder](../wire/rust/src/surface.rs)                   | 发送窗口受已完成序号限制。执行端保留原始画面代次，按序出队后重验，已过期的输入也结清序号。撤权立即清空队列。                                                      |
| 界面       | Studio 的 `surface/useLiveSurface.ts`、Android 的 `SurfaceScreen` 和桌面引导              | 显示连接、画面、授权以及运行时回执。桌面停用通过 `desktop_access` 请求和对应编号的回执完成。保存设置失败与运行时拒绝分别展示。                                    |

适配器将浏览器、Android 和节点的系统回调转换为事件。共享内核只接收数值和已校验的字段，文件、回调、视频帧和输入正文留在各端。[同一组场景](../wire/rust/scenarios.json)在 Wasm 和 JNI 回放拒绝、首帧失败、断线、恢复、乱序与撤权。部署时中心、节点和客户端需一同升级。每次客户端发起 `surface_watch` 都要提供独立的 `requestId`，输入必须携带序号，主体使用结构化类型。

无论输入经由中心还是点对点连接，设备都通过中心发送 `surface_input_receipt`。中心核对设备、画面和租约，只把回执交给持有该租约的控制端。Web 和 Android 的 `InputWindow` 只保存待发送的负载和定时器，由 Rust 决定何时放行下一条。驱动完成、画幅过期和执行失败分别回报 `applied`、`stale` 和 `failed`。窗口违规回报 `reset`，收不到回执时控制端主动释放租约。详见[桌面输入与视频恢复](desktop-control.md)。

## WebRTC 和文件传输

[传输错误契约](../wire/src/protocol/failure.ts)区分 `TransferFailure` 和 `PeerFailure`。设备 RPC 携带受限的 `code` 字段。[中心](../server/core/transfer/http.ts)和 [Web](../wire/src/transport/route.ts)共用 HTTP 映射。带错误码的响应只有在状态与可恢复的连接错误一致时才能触发换路。401、403 立即拒绝，409 和 410 均停止换路。410 遇到冲突的连接错误时按过期处理，明确的校验和失败仍按原错误展示。错误文案只供展示。Android 和中心校验[同一组错误样例](../wire/tests/device-failures.json)。

Web 和 Android 在对等传输时遇到空响应体或读取中断，会调用 [Rust 的 `retryEmptyHttp`](../wire/rust/src/routing.rs)。仅 502、503、504 允许按现有路由恢复。直连失败可尝试 TURN，后续仍受续传能力和仅限对等传输等条件约束。网关故障不作废其他通道复用的连接。完整收到的非空响应若缺少错误码、错误码未知或内容无法解析，则停止换路。

Node 在 [transport/device-pool.ts](../node/src/transport/device-pool.ts) 按设备会话共享连接池。Web 在 [transport/browser-peer-pool.ts](../frontend/webview/src/transport/browser-peer-pool.ts) 管理预连接。画面与文件可以使用同一连接，分别验证权限、建立通道和释放资源。桌面和 Android 优先使用原生视频轨，浏览器通过 DataChannel 发送 CDP 画面。

- **连接复用**。Wire 的 `pool.ts`、`multiplex.ts` 和 `device-pool.ts` 管理长连接。每个文件使用独立的有序 DataChannel。接收方安装处理器后才确认通道绑定，取消文件传输只关闭对应通道。节点之间任一方都能在已建连接上发起新通道。
- **身份和信令**。中心的 `transport/browser-access.ts` 根据登录会话、页面标识和设备区分调用者，`transport/browser-peers.ts` 处理同源 `/api/peer`。浏览器通过 `X-Agent-Team-Peer-Client` 标识页面，同一设备的工作区可以复用连接。授权时仍检查会话、工作区、设备和文件句柄。Basic 认证及开放面板沿用各自的共享访问条件。支持连接池的节点声明 `peerPool: 1` 并接收 `peer_pool` 信令。
- **路由**。优先直连。直连失败或活动传输在 SDP 准备好后等待直连检查达 900 毫秒时尝试 TURN。只有胜出的连接绑定传输。TURN 失败后直连检查仍可继续，空闲预连接不会触发这场竞速。中心按配置创建 `iceProvider`，长期密钥留在中心，端点获得短期凭据。纯中心和 Worker 不加载原生 RTC 库。
- **回收**。中继连接空闲 25 秒、设备直连空闲 10 分钟后释放。两次传输之间可以保留中继并用 300 毫秒尝试恢复直连。浏览器通道连续 20 秒未续授权时节点会回收它。
- **文件收发**。Web 的 `transfer/file-transfer.ts` 管理收发和进度，`transport/peer-transfer.ts` 处理点对点连接。中心的 `transfer/http.ts` 处理 HTTP，`transfer/copy.ts` 和 `transfer/peer-copy.ts` 协调设备间复制。节点的 `transfer/endpoint.ts` 管理文件句柄，`transfer/file-peer.ts` 处理数据块。发送前重新核验权限，处理丢失回执后的重复块、偏移量和校验和。支持窗口的端点可同时发送四个 256 KiB 块，链路中断后可在同一有效授权下从已确认位置继续。

单次连接模式使用 [wire/src/transport](../wire/src/transport/) 的三个入口。中心在 `center.ts` 通过 `negotiation` 校验信令，`negotiate` 处理客户端协商，`connectPeers` 协调两台设备的授权、探测、回退和清理。发起方在 `client.ts` 向 `connectClient` 提供 RTC 工厂、会话 ID、取消信号和请求回调。执行节点在 `session.ts` 为每个授权句柄创建 `PeerSession`，通过 `node/src/transport/rtc.ts` 加载原生实现。TURN 配置见[分布式设备](distributed-hosts.md)。

## 便携工作区和平台代码

独立节点拥有便携工作区、消息、看板、笔记和上传文件。中心按记录归属缓存和转发请求，并向在线资料库提供已认证的执行设备。每个工作区记录它的执行设备，跨设备 Worker 的会话事件和用量回传资料库持久化。切换中心仍使用原资料库，远端执行记录绑定到创建时的中心和设备。重新连回该中心时才恢复远端执行。

`server/local/library/source.ts` 校验请求并筛选响应，`Library` 通过 `server/local/workspace/local.ts` 管理项目、历史和工作区生命周期。`LibraryExecution` 核对资料库、工作区、Agent 和执行设备后转发会话与文件操作。设备注册、屏幕租约和人类授权由中心管理。Git 轮询跟随中心订阅，断线时本机工作区仍可运行。

[Avionics](../avionics/README.md) 的驱动共用 ACP、MCP 和更新模块。子进程、进程组和 IPC 地址归 `avionics/src/platform/`。Windows 使用 MSYS 进程组握手，Linux 通过 `/proc` 识别进程组。`avionics/src/harness/` 根据节点配置解析启动来源、注册自定义 ACP，并通过槽存储管理受管制品。`server/local/platform/` 管理私有文件权限和 MSYS 路径，`node/src/platform/` 负责 WSL 浏览器发现。

## 改完后怎么验证

| 改动                     | 命令                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| 共享运行时               | `cargo test --manifest-path wire/rust/Cargo.toml`、`npm run build:kernel`、`npm run test -w wire` |
| 模块边界和打包依赖       | `npm run test -w server -- tests/architecture.test.ts`                                            |
| 类型、跨包引用、代码风格 | `npm run check`                                                                                   |
| 五个 npm 工作区          | `npm test`                                                                                        |
| 执行节点和录制回放       | `npm run test -w node -- --maxWorkers=1`                                                          |
| 驱动模型目录             | `npm run sync:wire-models` 后运行 Node 测试，对比 `avionics/models`                               |
| 三种发行包和互联         | 依次运行 `npm run build`、`npm run build:server`、`npm run build:node`、`npm run smoke:builds`    |
| Cloudflare 预构建和测试  | `npm run cf:verify`，部署另见 [Cloudflare 说明](../server/cloudflare/README.md)                   |

`npm run check`、`npm run build` 和 `npm run build:node` 会重建 `avionics/dist/`。在同一工作树中依次执行这些命令和 `npm test`，避免测试读到尚未生成的驱动。

[架构测试](../server/tests/architecture.test.ts) 同时检查源码导入、类型依赖和 esbuild 产物。两个中心共享权限与设备路由，节点画面与文件传输可以独立加载，纯策略计算可以脱离项目和存储运行。Android 的独立构建与验证见 [Android 说明](../frontend/android/README.md)。
