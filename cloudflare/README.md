# Cloudflare 单用户中心预览

浏览器打开站点根路径，Worker 认证后提供现有静态界面，并把两个方向的 WebSocket 交给同一个 Center Durable Object。执行设备主动连入 `/api/node`。中心不安装模型 CLI。设备凭据和模型登录保存在各自设备，消息、工具输出和读取的文件会经过中心。

**单用户预览。** Center 在独立的 Durable Object SQLite 中保存工作区、设备绑定、成员、会话状态和消息。不会导入单机数据。中心重启后，已取消的消息和已删除的工作区不会恢复。未发出的队列等原设备上线，发送后没有最终结果的回复标记为错误，请到设备核对结果，中心不会自动重发。流式输出按检查点保存，异常重启可能丢失末尾片段。历史按需分页，工具和子代理事件按消息读取。参见[历史与恢复](HISTORY.md)。消息和工具输出可能含敏感内容，请避免在会话中输入凭据。

使用普通 WebSocket，尚未启用休眠，长连接期间可能消耗持续运行额度。静态请求也经过 Worker。部署前核对账号限额。

支持设备在线状态、目录补全、创建和删除工作区、添加和移除 Agent、发消息、流式输出、历史分页、文件读取、离线排队和取消。界面仍有未接入的功能，包括项目看板、搜索、Git 管理、设置写入和上传。所有使用同一面板密码的访问者都能操作所有已注册设备，权限相当于设备上的执行用户。只连接可信设备。

## 本地验收

在仓库根目录使用 Node 26 和 npm。

```sh
npm ci
npm run cf:verify
```

脚本在 `.agent-team/cloudflare/webview` 生成静态资源，使用固定版本的 Wrangler、随机临时凭据、假执行器和本地回环连接进行测试，最后运行 `wrangler deploy --dry-run`。不需要云账号。不要把真实凭据写入测试或 Wrangler 配置。

## 准备独立的测试站点

在本地安全终端运行以下命令，首次生成面板密码，第二次起每台设备各生成一个不同的令牌。输出包含明文，不要分享终端记录。

```sh
node -e "const c=require('node:crypto'),token=c.randomBytes(32).toString('base64url'); console.log(token,c.createHash('sha256').update(token).digest('hex'))"
```

- 将面板的第一列作为 Worker Secret `PANEL_TOKEN`，通过浏览器 HTTP Basic 用户名 `panel` 登录。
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

发布前确认目标账号、Worker 名称与域名，避免覆盖同名服务。只用 HTTPS 和 WSS。缺少密钥时入口返回 503。部署配置位于 `cloudflare/wrangler.jsonc`，静态资源必须先用 `npm run cf:build` 生成。
