# Yoke Android

正式应用包名为 `fogsong.yoke`。使用相同包名和签名的版本可以原地升级，继续使用应用私有数据与系统授权。可在 Yoke 中连接原有 Center，继续访问 Center 上的项目和历史。

## 源码与工具

应用与测试均从 `fogsong.yoke` 开始分包。根包保留清单注册的 Application、四个 Activity 和两个 Service。控屏与授权位于 `control/`，本机执行位于 `runtime/`，投屏和 WebRTC 位于 `surface/`，连接、IPC、存储与通用设置位于 `core/`。应用装配、数据、业务逻辑与界面分别位于 `app/`、`data/`、`logic/` 和 `ui/`。

[共享设备运行时](../../wire/rust/README.md) 负责节点注册、重连、消息重放、Agent 回合、文件读写与 WebRTC 分帧。`core/CenterChannel.kt` 适配 JSON，`core/CenterConnection.kt` 负责 OkHttp 与 Android 网络、电源和定时器回调。`kernel/DeviceKernel.kt` 从 Rust 声明生成，`transfer/TransferRules.kt` 负责跨语言的数值检查。APK 携带 `arm64-v8a/libyoke_kernel.so`，JVM 测试加载主机版本并与 Wasm 端运行同一批事件和规则样例。

字体与图标的生成脚本和输入数据位于 `tools/`。发布验证仍从本目录运行 `test-codex-host.py` 和 Gradle Wrapper。

## 创建对话与项目

抽屉的加号直接打开新建对话，项目图标用于新建项目。新建对话可以选择设备和目录，留空目录时使用临时对话。目录项目的加号预填主目录及设备。长按项目，选择「项目目录」，可登记多个设备上的已有目录。新建对话时点选已保存的目录，会同时选择对应设备。提交 `create_workspace` 时携带项目 ID，子目录和远端对话都保留在该项目中。没有 Agent 的对话可从空白页打开添加面板，选择名称、模型和推理强度。

