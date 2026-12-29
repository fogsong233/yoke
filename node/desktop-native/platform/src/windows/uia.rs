use super::{Capture, Dpi};
use crate::{Element, Inspection, Size};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::HWND,
    System::Com::*,
    UI::{Accessibility::*, WindowsAndMessaging::GetForegroundWindow},
};

fn role(kind: UIA_CONTROLTYPE_ID) -> &'static str {
    const NAMES: [&str; 41] = [
        "Button",
        "Calendar",
        "CheckBox",
        "ComboBox",
        "Edit",
        "Hyperlink",
        "Image",
        "ListItem",
        "List",
        "Menu",
        "MenuBar",
        "MenuItem",
        "ProgressBar",
        "RadioButton",
        "ScrollBar",
        "Slider",
        "Spinner",
        "StatusBar",
        "Tab",
        "TabItem",
        "Text",
        "ToolBar",
        "ToolTip",
        "Tree",
        "TreeItem",
        "Custom",
        "Group",
        "Thumb",
        "DataGrid",
        "DataItem",
        "Document",
        "SplitButton",
        "Window",
        "Pane",
        "Header",
        "HeaderItem",
        "Table",
        "TitleBar",
        "Separator",
        "SemanticZoom",
        "AppBar",
    ];
    let index = kind.0.wrapping_sub(UIA_ButtonControlTypeId.0) as usize;
    NAMES.get(index).copied().unwrap_or("Custom")
}

impl Capture {
    pub(crate) fn inspect(&self, size: Size, stop: Arc<AtomicBool>) -> Option<Inspection> {
        let window = unsafe { GetForegroundWindow() }.0 as usize;
        if window == 0 {
            return None;
        }
        Inspection::start(move || unsafe {
            let Ok(_dpi) = Dpi::enter() else {
                return vec![];
            };
            if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
                return vec![];
            }
            let hwnd = HWND(window as _);
            let elements = controls(hwnd, size, &stop).unwrap_or_default();
            CoUninitialize();
            if hwnd == GetForegroundWindow() {
                elements
            } else {
                vec![]
            }
        })
    }
}

unsafe fn controls(
    window: HWND,
    size: Size,
    stop: &AtomicBool,
) -> windows::core::Result<Vec<Element>> {
    let deadline = Instant::now() + Duration::from_millis(175);
    let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
    let walker = automation.ControlViewWalker()?;
    let mut queue = VecDeque::from([automation.ElementFromHandle(window)?]);
    let mut controls = vec![];
    let mut visited = 0;
    let running = || {
        Instant::now() < deadline
            && !stop.load(Ordering::Acquire)
            && window == GetForegroundWindow()
    };
    while let Some(item) = queue.pop_front() {
        if !running() || controls.len() >= 80 {
            break;
        }
        visited += 1;
        if item.CurrentIsPassword()?.as_bool() || item.CurrentIsOffscreen()?.as_bool() {
            continue;
        }
        let kind = item.CurrentControlType()?;
        if item.CurrentIsEnabled()?.as_bool()
            && (item.CurrentIsKeyboardFocusable()?.as_bool()
                || [
                    UIA_ButtonControlTypeId,
                    UIA_HyperlinkControlTypeId,
                    UIA_MenuItemControlTypeId,
                ]
                .contains(&kind))
        {
            let bounds = item.CurrentBoundingRectangle()?;
            let mut element = Element {
                role: role(kind).into(),
                name: String::new(),
                x: bounds.left,
                y: bounds.top,
                width: bounds.right.saturating_sub(bounds.left),
                height: bounds.bottom.saturating_sub(bounds.top),
            };
            if element.visible(size) && running() {
                element.name = item.CurrentName()?.to_string().chars().take(120).collect();
                controls.push(element);
            }
        }
        let mut child = walker.GetFirstChildElement(&item);
        while let Ok(next) = child {
            if visited + queue.len() >= 300 || !running() {
                break;
            }
            child = walker.GetNextSiblingElement(&next);
            queue.push_back(next);
        }
    }
    Ok(controls)
}
