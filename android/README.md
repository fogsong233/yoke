# Arteam Android Node

## 命令行构建

使用 JDK 22、Android SDK Platform 34、Build Tools 34.0.0 和 platform-tools。将 `ANDROID_HOME` 指向 SDK。Windows PowerShell 在仓库根目录执行以下命令。

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
node scripts/fetch-codex-android.mjs
Set-Location android
.\gradlew.bat testDebugUnitTest assembleDebug
```

Linux 或 macOS 在 `android/` 运行 `./gradlew testDebugUnitTest assembleDebug`。产物位于 `android/app/build/outputs/apk/debug/app-debug.apk`。Wrapper 固定 Gradle 8.10.2，并校验下载的发行包。

拉取脚本需要 Node.js、npm 和 tar。npm 可复用本地缓存。脚本校验正式发布包的 SHA-512 和静态 AArch64 ELF 头，再把 Codex 0.177.3 写入 `app/src/main/jniLibs/arm64-v8a/libcodex.so`。带 Codex 的 APK 需要 ARM64 设备。省略拉取命令可在其他 ABI 上构建和安装开发版，并运行全部 JVM 单测。

Gradle 的 JVM 代理设置独立于 `HTTP_PROXY` 和 `HTTPS_PROXY`。本机网络需要代理访问 Google Maven 时，可在 PowerShell 中从已有代理配置派生参数。下面的配置让 Maven Central 保持直连。

```powershell
$androidProxy = [uri]$env:HTTPS_PROXY
$env:GRADLE_OPTS = "-Dhttps.proxyHost=$($androidProxy.Host) -Dhttps.proxyPort=$($androidProxy.Port) -Dhttp.nonProxyHosts=repo.maven.apache.org"
```

SQLite 单测使用 Robolectric 的 Android 34 运行时，首次测试会从 Maven 下载。共享 Gradle 缓存损坏时，可把 `GRADLE_USER_HOME` 指向当前 Android 工程的 `.gradle/cli-home`，由 Wrapper 重新初始化。

## 设备配置

输入 Center 的 HTTPS 地址。本机调试也支持 `http://127.0.0.1` 和 `http://localhost`。设置按钮可重新选择 Center、打开 Android 权限页、选择 SAF 只读目录及保存 Codex API 密钥。Codex 将密钥写入应用私有目录，并以 `gpt-5.4-mini` 启动支持 Android MCP 的回合。型号与系统版本决定后台执行、悬浮窗和电池优化菜单的可用性。

屏幕分享通过 Android 的授权对话框开启。最后一个观看者离开后，Node 会分离图像采集 Surface。AI 控制需要在手机上确认原生弹窗，并允许显示急停悬浮条。启动具备控制能力的回合时，Node 会固定该回合的租约。收起预览会撤销该连接的人工租约。人工接管、页面或进程失联、系统撤权以及屏幕关闭会撤销对应的控制权。急停会撤权并结束正在运行的 Codex 任务。提交过的 Android 原生动作由系统执行，滑动手势以最长 50 ms 的片段逐步派发。

活跃任务期间，通知展示 Codex 进度，可按需持有 CPU 和 Wi-Fi 锁。任务结束后释放锁，空闲 60 秒后关闭 Codex。SQLite 在同一事务中写入对话消息和待同步记录。Node 重启时会标记被打断的回合，下一次提交会恢复已保存的线程，控制权需重新授权。

## 同机接口

`window.__ARTEAM_LOCAL_NODE__` 在受信任 Center 的主文档启动时注入。Surface 消息遵循架构契约，所有连接可看到 `controlMode`，租约只发送给持有连接。画面以 `surface_frame` 的 `meta` 和 Base64 `data` 发送。输入的坐标以 `SurfaceInfo.width` 和 `height` 所描述的屏幕像素为准。每个文档连接可订阅一条画面流。

下列 JSON 消息通过同一个桥发送。请求可带 `hostId`。Node 使用自己的 `msgId` 和全局单调 `seq` 持久化消息。

| 请求 `type`                          | 字段                                          | 响应                                                                                   |
| ------------------------------------ | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `node_turn_start`                    | `workspaceId`、`requestId`、`text`            | `node_turn_accepted` 带 `message` 和 `duplicate`。后续持久化记录以 `node_message` 推送 |
| `node_history`                       | `workspaceId`、可选 `afterSeq` 和 `requestId` | `result.messages`，每页最多 6 条                                                       |
| `node_files_list`、`node_files_read` | SAF 相对 `path`、可选 `requestId`             | `result` 包含目录项或最多 64 KiB 文件内容                                              |
| `node_sync_pull`                     | 可选 `afterSeq` 和 `requestId`                | `result.messages`，每页最多 6 条待同步消息                                             |
| `node_sync_ack`                      | 已持久化的 `msgId`、`seq`                     | `result.acknowledged`                                                                  |

接收方在 `node_sync_available` 或重连时可增量拉取 outbox。每条消息获得 Center 持久化回执后按 `msgId`、`seq` 确认，未确认的记录会在下次拉取时重放。Center 端的入库和回执由主线集成提供。
