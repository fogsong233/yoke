use crate::ui_error::UiError;
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::{env, fs, process::Command};

#[cfg(target_os = "linux")]
const NAME: &str = "yoke-desktop.service";
#[cfg(target_os = "linux")]
const HEADER: &str = "# Managed by Yoke Desktop\n";

#[cfg(target_os = "linux")]
fn unit() -> Option<PathBuf> {
    let config = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| env::var_os("HOME").map(|dir| PathBuf::from(dir).join(".config")))?;
    Some(config.join("systemd/user").join(NAME))
}

#[cfg(target_os = "linux")]
pub fn enabled(_install: Option<&Path>) -> Option<bool> {
    let path = unit()?;
    Some(
        path.parent()?
            .join("graphical-session.target.wants")
            .join(NAME)
            .exists(),
    )
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
pub fn enabled(_install: Option<&Path>) -> Option<bool> {
    None
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
pub fn set(_enabled: bool, _install: Option<PathBuf>) -> Result<(), UiError> {
    Err(UiError::UnsupportedServicePlatform)
}

#[cfg(target_os = "windows")]
mod windows {
    use super::*;
    use std::io::{self, ErrorKind};
    use winreg::{
        enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_SZ},
        RegKey,
    };

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const OWNER: &str = r"Software\Yoke\Desktop";
    const NAME: &str = "YokeDesktop";
    const COMMAND: &str = "AutostartCommand";

    fn definition(executable: &Path) -> Result<String, UiError> {
        let path = executable.to_str().ok_or(UiError::Utf8PathRequired)?;
        if !executable.is_absolute() || path.contains(['\n', '\r', '"', '\0', '%']) {
            return Err(UiError::PlainPathRequired);
        }
        Ok(format!("\"{path}\" --background"))
    }

    fn executable(
        install: Option<&Path>,
        current: impl FnOnce() -> io::Result<PathBuf>,
    ) -> io::Result<PathBuf> {
        match install {
            Some(root) => Ok(root.join("current").join("yoke-desktop.exe")),
            None => current(),
        }
    }

    fn read(root: &RegKey, key: &str, name: &str) -> io::Result<Option<String>> {
        let value = root
            .open_subkey(key)
            .and_then(|entry| entry.get_raw_value(name));
        match value {
            Ok(value) if value.vtype == REG_SZ => {
                use winreg::types::FromRegValue;
                String::from_reg_value(&value).map(Some)
            }
            Ok(_) => Err(io::Error::new(
                ErrorKind::InvalidData,
                "Unexpected startup value type",
            )),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn enabled(install: Option<&Path>) -> Option<bool> {
        let command = executable(install, std::env::current_exe)
            .ok()
            .and_then(|path| definition(&path).ok());
        let root = RegKey::predef(HKEY_CURRENT_USER);
        Some(
            command.is_some()
                && read(&root, RUN, NAME).ok().flatten() == command
                && read(&root, OWNER, COMMAND).ok().flatten() == command,
        )
    }

    pub fn set(enabled: bool, install: Option<PathBuf>) -> Result<(), UiError> {
        let path = executable(install.as_deref(), std::env::current_exe)
            .map_err(|_| UiError::AppMissing)?;
        let command = definition(&path)?;
        let root = RegKey::predef(HKEY_CURRENT_USER);
        let error = |_| UiError::ConfigureServiceFailed;
        let existing = read(&root, RUN, NAME).map_err(|err| {
            if err.kind() == ErrorKind::InvalidData {
                UiError::ServiceExists
            } else {
                UiError::ConfigureServiceFailed
            }
        })?;
        let marker = read(&root, OWNER, COMMAND).map_err(error)?;
        if existing
            .as_deref()
            .is_some_and(|value| value != command || marker.as_deref() != Some(value))
        {
            return Err(UiError::ServiceExists);
        }
        if enabled && existing.is_none() {
            let (owner, _) = root.create_subkey(OWNER).map_err(error)?;
            let (run, _) = root.create_subkey(RUN).map_err(error)?;
            owner.set_value(COMMAND, &command).map_err(error)?;
            run.set_value(NAME, &command).map_err(error)?;
        } else if !enabled && existing.is_some() {
            let run = root
                .open_subkey_with_flags(RUN, KEY_READ | KEY_WRITE)
                .map_err(error)?;
            let owner = root
                .open_subkey_with_flags(OWNER, KEY_READ | KEY_WRITE)
                .map_err(error)?;
            run.delete_value(NAME).map_err(error)?;
            owner.delete_value(COMMAND).map_err(error)?;
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn managed_autostart_follows_current_and_quotes_the_executable() {
            let path = executable(Some(Path::new(r"D:\App Files\Yoke")), || {
                panic!("managed path")
            })
            .unwrap();
            assert_eq!(
                definition(&path).unwrap(),
                r#""D:\App Files\Yoke\current\yoke-desktop.exe" --background"#
            );
            let native = PathBuf::from(r"C:\Program Files\Yoke\yoke-desktop.exe");
            assert_eq!(executable(None, || Ok(native.clone())).unwrap(), native);
            for bad in [
                r"D:desktop.exe",
                "D:\\bad\n.exe",
                "D:\\a\".exe",
                "D:\\%APPDATA%.exe",
            ] {
                assert!(definition(Path::new(bad)).is_err());
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub use windows::{enabled, set};

#[cfg(target_os = "linux")]
fn definition(executable: &std::path::Path) -> Result<String, UiError> {
    let path = executable.to_str().ok_or(UiError::Utf8PathRequired)?;
    if !executable.is_absolute() || path.contains(['\n', '\r', '"', '\\', '%', '$']) {
        return Err(UiError::PlainPathRequired);
    }
    Ok(format!(
        "{HEADER}[Unit]\nDescription=Yoke Desktop\nPartOf=graphical-session.target\n\n[Service]\nExecStart=\"{path}\" --background\nRestart=on-failure\n\n[Install]\nWantedBy=graphical-session.target\n"
    ))
}

#[cfg(target_os = "linux")]
pub fn set(enabled: bool, install: Option<PathBuf>) -> Result<(), UiError> {
    let unit = unit().ok_or(UiError::UserConfigMissing)?;
    if let Ok(metadata) = fs::symlink_metadata(&unit) {
        if !metadata.is_file()
            || !fs::read_to_string(&unit).is_ok_and(|text| text.starts_with(HEADER))
        {
            return Err(UiError::ServiceExists);
        }
    }
    let run = |args: &[&str]| {
        if Command::new("systemctl")
            .arg("--user")
            .args(args)
            .status()
            .is_ok_and(|status| status.success())
        {
            return Ok(());
        }
        Err(UiError::ConfigureServiceFailed)
    };
    if enabled {
        let executable = install
            .map(|dir| dir.join("current/yoke-desktop"))
            .or_else(|| env::var_os("APPIMAGE").map(PathBuf::from))
            .or_else(|| env::current_exe().ok())
            .ok_or(UiError::AppMissing)?;
        let definition = definition(&executable)?;
        fs::create_dir_all(unit.parent().unwrap()).map_err(|_| UiError::ServiceFileFailed)?;
        fs::write(&unit, definition).map_err(|_| UiError::ServiceFileFailed)?;
        run(&["daemon-reload"])?;
        run(&["enable", NAME])?;
    } else {
        run(&["disable", NAME])?;
        fs::remove_file(unit).map_err(|_| UiError::ServiceFileFailed)?;
        run(&["daemon-reload"])?;
    }
    Ok(())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn graphical_session_uses_the_persistent_image_path() {
        let unit = definition(std::path::Path::new("/home/me/App Images/Yoke.AppImage")).unwrap();
        assert!(unit.contains("ExecStart=\"/home/me/App Images/Yoke.AppImage\" --background"));
        assert!(unit.contains("WantedBy=graphical-session.target"));
        for path in ["./yoke", "/a%u", "/b\nExecStart=bad", "/a$HOME", "/b\"c"] {
            assert!(definition(std::path::Path::new(path)).is_err());
        }
    }
}
