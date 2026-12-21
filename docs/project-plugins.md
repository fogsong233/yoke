# 项目插件

每个仓库项目可以在根目录的 `.agent-team/plugin.toml` 定义一个插件。项目经理可以将已有模板整理进当前仓库，也可以直接编写清单与资源。示例目录 [project-plugin](../node/tests/fixtures/project-plugin/) 包含 `/status`、交互计数器和一项本地 MCP。

## 部署与审批

1. 将示例目录中的 `plugin.toml`、`scripts/`、`mcp/` 和 `widgets/` 放入项目的 `.agent-team/`。Leader 可以直接编辑仓库文件，也可以用 `plugin_stage_write` 原子暂存一组插件文件。暂存内容由执行节点保管，并优先于同路径的工作树文件。
2. 让 Leader 调用 `plugin_validate` 校验候选快照，再用 `plugin_preview` 查看静态视图或静态命令。用 `post = true` 可在 Lead 对话发出带 PREVIEW 标记的卡片。
3. 用 `plugin_apply` 提交校验结果，可传入校验得到的 `hash` 锁定候选版本。执行代码、MCP、环境映射、探针、触发器和 `widgets/` 的改动需要登录客户端批准。审批卡包含候选 SHA-256、基础 SHA-256、逐文件哈希和可显示的文本差异。Approve 切换到审批卡锁定的快照，Reject 保留当前版本。`plugin_rollback` 切回上一份已批准快照。
4. 在项目下建一个专用 Workspace，使用 `plugin_bind_workspace` 传入其 ID 和 `{ "viewId": "cockpit", "mode": "fullscreen" }`。`split` 同时显示视图与对话。传入 `view: null` 清除绑定。Leader 工作区继续用于对话。

## 清单与脚本

`plugin_schema` 返回清单 JSON Schema 和组件目录。`[[commands]]` 声明 `/cmd`，可使用静态 `content` 或配置 `run.script`。命令默认由插件直接处理，回复可通过 Quote 放入 AI 对话草稿。`silent_to_agent = false` 会将命令输出交给当前会话的默认代理。`[[views]]` 可以内联 `ui`、引用 `widgets/` 中的 JSON，或使用脚本生成声明式树。

`run.script` 指向部署目录中已批准的 `.mjs` 文件。Node 执行命令、视图和操作时，通过标准输入传入一份 JSON，通过标准输出读取一份 JSON。操作响应的 `operations` 可替换指定 ID 的组件，或向 `log_stream` 追加日志。需要二次确认的操作可在积木或 `[[actions]]` 中填写 `confirm`。操作执行器在响应不确定时保留原 ID 的记录，避免重试造成重复执行。

`[[mcp]]` 可注册多个本地 stdio MCP 服务，分别以 `plugin:<name>` 接入项目会话。`[[probes]]` 支持 `http`、`tcp` 和 `command`；命令探针以脚本退出码判定服务状态。状态灯支持立即检查。

`[env_refs]` 将插件内的变量名映射到节点上的变量名。节点进程的 `ARTEAM_PLUGIN_ENV_ALLOWLIST` 用逗号分隔允许引用的变量名。清单只保存引用名。节点为插件子进程单独构建环境，并拒绝返回包含白名单密钥原值的脚本、MCP 和差异输出。`plugin_inspect` 只显示允许引用的变量名称。

审批决定和高危操作需要人类客户端的登录凭据。插件脚本由项目管理员审批后运行。Node 的权限模型为已信任的脚本限制文件和子进程访问，其保护范围参见 [Node.js Permissions](https://nodejs.org/api/permissions.html)。
