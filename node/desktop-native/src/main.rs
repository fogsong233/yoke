use std::sync::{atomic::AtomicBool, Arc};
#[tokio::main(worker_threads = 2)]
async fn main() {
    let stop = Arc::new(AtomicBool::new(false));
    let Ok(desktop) = yoke_platform::open(stop.clone()) else {
        return;
    };
    yoke_desktop_native::serve(desktop, stop);
}
