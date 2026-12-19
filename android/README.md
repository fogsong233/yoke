# Arteam Android

## 命令行构建

使用 JDK 22、Android SDK Platform 34、Build Tools 34.0.0 和 platform-tools。将 `ANDROID_HOME` 指向 SDK。Windows PowerShell 在仓库根目录执行以下命令。

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
node scripts/fetch-codex-android.mjs
Set-Location android
$env:GRADLE_USER_HOME = Join-Path (Get-Location) '.gradle-home'
$env:ANDROID_USER_HOME = Join-Path $env:GRADLE_USER_HOME 'android'
.\gradlew.bat testDebugUnitTest --rerun-tasks assembleDebug --no-daemon
```

Linux 或 macOS 在 `android/` 运行 `./gradlew testDebugUnitTest assembleDebug`。产物位于 `android/app/build/outputs/apk/debug/app-debug.apk`。Wrapper 固定 Gradle 8.10.2，并校验下载的发行包。

拉取脚本需要 Node.js、npm 和 tar。npm 可复用本地缓存。脚本校验正式发布包的 SHA-512 和静态 AArch64 ELF 头，再把 Codex 0.177.3 写入 `app/src/main/jniLibs/arm64-v8a/libcodex.so`。带 Codex 的 APK 需要 ARM64 设备。省略拉取命令可在其他 ABI 上构建和安装开发版，并运行全部 JVM 单测。

Gradle 的 JVM 代理设置独立于 `HTTP_PROXY` 和 `HTTPS_PROXY`。本机网络需要代理访问 Google Maven 时，可在 PowerShell 中从已有代理配置派生参数。下面的配置让 Maven Central 保持直连。

```powershell
$androidProxy = [uri]$env:HTTPS_PROXY
$env:GRADLE_OPTS = "-Dhttps.proxyHost=$($androidProxy.Host) -Dhttps.proxyPort=$($androidProxy.Port) -Dhttp.nonProxyHosts=repo.maven.apache.org"
```

SQLite 与 Android API 单测使用 Robolectric 的 Android 34 运行时，首次测试会从 Maven 下载。依赖齐全后可使用 `--offline`。

## 设备配置

首次启动未配置 Center URL 时显示 Jetpack Compose Material 3 引导页，可填写 Center URL、本机设备名、设备 ID 和节点 Token。本机调试也支持 `http://127.0.0.1` 和 `http://localhost`。配置保存后全部本地持久化，后续冷启动自动全屏直达 Arteam 网页；仅在主帧加载出错时展示简洁错误页。设备 ID 与节点 Token 必须对应 Center 预先登记的同一台设备。Cloudflare Center 使用 `NODE_HASHES` 登记设备 ID 和 Token 的摘要，设备列表使用 Center 登记的 ID。本机设备名显示在 Android 设置中。

保存后，Node 使用 `/api/node` 的认证 WebSocket，完成双向 Channel 握手并收到能力上报确认后显示「已在线」。节点在空闲时发送 WebSocket 心跳，断线后按指数退避自动重连；重连满窗（128 条未确认）时先重放占位帧并在收到确认后自动恢复注册。

通过网页 Settings、后台通知的「本机设置」或加载失败页打开 Compose Material 3 原生设置页。选择「ChatGPT 订阅登录」会打开系统浏览器并等待官方回环回调；选择「设备码登录」会展示大号等宽可复制设备码卡片和验证链接。登录凭证保存在应用私有的 `CODEX_HOME/auth.json`，模型与推理档位通过 BottomSheet 选择并本地持久化。API Key 位于折叠的高级选项中。登录或代理连接失败时提供脱敏后的可展开诊断日志与一键复制。

