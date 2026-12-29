use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Starting,
    Setup,
    Invalid,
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
    folder: PathBuf,
    version: String,
    service: Option<bool>,
}

pub struct Runtime {
    base: PathBuf,
    resources: PathBuf,
    child: Option<Child>,
    reader: Option<thread::JoinHandle<()>>,
    report: Arc<Mutex<Report>>,
}

impl Runtime {
    pub fn new(base: PathBuf, resources: PathBuf) -> Self {
        Self {
            base,
            resources,
            child: None,
            reader: None,
            report: Default::default(),
        }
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
            if !matches!(phase, Phase::Setup | Phase::Invalid) {
                self.set(Phase::Failed);
            }
        }
    }

    pub fn status(&mut self, version: String, service: Option<bool>) -> Status {
        self.reap();
        Status {
            report: self.report.lock().unwrap().clone(),
            running: self.child.is_some(),
            configured: self.base.join("config.toml").exists(),
            folder: self.base.clone(),
            version,
            service,
        }
    }

    pub fn start(&mut self, setup: Option<Value>) -> Result<(), String> {
        self.reap();
        if self.child.is_some() {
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
        fs::create_dir_all(&self.base)?;
        let exe = self
            .resources
            .join(if cfg!(windows) { "node.exe" } else { "node" });
        let mut path = vec![self.resources.clone(), self.resources.join("bin")];
        if let Some(system) = env::var_os("PATH") {
            path.extend(env::split_paths(&system));
        }
        let mut command = Command::new(exe);
        command
            .arg(self.resources.join("sidecar.cjs"))
            .env(
                "PATH",
                env::join_paths(path).map_err(std::io::Error::other)?,
            )
            .env("AGENT_TEAM_BASE_DIR", &self.base)
            .env_remove("NODE_PATH")
            .env_remove("NODE_OPTIONS")
            .current_dir(&self.base)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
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

    pub fn archive(&mut self) -> Result<(), String> {
        self.stop();
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        fs::rename(
            &self.base,
            self.base.with_file_name(format!("archive-{time}")),
        )
        .map_err(|_| "无法归档，请确认数据目录未被占用。")?;
        self.set(Phase::Setup);
        Ok(())
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        self.stop();
    }
}