在设备抽屉里可直接查看屏幕与文件。固定文件、变更、看板和屏幕后，切换对话仍可打开它们。工作台在设备本地按中心地址保存布局和资源引用。临时共享文件、控屏授权和租约不会写入布局。插件视图始终绑定原会话。详见[项目目录和工作台](../../docs/distributed-hosts.md#项目目录和工作台)。

可在「设置 → 权限」管理授权。收到新请求时，当前页面会弹出审批框。选择「稍后处理」后，可在设置中查看待审批请求。审批时可核对 Agent、会话、目标设备与具体操作，选择允许一次、允许 15 分钟或拒绝。临时授权可逐条撤销，也可以一次拒绝全部待审批请求并撤销所有临时授权，已保存的策略继续生效。

在「权限策略」中可按目标设备、项目、会话或单个 Agent 设置限制。目标设备可以叠加在其他范围上。可选「默认」「重要操作先问」「只读」「全部禁止」预设，再逐项调整。重叠策略优先采用禁止，其次是先问，默认沿用角色权限。观察与操控屏幕仍需用户主动委派。这些策略仅限制 Center 提供的 Agent 工具，本机 Shell、系统授权和投屏确认仍由设备管理。

任务型项目的加号和无目录对话都提交 `create_task`，仅任务型 Worker 带 `projectId`。设备必须在线并支持 `taskChat`。在 Agent 面板切换模型、推理强度和快速模式时，客户端向选中的 Agent 定向发送 `/model`、`/effort`、`/fast`。目录补全和全局消息搜索分别使用 WebSocket 的 `list_dirs` 和 `search`。

临时对话的文件搜索需单次授权。选择 Agent 和共享文件夹后，下一轮可搜索一次，授权最长五分钟。切换会话会撤销授权。打开结果时使用设备和共享目录标识、目录版本以及文件修订号。重试时可以只选部分失败设备，也可以一键重试仍在线且共享版本未变的设备。共享换版后需重新选择目录。重试时保留已成功设备的结果，未选中的失败设备从候选中移除。跨设备提取 PDF 图片需要确认读取和提取两项权限。点按提取结果的缩略图可放大预览。

Center 的搜索和目录响应只回显查询词或设备与路径，不含请求编号。Android 允许不同键并发，同键有请求在途时仅保留最新一次输入，等旧响应返回再发出。等待 15 秒超时后清空两类查询队列并立即重建前台 WebSocket 连接。旧连接的迟到响应无法匹配新连接的重试。通用错误单独显示，不中断查询。重连后自动重查侧栏中非空的搜索词。历史消息跳转只在对应会话内分页。

项目 Notes 中以 `./` 或 `../` 开头的链接以当前文档所在目录为基准，`notes/` 开头的链接以项目为基准。这两类链接解析后须留在 `notes/` 下。其他仓库路径与绝对路径原样交给文件查看器。

## Markdown 渲染

聊天、文件预览和项目笔记使用 commonmark-java 生成语法树。GFM 表格、任务列表、删除线由官方扩展解析。独立的 MathExtension 识别公式，DetailsExtension 处理折叠内容。MarkdownParser 将节点映射为 Compose 可选择的正文，行内和行间公式共用正文选区。聊天中复制或引用完整公式保留 TeX 源码，局部选择只提取所选字符。分式等叠排内容按读取顺序展开。

改动解析规则时，在安装网页依赖后运行 `node frontend/android/tools/markdown-parity.mjs`，检查由网页端预处理和 remark 插件生成的 `web-markdown.json` 差异，再运行 Android 测试。运行 `python frontend/android/tools/test-markdown-icu.py` 可在装有 ICU 的开发机上检查 Android 正则兼容性。

## 命令行构建

在仓库根目录运行 `npm ci` 安装锁定的网页依赖。Android 构建通过 `tools/package-math.mjs` 将 KaTeX、样式、字体和许可证打入 APK。离线工作树也可将 `YOKE_KATEX_DIR` 指向同一锁定版本的本地 KaTeX 包目录。公式由不联网的系统 WebView 排版，正文选区保留 TeX 源码。系统缺少 WebView 或公式无法解析时显示原文。

构建使用仓库内的 `frontend/webview/src/panels/vscode-icons.json` 与 `frontend/webview/public/file-icons/`。Gradle 将 SVG 转换为 Android 资源，保留授权说明，并将超出 AAPT 字符串长度限制的图标渲染为位图。生成物位于应用的构建目录。

包含蒙版、文字等 Android 矢量转换器无法准确处理的 SVG 使用 `frontend/android/tools/icon-fallbacks.json` 内的浏览器渲染结果。构建核对原始 SVG 指纹，转换出现新诊断时会失败。更新图标后如需刷新位图，在仓库根目录运行 `node frontend/android/tools/render-icons.mjs <Chromium或Edge可执行文件路径>`。需要新增特殊图标时，在脚本的 `names` 中列入其文件名（不含扩展名）。常规构建无需浏览器。

`:app:verifyBloomIcons` 检查索引和生成物，模拟图标清单增加一项再回退，并核对每个索引只有一个文件。该检查随 `:app:testDebugUnitTest` 运行。

使用 Node.js 26、Rust（rustup）、JDK 22、Android SDK Platform 34、Build Tools 34.0.0 和 platform-tools。Gradle 会编译 Rust 原生库。离线构建前先装好 Android 目标，使用自定义 `RUSTC` 时需自行准备该目标。将 `ANDROID_HOME` 指向 SDK。Windows PowerShell 在仓库根目录执行以下命令。

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
rustup target add aarch64-linux-android
node scripts/fetch-codex-android.mjs
python scripts/fetch-python-android.py
Set-Location frontend/android
$env:GRADLE_USER_HOME = Join-Path (Get-Location) '.gradle-home'
$env:ANDROID_USER_HOME = Join-Path $env:GRADLE_USER_HOME 'android'
.\gradlew.bat testDebugUnitTest --rerun-tasks assembleDebug --no-daemon
```

Linux 或 macOS 在 `frontend/android/` 运行 `./gradlew testDebugUnitTest assembleDebug`。产物位于 `frontend/android/app/build/outputs/apk/debug/app-debug.apk`。Wrapper 固定 Gradle 8.10.2，并校验下载的发行包。

拉取脚本需要 Node.js、npm 和 tar。可设置 `YOKE_CODEX_ARCHIVE` 指向已下载的 npm 压缩包。脚本校验 Codex 0.177.3 发行包的 SHA-512 和两个静态 AArch64 ELF 头。Android 按原生库名称解包可执行文件，脚本将主程序内的宿主文件名等长替换为 `libcodexmode_host.so`，与 `libcodex.so` 同目录打包。升级时需检查上游查找逻辑并更新脚本与 Gradle 的指纹。带 Codex 的 APK 需要 ARM64 设备。省略拉取命令可在其他 ABI 上构建和安装开发版，并运行全部 JVM 单测。

在 Linux 安装 qemu-user 后，运行 `python3 frontend/android/test-codex-host.py <APK路径>`。发布流程也会从 APK 取出两个 ARM64 程序，以本地模拟模型和 MCP 服务验证 Code Mode 调用、主机 Python 计算和模拟截图回包。真机无障碍授权和 Android 内置 Python 仍须在设备验证。

Python 构建使用 Python 3、Clang 和支持 ELF 的 LLD。运行 `python scripts/fetch-python-android.py` 下载并校验 CPython 3.14.4，也可传入本地官方压缩包路径。原生库和启动器由系统从 APK 安装，标准库首次使用时解压到应用私有目录。可用 `-PisolatedDebug=true` 构建独立的 `fogsong.yoke.probe` 测试包。

Gradle 的 JVM 代理设置独立于 `HTTP_PROXY` 和 `HTTPS_PROXY`。本机网络需要代理访问 Google Maven 时，可在 PowerShell 中从已有代理配置派生参数。下面的配置让 Maven Central 保持直连。

```powershell
$androidProxy = [uri]$env:HTTPS_PROXY
$env:GRADLE_OPTS = "-Dhttps.proxyHost=$($androidProxy.Host) -Dhttps.proxyPort=$($androidProxy.Port) -Dhttp.nonProxyHosts=repo.maven.apache.org"
```

SQLite 与 Android API 单测使用 Robolectric 的 Android 34 运行时，首次测试会从 Maven 下载。依赖齐全后可使用 `--offline`。

在 Windows 上运行 JVM 单测时，将 MSYS2 的 `usr/bin` 加入 `PATH`，以便 Shell 测试调用 `sh.exe`。

在已配置 Node.js 和仓库工作区依赖的环境中，将 `YOKE_ANDROID_CENTER_PROBE` 设为仓库根目录的绝对路径后运行 `testDebugUnitTest`，可额外执行 `AndroidCenterProbeTest`。它通过回环 WebSocket 连接 Android 服务、RemoteHost 和 Cloudflare Panel 的内存 SQLite 实例，验证对话、项目、配置、工具、文件、插话与中断。探针模拟 ARM64 子进程的 RPC 响应，无需真实账号。

## 设备配置

首次启动未配置 Center URL 时显示 Jetpack Compose Material 3 引导页，可填写 Center URL、本机设备名、设备 ID 和节点 Token。本机调试也支持 `http://127.0.0.1` 和 `http://localhost`。配置保存后持久化到本机，后续冷启动进入 Yoke 原生工作区。设备 ID 与节点 Token 必须对应 Center 预先登记的同一台设备。Cloudflare Center 使用 `NODE_HASHES` 登记设备 ID 和 Token 的摘要，设备列表使用 Center 登记的 ID。本机设备名显示在 Android 设置中。

保存后，Node 使用 `/api/node` 的认证 WebSocket，完成双向 Channel 握手并收到能力上报确认后显示「已在线」。节点空闲时发送 WebSocket 心跳。断线后按指数退避重连，使用新连接标识让 Center 恢复会话，避免重复执行旧回合或重放旧控制命令。

从网页 Settings、后台通知的「本机设置」或加载失败页打开原生设置页。在网页 Settings → Devices 中生成配对信息，填入「Center 与设备配对」后保存并重连。已配对设备默认收起表单，点按 Center 地址即可编辑。

「ChatGPT 订阅登录」会打开系统浏览器并等待官方回环回调。选择「设备码登录」可复制设备码并打开激活页。登录凭证保存在应用私有的 `CODEX_HOME/auth.json`。点按「默认模型」或「推理档位」可选择并保存设置。

「屏幕共享与系统权限」可检查共享状态，管理无障碍、悬浮急停、所有文件访问权限（`MANAGE_EXTERNAL_STORAGE`）和通知。「诊断与高级」提供脱敏诊断日志及复制按钮、API Key 登录和电池优化设置。Android 14 或更新的版本还提供「停用子进程限制」入口，系统未公开该开关值时请在开发者选项中确认。[Android 开源项目设置实现](https://android.googlesource.com/platform/packages/apps/Settings/+/refs/heads/main/src/com/android/settings/development/PhantomProcessPreferenceController.java)

屏幕共享平时处于待命状态。远程画面或 AI 截屏回退到 `MediaProjection` 时，手机会显示共享请求。点击「继续共享」后还需系统授权。共享中可从本机设置或通知栏「停止共享」。最后一个观看者和需要共享的授权结束、锁屏或急停时会释放 `MediaProjection`、`VirtualDisplay` 与 `ImageReader`，前台服务类型切回 `dataSync`。

Yoke 在后台收到投屏或接管请求时，使用高优先级通知提供审批入口。通知关闭时，查看端会提示打开手机上的 Yoke。仍有效的请求会在进入应用后显示，用户可以继续或拒绝。

AI 首次调用看屏、操作或应用管理工具时会等待手机确认。用户可允许本回合、本会话，或显式开启「以后默认允许」。Android 11 及以上优先通过无障碍服务截屏，控屏期间可从左上角悬浮按钮急停。远程用户手动接管仍走 Surface 授权。[Computer Use 工具与授权界面](COMPUTER-USE.md)

原生 Jetpack Compose Material 3 客户端直接通过 OkHttp WebSocket/HTTPS 连接 Center，内置加密持久化会话 Cookie、Bloom 表达性主题（五套色板，含高对比黑白，另有深浅色、Material You 动态取色和阅读字号设置）、富文本 Markdown 渲染（GFM 表格、任务列表、代码块语法高亮、GitHub Alert、公式块与可点击文件引用）、项目看板、文件与 Git Diff 浏览、远程屏幕观看与接管、系统原生风格合并设置页以及 SQLite 持久化下载管理（支持进度、暂停/续传/取消/重试、导出至 `Downloads/Yoke` 并经 `FileProvider` 打开或分享）。项目插件的 `web_app` 视图按需加载隔离 WebView。[项目插件](../../docs/project-plugins.md)

聊天中的图片点按后进入全屏，单击切换工具栏。远控画面支持缩放和平移，悬浮控制栏可按需打开触控板和电脑键盘。

手机上线后自动登记 `android:screen`，设备面板显示「查看屏幕」入口。展开后才订阅观看，手机允许投屏后开始传送画面。观看另一部手机时优先请求 WebRTC 视频轨，协商失败时尝试数据通道图像，最后回退到 Center 快照。接管后输入优先走已绑定的直连或 TURN 数据通道。收起预览会结束该观看者的订阅。注册信息、画面与输入使用 `geometryEpoch` 区分屏幕布局，旋转后丢弃旧画面与旧坐标。手机撤销控制权时通知 Center 释放相应租约。断链时回收远程观看和控制状态。

观看[桌面](../../docs/desktop-control.md)时，Center 确认观看后才通过控制通道协商独立的 H.264 视频连接。手机只接收视频，不打开摄像头或麦克风。实时画面中断后会结束原观看者的手动控制，回退到单张快照，并在 1 秒、3 秒、9 秒后依次尝试重连。首次无法建立视频连接时可手动刷新快照。手机不会定时请求桌面快照。

## 在 Center 使用 Android 执行对话与项目

在新建对话或项目时选择已在线的手机。Android 仅支持 Codex，可在手机设置或网页设备设置中修改默认模型和推理档位。Center 保存消息历史。每个活跃回合单独启动手机上的 Codex app-server，最多同时运行四个回合。结束、销毁或断链后立即回收对应进程、工具授权与临时附件，下一回合用已保存的线程 ID 恢复。

- 项目目录以共享存储为根，未授予所有文件访问权限时改用应用私有的 `filesDir/workspaces`。新建项目允许在已有父目录下创建最后一级文件夹。Inspector 可查看授权范围内的文件。手机能识别 `.git` 目录，未内置 Git 和 GitHub CLI。
- 项目会话可使用 Center 授予的面板工具和本机 Android 工具。文件工具在私有项目中只能读取当前项目，在共享存储中实时检查系统权限。上传附件按回合保存在应用私有缓存中。
- 独立对话在获权时使用共享存储的 `.yoke/tasks/<会话标识>`，已有对话沿用原 `Arteam/conversations/<会话标识>` 目录。未获权时使用 `filesDir/tasks/<标识摘要>/workspace`。临时对话和目录项目均可发送图片、通过 Android MCP 读写授权目录中的文本文件，并在工具调用时向手机申请 AI 控屏。面板工具按角色授权。凭证、配置与 Codex 线程记录始终留在私有目录。

手机与桌面采用单用户信任模型。仅在信任的设备和中心上使用。每个工作区有独立的工作目录。`android_shell` 在该目录中调用 `/system/bin/sh`，可执行 `python3`、编辑文件和访问网络。单次命令限时 50 秒，合并返回前 48 KiB 的标准输出和错误。默认 HTTP 代理过滤私网地址，命令仍具有应用账号的文件和网络权限，可绕过代理并访问该账号的其他目录。

活跃任务期间，通知展示 Codex 进度，可按需持有 CPU 和 Wi-Fi 锁。任务结束后释放锁并关闭本回合的 Codex 进程。SQLite 在同一事务中写入同机对话消息和待同步记录。Node 重启时会标记被打断的回合，下一次提交会恢复已保存的线程，并使用手机上保存的授权默认值。

## 同机接口

受信任 Center 的主文档启动时注入 `window.__ARTEAM_LOCAL_NODE__`，与已发布的 Center 页面保持兼容。Surface 消息遵循架构契约，所有连接可看到 `controlMode`，租约只发送给持有连接。画面以 `surface_frame` 的 `meta` 和 Base64 `data` 发送。输入的坐标以 `SurfaceInfo.width` 和 `height` 所描述的屏幕像素为准。每个文档连接可订阅一条画面流。

网页 Settings 可调用 `openSettings()` 打开原生设置，`startLogin("chatgpt")` 或 `startLogin("device")` 打开相应的原生订阅登录流程。这两个方法返回 `Promise<boolean>`。用 `getStatus()` 读取 Center、Codex、任务及权限状态。需要主动结束同机控制会话时调用 `disconnect()`，该文档的观看和租约随即释放。

下列 JSON 消息通过同一个桥发送。请求可带 `hostId`。Node 使用自己的 `msgId` 和全局单调 `seq` 持久化消息。

| 请求 `type`                                 | 字段                                          | 响应                                                                                   |
| ------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `node_turn_start`                           | `workspaceId`、`requestId`、`text`            | `node_turn_accepted` 带 `message` 和 `duplicate`。后续持久化记录以 `node_message` 推送 |
| `node_turn_interrupt`、`node_session_close` | `workspaceId`                                 | 中断回合或关闭会话。关闭时撤销该会话的控屏授权                                         |
| `node_history`                              | `workspaceId`、可选 `afterSeq` 和 `requestId` | `result.messages`，每页最多 6 条                                                       |
| `node_files_list`、`node_files_read`        | 共享存储相对 `path`、可选 `requestId`         | `result` 包含目录项或最多 64 KiB 文件内容                                              |
| `node_sync_pull`                            | 可选 `afterSeq` 和 `requestId`                | `result.messages`，每页最多 6 条待同步消息                                             |
| `node_sync_ack`                             | 已持久化的 `msgId`、`seq`                     | `result.acknowledged`                                                                  |

Center 和同机网页都可在 `node_sync_available` 或重连时按序拉取 outbox。Center 持久化消息后按 `msgId`、`seq` 发送确认，未确认的记录会在下次拉取时重放。

## Bloom 外观与渲染测试

默认使用随仓库分发的 Google Sans Flex 拉丁字形，其他文字由系统字体回退。外观面板和设置页都可以切回系统字体。离线构建从 `tools/google-sans-flex.txt` 生成 Android 字体资源，并校验源字体的 SHA-256。源字体更新后，在仓库根目录运行 `python -B frontend/android/tools/prepare-font.py` 刷新该文件。仅刷新时需要 fontTools 和 Brotli。

`BloomRenderTest` 使用 Robolectric 的原生图形模式，在 `frontend/android/app/build/reports/bloom/` 输出窄屏渲染图供检查。图片使用模拟数据，真机上的字体回退、系统栏和输入法还需单独验证。
