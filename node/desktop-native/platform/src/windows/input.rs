use super::{active, Windows};
use crate::{Button, Input, Modifier, Result, UNSUPPORTED};
use windows::Win32::UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*};

fn send(events: &[INPUT]) -> Result<()> {
    let count = unsafe { SendInput(events, size_of::<INPUT>() as i32) } as usize;
    if count == events.len() {
        return Ok(());
    }
    let releases = rollback(events, count);
    if count > 0 && !releases.is_empty() {
        unsafe {
            SendInput(&releases, size_of::<INPUT>() as i32);
        }
    }
    Err("Windows rejected desktop input".into())
}

fn rollback(events: &[INPUT], count: usize) -> Vec<INPUT> {
    // Both shortcuts and UTF-16 pairs release keys in stack order.
    let mut pending = Vec::new();
    for event in &events[..count] {
        if event.r#type != INPUT_KEYBOARD {
            continue;
        }
        let mut key = unsafe { event.Anonymous.ki };
        if key.dwFlags.contains(KEYEVENTF_KEYUP) {
            pending.pop();
        } else {
            key.dwFlags |= KEYEVENTF_KEYUP;
            pending.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 { ki: key },
            });
        }
    }
    pending.reverse();
    pending
}

fn mouse(flags: MOUSE_EVENT_FLAGS, data: i32, dx: i32, dy: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dwFlags: flags,
                mouseData: data as u32,
                dx,
                dy,
                ..Default::default()
            },
        },
    }
}

fn keyboard(vk: VIRTUAL_KEY, unit: Option<u16>, up: bool) -> INPUT {
    let mut flags = if unit.is_some() {
        KEYEVENTF_UNICODE
    } else if (0x21..=0x2e).contains(&vk.0) || vk == VK_LWIN || vk == VK_APPS {
        KEYEVENTF_EXTENDEDKEY
    } else {
        KEYBD_EVENT_FLAGS(0)
    };
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: unit.unwrap_or_default(),
                dwFlags: flags,
                ..Default::default()
            },
        },
    }
}

fn modifier(value: &Modifier) -> VIRTUAL_KEY {
    match value {
        Modifier::Shift => VK_SHIFT,
        Modifier::Alt => VK_MENU,
        Modifier::Control => VK_CONTROL,
        Modifier::Meta => VK_LWIN,
    }
}

fn shortcut(key: &str, modifiers: &[Modifier]) -> Result<Vec<INPUT>> {
    let mut keys: Vec<_> = modifiers.iter().map(modifier).collect();
    let code = match key {
        "Backspace" => VK_BACK,
        "Tab" => VK_TAB,
        "Enter" => VK_RETURN,
        "Shift" => VK_SHIFT,
        "Control" => VK_CONTROL,
        "Alt" => VK_MENU,
        "Pause" => VK_PAUSE,
        "CapsLock" => VK_CAPITAL,
        "Escape" => VK_ESCAPE,
        "Space" => VK_SPACE,
        "PageUp" => VK_PRIOR,
        "PageDown" => VK_NEXT,
        "End" => VK_END,
        "Home" => VK_HOME,
        "ArrowLeft" => VK_LEFT,
        "ArrowUp" => VK_UP,
        "ArrowRight" => VK_RIGHT,
        "ArrowDown" => VK_DOWN,
        "PrintScreen" => VK_SNAPSHOT,
        "Insert" => VK_INSERT,
        "Delete" => VK_DELETE,
        "Meta" => VK_LWIN,
        "ContextMenu" => VK_APPS,
        _ if key.encode_utf16().count() == 1 => {
            let mapped = unsafe { VkKeyScanW(key.encode_utf16().next().ok_or(UNSUPPORTED)?) };
            if mapped == -1 {
                return Err(UNSUPPORTED.into());
            }
            for (mask, modifier) in [(256, VK_SHIFT), (512, VK_CONTROL), (1024, VK_MENU)] {
                if mapped & mask != 0 && !keys.contains(&modifier) {
                    keys.push(modifier);
                }
            }
            VIRTUAL_KEY(mapped as u16 & 255)
        }
        _ => {
            let n = key
                .strip_prefix('F')
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|n| (1..=24).contains(n))
                .ok_or(UNSUPPORTED)?;
            VIRTUAL_KEY(VK_F1.0 + n - 1)
        }
    };
    keys.push(code);
    Ok(keys
        .iter()
        .map(|&k| keyboard(k, None, false))
        .chain(keys.iter().rev().map(|&k| keyboard(k, None, true)))
        .collect())
}

