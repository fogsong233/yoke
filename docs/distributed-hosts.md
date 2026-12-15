# 分布式执行

浏览器只打开中心地址。中心管理登录、消息、搜索、项目和看板。每台执行设备使用自己的文件系统、Git、CLI 登录、模型提供方和浏览器控制配置。Windows 和同机的 WSL 可以分别注册为两台设备。共用一个中心的设备应当属于同一个可信团队，中心仍沿用单用户面板。能登录面板的人可以在全部已注册设备上运行 Agent。不同用户需要独立的中心、数据目录和设备凭据。

打开对话后，侧栏显示该工作区所属设备的 CPU 使用率和内存用量。远端节点在连接时和之后每 10 秒上报 CPU 使用率、已用内存和总内存。中心只在内存中保留当前读数。节点离线或版本过旧、尚未提供读数时，侧栏隐藏这两项，仍可查看已知的账号和额度。

## Qoder CN

先升级所有执行设备，再在中心为工作区选择 Qoder CN。旧版执行器可能把无法识别的后端交给 Claude。使用执行设备已有的 Qoder CN CLI 登录，客户端和中心无需另行登录。仅使用已安装的 CLI 时可在安装 npm 依赖前设置 `QODER_SKIP_DOWNLOAD=1` 跳过 SDK 额外的运行时下载。侧栏按使用比例排序，包含有余额数据的 Qoder CN 账号。

新建和恢复的 Qoder 会话默认免审批，可用运行节点的系统账号权限编辑文件和执行命令。需要限制文件访问范围时，请为节点使用单独的受限账号。面板仍按会话分配工具，包含仅限主代理使用的工具时禁用 Agent 子代理。Windows 上如未设置 `MSYS2_PATH_TYPE`，Qoder 启动时会继承节点的 PATH。

## 启动角色

各进程用独立的 `AGENT_TEAM_BASE_DIR` 指向含 `config.toml` 的目录。角色或 `portable` 变更需重启对应进程。使用 Node.js 26 或更新版本，在源码根目录执行一次 `npm ci`，然后按角色构建。

- 纯中心运行 `npm run build:server` 和 `npm run start:server`。可单独复制 `dist/server/` 到目标机器，进入该目录直接运行 `npm start`。目录内包含面板和历史搜索进程，无需安装 Agent SDK。
- 纯执行设备运行 `npm run build:node` 和 `npm run start:node`。如果只复制 `dist/node/`，在目标机器进入该目录，先运行 `npm ci --omit=dev` 按包内锁文件安装平台依赖，再运行 `npm start`。按所用后端准备 CLI 和登录。
- 一体化运行 `npm run build` 和 `npm start`，仍从 `dist/server.js` 启动，支持下表全部组合。独立入口要求配置只启用对应角色，配置不匹配时会退出并提示。
- 两个独立包均构建完成后，在源码根目录运行 `npm run smoke:builds`，检查独立中心的登录、面板和便携设备回环连接。它使用临时配置和随机端口。

| server.enabled | node.enabled | 行为                                                   |
| -------------- | ------------ | ------------------------------------------------------ |
| true           | true         | 默认值，提供面板并直接调用本机执行器，也可接受远端设备 |
| true           | false        | 纯中心                                                 |
| false          | true         | 纯执行设备，主动连接中心，无需入站端口                 |
| false          | false        | 退出                                                   |

旧配置可继续使用。`[hosts.local]` 指定本机标签。远程设备用独立的 `[nodes.<id>]` 登记。不要将旧设备 ID 分配给另一台机器，工作区和会话始终绑定该 ID。

## 注册设备

1. 在可信终端为每台设备单独运行一次下列命令。第一行是保存在设备上的令牌，第二行是中心保存的 SHA-256 摘要。保持两端配置仅服务用户可读，避免把命令输出贴入聊天或日志。

```sh
node -e "const c=require('node:crypto'),t=c.randomBytes(32).toString('base64url'); console.log(t); console.log(c.createHash('sha256').update(t).digest('hex'))"
```

2. 在中心配置独立的登录密码和随机会话签名密钥。以下占位符需替换。

```toml
[server]
enabled = true

[node]
enabled = false

[auth]
username = "operator"
password = "REPLACE_WITH_RANDOM_PASSWORD"
session_secret = "REPLACE_WITH_RANDOM_SECRET"

[nodes.wsl]
label = "Ubuntu WSL"
token_sha256 = "REPLACE_WITH_SECOND_LINE"
```

3. 在 WSL 的独立配置目录写入以下内容。远端 Linux 或 Windows 可照此添加，替换 ID 和令牌。

```toml
[server]
enabled = false

[node]
enabled = true
id = "wsl"
url = "wss://panel.example.org/api/node"
# proxy = "http://127.0.0.1:7897"
token = "REPLACE_WITH_FIRST_LINE"

[projects]
model = "claude-opus-5-5"
```

