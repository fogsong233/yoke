use crate::ui_error::UiError;
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{self, Command, Stdio},
};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Preflight {
    Ok,
    Busy,
    StateConflict,
    UpgradePending,
    Unsafe,
    InvalidState,
}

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

fn root() -> Result<PathBuf, UiError> {
    env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .or_else(|| env::current_exe().ok())
        .and_then(|p| p.parent().map(Path::to_owned))
        .ok_or_else(|| UiError::AppFolderMissing)
}

impl Location {
    fn selected_file(dir: &Path, existing: bool) -> Result<PathBuf, UiError> {
        if !dir.is_absolute() {
            return Err(UiError::AbsolutePathRequired);
        }
        let file = if existing && dir.is_file() {
            dir.to_owned()
        } else {
            dir.join("config.toml")
        };
        if existing && !file.is_file() {
            return Err(UiError::MissingConfig);
        }
        if !existing && file.exists() {
            return Err(UiError::AlreadyConfigured);
        }
        Ok(file)
    }

    pub fn preflight(
        resources: &Path,
        dir: &Path,
        existing: bool,
        active: Option<&Path>,
    ) -> Result<(), UiError> {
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
        let result = cmd.output().map_err(|_| UiError::CliFailed)?;
        match serde_json::from_slice::<Preflight>(&result.stdout) {
            Ok(Preflight::Ok) if result.status.success() => Ok(()),
            Ok(Preflight::Busy) => Err(UiError::DataBusy),
            Ok(Preflight::StateConflict) => Err(UiError::StateConflict),
            Ok(Preflight::UpgradePending) => Err(UiError::UpgradePending),
            Ok(Preflight::Unsafe) => Err(UiError::UnsafeConfig),
            _ => Err(UiError::PreflightFailed),
        }
    }

    pub fn load(resources: &Path, selection: Option<(&Path, bool)>) -> Result<Self, UiError> {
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
                    let value = args.next().ok_or(UiError::MissingPath)?;
                    cmd.arg(flag).arg(value);
                }
            }
        }
        let output = cmd.output().map_err(|_| UiError::CliFailed)?;
        if !output.status.success() {
            return Err(UiError::SettingsPathFailed);
        }
        let location: Self =
            serde_json::from_slice(&output.stdout).map_err(|_| UiError::ReadDirectoryFailed)?;
        if selection.is_some() && location.install_dir.is_none() {
            let result = node(resources)
                .arg(resources.join("cli.cjs"))
                .args(["bootstrap", "set", "--install-dir"])
                .arg(root()?)
                .arg("--config")
                .arg(&location.config_path)
                .output()
                .map_err(|_| UiError::SaveInstallFailed)?;
            if !result.status.success() {
                return Err(UiError::SaveInstallFailed);
            }
            return serde_json::from_slice(&result.stdout).map_err(|_| UiError::ReadInstallFailed);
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

    pub fn install_update(&self, resources: &Path) -> Result<process::Child, UiError> {
        let root = self
            .managed_root()
            .ok_or(UiError::InstalledUpdaterRequired)?;
        node(resources)
            .arg(resources.join("installer.mjs"))
            .arg("update")
            .current_dir(root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| UiError::InstallerFailed)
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
