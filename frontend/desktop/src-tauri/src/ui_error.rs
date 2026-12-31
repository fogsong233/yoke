use serde::Serialize;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UiError {
    TrustedWindow,
    InvalidOrigin,
    HttpsRequired,
    OpenStudioFailed,
    UpdateFailed,
    InvalidUpdateSource,
    UpdateCheckFailed,
    InsecureUpdate,
    UpdateVerificationFailed,
    UpdateInstallFailed,
    TrayRecordFailed,
    ChangedConfig,
    StartRuntimeFailed,
    StartFirst,
    AccessUnknown,
    AppFolderMissing,
    AbsolutePathRequired,
    MissingConfig,
    AlreadyConfigured,
    CliFailed,
    DataBusy,
    StateConflict,
    UpgradePending,
    UnsafeConfig,
    PreflightFailed,
    MissingPath,
    SettingsPathFailed,
    ReadDirectoryFailed,
    SaveInstallFailed,
    ReadInstallFailed,
    InstallerFailed,
    #[cfg_attr(any(target_os = "linux", target_os = "windows"), allow(dead_code))]
    UnsupportedServicePlatform,
    Utf8PathRequired,
    PlainPathRequired,
    #[cfg_attr(target_os = "windows", allow(dead_code))]
    UserConfigMissing,
    ServiceExists,
    ConfigureServiceFailed,
    AppMissing,
    UpdateTrayFailed,
    #[cfg_attr(target_os = "windows", allow(dead_code))]
    ServiceFileFailed,
}
