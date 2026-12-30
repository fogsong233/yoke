use crate::ui_error::UiError;
use serde::Deserialize;
use tauri::{menu::MenuItem, Manager, WebviewWindow};

#[derive(Deserialize)]
pub enum Language {
    #[serde(rename = "en")]
    English,
    #[serde(rename = "zh-CN")]
    Chinese,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Labels<'a> {
    open_studio: &'a str,
    status_settings: &'a str,
    start_service: &'a str,
    stop_service: &'a str,
    restart_yoke: &'a str,
    exit_safely: &'a str,
}

pub const ITEMS: [&str; 6] = ["open", "status", "start", "stop", "restart", "exit"];

#[derive(Deserialize)]
struct Catalog<'a> {
    #[serde(rename = "en", borrow)]
    english: Labels<'a>,
    #[serde(rename = "zh-CN", borrow)]
    chinese: Labels<'a>,
}

pub fn labels(language: Language) -> [&'static str; ITEMS.len()] {
    let catalog: Catalog<'static> =
        serde_json::from_str(include_str!("../../ui/tray.json")).expect("invalid tray catalog");
    let labels = match language {
        Language::English => catalog.english,
        Language::Chinese => catalog.chinese,
    };
    [
        labels.open_studio,
        labels.status_settings,
        labels.start_service,
        labels.stop_service,
        labels.restart_yoke,
        labels.exit_safely,
    ]
}

pub struct TrayMenu(pub Vec<MenuItem<tauri::Wry>>);

#[tauri::command]
pub fn set_language(window: WebviewWindow, locale: Language) -> Result<(), UiError> {
    let app = super::trusted(&window)?;
    if let Some(menu) = app.try_state::<TrayMenu>() {
        for (item, text) in menu.0.iter().zip(labels(locale)) {
            item.set_text(text).map_err(|_| UiError::UpdateTrayFailed)?;
        }
    }
    Ok(())
}
