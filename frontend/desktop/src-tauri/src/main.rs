#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod runtime;
mod service;

use runtime::{Runtime, Status};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_updater::UpdaterExt;

type State = Mutex<Runtime>;

fn trusted(window: &WebviewWindow) -> Result<&AppHandle, String> {
    if window.label() != "setup" {
        return Err("请在本机设置窗口操作。".into());
    }
    Ok(window.app_handle())
}

fn state(app: &AppHandle) -> Status {
    app.state::<State>()
        .lock()
        .unwrap()
        .status(app.package_info().version.to_string(), service::enabled())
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

fn open_studio(app: &AppHandle) -> Result<(), String> {
    let Some(origin) = state(app).report.origin else {
        settings(app);
        return Ok(());
    };
    if let Some(window) = app.get_webview_window("studio") {
        show(window);
        return Ok(());
    }
    let url = Url::parse(&origin).map_err(|_| "中心地址无效。")?;
    if url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
    {
        return Err("远程中心需要 HTTPS。".into());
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
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn status(window: WebviewWindow) -> Result<Status, String> {
    Ok(state(trusted(&window)?))
}

#[tauri::command]
fn start(window: WebviewWindow, setup: Option<Value>) -> Result<(), String> {
    trusted(&window)?
        .state::<State>()
        .lock()
        .unwrap()
        .start(setup)
}

#[tauri::command]
fn desktop(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    trusted(&window)?
        .state::<State>()
        .lock()
        .unwrap()
        .desktop(enabled)
}

#[tauri::command]
async fn stop(window: WebviewWindow) -> Result<(), String> {
    let app = trusted(&window)?;
    close_studio(app);
    app.state::<State>().lock().unwrap().stop();
    Ok(())
}

#[tauri::command]
async fn archive(window: WebviewWindow) -> Result<(), String> {
    let app = trusted(&window)?;
    close_studio(app);
    app.state::<State>().lock().unwrap().archive()
}

#[tauri::command]
async fn studio(window: WebviewWindow) -> Result<(), String> {
    open_studio(trusted(&window)?)
}

#[tauri::command]
fn quit(window: WebviewWindow) -> Result<(), String> {
    trusted(&window)?.exit(0);
    Ok(())
}

#[tauri::command]
async fn service(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    trusted(&window)?;
    service::set(enabled)
}

#[tauri::command]
async fn update(window: WebviewWindow, install: Option<String>) -> Result<Value, String> {
    let app = trusted(&window)?;
    if !app.config().plugins.0.contains_key("updater") {
        return Ok(json!({"message": "此构建未配置更新源。"}));
    }
    let updater = app.updater().map_err(|_| "更新源配置无效。")?;
    let Some(release) = updater.check().await.map_err(|_| "无法检查更新。")? else {
        return Ok(json!({"message": "已是最新版本。"}));
    };
    if install.as_ref() != Some(&release.version) {
        return Ok(json!({"message": "安装将停止当前服务。", "version": release.version}));
    }
    if release.download_url.scheme() != "https" {
        return Err("更新包需要 HTTPS。".into());
    }
    let bytes = release
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| "下载或签名校验失败。")?;
    close_studio(app);
    app.state::<State>().lock().unwrap().stop();
    release
        .install(bytes)
        .map_err(|_| "安装失败，请重新启动服务。")?;
    app.restart()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|arg| arg == "--quit") {
                app.exit(0);
            } else {
                settings(app);
            }
        }))
        .invoke_handler(tauri::generate_handler![
            status, start, stop, studio, archive, service, desktop, update, quit
        ])
        .setup(|app| {
            if std::env::args().any(|arg| arg == "--quit") {
                app.handle().exit(0);
                return Ok(());
            }
            if app.config().plugins.0.contains_key("updater") {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            let folder = std::env::var_os("YOKE_DESKTOP_DATA_DIR")
                .map(std::path::PathBuf::from)
                .filter(|p| p.is_absolute())
                .map_or_else(|| app.path().app_local_data_dir(), Ok)?;
            let base = folder.join("data");
            let background = base.join("config.toml").exists()
                && std::env::args().any(|arg| arg == "--background");
            let mut runtime = Runtime::new(base, app.path().resource_dir()?.join("runtime"));
            let _ = runtime.start(None);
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
            let item = |id, label| MenuItem::with_id(app, id, label, true, None::<&str>);
            let menu = Menu::with_items(
                app,
                &[
                    &item("open", "打开 Studio")?,
                    &item("status", "状态与设置")?,
                    &item("start", "启动服务")?,
                    &item("stop", "停止服务")?,
                    &item("exit", "安全退出")?,
                ],
            )?;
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
                    _ => (),
                })
                .build(app)?;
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
        .build(tauri::generate_context!())
        .expect("Yoke Desktop startup failed")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(runtime) = app.try_state::<State>() {
                    runtime.lock().unwrap().stop();
                }
            }
        });
}
