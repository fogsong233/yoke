# Yoke 工程约定

Yoke 是自托管的 Agent 工作台，支持在本机或远程工作区运行 Claude、Codex、Cursor、Qoder 和 Antigravity。修改模块边界前先阅读[架构文档](docs/architecture.md)。

## 开发规则

- 根 `package.json` 禁止加入 `"type": "module"`。`dist/server.js` 使用 CommonJS。仅在所属包内启用 ESM。
- 协议、路由、事件、错误码和状态转移必须使用类型化 schema、判别联合、枚举或密封类。供应商差异在 Avionics 适配层归一，中心和节点使用归一字段，禁止硬编码供应商工具名。外部格式在入口解析，业务层不靠拼接再解析、`.replace()`、错误文案、前缀或序列化 JSON 判断状态。
- 设计映射、探测、分类、索引或配置时，先检验规则能否覆盖新增值。优先从协议元数据、运行时能力或通用统计与业务规则推导。禁止用写死的模型或额度池清单、魔数索引（如 `-1` 哨兵）及脆弱特例代替规则。固定值应有明确的协议或领域依据。
- 跨端共享规则放在 `wire/rust`，平台层只负责文件、网络、UI 等宿主 API。修改 Rust 规则后同步校验 Wasm 和 JNI 的共享场景。`bootstrap.toml` 只保存 `config_path`，其余路径和业务设置由 `config.toml` 管理，安装和数据路径放在 `[storage]`。替换实现时搜索全仓，同步删除被替代的代码路径和项目引用。
- 控件、菜单、状态、错误、空态和无障碍标签统一用强类型消息键。词库提供 `en` 和 `zh-CN`，测试逐键核对占位符。协议值、日志和用户正文保持原格式。
- 改动事件流时从供应商适配器、工作区聚合、WebSocket 到前端聚合和渲染一起复核，回放测试验证两端一致。依赖新的 SDK 帧形状或顺序前先录制。更新快照前须逐行解释差异。
- 行为改动和修复均带回归测试，界面调整使用 Vitest。跨端规则使用共享场景。发现失败先修根因，禁止用 `.skip`、弱化断言或隔离测试绕过失败。
- 需求入队时写明可执行的验收旅程或复现测试。新功能与门禁改造并行，最多同时推进 2 个 high 目标、3 个 worker。新需求进队列，运行中的 worker 收尾后再领。
- 回归夹具复现实际边界，Windows 路径包含真实反斜杠或 UNC 形状，多主机协议夹具保留真实的来源、编号和包顺序。用事件、可控时钟和资源清理回执推进测试，禁止用长 sleep 做否定式断言。
- SDK 录制和真人账号烟测都消耗用户凭证与配额。优先复用录制，只采当前场景。逐个、间隔执行，禁止短时间成批并发。
- 尊重现有布局和交互。注释用于难以从代码推断的不变量与外部约束。涉及协议、持久化、重启或 CI 的变更按当次授权执行。

## 品牌和生产边界

- 新代码和文档统一使用 Yoke、`fogsong233/yoke`、`.yoke/`、`yoke` CLI 和 `YOKE_*`。
- 保留 Cloudflare Worker 名 `agent-team-center`、已持久化的鉴权命名空间、现有用户数据，以及 `.agent-team/`、`AGENT_TEAM_*` 的兼容读取。新名称优先，同一数据目录内禁止双根共存。保持浏览器草稿等存量状态、Android 系统已授权的组件标识及已发布的协议兼容入口可用。
- 保留用户的 `~/.claude/`、Claude CLI 的技能目录和 `node/tests/snap/` 的录制回放契约。仓库级指令使用本文件，任务技能位于 `.agents/skills/`。
- 禁止直接终止、重启或部署生产服务。监听 9800 的生产服务可能是当前会话的父进程。只有用户在本轮明确要求重启时，才能按部署技能使用 `scripts/deploy-deferred.sh`。禁止使用会匹配自身 shell 的 `pkill -f`，隔离测试进程按已核验的 PID 结束。
- `frontend/android/gradlew` 在 Git 中保持 `100755`。烟测使用隔离的代码和数据目录。依赖安装在对应 checkout 内完成，禁止跨 checkout 联接 `node_modules`。

## 项目技能

- 依赖 SDK 新帧形状前使用 [capture-sdk](.agents/skills/capture-sdk/SKILL.md)。
- 修改事件聚合和渲染前使用 [stream-debug](.agents/skills/stream-debug/SKILL.md)。
- 修改 Avionics 模型目录前使用 [add-model](.agents/skills/add-model/SKILL.md)。
- 核验或操作已部署服务前使用 [deploy](.agents/skills/deploy/SKILL.md)。
- 实质性变更使用 [review](.agents/skills/review/SKILL.md) 做独立复核，并复现每项发现。

## 验证和提交

使用 Node.js 26+。在根目录运行 `npm ci`。桌面端有独立锁文件，使用 `npm ci --prefix frontend/desktop`。修改 Rust 源码后运行 `npm run build:kernel` 重新生成绑定。

- 按[测试指南](docs/testing.md)运行 `npm run gate`，交付和独立复核都附 JSON 报告路径。涉及真实进程、网络、浏览器或平台行为时，独立复核运行对应的 L2 旅程，内存探针仅用来定位问题。时序和清理相关改动用 `--repeat` 重跑受影响测试，任何一轮失败都修根因。
- 全量本地门禁使用 `npm run gate -- --all`，包括 `npm run check`、各工作区的 `npm test` 套件、`cargo test --manifest-path wire/rust/Cargo.toml` 和 `npm run build`。`check` 校验生成内核、严格 TypeScript、ESLint 和 Prettier。禁止使用 `eslint-disable`，仅在写明原因的调用点允许例外处理 `react-hooks/exhaustive-deps`。
- 发版还需运行 `npm run build:node`、`npm run build:server`、`npm run smoke:builds`、禁用遥测的 `npm run cf:verify`、`npm run test:desktop`、`node --test scripts/installer/installer.test.mjs scripts/installer/runtime.test.mjs`、`npm run build:desktop -- --stage` 和 `npm run smoke:desktop`。在 Windows 与 Linux 验证原生安装包。Android 用 SDK 34、JDK 21 和内核所需 Rust 目标运行 `./gradlew testDebugUnitTest`。
- 发布前核对工作流版本、附件名与校验值、干净的工作树及 Git 执行权限。只有用户要求时再提交或推送。每次推送前通过 check、test 和 build。

使用小写祈使语气的 Conventional Commits，例如 `feat:`、`fix:`、`test:`、`chore:`、`docs:`。每次提交只处理一个逻辑变动。
