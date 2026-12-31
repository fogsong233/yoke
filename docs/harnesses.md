# 节点的 Harness 配置

每台执行节点读取自己的 `config.toml`。桌面和 CLI 安装包包含 Claude 和 Qoder 的 JavaScript 适配依赖。Codex、Claude、Qoder 和 Antigravity 默认从 `PATH`、用户的本机安装目录和 npm 全局目录查找 CLI，继续使用该系统用户已登录的账号。Cursor 的原生驱动通过官方 SDK 运行，使用 `[cursor].api_key` 或 `CURSOR_API_KEY`。已有 Cursor CLI 可作为独立的 ACP Harness 配置。

| 模式      | 解析顺序                                                                          |
| --------- | --------------------------------------------------------------------------------- |
| `auto`    | `executable`、本机安装、兼容环境变量、已有受管槽、已安装的兼容软件包              |
| `system`  | `executable`、本机安装、兼容环境变量。Cursor 使用已安装的官方 SDK                 |
| `managed` | 使用 `data_dir/harnesses/` 下的受管运行时。缺失时后台安装，也可在节点设置发起安装 |
| `custom`  | 使用显式的绝对路径。自定义 ACP 条目默认使用此模式                                 |

`auto` 和 `system` 的查找可以离线完成。选择 `managed` 或点击**安装运行时**会联网。受管安装下载并校验官方制品，试运行成功后才切换槽。`auto_update = true` 为 `managed` 模式开启定期检查。Codex、Claude、Cursor 和 Qoder 使用与当前适配器配套的版本，升级 Yoke 后才会采用新的配套版本。Antigravity 使用官方更新清单。系统安装由用户自己的安装工具维护。

例如，指定本机 Codex 路径并保留原有账号：

```toml
[harnesses.codex]
mode = "system"
executable = 'D:\Tools\Codex\codex.exe'
env = { CODEX_HOME = 'D:\Accounts\Codex' }
```

`args` 每项对应一个启动参数。`env` 是子进程的环境变量覆盖，远程界面只回传键名。`proxy` 接受 HTTP(S) 地址或 `false`，省略时沿用 `[harness_proxy]`。配置项优先于旧的 `YOKE_CODEX_BIN`、`YOKE_CLAUDE_EXECUTABLE`、`AGENT_TEAM_*` 和 `QODERCLI_PATH`。`enabled = false` 隐藏该 Harness 的模型并拦截后续回合。

## 自定义 ACP

```toml
[harnesses.my_acp]
driver = "acp"
label = "My Agent"
executable = "/home/me/.local/bin/my-agent"
args = ["acp"]
models = [{ id = "model-id", label = "My Model" }]
```

使用 ACP stdio 服务所需的参数。Yoke 将上例的模型注册为 `my_acp/model-id`。省略 `models` 时使用该 ACP 服务的默认模型。对话恢复需要服务支持 ACP 会话恢复或加载。外部 CLI 的账号、工具权限和本机文件权限由该 CLI 管理。

## 从节点设置管理

Web 和 Android 控制端在**设置 → 节点 → Harness 配置**显示探测结果和安装状态。运行时可用表示已经找到可执行文件及必要 SDK。登录由供应商 CLI 或帐号设置负责。合并部署下，登录中心后可修改本机配置。独立节点默认只读，可在节点本机设置 `[node].allow_remote_harness_config = true`，授权已配对的中心修改启动程序、参数、环境变量及代理。设置页环境变量对象中的 `null` 清除对应键。

完整字段和默认值见 [config.example.toml](../config.example.toml)。
