use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
    time::Duration,
};
use yoke_platform::Request;

pub trait Desktop: Send + Sync + 'static {
    fn request(&self, request: Request) -> Result<(Value, Vec<u8>), String>;
    fn video_source(&self) -> Source;
}

impl Desktop for yoke_platform::Desktop {
    fn request(&self, request: Request) -> Result<(Value, Vec<u8>), String> {
        self.request(request)
    }
    fn video_source(&self) -> Source {
        Source::Desktop(self.video_source())
    }
}
use yoke_media::{Cancellation, Offer, Source};

#[derive(Deserialize)]
struct Command {
    id: u32,
    request: Action,
}
#[derive(Deserialize)]
#[serde(untagged)]
enum Action {
    Media(Media),
    Input(Request),
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Media {
    Video { viewer: u32, offer: Offer },
    Unwatch { viewer: u32 },
}

type Reply = Result<(Value, Vec<u8>), String>;
type Output = Arc<dyn Fn(u32, Reply) + Send + Sync>;

fn send(id: u32, result: Reply) {
    let (mut header, bytes) = match result {
        Ok(pair) => pair,
        Err(_) => (
            json!({"error":"Native desktop operation unavailable"}),
            Vec::new(),
        ),
    };
    header["id"] = Value::from(id);
    header["bytes"] = Value::from(bytes.len());
    let mut out = io::stdout().lock();
    if writeln!(out, "{header}")
        .and_then(|_| out.write_all(&bytes))
        .and_then(|_| out.flush())
        .is_err()
    {
        std::process::exit(1)
    }
}

struct Watch {
    stop: Arc<Cancellation>,
    task: Option<tokio::task::JoinHandle<()>>,
}
impl Watch {
    async fn close(mut self) {
        self.stop.revoke();
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}
impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.revoke();
    }
}

fn answer(id: u32, offer: Offer, source: Source, stop: Arc<AtomicBool>, reply: Output) -> Watch {
    let stop = Cancellation::new(stop);
    let cancel = stop.clone();
    let task = tokio::spawn(async move {
        match yoke_media::answer(offer, source, cancel.clone()).await {
            Ok((stream, sdp)) => {
                if !cancel.stopped() {
                    reply(id, Ok((json!({"sdp":sdp}), Vec::new())));
                    cancel.revoked().await;
                }
                stream.close().await;
            }
            Err(error) => reply(id, Err(error)),
        }
    });
    Watch {
        task: Some(task),
        stop,
    }
}

fn read_commands(
    mut input: impl BufRead,
    source: Source,
    stop: &Arc<AtomicBool>,
    output: &Output,
    requests: mpsc::SyncSender<(u32, Request)>,
) -> io::Result<()> {
    let mut viewers: HashMap<_, Watch> = HashMap::new();
    let mut retiring = HashMap::<u32, tokio::sync::watch::Receiver<bool>>::new();
    let mut replies = Vec::<tokio::task::JoinHandle<()>>::new();
    let result = (|| loop {
        let mut bytes = Vec::new();
        if input
            .by_ref()
            .take(128 * 1024)
            .read_until(b'\n', &mut bytes)?
            == 0
        {
            break Ok(());
        }
        if !bytes.ends_with(b"\n") || stop.load(Ordering::Acquire) {
            break Ok(());
        }
        let Command { id, request } = serde_json::from_slice(&bytes)?;
        retiring.retain(|_, done| !*done.borrow());
        replies.retain(|task| !task.is_finished());
        match request {
            Action::Input(request) => {
                if requests.try_send((id, request)).is_err() {
                    output(id, Err("Native request queue busy".into()));
                }
            }
            Action::Media(Media::Unwatch { viewer }) => {
                if let Some(watch) = viewers.remove(&viewer) {
                    watch.stop.revoke();
                    let output = output.clone();
                    let (finished, done) = tokio::sync::watch::channel(false);
                    retiring.insert(viewer, done);
                    replies.push(tokio::spawn(async move {
                        watch.close().await;
                        output(id, Ok((json!({}), Vec::new())));
                        finished.send_replace(true);
                    }));
                } else if let Some(mut done) = retiring.get(&viewer).cloned() {
                    let output = output.clone();
                    replies.push(tokio::spawn(async move {
                        let _ = done.wait_for(|finished| *finished).await;
                        output(id, Ok((json!({}), Vec::new())));
                    }));
                } else {
                    output(id, Ok((json!({}), Vec::new())));
                }
            }
            Action::Media(Media::Video { viewer, offer }) => {
                viewers.retain(|_, watch: &mut Watch| !watch.stop.stopped());
                if viewers.len() + retiring.len() >= 12
                    || viewers.contains_key(&viewer)
                    || retiring.contains_key(&viewer)
                {
                    output(id, Err("Viewer limit".into()));
                    continue;
                }
                viewers.insert(
                    viewer,
                    answer(id, offer, source.clone(), stop.clone(), output.clone()),
                );
            }
        }
    })();
    for watch in viewers.values() {
        watch.stop.revoke();
    }
    tokio::runtime::Handle::current().block_on(async {
        for watch in viewers.into_values() {
            watch.close().await;
        }
        for task in replies {
            let _ = task.await;
        }
    });
    result
}

