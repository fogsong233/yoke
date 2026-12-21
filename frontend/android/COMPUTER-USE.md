# Android Computer Use 2.0

## 调用与授权

`NodeSessions` 和 `RemoteNodeSessions` 都把会话标识和本回合身份传给 `LocalMcpServer`。控屏工具在调用时经 `AiControlCoordinator` 串行获取租约。手机端用通知和确认页显示 `intent`、工作区、请求来源和倒计时。请求最多等待 60 秒。同一回合排队的工具在允许后继续执行。拒绝、超时、回合中断、HTTP 取消或设备断链会结束对应的等待。

| 默认范围       | 用户确认后的有效期                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| `THIS_TURN`    | 本回合结束即失效                                                                                                   |
| `THIS_SESSION` | 仅限授权时的工作区和会话。关闭、归档、删除、急停或修改默认策略时失效                                               |
| `ALWAYS_ALLOW` | 显式开启后，当手机解锁、无障碍已连接且 Stop 悬浮层就绪时自动签发租约。锁屏收回活动租约。急停同时中止正在执行的回合 |

`NodeStore.aiControlScope()` 保存默认选项。新安装和升级的默认值为 `THIS_TURN`。在确认页选择本回合或本会话只改变这次授权，选择「以后默认允许」会更新默认选项。侧栏切换和其他会话发起工具调用时，原会话的授权继续有效。设备只执行一个控屏工具，租约可在各自已授权的会话之间交接。锁屏会取消正在等待或执行的控屏请求并收回活动租约，解锁后的新请求仍可使用同一会话的授权。授权只保存在 Node 内存中，重启或连接断开并销毁本机执行会话时清除。人类远程接管继续通过 Surface 租约处理。

## MCP 工具

| 工具                  | 参数和结果                                                                                                                                                                                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `android_end_control` | 无参数。手机操作结束时主动释放本回合正在占用的屏幕并收起悬浮窗，返回 `ended`。不会中止对话，也不撤销用户已选择的授权范围。回合结束时自动释放。                                                                                                                                                                                                   |
| `android_ask_user`    | 必填 `intent` 与 `question`。可传 2 至 4 个不重复的 `choices`，用 `multiple=true` 开启多选。用户也能输入补充说明。工具等待当前手机的回答，返回 `answer`。超时、退出、急停或断线均不代表用户允许。                                                                                                                                                |
| `android_snapshot`    | 必填 `intent`。默认返回 JPEG 和无障碍树。可传 `screenshot=false`、`includeTree=false`、`annotate=true`、`maxWidth`。顶层 `width`、`height` 和 `bounds` 使用原屏像素，JPEG 尺寸和原屏到 JPEG 的横纵比例在 `image` 中。将图中的 X、Y 分别除以 `image.scaleX`、`image.scaleY` 即得到操作坐标。开启图像和树时可生成编号框，其 `somId` 对应结果节点。 |
| `android_act`         | 必填 `intent` 和 `action`，可传 `afterTip`。支持 `tap`、`double_tap`、`long_press`、`swipe`、`drag`、`scroll`、`pinch`、`click`、`type`、`key` 和最多 5000 毫秒的 `wait`。两指缩放以中心和前后指间距定义。旧 `nodeId` 可重新快照或改用坐标点击。                                                                                                 |
| `android_list_apps`   | 必填 `intent`。可传 `query`，按应用名或包名过滤，最多返回 80 个可启动应用。                                                                                                                                                                                                                                                                      |
| `android_launch_app`  | 必填 `intent`，指定精确 `packageName` 或唯一匹配的 `appName`。返回系统是否接受启动、目标包是否已到前台，以及观测到的前台包名。                                                                                                                                                                                                                   |