fn text_input(text: &str) -> Vec<INPUT> {
    text.encode_utf16()
        .flat_map(|unit| {
            let (vk, unicode) = match unit {
                10 => (VK_RETURN, None),
                9 => (VK_TAB, None),
                _ => (VIRTUAL_KEY(0), Some(unit)),
            };
            [keyboard(vk, unicode, false), keyboard(vk, unicode, true)]
        })
        .collect()
}

impl Input for Windows {
    fn active(&mut self) -> bool {
        let mut msg = MSG::default();
        let pressed = unsafe { PeekMessageW(&mut msg, None, WM_HOTKEY, WM_HOTKEY, PM_REMOVE) };
        !pressed.as_bool() && active(self.size)
    }

    fn move_to(&mut self, x: u32, y: u32) -> Result<()> {
        let center = |v, length| (((2u32 * v + 1u32) * 32768u32) / length) as i32;
        send(&[mouse(
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE,
            0,
            center(x, self.size.0),
            center(y, self.size.1),
        )])
    }

    fn button(&mut self, button: Button, pressed: bool) -> Result<()> {
        let flags = match (button, pressed) {
            (Button::Left, true) => MOUSEEVENTF_LEFTDOWN,
            (Button::Left, false) => MOUSEEVENTF_LEFTUP,
            (Button::Right, true) => MOUSEEVENTF_RIGHTDOWN,
            (Button::Right, false) => MOUSEEVENTF_RIGHTUP,
            (Button::Middle, true) => MOUSEEVENTF_MIDDLEDOWN,
            (Button::Middle, false) => MOUSEEVENTF_MIDDLEUP,
        };
        send(&[mouse(flags, 0, 0, 0)])
    }

    fn modifier(&mut self, value: Modifier, pressed: bool) -> Result<()> {
        send(&[keyboard(modifier(&value), None, !pressed)])
    }

    fn scroll(&mut self, dx: f64, dy: f64) -> Result<()> {
        for (delta, flags) in [(dx, MOUSEEVENTF_HWHEEL), (-dy, MOUSEEVENTF_WHEEL)] {
            if delta != 0. {
                let ticks = delta.signum() * (delta.abs() * 1.2).round().max(1.);
                send(&[mouse(flags, ticks as i32, 0, 0)])?;
            }
        }
        Ok(())
    }

    fn key(&mut self, key: &str, modifiers: &[Modifier]) -> Result<()> {
        send(&shortcut(key, modifiers)?)
    }

    fn text(&mut self, text: &str) -> Result<()> {
        send(&text_input(text))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_input_releases_only_injected_keys() {
        let keys = shortcut("ArrowLeft", &[Modifier::Control, Modifier::Shift]).unwrap();
        let releases = rollback(&keys, 1);
        assert_eq!(releases.len(), 1);
        unsafe {
            assert_eq!(releases[0].Anonymous.ki.wVk, VK_CONTROL);
            assert!(releases[0].Anonymous.ki.dwFlags.contains(KEYEVENTF_KEYUP));
        }
        assert_eq!(rollback(&keys, 4).len(), 2);
        assert!(rollback(&text_input("xy"), 2).is_empty());
    }

    #[test]
    fn preserves_unicode_pairs_and_releases_modifiers_in_reverse() {
        let text = text_input("🧩\n");
        assert_eq!(text.len(), 6);
        let keys = shortcut("ArrowLeft", &[Modifier::Alt, Modifier::Control]).unwrap();
        unsafe {
            assert_eq!(text[4].Anonymous.ki.wVk, VK_RETURN);
            assert!(text[3]
                .Anonymous
                .ki
                .dwFlags
                .contains(KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
            assert_eq!(keys[0].Anonymous.ki.wVk, VK_MENU);
            assert_eq!(keys[5].Anonymous.ki.wVk, VK_MENU);
            assert!(keys[3]
                .Anonymous
                .ki
                .dwFlags
                .contains(KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP));
        }
    }
}
