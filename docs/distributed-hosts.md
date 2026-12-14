# 分布式执行

浏览器只打开中心地址。中心管理登录、消息、搜索、项目和看板。每台执行设备使用自己的文件系统、Git、CLI 登录、模型提供方和浏览器控制配置。Windows 和同机的 WSL 可以分别注册为两台设备。共用一个中心的设备应当属于同一个可信团队，中心仍沿用单用户面板。能登录面板的人可以在全部已注册设备上运行 Agent。不同用户需要独立的中心、数据目录和设备凭据。

## 启动角色

每个进程用自己的 `AGENT_TEAM_BASE_DIR` 指向含 `config.toml` 的目录。使用 Node 26 或更新版本，运行同一版本构建产物中的 `node dist/server.js`。中心部署还需 `history-worker.js` 和 `webview/`。纯中心运行时无需执行端 CLI。执行设备按所用后端准备依赖和登录。角色或 `portable` 变更需重新启动对应进程。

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
token = "REPLACE_WITH_FIRST_LINE"

[projects]
model = "claude-opus-5-5"
```

4. 用 HTTPS 反向代理同时提供面板和 WebSocket。中心可设置 `AGENT_TEAM_HOST=127.0.0.1`，仅允许代理访问。以 Caddy 为例，域名指向中心并满足其证书签发条件时可使用下列配置。保留请求的 Host、Upgrade、Authorization 和 X-Agent-Node，关闭敏感请求头及正文日志。设备按默认 CA 验证证书，私有 CA 可用 `NODE_EXTRA_CA_CERTS` 指定。仅本机回环允许 `ws://127.0.0.1:9800/api/node`。跨机器即使在局域网内也使用 WSS。

```caddyfile
panel.example.org {
    reverse_proxy 127.0.0.1:9800
}
```

5. 中心热加载注册表，删除对应表或换掉摘要会断开旧连接。轮换时同步更新执行设备上的令牌。撤销连接不会终止设备上已运行的进程。若设备失陷，应在设备侧停止任务并轮换其本地凭据。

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
