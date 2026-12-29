use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{self, Command, Stdio},
};

#[derive(Default, Deserialize, Serialize)]
pub struct Location {
    pub install_dir: Option<PathBuf>,
    pub data_dir: PathBuf,
    pub config_path: PathBuf,
    pub bootstrap: PathBuf,
    pub bound: bool,
    pub configured: bool,
}

pub fn node(resources: &Path) -> Command {
    let mut command = Command::new(resources.join(if cfg!(windows) { "node.exe" } else { "node" }));
    command.env_remove("NODE_PATH").env_remove("NODE_OPTIONS");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

fn root() -> Result<PathBuf, String> {
    env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .or_else(|| env::current_exe().ok())
        .and_then(|p| p.parent().map(Path::to_owned))
        .ok_or_else(|| "找不到应用文件夹。".into())
}

impl Location {
    fn selected_file(dir: &Path, existing: bool) -> Result<PathBuf, String> {
        if !dir.is_absolute() {
            return Err("请输入绝对路径。".into());
        }
        let file = if existing && dir.is_file() {
            dir.to_owned()
        } else {
            dir.join("config.toml")
        };
        if existing && !file.is_file() {
            return Err("该目录没有 config.toml，请选择已有配置文件或创建新目录。".into());
        }
        if !existing && file.exists() {
            return Err("目录已有配置，请选择“使用已有数据目录”。".into());
        }
        Ok(file)
    }

    pub fn preflight(
        resources: &Path,
        dir: &Path,
        existing: bool,
        active: Option<&Path>,
    ) -> Result<(), String> {
        let file = Self::selected_file(dir, existing)?;
        let mut cmd = node(resources);
        cmd.arg(resources.join("cli.cjs"))
            .args(["bootstrap", "check", "--config"])
            .arg(file);
        if existing {
            cmd.arg("--existing");
        }
        if let Some(data) = active {
            cmd.arg("--active").arg(data);
        }
        let result = cmd.output().map_err(|_| "无法运行随包 CLI。")?;
        match serde_json::from_slice::<String>(&result.stdout).as_deref() {
            Ok("ok") if result.status.success() => Ok(()),
            Ok("busy") => Err("该数据目录正在使用中，请先停止使用它的其他服务。".into()),
            Ok("unsafe") => {
                Err("该配置允许外部访问且没有登录认证，请改为仅监听本机或配置认证。".into())
            }
            _ => Err("目录校验失败，请检查配置内容、目录路径和读写权限。".into()),
        }
    }

    pub fn load(resources: &Path, selection: Option<(&Path, bool)>) -> Result<Self, String> {
        let mut cmd = node(resources);
        cmd.arg(resources.join("cli.cjs")).arg("bootstrap");
        if let Some((dir, existing)) = selection {
            let file = Self::selected_file(dir, existing)?;
            cmd.arg("set").arg("--config").arg(file);
            if existing {
                cmd.arg("--existing");
            } else {
                let previous = Self::load(resources, None).ok();
                let install = previous.and_then(|p| p.managed_root()).unwrap_or(root()?);
                cmd.arg("--install-dir")
                    .arg(install)
                    .arg("--data-dir")
                    .arg(dir);
            }
        } else {
            cmd.arg("get");
            let mut args = env::args_os().skip(1);
            while let Some(flag) = args.next() {
                if flag == "--config" || flag == "--data-dir" {
                    let value = args.next().ok_or("请提供配置或数据目录路径。")?;
                    cmd.arg(flag).arg(value);
                }
            }
        }
        let output = cmd.output().map_err(|_| "无法运行随包 CLI。")?;
        if !output.status.success() {
            return Err("无法读取或设置目录，请检查配置文件和访问权限。".into());
        }
        let location: Self =
            serde_json::from_slice(&output.stdout).map_err(|_| "无法读取目录信息。")?;
        if selection.is_some() && location.install_dir.is_none() {
            let result = node(resources)
                .arg(resources.join("cli.cjs"))
                .args(["bootstrap", "set", "--install-dir"])
                .arg(root()?)
                .arg("--config")
                .arg(&location.config_path)
                .output()
                .map_err(|_| "无法保存安装目录。")?;
            if !result.status.success() {
                return Err("无法保存安装目录。".into());
            }
            return serde_json::from_slice(&result.stdout).map_err(|_| "无法读取安装目录。".into());
        }
        Ok(location)
    }

    pub fn managed_root(&self) -> Option<PathBuf> {
        let root = self.install_dir.as_ref()?;
        let executable = env::current_exe().ok()?;
        let current = root.join("current").join(executable.file_name()?);
        (root.join(".yoke-install.json").is_file()
            && current.canonicalize().ok()? == executable.canonicalize().ok()?)
        .then(|| root.clone())
    }

    pub fn install_update(&self, resources: &Path) -> Result<process::Child, String> {
        let root = self.managed_root().ok_or("请使用当前安装的更新方式。")?;
        node(resources)
            .arg(resources.join("installer.mjs"))
            .arg("update")
            .current_dir(root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "无法启动安装器。".into())
    }

    pub fn register(&self) -> std::io::Result<()> {
        if !self.bound {
            return Ok(());
        }
        let dir = self
            .bootstrap
            .parent()
            .ok_or(std::io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(dir)?;
        let record = serde_json::json!({"pid":process::id(), "executable":env::current_exe()?});
        let tmp = dir.join(format!("desktop.{}.tmp", process::id()));
        fs::write(&tmp, record.to_string())?;
        fs::rename(tmp, dir.join("desktop.json"))
    }

    pub fn unregister(&self) {
        if !self.bound {
            return;
        }
        let file = self.bootstrap.with_file_name("desktop.json");
        if let Ok(raw) = fs::read(&file) {
            if let Ok(record) = serde_json::from_slice::<serde_json::Value>(&raw) {
                if record["pid"] == process::id() {
                    let _ = fs::remove_file(file);
                }
            }
        }
    }
}