`type` 可用 `nodeId` 定位，或用 `x` 和 `y` 点击并等待输入框获焦。默认编辑当前选区，`clear=true` 用于替换全文。优先执行 `ACTION_SET_TEXT`，失败时尝试剪贴板和 `ACTION_PASTE`。Android 可能限制后台读取剪贴板，能读回临时剪贴板时会尽力还原。选用 `submit=true` 时会尝试 `ACTION_IME_ENTER`，应用未提供该动作时会明确返回输入已完成、提交未获接受。 [Android 剪贴板访问限制](https://developer.android.com/about/versions/10/privacy/changes#clipboard-data)

API 30 及以上优先用无障碍服务抓取默认显示屏。遇到系统截屏频率限制会短暂退避并重试一次。API 26–29 或无障碍截图不可用时走现有的 `MediaProjection` 全屏授权。取消截屏时，专为该次截屏发起的共享确认会随请求关闭。两个路径都在读取像素前暂时隐藏 Yoke 悬浮层。若截屏前后的前台窗口或屏幕方向发生变化，工具会要求重新截屏。系统安全窗口、权限确认页和 Yoke 本身的屏幕内容继续受到保护，Home、Recents、Notifications、QuickSettings 和应用启动仍可执行。 [Android AccessibilityService](https://developer.android.com/reference/android/accessibilityservice/AccessibilityService.html)

## 悬浮对话

长按提示可拖动悬浮窗。选择问题的答案后点发送确认。点击当前意图可展开最近一轮问答，向上滚动查看本回合较早的内容。点铅笔开始写消息。普通插话通过 `turn/steer` 发给当前执行的 Codex 回合，回执前保留草稿。回答问题走单独的工具回包，不会重复插话。切换执行者会收起面板，不会把问题或草稿带入其他会话。

## 控屏与授权界面

源码路径相对于 `app/src/main/java/fogsong/yoke/`。注册组件保留在根包，授权和显示逻辑位于 `control/`。

| 入口                                                                                                            | 用途                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `control/AiControlUiState.kt`、`control/AiControlCoordinator.kt`                                                | `state` 是 Node 主线程上的只读 `StateFlow<AiControlUiState>`。`phase` 给出 `IDLE`、`WAITING_CONSENT`、`OBSERVING` 或 `ACTING`。`scope` 是当前租约范围，`pending` 是请求详情，`cue` 是动作目标与时长。成功后短暂保留 `afterTip`。                                                                |
| `control/EmergencyOverlay.kt`、`control/ControlCueView.kt`、`control/ControlPanel.kt`、`control/ControlChat.kt` | 实现 `AiControlOverlayContract`，由 `AndroidNodeService` 创建。用 `render(state)` 渲染意图及动作，用 `updateAnchor` 设置离左上边缘的 dp 偏移。`stopRegion()` 返回屏幕像素坐标中的可点击区域。`show()` 添加窗口，`ready()` 仅在 Stop 已可点击时返回真。Stop 按钮继续使用构造函数传入的急停回调。 |
| `EmergencyOverlay.withOverlayHidden`                                                                            | 隐去该渲染器的所有视觉层，等窗口提交后才调用截屏回调。成功、失败或取消时都恢复可见性。实现需转发取消，并在画面迟到时调用 `onDiscard`。视觉动画使用 `AiVisualTarget` 的点、矩形、路径或两指中心，坐标与 `stopRegion()` 一致，触摸由底层应用继续接收。                                            |
| `RemoteConsentActivity.kt`、`control/ScreenPrompt.kt`                                                           | `ScreenPrompt.aiConsent` 提供含 `requestId`、`workspaceId`、`intent`、`toolName`、`expiresAt` 和范围选项的 `PendingAiConsent`。`expiresAt` 用 Unix 毫秒显示，Node 用单调时钟判定有效期。用户操作通过 `decideScope(scope)` 回传，`null` 表示拒绝。                                               |
| `SettingsActivity.kt`、`ui/screens/settings/SettingsScreen.kt`                                                  | `SettingsSnapshot.aiControlScope` 提供默认设置。通过 `NodeIpc.SETTINGS_SET_AI_CONTROL_SCOPE` 写入选中的枚举值。设置页确认由用户操作触发。                                                                                                                                                       |
