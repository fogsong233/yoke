use crate::storage::{node, Location};
use crate::ui_error::UiError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Starting,
    Setup,
    Invalid,
    Unsafe,
    Connecting,
    Online,
    Stopped,
    Failed,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Control {
    DesktopAccess { request: u64, enabled: bool },
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Applied,
    SaveFailed,
    RuntimeRejected,
    Unconfirmed,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct AccessReceipt {
    request: u64,
    enabled: bool,
    outcome: Outcome,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Report {
    phase: Phase,
    pub origin: Option<String>,
    id: Option<String>,
    execute: bool,
    desktop: bool,
    #[serde(skip_serializing)]
    receipt: Option<AccessReceipt>,
}

#[derive(Serialize)]
pub struct Status {
    #[serde(flatten)]
    pub report: Report,
    pub running: bool,
    configured: bool,
    bound: bool,
    folder: PathBuf,
    config_path: PathBuf,
    install_dir: Option<PathBuf>,
    pub managed: bool,
    version: String,
    service: Option<bool>,
}

pub struct Runtime {
    pub location: Location,
    resources: PathBuf,
    child: Option<Child>,
    reader: Option<thread::JoinHandle<()>>,
    report: Arc<Mutex<Report>>,
    acknowledgements: Option<mpsc::Receiver<AccessReceipt>>,
    request: u64,
}

impl Runtime {
    pub fn new(resources: PathBuf) -> Self {
        let location = Location::load(&resources, None);
        let invalid = location.is_err();
        let mut runtime = Self {
            location: location.unwrap_or_default(),
            resources,
            child: None,
            reader: None,
            report: Default::default(),
            acknowledgements: None,
            request: 0,
        };
        if invalid {
            runtime.set(Phase::Invalid);
        } else {
            let _ = runtime.start_current(None);
        }
        runtime
    }

    fn set(&self, phase: Phase) {
        *self.report.lock().unwrap() = Report {
            phase,
            ..Report::default()
        };
    }

    fn reap(&mut self) {
        if self
            .child
            .as_mut()
            .is_some_and(|child| matches!(child.try_wait(), Ok(Some(_))))
        {
            self.child.take();
            if let Some(thread) = self.reader.take() {
                let _ = thread.join();
            }
            let phase = self.report.lock().unwrap().phase;
            if !matches!(phase, Phase::Setup | Phase::Invalid | Phase::Unsafe) {
                self.set(Phase::Failed);
            }
        }
    }

    pub fn status(&mut self, version: String, service: Option<bool>) -> Status {
        self.reap();
        if matches!(
            self.report.lock().unwrap().phase,
            Phase::Connecting | Phase::Online
        ) {
            self.location.configured = true;
        }
        Status {
            report: self.report.lock().unwrap().clone(),
            running: self.child.is_some(),
            configured: self.location.configured,
            bound: self.location.bound,
            folder: self.location.data_dir.clone(),
            config_path: self.location.config_path.clone(),
            install_dir: self.location.install_dir.clone(),
            managed: self.location.managed_root().is_some(),
            version,
            service,
        }
    }

    pub fn start(&mut self, setup: Option<Value>) -> Result<(), UiError> {
        self.reap();
        if self.child.is_some() {
            return Ok(());
        }
        // The CLI can switch or migrate the active data directory while the tray is stopped.
        let latest = Location::load(&self.resources, None)?;
        let changed = self.location.config_path != latest.config_path;
        self.location = latest;
        self.location
            .register()
            .map_err(|_| UiError::TrayRecordFailed)?;
        if changed && setup.is_some() {
            self.set(if self.location.configured {
                Phase::Stopped
            } else {
                Phase::Setup
            });
            return Err(UiError::ChangedConfig);
        }
        self.start_current(setup)
    }

    fn start_current(&mut self, setup: Option<Value>) -> Result<(), UiError> {
        if !self.location.bound || (!self.location.configured && setup.is_none()) {
            self.set(Phase::Setup);
            return Ok(());
        }
        self.set(Phase::Starting);
        if self.spawn(setup).is_err() {
            self.stop();
            self.set(Phase::Failed);
            return Err(UiError::StartRuntimeFailed);
        }
        Ok(())
    }

    fn spawn(&mut self, setup: Option<Value>) -> std::io::Result<()> {
        let mut path = vec![self.resources.clone(), self.resources.join("bin")];
        if let Some(system) = env::var_os("PATH") {
            path.extend(env::split_paths(&system));
        }
        let mut command = node(&self.resources);
        command
            .arg(self.resources.join("sidecar.cjs"))
            .arg("--config")
            .arg(&self.location.config_path)
            .env(
                "PATH",
                env::join_paths(path).map_err(std::io::Error::other)?,
            )
            .current_dir(&self.resources)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        let child = self.child.insert(command.spawn()?);
        let stream = child.stdout.take().unwrap();
        let report = Arc::clone(&self.report);
        let (send, receive) = mpsc::channel();
        self.acknowledgements = Some(receive);
        self.reader = Some(thread::spawn(move || {
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                if let Ok(next) = serde_json::from_str::<Report>(&line) {
                    let receipt = next.receipt.clone();
                    *report.lock().unwrap() = next;
                    if let Some(receipt) = receipt {
                        let _ = send.send(receipt);
                    }
                }
            }
        }));
        let stdin = child.stdin.as_mut().unwrap();
        serde_json::to_writer(&mut *stdin, &setup)?;
        writeln!(stdin)
    }

    pub fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            // Closing our pipe also tells the child to shut down on a shell crash.
            drop(child.stdin.take());
            let deadline = Instant::now() + Duration::from_secs(8);
            while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(30));
            }
            if !matches!(child.try_wait(), Ok(Some(_))) {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
        self.acknowledgements = None;
        self.set(if self.location.configured {
            Phase::Stopped
        } else {
            Phase::Setup
        });
    }

    pub fn desktop(&mut self, enabled: bool) -> Result<AccessReceipt, UiError> {
        let stdin = self
            .child
            .as_mut()
            .and_then(|child| child.stdin.as_mut())
            .ok_or(UiError::StartFirst)?;
        self.request += 1;
        let request = self.request;
        let command = serde_json::to_string(&Control::DesktopAccess { request, enabled }).unwrap();
        if writeln!(stdin, "{command}").is_ok() {
            if let Some(reports) = &self.acknowledgements {
                let deadline = Instant::now() + Duration::from_secs(8);
                while let Ok(report) =
                    reports.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                {
                    if report.request != request {
                        continue;
                    }
                    if report.outcome == Outcome::Unconfirmed
                        || (report.outcome == Outcome::Applied && report.enabled != enabled)
                    {
                        break;
                    }
                    return Ok(report);
                }
            }
        }
        // A lost response cannot be treated as a successful revocation.
        self.stop();
        Err(UiError::AccessUnknown)
    }

    pub fn bind(&mut self, folder: PathBuf, existing: bool) -> Result<(), UiError> {
        self.reap();
        let running = self.child.is_some();
        Location::preflight(
            &self.resources,
            &folder,
            existing,
            running.then_some(&self.location.data_dir),
        )?;
        if running {
            self.stop();
        }
        self.location = match Location::load(&self.resources, Some((&folder, existing))) {
            Ok(next) => next,
            Err(error) => {
                if running {
                    self.start_current(None)?;
                }
                return Err(error);
            }
        };
        self.location
            .register()
            .map_err(|_| UiError::TrayRecordFailed)?;
        self.start_current(None)
    }

    pub fn managed_updater(&self) -> Option<crate::storage::ManagedUpdater> {
        self.location.managed_updater(&self.resources)
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        self.stop();
        self.location.unregister();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_access_round_trip_requires_structured_state_and_outcome() {
        let command = Control::DesktopAccess {
            request: 4,
            enabled: false,
        };
        assert_eq!(
            serde_json::to_value(command).unwrap(),
            serde_json::json!({"type":"desktop_access", "request":4, "enabled":false})
        );
        let mut report = serde_json::json!({
            "phase":"online", "desktop":false,
            "receipt":{"request":4,"enabled":false,"outcome":"save_failed"}
        });
        let receipt = serde_json::from_value::<Report>(report.clone())
            .unwrap()
            .receipt
            .unwrap();
        assert_eq!(receipt.request, 4);
        assert!(!receipt.enabled);
        assert!(receipt.outcome == Outcome::SaveFailed);
        report["receipt"]["outcome"] = serde_json::json!("unknown");
        assert!(serde_json::from_value::<Report>(report).is_err());
    }

    #[test]
    fn bad_selection_preserves_online_and_unpaired_states() {
        let mut runtime = Runtime {
            resources: PathBuf::new(),
            location: Location::default(),
            child: None,
            reader: None,
            report: Default::default(),
            acknowledgements: None,
            request: 0,
        };
        runtime.set(Phase::Setup);
        for phase in [Phase::Setup, Phase::Online] {
            if phase == Phase::Online {
                let child = std::process::Command::new("node")
                    .args([
                        "-e",
                        r#"
                        const server = require("node:net").createServer(socket => socket.end());
                        process.stdin.resume().on("end", () => server.close());
                        server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({
                            phase: "online", origin: ["127.0.0.1", server.address().port].join(":")
                        })));
                    "#,
                    ])
                    .env_remove("NODE_OPTIONS")
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .spawn()
                    .unwrap();
                let pipe = runtime.child.insert(child).stdout.take().unwrap();
                let mut line = String::new();
                BufReader::new(pipe).read_line(&mut line).unwrap();
                *runtime.report.lock().unwrap() = serde_json::from_str(&line).unwrap();
            }
            let pid = runtime.child.as_ref().map(Child::id);
            assert_eq!(pid.is_some(), phase == Phase::Online);
            for folder in [
                PathBuf::from("relative"),
                env::current_exe().unwrap().join("missing"),
            ] {
                assert!(runtime.bind(folder, true).is_err());
                let status = runtime.status(String::new(), None);
                assert_eq!(status.report.phase, phase);
                assert_eq!(status.running, pid.is_some());
                assert_eq!(runtime.child.as_ref().map(Child::id), pid);
                if let Some(origin) = status.report.origin {
                    std::net::TcpStream::connect(origin).unwrap();
                }
            }
        }
    }
}
