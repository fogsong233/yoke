# 用脚本安装 Yoke

脚本面向 Windows x64 和使用 glibc 的 Linux x64。桌面包和无头 CLI 包均自带 Node.js、WebView 和核心依赖。默认复用本机已安装的 Agent CLI，也可在节点设置按需安装受管运行时。安装时无需管理员权限、外部 Node.js 或 npm。使用桌面包需有 WebView2 或对应的 Linux 桌面运行库。[Harness 配置](harnesses.md) · [原生安装包与桌面端说明](desktop.md)

## 在线安装

GitHub Releases 的默认下载目录为 `https://github.com/fogsong233/yoke/releases/latest/download`。将下文的 `release` 设为该地址或可信的 HTTPS 镜像。以下命令使用发布时已写入下载地址的安装脚本。若使用源码里的脚本，可传入 `--source`、`-Source` 或设置 `YOKE_RELEASES`。系统需有 tar，在线下载还需 curl。

Linux 可指定任意可写安装目录和已有配置目录，两个参数均使用绝对路径。

```sh
curl -fsSL "$release/install.sh" | sh -s -- --install-dir "$HOME/apps/yoke" --data-dir "$HOME/yoke-data"
```

Windows PowerShell 可任选一条命令。最后一条同时指定安装位置、数据位置和版本。

```powershell
irm "$release/install.ps1" | iex
curl.exe -fsSL "$release/install.ps1" | powershell -NoProfile -ExecutionPolicy Bypass -
& ([scriptblock]::Create((irm "$release/install.ps1"))) -InstallDir 'D:\apps\yoke' -DataDir 'D:\yoke-data' -Version '2.0.0'
```

默认安装桌面和 CLI。仅部署服务器时，Linux 追加 `--cli-only`，Windows 追加 `-CliOnly`。指定版本用 `--version` 或 `-Version`，省略时下载 `LATEST` 指定的版本。

脚本逐阶段显示版本解析、下载、校验、解包和安装。交互终端还显示下载进度。显式指定安装目录时，临时下载目录优先建在该盘。完整解包优先使用生效安装目录所在盘，目标盘没有可写的临时位置时使用系统临时目录。

## 离线安装

把同一发布目录的安装脚本、`LATEST`、相应平台的 `.tar.gz` 和配套 `.sha256` 一起复制到目标设备。安装脚本在解包前核对 SHA-256。校验值用于发现文件损坏，请从可信渠道取得脚本与校验值。

```sh
sh ./install.sh --source "$PWD" --cli-only --install-dir "$HOME/apps/yoke"
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Source 'D:\release' -InstallDir 'D:\apps\yoke' -DataDir 'D:\yoke-data'
```

也可直接传入带配套摘要的归档文件路径，或传入已解包的可信本地目录。后者直接执行目录中的 `runtime/node` 或 `runtime\node.exe`，不会验证外部摘要。目录中需保留完整的 `runtime`，桌面模式还需要同级的 `yoke-desktop` 或 `yoke-desktop.exe` 和随附动态库。请将源目录与安装位置分开。

## 首次运行和数据

