use super::*;

#[test]
fn inspection_abandons_a_stalled_accessibility_provider_on_stop() {
    let (_tx, rx) = mpsc::sync_channel(1);
    let inspection = Inspection {
        rx,
        started: Instant::now(),
    };
    let stop = Arc::new(AtomicBool::new(false));
    let signal = stop.clone();
    let worker = thread::spawn(move || inspection.finish(&signal));
    stop.store(true, Ordering::Release);
    assert_eq!(worker.join().unwrap().err().as_deref(), Some(UNAVAILABLE));
}

#[test]
fn desktop_is_thread_safe_and_only_typed_requests_cross_the_boundary() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<Desktop>();
    for op in [
        json!({"op":"size"}),
        json!({"op":"up"}),
        json!({"op":"up","x":3,"y":4}),
        json!({"op":"capture","maxWidth":1440,"quality":72,"semantics":true}),
        json!({"op":"click","x":0,"y":0,"button":"middle"}),
        json!({"op":"click","x":0,"y":0,"button":"left","modifiers":["Control"]}),
        json!({"op":"scroll","x":1,"y":2,"dx":1.5,"dy":0}),
        json!({"op":"scroll","x":1,"y":2,"dx":0,"dy":-60,"modifiers":["Control"]}),
        json!({"op":"down","x":1,"y":2,"modifiers":["Control"]}),
        json!({"op":"down","x":1,"y":2,"button":"right","modifiers":["Shift"]}),
        json!({"op":"key","key":"a","modifiers":["Control"]}),
        json!({"op":"text","text":"é🧩"}),
    ] {
        serde_json::from_value::<Request>(op).unwrap();
    }
    for op in [
        json!({"op":"rgba","width":640,"height":480}),
        json!({"op":"move","x":-1,"y":0}),
        json!({"op":"click","x":0,"y":0,"button":"other"}),
        json!({"op":"key","key":"a","modifiers":["Other"]}),
    ] {
        assert!(serde_json::from_value::<Request>(op).is_err());
    }
}

#[test]
fn validates_source_dimensions() {
    assert!(check_size(0, 480).is_err());
    assert!(check_size(16384, 16384).is_err());
    assert!(check_size(8000, 8000).is_ok());
}

#[test]
fn crops_unscaled_4k_pixels_across_rows_and_rejects_overflow() {
    let (width, height) = (3840, 2160);
    let mut screen = vec![0; width as usize * height as usize * 4];
    let at = ((1277 * width + 2843) * 4) as usize;
    screen[at..at + 8].copy_from_slice(&[5, 7, 9, 255, 1, 2, 3, 255]);
    let next = at + width as usize * 4;
    screen[next..next + 8].copy_from_slice(&[4, 6, 8, 255, 20, 21, 22, 255]);
    let region = Region {
        x: 2843,
        y: 1277,
        width: 2,
        height: 2,
    };
    let (size, pixels) = image::crop(&screen, (width, height), region).unwrap();
    assert_eq!(size, (2, 2));
    assert_eq!(
        pixels,
        [5, 7, 9, 255, 1, 2, 3, 255, 4, 6, 8, 255, 20, 21, 22, 255]
    );
    let overflow = Region {
        x: u32::MAX,
        y: 0,
        width: 2,
        height: 2,
    };
    assert!(image::crop(&screen, (width, height), overflow).is_err());
}

#[test]
fn snapshots_preserve_aspect_and_bound_high_entropy_images() {
    let mut seed: u32 = 1;
    let pixels: Vec<_> = (0..1024 * 768 * 4)
        .map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 24) as u8
        })
        .collect();
    let ((width, height), data) = image::jpeg(&pixels, (1024, 768), 1440, 98).unwrap();
    assert!(width < 1024);
    assert_eq!(height * 4, width * 3);
    assert!(data.len() <= 254 * 1024);
    assert!(data.starts_with(&[255, 216]) && data.ends_with(&[255, 217]));
}

struct Fake {
    events: Arc<Mutex<Vec<bool>>>,
    modifiers: Arc<Mutex<Vec<(Modifier, bool)>>>,
    fail_modifier_release: Arc<AtomicBool>,
    hotkey: Arc<AtomicBool>,
}

impl Input for Fake {
    fn active(&mut self) -> bool {
        !self.hotkey.load(Ordering::Acquire)
    }
    fn move_to(&mut self, _: u32, _: u32) -> Result<()> {
        Ok(())
    }
    fn button(&mut self, button: Button, pressed: bool) -> Result<()> {
        if button == Button::Right && pressed {
            return Err("Rejected press".into());
        }
        self.events.lock().unwrap().push(pressed);
        Ok(())
    }
    fn modifier(&mut self, modifier: Modifier, pressed: bool) -> Result<()> {
        if !pressed && self.fail_modifier_release.load(Ordering::Acquire) {
            return Err("Modifier release rejected".into());
        }
        self.modifiers.lock().unwrap().push((modifier, pressed));
        Ok(())
    }
    fn scroll(&mut self, _: f64, _: f64) -> Result<()> {
        Ok(())
    }
    fn key(&mut self, _: &str, _: &[Modifier]) -> Result<()> {
        Ok(())
    }
    fn text(&mut self, _: &str) -> Result<()> {
        Ok(())
    }
}

