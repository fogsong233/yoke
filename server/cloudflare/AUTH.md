# Cloudflare 面板登录

浏览器访问站点根路径，未登录的 HTML 导航会转到 `/login`。在密码框输入 Worker Secret `PANEL_TOKEN`。请使用独立的随机密钥，并且只在可信的 HTTPS 站点输入。面板仍为单用户模式，登录者可操作所有注册设备。公开安装资源仅包括 `/manifest.webmanifest`、`/icons/apple-touch-icon.png`、`/icons/icon-192.png` 和 `/icons/icon-512.png`。

## 会话和注销

- 登录成功后浏览器收到有效期 8 小时的 `__Host-agent_team_session`。每次登录都生成 32 字节随机令牌。Cookie 只对当前主机有效，使用 `Secure`、`HttpOnly`、`SameSite=Strict` 和 `Path=/`。本机回环 HTTP 测试使用独立的 `agent_team_local`，不带 `Secure`。[Cookie 前缀和作用域](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie)
- 登录与注销都需要同源 POST。登录表单字段为 `password`，编码为 `application/x-www-form-urlencoded`，请求体上限 8192 字节。访问 `/logout` 并确认即可退出。注销会使当前 Cookie 失效，关闭共用该会话的浏览器连接。其他浏览器的独立会话继续有效。[OWASP 的同源校验建议](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- 到期时间从登录时算起，操作和心跳不会延期。Center 的 SQLite 表 `browser_sessions` 只存带密钥版本标识的 HMAC 摘要和到期时间。轮换 `PANEL_TOKEN` 后，新版本启动时废弃旧会话。要撤回所有浏览器的访问权限，请更换该 Secret，并更新使用 Basic 的客户端。[OWASP 的会话存储与失效建议](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Center 使用 [WebSocket 标签](https://developers.cloudflare.com/durable-objects/api/state/#gettags) 在休眠恢复时核对会话，并在每次收发业务消息时检查有效期。[Durable Object 闹钟](https://developers.cloudflare.com/durable-objects/api/alarms/) 负责关闭空闲的过期连接，连接关闭码为 `1008`。注销不停止设备上已运行的任务，也不清理浏览器里保存的草稿。

## 兼容现有客户端

脚本和 API 客户端仍可使用 HTTP Basic，用户名为 `panel`，密码为 `PANEL_TOKEN`。未认证的 API 请求、WebSocket 握手和普通非 HTML 请求收到 401。退出网页登录只撤销 Cookie 会话。Basic 客户端需要清除本地保存的凭据。设备继续使用 `/api/node` 和独立的 Bearer 令牌。

不要在 URL、日志、调试快照或截图中放入凭据。反向代理和日志采集器应排除认证头、Cookie、表单正文及敏感查询参数。外部无法调用内部会话路径，Worker 会丢弃客户端提供的内部会话头。
