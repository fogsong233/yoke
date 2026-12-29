use crate::storage::{node, Location};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Stdio},
    sync::{Arc, Mutex},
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

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Report {
    phase: Phase,
    pub origin: Option<String>,
    id: Option<String>,
    execute: bool,
    desktop: bool,
    fault: bool,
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

    pub fn start(&mut self, setup: Option<Value>) -> Result<(), String> {
        self.reap();
        if self.child.is_some() {
            return Ok(());
        }
        // The CLI can switch or migrate the active data directory while the tray is stopped.
        let latest = Location::load(&self.resources, None)?;
        let changed = self.location.config_path != latest.config_path;
        self.location = latest;
        self.location.register().map_err(|_| "无法记录托盘状态。")?;
        if changed && setup.is_some() {
            self.set(if self.location.configured {
                Phase::Stopped
            } else {
                Phase::Setup
            });
            return Err("配置路径已变化，请确认当前目录后重试。".into());
        }
        self.start_current(setup)
    }

    fn start_current(&mut self, setup: Option<Value>) -> Result<(), String> {
        if !self.location.bound || (!self.location.configured && setup.is_none()) {
            self.set(Phase::Setup);
            return Ok(());
        }
        self.set(Phase::Starting);
        if self.spawn(setup).is_err() {
            self.stop();
            self.set(Phase::Failed);
            return Err("无法启动随包运行环境，请检查安装和数据目录。".into());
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
        self.reader = Some(thread::spawn(move || {
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                if let Ok(next) = serde_json::from_str::<Report>(&line) {
                    *report.lock().unwrap() = next;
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
        self.set(Phase::Stopped);
    }

    pub fn desktop(&mut self, enabled: bool) -> Result<(), String> {
        let stdin = self
            .child
            .as_mut()
            .and_then(|child| child.stdin.as_mut())
            .ok_or("请先启动服务。")?;
        writeln!(stdin, "{enabled}").map_err(|_| "无法保存桌面权限。".into())
    }

    pub fn bind(&mut self, folder: PathBuf, existing: bool) -> Result<(), String> {
        self.stop();
        self.location = Location::load(&self.resources, Some((&folder, existing)))?;
        self.location.register().map_err(|_| "无法记录托盘状态。")?;
        self.start_current(None)
    }

    pub fn update(&self) -> Result<Child, String> {
        self.location.install_update(&self.resources)
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        self.stop();
        self.location.unregister();
    }
}
