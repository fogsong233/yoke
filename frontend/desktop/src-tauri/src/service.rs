use crate::ui_error::UiError;
#[cfg(target_os = "linux")]
use std::{env, fs, path::PathBuf, process::Command};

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
pub fn enabled() -> Option<bool> {
    let path = unit()?;
    Some(
        path.parent()?
            .join("graphical-session.target.wants")
            .join(NAME)
            .exists(),
    )
}

#[cfg(not(target_os = "linux"))]
pub fn enabled() -> Option<bool> {
    None
}

#[cfg(not(target_os = "linux"))]
pub fn set(_enabled: bool, _install: Option<std::path::PathBuf>) -> Result<(), UiError> {
    Err(UiError::LinuxServiceOnly)
}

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