设备连接 `wss://` 中心时优先使用 `[node].proxy` 指定的 HTTP 或 HTTPS 代理，修改后自动重连。未指定时读取节点进程的 `https_proxy` 或 `HTTPS_PROXY`，并遵守 `no_proxy` 或 `NO_PROXY`，没有代理时直连。显式配置优先于环境中的绕过列表。本机明文 `ws://` 始终直连。代理仅用于节点到中心的连接。Windows 原生进程不会继承 WSL 的环境变量，请填写从该进程可访问的地址。

4. 用 HTTPS 反向代理同时提供面板和 WebSocket。中心可设置 `AGENT_TEAM_HOST=127.0.0.1`，仅允许代理访问。以 Caddy 为例，域名指向中心并满足其证书签发条件时可使用下列配置。保留请求的 Host、Upgrade、Authorization 和 X-Agent-Node，关闭敏感请求头及正文日志。设备按默认 CA 验证证书，私有 CA 可用 `NODE_EXTRA_CA_CERTS` 指定。仅本机回环允许 `ws://127.0.0.1:9800/api/node`。跨机器即使在局域网内也使用 WSS。

```caddyfile
panel.example.org {
    reverse_proxy 127.0.0.1:9800
}
```

5. 中心热加载注册表，删除对应表或换掉摘要会断开旧连接。轮换时同步更新执行设备上的令牌。撤销连接不会终止设备上已运行的进程。若设备失陷，应在设备侧停止任务并轮换其本地凭据。

## 在工作区之间传文件

### 用户上传和下载

在 Files 打开目标工作区的目录，点 Upload 选择一个文件。上传结束后，目录自动刷新。预览一个文件时点 Download 保存到当前设备。浏览器可以取消进行中的传输，进入最终保存阶段后请等回执。Raw 和聊天图片仍走原有入口。

文件大小上限为 1 GiB。浏览器支持流式保存时直接写入所选文件，不支持时在内存里拼装，下载上限为 128 MiB。若保存对话框不可用，先检查浏览器是否支持该功能和页面是否使用 HTTPS。本机回环地址也可以使用。上传目标必须是工作区内已存在的目录。重名时先改名，原文件不会被覆盖。

### Agent 交付

项目 Lead 和开启 Report 的普通 Worker 可以用 `send_file` 给同项目其他可汇报的会话交付单个文件。对 Worker 说“把工作区里的 `out/report.pdf` 发给 Lead”，工具参数如下。

```json
{ "session_id": "lead", "path": "out/report.pdf" }
```

也可填写目标工作区 ID。源工作区由工具所属会话决定。使用以工作区为根的相对路径，Windows 路径也用 `/` 分隔。文件写入接收方工作区的 `.agent-team/inbox/<UUID>/report.pdf`。返回值包含接收路径、大小和 SHA-256。接收方看到一条系统通知，不会自动启动模型或执行该文件。需要对方继续处理时，可在下一条任务消息中引用回执里的路径。

仅同项目且双方都具备权限时才能发送。关闭 Report、隔离、归档和跨项目的会话不能收发。不同设备的 Worker 可以在中心管理的同一项目中互发。便携库的项目和成员归所属 Node 管理，不能因为接在同一个中心就跨库发送。用户仍可通过 Files 下载后上传到另一个库。

### 传输和失败处理

普通中心和 Cloudflare 共用 `POST /api/transfer?ws=<工作区 ID>`，只接受登录态允许的同源 JSON 请求。中心根据工作区选择设备和目录，打开文件后协商 WebRTC。每条连接只绑定一个文件句柄。Agent 跨设备传输仍由中心逐块检查双方项目权限，中心只收偏移量、校验值等控制信息。同一 Node 内交付直接读写本机文件。文件内容不会加入模型上下文、对话记录或 CF SQLite。

Files 的进度区用 P2P 表示直连，用 TURN 表示中转。直连时两端可能互相看到网络地址。文件通过有序可靠的 DataChannel 传输，每次确认一个 256 KiB 块，拆为最长 16 KiB 的二进制帧。若直连断开，两端可在本次传输中通过 TURN 重试最后一个未确认块，接收方不会重复写入。设备或浏览器缺少 WebRTC 时使用中心分块通道，设备需要已支持 transfer RPC。更旧的设备请先升级。文件预览、Raw 下载和聊天附件仍走原接口。

在 Files 中选中工作区内的文件并点 Download。校验通过后打开 Settings → P2P，选择同一工作区查看本标签页最近一次成功传输的路径、文件大小、用时和平均速度。后续 WebRTC 连接或传输失败时显示本次失败状态。用时从获取句柄后开始，包含建立连接与浏览器写入。浏览器提供 ICE 统计时还会显示最后所用路径的往返延迟。设备在线只说明控制连接可用。关闭传输后不维持 WebRTC 连接，刷新页面会清除这些指标。

### 直连与 TURN 配置

在中心进程的环境变量或 Cloudflare Worker 的绑定中设置。Node 和浏览器不需要持有长期密钥。

