#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod runtime;
mod service;
mod storage;
mod tray_language;
mod ui_error;

use runtime::{AccessReceipt, Runtime, Status};
use serde::Serialize;
use serde_json::Value;
use std::{path::PathBuf, sync::Mutex};
use storage::ManagedRelease;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_updater::UpdaterExt;
use tray_language::{Language, TrayMenu};
use ui_error::UiError;

type State = Mutex<Runtime>;

fn trusted(window: &WebviewWindow) -> Result<&AppHandle, UiError> {
    if window.label() != "setup" {
        return Err(UiError::TrustedWindow);
    }
    Ok(window.app_handle())
}

fn state(app: &AppHandle) -> Status {
    let runtime = app.state::<State>();
    let mut runtime = runtime.lock().unwrap();
    let service = service::enabled(runtime.location.managed_root().as_deref());
    runtime.status(app.package_info().version.to_string(), service)
}

fn show(window: WebviewWindow) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

fn settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("setup") {
        show(window);
    }
}

fn close_studio(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("studio") {
        let _ = window.destroy();
    }
}

fn open_studio(app: &AppHandle) -> Result<(), UiError> {
    let Some(origin) = state(app).report.origin else {
        settings(app);
        return Ok(());
    };
    if let Some(window) = app.get_webview_window("studio") {
        show(window);
        return Ok(());
    }
    let url = Url::parse(&origin).map_err(|_| UiError::InvalidOrigin)?;
    if url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
    {
        return Err(UiError::HttpsRequired);
    }
    let allowed = url.origin();
    WebviewWindowBuilder::new(app, "studio", WebviewUrl::External(url))
        .title("Yoke Studio")
        .inner_size(1300.0, 860.0)
        .min_inner_size(460.0, 480.0)
        .disable_drag_drop_handler()
        .on_navigation(move |url| url.origin() == allowed)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .map_err(|_| UiError::OpenStudioFailed)?;
    Ok(())
}

#[tauri::command]
fn status(window: WebviewWindow) -> Result<Status, UiError> {
    Ok(state(trusted(&window)?))
}

#[tauri::command]
async fn start(window: WebviewWindow, setup: Option<Value>) -> Result<(), UiError> {
    trusted(&window)?
        .state::<State>()
        .lock()
        .unwrap()
        .start(setup)
}

#[tauri::command]
async fn desktop(window: WebviewWindow, enabled: bool) -> Result<AccessReceipt, UiError> {
    trusted(&window)?
        .state::<State>()
        .lock()
        .unwrap()
        .desktop(enabled)
}

#[tauri::command]
async fn stop(window: WebviewWindow) -> Result<(), UiError> {
    let app = trusted(&window)?;
    close_studio(app);
    app.state::<State>().lock().unwrap().stop();
    Ok(())
}

#[tauri::command]
async fn bind(window: WebviewWindow, folder: PathBuf, existing: bool) -> Result<(), UiError> {
    let app = trusted(&window)?;
    app.state::<State>()
        .lock()
        .unwrap()
        .bind(folder, existing)?;
    close_studio(app);
    Ok(())
}

#[tauri::command]
async fn browse(window: WebviewWindow, file: bool) -> Result<Option<PathBuf>, UiError> {
    trusted(&window)?;
    let dialog = rfd::FileDialog::new();
    Ok(if file {
        dialog.add_filter("TOML", &["toml"]).pick_file()
    } else {
        dialog.pick_folder()
    })
}

#[tauri::command]
async fn restart(window: WebviewWindow) -> Result<(), UiError> {
    let app = trusted(&window)?;
    close_studio(app);
    app.state::<State>().lock().unwrap().stop();
    app.restart()
}

#[tauri::command]
async fn studio(window: WebviewWindow) -> Result<(), UiError> {
    open_studio(trusted(&window)?)
}

#[tauri::command]
fn quit(window: WebviewWindow) -> Result<(), UiError> {
    trusted(&window)?.exit(0);
    Ok(())
}