安装成功后打开新终端，运行 `yoke --version` 和 `yoke data show` 检查生效位置。运行 `yoke desktop` 完成配对或创建本地中心。无头部署先在 `config.toml` 中[配置运行角色](distributed-hosts.md#启动角色)，再运行 `yoke start`。

| 平台    | 首次安装默认程序位置           | 用户级 PATH                                                        |
| ------- | ------------------------------ | ------------------------------------------------------------------ |
| Windows | `%LOCALAPPDATA%\Programs\Yoke` | 在 `HKCU\Environment\Path` 添加 `bin`，广播环境变更                |
| Linux   | `~/.local/opt/yoke`            | 写入 `.profile`、`.bashrc`、`.zshrc` 和 fish 的 `conf.d/yoke.fish` |

安装器通过随包 CLI 读取路径。Windows 的 `%LOCALAPPDATA%\Yoke\bootstrap.toml` 和 Linux 的 `$XDG_CONFIG_HOME/yoke/bootstrap.toml`（默认 `~/.config/yoke/bootstrap.toml`）只保存 `config_path`。实际程序位置和重数据路径由该配置文件中的 `[storage]` 管理。相对路径以配置文件所在目录为基准。已有目录可直接复用，安装器会保留配置中的其他设置。

```toml
[storage]
install_dir = 'D:\apps\yoke'
data_dir = 'D:\yoke-data'
```

- `yoke data use <已有目录>` 绑定已有 `config.toml`，保留原目录中的数据。
- `yoke data migrate <新目录>` 复制并校验数据。先停止使用该目录的服务和托盘。请在验证新位置后再自行处理原数据。
- `yoke start --config <文件>` 或 `yoke start --data-dir <目录>` 可为本次运行指定配置。`YOKE_CONFIG`、`YOKE_DATA_DIR`、`AGENT_TEAM_BASE_DIR` 也优先于固定引导文件。若路径与预期不符，请检查终端中的旧环境变量。
- 请勿把数据或配置放入程序专用的 `versions`、`current` 或 `bin`。Windows 的安装位置需要支持目录联接的本地卷。

## 状态目录升级

新的数据目录使用 `.yoke/`。历史位于 `.yoke/cache/history.db`，项目、任务、插件运行状态、日志和独立节点管理记录分别位于 `projects/`、`tasks/`、`plugin-runtime/`、`logs/` 和 `yoke-node/`。只有 `.agent-team/` 的现有目录自动沿用原处。两者同时存在时，服务拒绝启动，需先确认并保留正确的一份数据。

升级前，备份数据目录，退出托盘并停止独立中心及节点。升级需要在数据目录所在磁盘暂存完整的状态副本。显式指定 `--config <文件>` 或 `--data-dir <含配置文件的目录>` 可选择配置。默认使用当前已绑定的配置。

```sh
yoke upgrade --dry-run
yoke upgrade
yoke data show
```

预检和迁移都获取运行实例的同一把锁，校验 SQLite，并验证项目及会话的结构化元数据。迁移更新指向旧状态目录的本地工作区路径，保留历史原文和外部设备路径。预检不会切换目录。重复运行会报告目录已经升级。若进程在切换阶段异常退出，再次运行 `yoke upgrade` 可恢复后继续。升级前后的配置、上传和用户档案沿用原位置。项目工作树中的插件和收件箱各自识别原有根目录，单独管理。

## 升级和卸载

运行 `yoke update` 复用安装源、安装位置和包类型。更换离线目录可用 `yoke update --source <目录>`，指定版本可加 `--version <版本号>`。重跑安装脚本时如不指定安装位置，会沿用配置中的 `install_dir`。

指定已发布的旧版本时，同时将 `--source` 指向该版本的固定发布目录，例如 `https://github.com/fogsong233/yoke/releases/download/v2.0.0`。GitHub 的 `latest/download` 只提供当前桌面发行版的附件。

新版本先在 `versions` 下准备并检查，安装完成后通过 Linux 链接重命名或 Windows 目录联接更新切换 `current`。同一版本的不同构建可以并存。切换失败时尝试恢复原版本，意外中断后可重跑脚本。更新器只请求本次安装中正在运行的托盘退出，等待退出后再切换并以后台模式重启。独立运行的 CLI 进程请先手动停止。

`yoke uninstall` 清理本次安装管理的程序版本、快捷方式、PATH 项和 Linux 登录自启动服务，保留配置、引导文件与数据以便重装。也可执行 `sh scripts/uninstall.sh` 或 `.\scripts\uninstall.ps1 -InstallDir 'D:\apps\yoke'`。安装与卸载使用引导目录中 `install.lock.sqlite` 的系统排他锁，进程退出后锁自动释放。无需手动删除该文件。

**删除数据前先备份。** 仅显式执行 `yoke uninstall --purge-data`（PowerShell 脚本参数为 `-PurgeData`）才会请求删除当前已绑定的配置、引导文件及数据目录下的当前状态目录、`uploads` 和 `profiles`。

## 制作发布目录

先按[桌面构建流程](desktop.md#构建与校验)生成本平台的 `runtime` 和桌面可执行文件。然后在仓库根目录运行以下命令。

```sh
node scripts/installer/package.mjs --out dist/releases
node --test scripts/installer/installer.test.mjs
node --test scripts/installer/runtime.test.mjs
```

默认从 `frontend/desktop/dist/runtime` 和 `frontend/desktop/src-tauri/target/release` 读取产物。自定义构建目录时传 `--runtime <runtime目录>` 和 `--desktop <桌面可执行文件>`。可加 `--desktop-only` 或 `--cli-only` 只制作一种包。制作在线脚本时加 `--release-url <HTTPS发布目录>`，然后将生成的发布目录交给发布系统。

每个归档以 `yoke-<版本>-<win32或linux>-x64-<desktop或cli>.tar.gz` 命名。`.sha256` 只含十六进制摘要。可在 Linux 用 `sha256sum` 或在 Windows 用 `Get-FileHash -Algorithm SHA256` 复核。安装测试使用临时用户目录、模拟的 Windows 用户 PATH 和独立的安装目录。第二条测试直接运行随包 CLI，验证配置定位、启动、排他锁和迁移。可用 `YOKE_TEST_RUNTIME` 指定已构建的 runtime 目录。