#[test]
fn drag_released_on_up_error_close_and_idle_emergency_stop() {
    for emergency in [false, true] {
        let events = Arc::new(Mutex::new(vec![]));
        let modifiers = Arc::new(Mutex::new(vec![]));
        let hotkey = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let signal = stop.clone();
        let input = Fake {
            events: events.clone(),
            modifiers: modifiers.clone(),
            fail_modifier_release: Arc::new(AtomicBool::new(false)),
            hotkey: hotkey.clone(),
        };
        let (tx, rx) = mpsc::sync_channel(0);
        let worker = thread::spawn(move || {
            let mut controller = Controller {
                input,
                size: (10, 10),
                pressed: None,
                held_modifiers: Vec::new(),
            };
            controller.run(rx, &signal);
        });
        let send = |request| {
            let (reply, response) = mpsc::sync_channel(1);
            tx.send((request, reply)).unwrap();
            response.recv_timeout(Duration::from_secs(2)).unwrap()
        };
        let down = || {
            send(Request::Down {
                x: 1,
                y: 0,
                button: Button::Left,
                modifiers: vec![],
            })
            .unwrap()
        };
        assert!(send(Request::Click {
            x: 1,
            y: 0,
            button: Button::Right,
            modifiers: vec![Modifier::Control],
        })
        .is_err());
        assert!(events.lock().unwrap().is_empty());
        assert_eq!(
            *modifiers.lock().unwrap(),
            [(Modifier::Control, true), (Modifier::Control, false)]
        );
        send(Request::Scroll {
            x: 1,
            y: 0,
            dx: 0.0,
            dy: -10.0,
            modifiers: vec![Modifier::Control, Modifier::Shift],
        })
        .unwrap();
        assert_eq!(
            *modifiers.lock().unwrap(),
            [
                (Modifier::Control, true),
                (Modifier::Control, false),
                (Modifier::Control, true),
                (Modifier::Shift, true),
                (Modifier::Shift, false),
                (Modifier::Control, false),
            ]
        );
        down();
        send(Request::Up { x: None, y: None }).unwrap();
        send(Request::Up {
            x: Some(3),
            y: Some(4),
        })
        .unwrap();
        down();
        assert!(send(Request::Move { x: 10, y: 0 }).is_err());
        assert!(send(Request::Up {
            x: Some(10),
            y: Some(0)
        })
        .is_err());
        down();
        if emergency {
            hotkey.store(true, Ordering::Release);
            let started = Instant::now();
            while !stop.load(Ordering::Acquire) && started.elapsed() < Duration::from_secs(2) {
                thread::sleep(Duration::from_millis(5));
            }
        }
        drop(tx);
        worker.join().unwrap();
        assert_eq!(stop.load(Ordering::Acquire), emergency);
        assert_eq!(
            *events.lock().unwrap(),
            [true, false, true, false, true, false]
        );
    }
}

#[test]
fn right_button_down_is_released_on_up_with_coordinates() {
    let events = Arc::new(Mutex::new(vec![]));
    let stop = Arc::new(AtomicBool::new(false));
    let signal = stop.clone();
    let input = Fake {
        events: events.clone(),
        modifiers: Arc::new(Mutex::new(vec![])),
        fail_modifier_release: Arc::new(AtomicBool::new(false)),
        hotkey: Arc::new(AtomicBool::new(false)),
    };
    let (tx, rx) = mpsc::sync_channel(0);
    let worker = thread::spawn(move || {
        let mut controller = Controller {
            input,
            size: (10, 10),
            pressed: None,
            held_modifiers: Vec::new(),
        };
        controller.run(rx, &signal);
    });
    let send = |request| {
        let (reply, response) = mpsc::sync_channel(1);
        tx.send((request, reply)).unwrap();
        response.recv_timeout(Duration::from_secs(2)).unwrap()
    };
    send(Request::Down {
        x: 2,
        y: 3,
        button: Button::Middle,
        modifiers: vec![],
    })
    .unwrap();
    send(Request::Up {
        x: Some(5),
        y: Some(6),
    })
    .unwrap();
    drop(tx);
    worker.join().unwrap();
    assert_eq!(*events.lock().unwrap(), [true, false]);
}

#[test]
fn failed_modifier_release_stops_controller_instead_of_leaking_held_key() {
    let stop = Arc::new(AtomicBool::new(false));
    let signal = stop.clone();
    let input = Fake {
        events: Arc::new(Mutex::new(vec![])),
        modifiers: Arc::new(Mutex::new(vec![])),
        fail_modifier_release: Arc::new(AtomicBool::new(true)),
        hotkey: Arc::new(AtomicBool::new(false)),
    };
    let (tx, rx) = mpsc::sync_channel(0);
    let worker = thread::spawn(move || {
        let mut controller = Controller {
            input,
            size: (10, 10),
            pressed: None,
            held_modifiers: Vec::new(),
        };
        controller.run(rx, &signal);
    });
    let (reply, response) = mpsc::sync_channel(1);
    tx.send((
        Request::Click {
            x: 1,
            y: 0,
            button: Button::Left,
            modifiers: vec![Modifier::Control],
        },
        reply,
    ))
    .unwrap();
    // Controller stops immediately without replying when release fails persistently.
    assert!(response.recv_timeout(Duration::from_secs(2)).is_err());
    worker.join().unwrap();
    assert!(stop.load(Ordering::Acquire));
}
