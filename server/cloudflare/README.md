# Cloudflare 单用户中心

设备可启用 [本机工作区与按需缓存](../../docs/distributed-hosts.md#随设备切换中心)。换中心后会话仍保存在设备上。中心只存目录、看板和请求过的页面，旧中心管理的会话仍按原方式恢复。

浏览器打开站点根路径，Worker 认证后提供现有静态界面，并把两个方向的 WebSocket 交给同一个 Center Durable Object。执行设备主动连入 `/api/node`。中心不安装模型 CLI。设备凭据和模型登录保存在各自设备，消息、工具输出和文件预览会经过中心。Files 上传下载与跨设备 Agent 交付优先通过 WebRTC 直连。要在直连失败时自动中转，请参阅[直连与 TURN 配置](../../docs/distributed-hosts.md#直连与-turn-配置)。

Center 在独立的 Durable Object SQLite 中保存工作区、设备绑定、成员、会话状态和消息。不会导入单机数据。中心重启后，已取消的消息和已删除的工作区不会恢复。未发出的队列等原设备上线，发送后没有最终结果的回复标记为错误，请到设备核对结果，中心不会自动重发。流式输出按检查点保存，异常重启可能丢失末尾片段。历史按需分页，工具和子代理事件按消息读取。参见[历史与恢复](HISTORY.md)。消息和工具输出可能含敏感内容，请避免在会话中输入凭据。

浏览器连接支持休眠。设备在线时中心保持运行，断开后保留 30 秒的重连时间。超时仍未重连时，中心会在 Worker 日志里记录设备 ID 和断线告警。设备进程重启、中心被强制回收或超过重连时间时，进行中的调用仍可能被打断。长连接期间可能消耗持续运行额度，静态请求也经过 Worker。部署前核对账号限额。

中心支持跨设备派工、Report、归档与恢复、离线排队与取消、文件预览、Git 差异和设备设置。看板、问题编号、目标和共享笔记按项目保存在独立 SQLite 表中。首次升级从已有 Lead 恢复项目身份，保留独立工作区。发现身份冲突时会停止加载，请核对备份和 Lead 绑定。

- 登录站点根路径，在设置里点 Sign out 可退出。会话有效期 8 小时，退出会断开共用该会话的标签页。详见[面板登录](AUTH.md)。外观和草稿保存在浏览器里，账号及额度由所选设备提供。
- 可发送和预览[图片附件](UPLOADS.md)，通过已连接的项目设备打开编辑器。共享笔记由中心提供。历史工具支持文本检索、RE2 正则及授权会话范围内的只读单表查询，具体语法和限制见[历史查询](HISTORY.md#托管中心的历史查询)。
- 浏览器收到发送回执后清理对应草稿。确认表示中心已保存，离线排队也会确认。断线或超时请核对历史，再手动重试。相同工作区的同一未确认请求可以在 7 天内复用发送标识，中心将回执摘要保存至少 8 天。更改正文、收件人、引用或图片属于新请求。旧客户端仍可使用原协议。
- 使用同一面板密码的访问者都能操作所有已注册设备，权限相当于设备上的执行用户。只连接可信设备。
- SQLite 预算由 Worker 环境变量 `STORAGE_BUDGET_BYTES` 设置，默认 1,000,000,000 字节，在 80% 和 95% 记录容量告警。请按实际套餐和增长速度预留余量。

## 发布

在私有仓库的 GitHub Actions Secrets 中设置 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_API_TOKEN`。按 [Cloudflare 的 GitHub Actions 配置](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) 为部署使用独立令牌，把 Workers Scripts 编辑权限限定到目标账号。面板密码和设备摘要留在 Worker Secrets，部署密钥只传给最后的 Wrangler 步骤。

将修订推送到 `origin/main` 后，在干净且与远端主线一致的工作树中运行 `npm run deploy:cf`。命令在本机运行检查、测试、一体化构建和 CF 验证，再推送指向该提交的 UTC 时间标签 `release-YYYY-MM-DD.HHMMSS`。也可以用 `npm run deploy:cf -- v1.2.3` 指定未使用的版本标签。命令成功表示标签已推送，部署结果请查看 GitHub Actions 的 `deploy cloudflare` 工作流。

发布工作流会检查提交在主线历史中，依次运行 `npm ci`、`npm run check`、`npm test`、`npm run build`、`npm run cf:verify`。全部通过后才部署。正常分支推送、PR 和删除标签均不会触发部署。升级前请阅读[回滚注意事项](HISTORY.md)并在独立环境完成[稳定性验证](SOAK.md)。

## 本地验收

在仓库根目录使用 Node 26 和 npm。

```sh
npm ci
npm run deploy:cf -- --dry-run
```

单独执行 `npm run build:cf` 会检查类型，在 `.yoke/cloudflare/webview` 生成 CF 模式的静态资源，并用固定版本的 Wrangler 在 `.yoke/cloudflare/worker` 打包 Worker。`npm run deploy:cf -- --dry-run` 等同于 `npm run cf:verify`，构建后用随机临时凭据、假执行器和本地回环连接验证。全程无需云账号，不推送标签。不要把真实凭据写入测试或 Wrangler 配置。

## 准备独立的测试站点

在本地安全终端运行以下命令，首次生成面板密码，第二次起每台设备各生成一个不同的令牌。输出包含明文，不要分享终端记录。

```sh
node -e "const c=require('node:crypto'),token=c.randomBytes(32).toString('base64url'); console.log(token,c.createHash('sha256').update(token).digest('hex'))"
```

- 将面板的第一列作为 Worker Secret `PANEL_TOKEN`，通过站点登录表单输入。脚本仍可使用 HTTP Basic 用户名 `panel`。
- 将各设备第二列的 SHA-256 十六进制摘要组成 JSON，作为 Worker Secret `NODE_HASHES`，例如 `{"desktop":"<64位摘要>","linux":"<另一摘要>"}`。设备 ID 使用 1 至 64 个英文字母、数字、下划线或短横线，避开 `local` 和对象原型属性名。移除设备时删除对应条目并发布新版本，确认旧连接已断开。
- 每台执行设备在独立测试目录的 `config.toml` 中写入自己的第一列明文，只授予当前用户读取权限。替换下方域名和令牌。

```toml
[server]
enabled = false

[node]
enabled = true
id = "desktop"
url = "wss://<测试站点域名>/api/node"
token = "<设备令牌>"
```

发布前确认目标账号、Worker 名称与域名，避免覆盖同名服务。只用 HTTPS 和 WSS。缺少密钥时入口返回 503。部署配置位于 `server/cloudflare/wrangler.jsonc`，静态资源必须先用 `npm run build:cf` 生成。

生产部署使用 `deploy cloudflare` 的手动工作流。选择已经合入 `main`、且版本与仓库一致的 `v<版本>` 标签。桌面发布工作流不会触发 Worker 更新。
