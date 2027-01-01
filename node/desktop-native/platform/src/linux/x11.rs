use super::{character, chord, keysym, modifier};
use crate::{check_size, Button, Input, Modifier, Result, Size, HOTKEY, UNAVAILABLE, UNSUPPORTED};
use x11rb::{
    connection::{Connection, RequestConnection},
    protocol::{screensaver, xproto::*, xtest, Event},
    rust_connection::RustConnection,
};

type Display = RustConnection;

pub(crate) struct Screen {
    conn: Display,
    root: Window,
    pixels: Vec<u8>,
}

impl Screen {
    pub(super) fn bgra(&mut self, (w, h): Size) -> Result<&[u8]> {
        let reply = self
            .conn
            .get_image(
                ImageFormat::Z_PIXMAP,
                self.root,
                0,
                0,
                w as u16,
                h as u16,
                u32::MAX,
            )
            .map_err(|_| UNAVAILABLE)?
            .reply()
            .map_err(|_| UNAVAILABLE)?;
        if reply.data.len() != (w * h * 4) as usize || !matches!(reply.depth, 24 | 32) {
            return Err(UNAVAILABLE.into());
        }
        self.pixels = reply.data;
        Ok(&self.pixels)
    }
}

pub(super) struct X11 {
    conn: Display,
    root: Window,
    size: Size,
    stop_key: u8,
    saver: bool,
    mapping: GetKeyboardMappingReply,
}

fn mapping(conn: &Display) -> Result<GetKeyboardMappingReply> {
    let setup = conn.setup();
    let count = setup.max_keycode - setup.min_keycode + 1;
    let mapping = conn
        .get_keyboard_mapping(setup.min_keycode, count)
        .map_err(|_| UNAVAILABLE)?
        .reply()
        .map_err(|_| UNAVAILABLE)?;
    if mapping.keysyms_per_keycode == 0 {
        return Err(UNAVAILABLE.into());
    }
    Ok(mapping)
}

pub(super) fn open() -> Result<(Size, X11, Screen)> {
    let (conn, index) = x11rb::connect(None).map_err(|_| UNAVAILABLE)?;
    let screen = &conn.setup().roots[index];
    let root = screen.root;
    if conn
        .extension_information("XWAYLAND")
        .map_err(|_| UNAVAILABLE)?
        .is_some()
    {
        return Err("Wayland requires a Portal session".into());
    }
    xtest::get_version(&conn, 2, 2)
        .map_err(|_| "XTEST unavailable")?
        .reply()
        .map_err(|_| "XTEST unavailable")?;
    let saver = conn
        .extension_information(screensaver::X11_EXTENSION_NAME)
        .map_err(|_| UNAVAILABLE)?
        .is_some();
    let visual = screen
        .allowed_depths
        .iter()
        .flat_map(|d| &d.visuals)
        .find(|v| v.visual_id == screen.root_visual)
        .ok_or(UNAVAILABLE)?;
    let packed = conn
        .setup()
        .pixmap_formats
        .iter()
        .any(|format| format.depth == screen.root_depth && format.bits_per_pixel == 32);
    if !packed
        || conn.setup().image_byte_order != ImageOrder::LSB_FIRST
        || (visual.red_mask, visual.green_mask, visual.blue_mask) != (0xff0000, 0xff00, 0xff)
    {
        return Err("Unsupported X11 screen format".into());
    }
    let size = check_size(
        screen.width_in_pixels.into(),
        screen.height_in_pixels.into(),
    )?;
    let mapping = mapping(&conn)?;
    let mut input = X11 {
        conn,
        root,
        size,
        stop_key: 0,
        saver,
        mapping,
    };
    input.stop_key = input.lookup(keysym("F11")?).map_err(|_| HOTKEY)?.0;
    for mask in 0..8 {
        let mut modifiers = ModMask::CONTROL | ModMask::SHIFT;
        for (bit, extra) in [(1, ModMask::LOCK), (2, ModMask::M2), (4, ModMask::M5)] {
            if mask & bit != 0 {
                modifiers |= extra;
            }
        }
        input
            .conn
            .grab_key(
                false,
                root,
                modifiers,
                input.stop_key,
                GrabMode::ASYNC,
                GrabMode::ASYNC,
            )
            .map_err(|_| HOTKEY)?
            .check()
            .map_err(|_| HOTKEY)?;
    }
    if !input.active() {
        return Err(UNAVAILABLE.into());
    }
    let (conn, screen_index) = x11rb::connect(None).map_err(|_| UNAVAILABLE)?;
    if conn.setup().roots[screen_index].root != root {
        return Err(UNAVAILABLE.into());
    }
    Ok((
        size,
        input,
        Screen {
            conn,
            root,
            pixels: vec![],
        },
    ))
}