权限卡片可检查无障碍、悬浮急停、所有文件访问权限（`MANAGE_EXTERNAL_STORAGE`）、按需屏幕画面、通知与电池优化。Android 14 或更新的版本提供「停用子进程限制」入口，系统未公开该开关值时请在开发者选项中确认。[Android 开源项目设置实现](https://android.googlesource.com/platform/packages/apps/Settings/+/refs/heads/main/src/com/android/settings/development/PhantomProcessPreferenceController.java)

屏幕共享采用按需授权模式：平时零申请、零持有 `MediaProjection`，状态栏不常驻投屏图标；仅在开启远程画面或视觉截屏时按需弹出系统授权。观看者归零、Computer Use 停止、租约过期、锁屏或点击急停时，立即调用 `mediaProjection.stop()`、释放 `VirtualDisplay` 与 `ImageReader` 并将前台服务类型切回仅 `dataSync`。AI 控制需要在手机上确认原生弹窗，并允许显示急停悬浮条。提交过的 Android 原生动作由系统执行，滑动手势以最长 50 ms 的片段逐步派发。

WebView 支持标准文件选择与上传（单选/多选、MIME 过滤），以及 `http:`/`https:`（`DownloadManager`）和 `blob:`/`data:`（`MediaStore.Downloads`）文件下载，并通过 `CookieManager.flush()` 与 `domStorageEnabled` 持久保留登录态。

Center 连入后可接收 Surface 注册、画面和动作轨迹，并使用同一条已认证连接下发观看、快照和租约消息。远程控制申请通过手机通知确认，投屏也需要本机授权。断链回收观看和控制状态，撤权和急停结束当前控制。注册信息和画面携带 `geometryEpoch`，横竖屏切换后只投递当前尺寸版本的画面。

活跃任务期间，通知展示 Codex 进度，可按需持有 CPU 和 Wi-Fi 锁。任务结束后释放锁，空闲 60 秒后关闭 Codex。SQLite 在同一事务中写入对话消息和待同步记录。Node 重启时会标记被打断的回合，下一次提交会恢复已保存的线程，控制权需重新授权。

## 同机接口

`window.__ARTEAM_LOCAL_NODE__` 在受信任 Center 的主文档启动时注入。Surface 消息遵循架构契约，所有连接可看到 `controlMode`，租约只发送给持有连接。画面以 `surface_frame` 的 `meta` 和 Base64 `data` 发送。输入的坐标以 `SurfaceInfo.width` 和 `height` 所描述的屏幕像素为准。每个文档连接可订阅一条画面流。

网页 Settings 可调用 `openSettings()` 打开原生设置，`startLogin("chatgpt")` 或 `startLogin("device")` 打开相应的原生订阅登录流程。这两个方法返回 `Promise<boolean>`。用 `getStatus()` 读取 Center、Codex、任务及权限状态。需要主动结束同机控制会话时调用 `disconnect()`，该文档的观看和租约随即释放。

下列 JSON 消息通过同一个桥发送。请求可带 `hostId`。Node 使用自己的 `msgId` 和全局单调 `seq` 持久化消息。

| 请求 `type`                          | 字段                                          | 响应                                                                                   |
| ------------------------------------ | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `node_turn_start`                    | `workspaceId`、`requestId`、`text`            | `node_turn_accepted` 带 `message` 和 `duplicate`。后续持久化记录以 `node_message` 推送 |
| `node_history`                       | `workspaceId`、可选 `afterSeq` 和 `requestId` | `result.messages`，每页最多 6 条                                                       |
| `node_files_list`、`node_files_read` | 共享存储相对 `path`、可选 `requestId`         | `result` 包含目录项或最多 64 KiB 文件内容                                              |
| `node_sync_pull`                     | 可选 `afterSeq` 和 `requestId`                | `result.messages`，每页最多 6 条待同步消息                                             |
| `node_sync_ack`                      | 已持久化的 `msgId`、`seq`                     | `result.acknowledged`                                                                  |

Center 和同机网页都可在 `node_sync_available` 或重连时按序拉取 outbox。Center 持久化消息后按 `msgId`、`seq` 发送确认，未确认的记录会在下次拉取时重放。