fn run(input: impl BufRead, desktop: Arc<dyn Desktop>, stop: Arc<AtomicBool>, output: Output) {
    let notify = Arc::new(std::sync::Once::new());
    let background = notify.clone();
    let emergency = stop.clone();
    let alert = output.clone();
    tokio::spawn(async move {
        while !emergency.load(Ordering::Acquire) {
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
        background.call_once(|| alert(0, Ok((json!({"stop":true}), Vec::new()))));
    });
    thread::scope(|scope| {
        // Only the driver submits ordinary commands and it waits for each
        // reply. Never queue an unwatch behind a blocking native request.
        let (tx, rx) = mpsc::sync_channel(1);
        scope.spawn(|| {
            for (id, request) in rx {
                if stop.load(Ordering::Acquire) {
                    break;
                }
                let result = desktop.request(request);
                if !stop.load(Ordering::Acquire) {
                    output(id, result);
                }
            }
        });
        let _ = read_commands(input, desktop.video_source(), &stop, &output, tx);
        // EOF also retires pending captures. Only a platform stop should
        // present an emergency to the caller, including one racing EOF.
        notify.call_once(|| {
            if stop.load(Ordering::Acquire) {
                output(0, Ok((json!({"stop":true}), Vec::new())));
            }
        });
        stop.store(true, Ordering::Release);
    });
}

pub async fn serve(desktop: impl Desktop, stop: Arc<AtomicBool>) {
    let _ = tokio::task::spawn_blocking(move || {
        run(io::stdin().lock(), Arc::new(desktop), stop, Arc::new(send));
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Blocked {
        started: mpsc::Sender<()>,
        release: Mutex<mpsc::Receiver<()>>,
    }

    impl Desktop for Blocked {
        fn video_source(&self) -> Source {
            Source::TestPattern
        }

        fn request(&self, request: Request) -> Reply {
            assert!(matches!(request, Request::Capture { .. }));
            self.started.send(()).unwrap();
            self.release
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(10))
                .unwrap();
            Ok((json!({}), vec![1]))
        }
    }

    struct Commands(mpsc::Receiver<Value>);
    impl Read for Commands {
        fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
            let Ok(value) = self.0.recv() else {
                return Ok(0);
            };
            let len = bytes.len();
            let mut dst = bytes;
            writeln!(dst, "{value}")?;
            Ok(len - dst.len())
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn unwatch_and_emergency_do_not_wait_for_an_inflight_snapshot() {
        let (start, started) = mpsc::channel();
        let (release, blocked) = mpsc::channel();
        let desktop = Arc::new(Blocked {
            started: start,
            release: Mutex::new(blocked),
        });
        let (sender, input) = mpsc::channel();
        let (output, replies) = mpsc::channel();
        let emergency = Arc::new(AtomicBool::new(false));
        let stop = emergency.clone();
        let task = tokio::task::spawn_blocking(move || {
            run(
                io::BufReader::new(Commands(input)),
                desktop,
                stop,
                Arc::new(move |id, reply| {
                    let (header, _) = reply.unwrap();
                    output.send((id, header)).unwrap();
                }),
            )
        });
        let deadline = Duration::from_secs(2);
        sender.send(json!({"id":1,"request":{"op":"capture","maxWidth":320,"quality":85,"semantics":true}})).unwrap();
        started.recv_timeout(deadline).unwrap();
        sender
            .send(json!({"id":2,"request":{"op":"unwatch","viewer":7}}))
            .unwrap();
        assert_eq!(replies.recv_timeout(deadline).unwrap(), (2, json!({})));
        emergency.store(true, Ordering::Release);
        assert_eq!(
            replies.recv_timeout(deadline).unwrap(),
            (0, json!({"stop":true}))
        );
        release.send(()).unwrap();
        drop(sender);
        task.await.unwrap();
        assert!(replies.try_recv().is_err());
    }
}