#[tauri::command]
async fn service(window: WebviewWindow, enabled: bool) -> Result<(), UiError> {
    trusted(&window)?;
    let installed = window
        .state::<State>()
        .lock()
        .unwrap()
        .location
        .managed_root();
    service::set(enabled, installed)
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum UpdateState {
    ManagedUpdate { version: String },
    InstallerDone,
    NoUpdateSource,
    UpToDate,
    UpdateAvailable { version: String },
}

#[tauri::command]
async fn update(window: WebviewWindow, install: Option<String>) -> Result<UpdateState, UiError> {
    let app = trusted(&window)?;
    let managed = app.state::<State>().lock().unwrap().managed_updater();
    if let Some(updater) = managed {
        let current = app.package_info().version.to_string();
        return tauri::async_runtime::spawn_blocking(move || {
            let release = updater.check(&current)?;
            if let Some(version) = release.confirmed(install.as_deref()) {
                updater.install(version)?;
                return Ok(UpdateState::InstallerDone);
            }
            Ok(match release {
                ManagedRelease::ManagedUpdate { version } => UpdateState::ManagedUpdate { version },
                ManagedRelease::UpToDate => UpdateState::UpToDate,
                ManagedRelease::NoUpdateSource => UpdateState::NoUpdateSource,
            })
        })
        .await
        .map_err(|_| UiError::UpdateFailed)?;
    }
    if !app.config().plugins.0.contains_key("updater") {
        return Ok(UpdateState::NoUpdateSource);
    }
    let updater = app.updater().map_err(|_| UiError::InvalidUpdateSource)?;
    let Some(release) = updater
        .check()
        .await
        .map_err(|_| UiError::UpdateCheckFailed)?
    else {
        return Ok(UpdateState::UpToDate);
    };
    if install.as_ref() != Some(&release.version) {
        return Ok(UpdateState::UpdateAvailable {
            version: release.version,
        });
    }
    if release.download_url.scheme() != "https" {
        return Err(UiError::InsecureUpdate);
    }
    let bytes = release
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| UiError::UpdateVerificationFailed)?;
    close_studio(app);
    app.state::<State>().lock().unwrap().stop();
    release
        .install(bytes)
        .map_err(|_| UiError::UpdateInstallFailed)?;
    app.restart()
}

fn main() {
    let smoke = std::env::args().any(|arg| arg == "--smoke");
    let mut context = tauri::generate_context!();
    if smoke {
        context.config_mut().identifier.push_str(".smoke");
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|arg| arg == "--quit") {
                app.exit(0);
            } else if !args.iter().any(|arg| arg == "--background") {
                settings(app);
            }
        }))
        .invoke_handler(tauri::generate_handler![
            status,
            start,
            stop,
            studio,
            browse,
            bind,
            restart,
            service,
            desktop,
            update,
            quit,
            tray_language::set_language
        ])
        .setup(move |app| {
            if std::env::args().any(|arg| arg == "--quit") {
                app.handle().exit(0);
                return Ok(());
            }
            if app.config().plugins.0.contains_key("updater") {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            let exe = std::env::current_exe()?;
            let adjacent = exe.with_file_name("runtime");
            let shared = exe
                .parent()
                .and_then(|dir| dir.parent())
                .map(|prefix| prefix.join("share").join("yoke-desktop").join("runtime"));
            let resources = if adjacent.join("cli.cjs").is_file() {
                adjacent
            } else if let Some(dir) = shared.filter(|dir| dir.join("cli.cjs").is_file()) {
                dir
            } else {
                app.path().resource_dir()?.join("runtime")
            };
            let runtime = Runtime::new(resources);
            let background = std::env::args().any(|arg| arg == "--background");
            let configured = runtime.location.configured && runtime.location.bound;
            app.manage(Mutex::new(runtime));
            WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_navigation(|url| {
                    matches!(
                        (url.scheme(), url.host_str()),
                        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
                    )
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            if smoke {
                if !background || !configured {
                    app.handle().exit(1);
                } else {
                    app.state::<State>().lock().unwrap().location.register()?;
                }
                return Ok(());
            }
            let menu = Menu::new(app)?;
            let items = tray_language::ITEMS
                .into_iter()
                .zip(tray_language::labels(Language::English))
                .map(|(id, label)| MenuItem::with_id(app, id, label, true, None::<&str>))
                .collect::<tauri::Result<Vec<_>>>()?;
            for item in &items {
                menu.append(item)?;
            }
            app.manage(TrayMenu(items));
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Yoke Desktop")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if open_studio(&app).is_err() {
                                settings(&app);
                            }
                        });
                    }
                    "status" => settings(app),
                    "start" => {
                        let _ = app.state::<State>().lock().unwrap().start(None);
                        settings(app);
                    }
                    "stop" => {
                        close_studio(app);
                        app.state::<State>().lock().unwrap().stop();
                    }
                    "exit" => app.exit(0),
                    "restart" => {
                        app.state::<State>().lock().unwrap().stop();
                        app.request_restart();
                    }
                    _ => (),
                })
                .build(app)?;
            app.state::<State>().lock().unwrap().location.register()?;
            if !background {
                settings(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(context)
        .expect("Yoke Desktop startup failed")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(runtime) = app.try_state::<State>() {
                    let mut runtime = runtime.lock().unwrap();
                    runtime.stop();
                    runtime.location.unregister();
                }
            }
        });
}