- 直连默认使用 `stun:stun.cloudflare.com:3478` 发现公网映射。`AGENT_TEAM_STUN` 可指定逗号分隔的 STUN 地址，设为空字符串可禁用外部 STUN。
- 选用 [Cloudflare Realtime TURN](https://developers.cloudflare.com/realtime/turn/generate-credentials/) 时，用中心的 `TURN_KEY_ID` 和专用密钥 `TURN_KEY_API_TOKEN` 申请短期凭据。长期密钥应写入 Worker Secret 或由本机进程管理器提供。部署令牌不能代替 TURN 密钥。
- 自建 [coturn](https://github.com/coturn/coturn/wiki/turnserver) 可启用共享密钥认证，设置 `TURN_URLS` 和 `TURN_SECRET`。前者可用 `turn:relay.example.com:3478?transport=udp,turns:relay.example.com:443?transport=tcp`。两组配置都齐全时优先用自建服务。
- 直连失败才尝试中转，未配置 TURN 会明确报错。传输中若连续三个块耗时过长或吞吐偏低，会额外测量往返延迟和吞吐。直连往返超过 250 ms 或实测速率低于 512 KiB/s 时才试探 TURN，确认关键指标明显改善后切换。每次传输最多四次质量比较，间隔至少 30 秒。中转凭据有效一小时，试探和实际中转都会使用中转流量。

### 文件落盘

接收端核对长度和 SHA-256 后，用硬链接原子发布文件。目标文件系统需要支持硬链接。失败或取消会清理临时文件。连接意外中断后，仍运行的 Node 最多保留闲置传输两分钟。若进程被强制终止，目标目录可能残留私有的 `.transfer-*` 暂存目录。首版不支持断点续传。若在最后提交时断线或权限变化，文件可能已落盘但没有收到回执，先核对目标目录再重试。升级时请同步更新前端、中心及两端 Node。

## 随设备切换中心

如果工作区属于设备，在上面的纯执行设备配置中加入 `[node]` 下的 `portable = true`。用原数据目录和原系统用户启动，保留模型 CLI 的登录和会话目录。把原本机面板切成设备前，备份 `.agent-team/cache`、`.agent-team/projects`、`uploads` 和配置，等运行中的任务结束再停止旧进程。两个进程不能同时写同一份数据。

设备在本机管理工作区、消息、附件、项目和看板，不监听面板端口。连接中心时只同步列表和看板。打开会话、展开工具详情或查看图片时才读取内容。两个中心分别缓存已读页面，再次请求时设备按内容摘要校验。流式页面和排队状态会继续变化。离线时能阅读已缓存的页面，操作、搜索和未缓存的内容需要设备在线。每个中心的页面缓存总预算为 128 MiB，单条上限为 20 MiB，达到上限时先淘汰旧项。

在另一个可信中心登记设备，使用独立的令牌，一次性替换配置文件中的 `node.url`、`node.token` 和必要时的 `node.id`。设备会断开旧连接再连新中心，本机的 Agent 继续运行。切回时使用原中心的配置。一次只连接一个中心。原中心仍保留已读副本，换中心不会撤销原中心用户对这些副本的访问权。只连接可信的私有中心。

原有中心管理的工作区仍由该中心保存。新建在可插拔设备上的本机项目由该设备管理成员；涉及多机派工的项目沿用下方的中心管理模式。原本机服务里的其他设备记录不会随本机目录一起发布。

## 中心管理的工作区

- 远端设置保存途中断线或超时时，中心停止重发，浏览器保留草稿并提示结果未知。设备可能已经写入。先复制需要保留的编辑，再用 Reload 重新读取，核对后再决定是否修改。没有设备或设备全部离线时，仍可在中心的 Appearance 页面修改浏览器外观。

- 新建工作区时选择在线设备，目录补全和目录校验在该设备执行。相同的路径可以属于不同设备。设备离线时仍可查看历史、搜索、阅读看板、排队和取消消息。文件与 Git 操作需等待设备在线。
- Lead 用 `project_status` 查看设备，调用 `start_session` 时可传入 `{"title":"Linux tests","host_id":"wsl","cwd":"/home/dev/repo","task":"Run the unit tests"}`。省略设备时继承项目设备，跨设备需要目标设备上的绝对目录或家目录路径。共享目标、问题和笔记，远端通过 `project_notes` 访问中心 Markdown 笔记。代码、分支和未提交改动通过 Git 等方式自行同步。
- Settings 里的 Center 管理登录、归档和上传来源。设备配置管理项目默认模型、账号、提供方和浏览器控制。保存远端新密钥时内容经中心转发给设备，已有值只显示是否设置。节点连接令牌只在本地配置文件管理。界面外观偏好独立于设备。
- 连接由设备发起，中心推送指令。心跳失效后设备退避重连。双方在内存中保留尚未确认的有序帧，核对进程标识与序号后补发，重复帧不会再次执行。普通网络中断期间已启动的 Agent 继续执行，依赖中心的工具调用等待重连。较长中断会占用设备内存。进程重启会失去内存缓冲，中心从历史恢复会话与排队消息，未确认的执行需检查工作目录和历史后再决定是否重试。服务不保证进程崩溃时的精确一次执行。
