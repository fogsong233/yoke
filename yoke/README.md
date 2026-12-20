# yoke

`yoke`（车轭）是独立的多 Harness 驱动库，将 Claude、Codex、Cursor、agy、Qoder 以及通用 ACP CLI 统一为一套零宿主耦合的会话、事件、多 MCP 注入与后台静默自更新接口。

## 设计原则

1. **零宿主业务耦合**：不感知 `Workspace`、`Project`、`Board` 或面板权限模型；宿主仅注入通用 `McpServerSpec` 与 `ExecutionPolicy`，驱动私有续传状态收口在 `SessionSnapshot.opaque`。
2. **显式能力声明（`DriverCapabilities`）**：上层按能力矩阵分支，不再散落后端特判或探测可选方法。
3. **双消费形态 + 自动 MCP 桥接**：单次 `send()` 返回 `TurnHandle`（同时支持 `for await` 与 `await turn.result`），`Session.on()` 提供长驻事件流；`in_process` / `stdio` / `http` MCP 由各驱动按自身协议自动桥接。
4. **安全静默自更新（`HarnessUpdater`）**：桌面/Linux 仅在校验与烟雾握手通过后切槽位（保留 `N-1` 回滚）并按会话粒度 Drain & Swap，绝不重启宿主或外部独立业务进程。

## 目录结构

- `src/types.ts` — 能力矩阵、权限策略、多 MCP 契约、事件流与快照类型
- `src/session.ts` — `Driver`、`Session`、`TurnHandle` 与 `BaseTurnHandle`
- `src/updater.ts` — `HarnessUpdater` 契约与 `NoopUpdater`
- `src/yoke.ts` — `createYoke` 顶层入口与注册表
- `src/index.ts` — 对外公开导出
- `tests/` — Vitest 单元测试
