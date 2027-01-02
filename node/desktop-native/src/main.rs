use std::sync::{atomic::AtomicBool, Arc};
#[tokio::main(worker_threads = 2)]
async fn main() {
    if std::env::args_os().nth(1).as_deref() == Some("--check-media".as_ref()) {
        match yoke_media::check_runtime() {
            Ok((version, encoders)) => println!(
                "{}",
                serde_json::json!({ "version": version, "encoders": encoders })
            ),
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        return;
    }
    let stop = Arc::new(AtomicBool::new(false));
    let desktop = match yoke_platform::open(stop.clone()) {
        Ok(desktop) => desktop,
        Err(error) => {
            eprintln!("[desktop] {error}");
            return;
        }
    };
    tokio::task::spawn_blocking(|| {
        let _ = yoke_media::init();
    });
    yoke_desktop_native::serve(desktop, stop).await;
}