impl X11 {
    fn check(&mut self) -> Result<()> {
        while let Some(event) = self.conn.poll_for_event().map_err(|_| UNAVAILABLE)? {
            match event {
                Event::KeyPress(key) if key.detail == self.stop_key => {
                    return Err(UNAVAILABLE.into())
                }
                Event::MappingNotify(_) => {
                    self.mapping = mapping(&self.conn)?;
                    if self.lookup(keysym("F11")?)?.0 != self.stop_key {
                        return Err(UNAVAILABLE.into());
                    }
                }
                _ => {}
            }
        }
        if self.saver {
            let state = screensaver::query_info(&self.conn, self.root)
                .map_err(|_| UNAVAILABLE)?
                .reply()
                .map_err(|_| UNAVAILABLE)?
                .state;
            if matches!(state, 1 | 2) {
                return Err(UNAVAILABLE.into());
            }
        }
        let geometry = self
            .conn
            .get_geometry(self.root)
            .map_err(|_| UNAVAILABLE)?
            .reply()
            .map_err(|_| UNAVAILABLE)?;
        if (geometry.width as u32, geometry.height as u32) != self.size {
            return Err(UNAVAILABLE.into());
        }
        Ok(())
    }

    fn event(&self, kind: u8, detail: u8, x: i16, y: i16) -> Result<()> {
        xtest::fake_input(&self.conn, kind, detail, 0, self.root, x, y, 0)
            .map_err(|_| UNAVAILABLE)?
            .check()
            .map_err(|_| UNAVAILABLE.into())
    }

    fn lookup(&self, symbol: u32) -> Result<(u8, bool)> {
        for (n, row) in self
            .mapping
            .keysyms
            .chunks_exact(self.mapping.keysyms_per_keycode as usize)
            .enumerate()
        {
            if let Some(index) = row
                .iter()
                .take(2)
                .position(|&sym| sym == symbol && sym != 0)
            {
                return Ok((self.conn.setup().min_keycode + n as u8, index == 1));
            }
        }
        Err(UNSUPPORTED.into())
    }

    fn keys(&self, symbol: u32, modifiers: &[Modifier]) -> Result<Vec<u32>> {
        let (code, shift) = self.lookup(symbol)?;
        let mut keys = modifiers
            .iter()
            .map(|m| self.lookup(modifier(m)).map(|(k, _)| k as u32))
            .collect::<Result<Vec<_>>>()?;
        if shift && !modifiers.contains(&Modifier::Shift) {
            keys.push(self.lookup(modifier(&Modifier::Shift))?.0 as u32);
        }
        keys.push(code as u32);
        Ok(keys)
    }

    fn type_keys(&self, codes: &[u32]) -> Result<()> {
        chord(codes, |code, pressed| {
            self.event(
                if pressed {
                    KEY_PRESS_EVENT
                } else {
                    KEY_RELEASE_EVENT
                },
                code as u8,
                0,
                0,
            )
        })
    }
}

impl Input for X11 {
    fn active(&mut self) -> bool {
        self.check().is_ok()
    }

    fn move_to(&mut self, x: u32, y: u32) -> Result<()> {
        self.event(MOTION_NOTIFY_EVENT, 0, x as i16, y as i16)
    }

    fn button(&mut self, button: Button, pressed: bool) -> Result<()> {
        let code = match button {
            Button::Left => 1,
            Button::Middle => 2,
            Button::Right => 3,
        };
        self.event(
            if pressed {
                BUTTON_PRESS_EVENT
            } else {
                BUTTON_RELEASE_EVENT
            },
            code,
            0,
            0,
        )
    }

    fn modifier(&mut self, m: Modifier, pressed: bool) -> Result<()> {
        let (code, _) = self.lookup(modifier(&m))?;
        self.event(
            if pressed {
                KEY_PRESS_EVENT
            } else {
                KEY_RELEASE_EVENT
            },
            code,
            0,
            0,
        )
    }

    fn scroll(&mut self, dx: f64, dy: f64) -> Result<()> {
        for (delta, code) in [
            (dy, if dy < 0. { 4 } else { 5 }),
            (dx, if dx < 0. { 6 } else { 7 }),
        ] {
            if delta == 0. {
                continue;
            }
            for _ in 0..(delta.abs() / 100.).round().clamp(1., 32.) as usize {
                self.event(BUTTON_PRESS_EVENT, code, 0, 0)?;
                self.event(BUTTON_RELEASE_EVENT, code, 0, 0)?;
            }
        }
        Ok(())
    }

    fn key(&mut self, key: &str, modifiers: &[Modifier]) -> Result<()> {
        self.type_keys(&self.keys(keysym(key)?, modifiers)?)
    }

    fn text(&mut self, text: &str) -> Result<()> {
        let keys = text
            .chars()
            .map(|ch| self.keys(character(ch), &[]))
            .collect::<Result<Vec<_>>>()?;
        for codes in keys {
            self.type_keys(&codes)?;
        }
        Ok(())
    }
}
