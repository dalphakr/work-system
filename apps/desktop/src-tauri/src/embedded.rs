use crate::embedded_process::{ApplyError, Server, Stage};
use std::{
    fs::{self, File, TryLockError},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

pub const ID: &str = "app.work-system.integrated";
// A quitting copy keeps the lock until its server and PostgreSQL have stopped.
const LOCK_WAIT: Duration = Duration::from_secs(20);

/// What the registration window shows while the built-in server starts (02 A-64).
#[derive(Clone, serde::Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Status {
    Starting,
    Ready,
    Failed { reason: &'static str },
}
pub struct Startup(pub Mutex<Status>);

pub enum StartError {
    // Another copy still owns the profile after LOCK_WAIT.
    InUse,
    Failed(Box<dyn std::error::Error>),
}
impl<E: Into<Box<dyn std::error::Error>>> From<E> for StartError {
    fn from(error: E) -> Self {
        Self::Failed(error.into())
    }
}

pub struct Embedded {
    pub origin: String,
    server: Mutex<Server>,
    _lock: File,
}
impl Embedded {
    pub fn start(app: &AppHandle) -> Result<Self, StartError> {
        let profile = app.path().app_data_dir()?.join("server");
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&profile)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .open(profile.join("serve.lock"))?;
        let deadline = Instant::now() + LOCK_WAIT;
        loop {
            match lock.try_lock() {
                Ok(()) => break,
                Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                    thread::sleep(Duration::from_millis(250))
                }
                Err(TryLockError::WouldBlock) => return Err(StartError::InUse),
                Err(TryLockError::Error(e)) => return Err(e.into()),
            }
        }
        let node = std::env::current_exe()?.with_file_name("work-system-node");
        let server = Server::start(
            app.path().resource_dir()?.join("runtime"),
            node,
            profile,
            log_path(app),
        )?;
        Ok(Self {
            origin: server.origin.clone(),
            server: Mutex::new(server),
            _lock: lock,
        })
    }
    pub fn live_proof(&self, origin: &str) -> Option<[u8; 32]> {
        if self.origin != origin {
            return None;
        }
        let mut guard = self.server.lock().ok()?;
        let running = guard.running.as_mut()?;
        running.live().then_some(running.proof)
    }
    pub fn apply(
        &self,
        path: &Path,
        build: &str,
        notify: impl Fn(Stage),
        swap: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), ApplyError> {
        self.server
            .lock()
            .map_err(|_| ApplyError::backup())?
            .apply(path, build, notify, swap)
    }
    pub fn stop(&self) {
        if let Ok(mut s) = self.server.lock() {
            drop(s.running.take());
        }
    }
    /// Restarts the server at the same address. A quit during the restart waits for this lock.
    pub fn restart(&self) -> Result<(), String> {
        self.server
            .lock()
            .map_err(|_| "Workspace unavailable.")?
            .restart()
    }
}

/// The built-in server's output, next to the launch log (02 A-61).
pub fn log_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_log_dir()
        .ok()
        .map(|dir| dir.join("server.log"))
}
