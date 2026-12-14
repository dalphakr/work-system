// The GUI owns the profile lock for this object's lifetime, including recovery.
use std::{
    collections::VecDeque,
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        mpsc::{sync_channel, Receiver},
        Arc, Mutex,
    },
    time::Duration,
};

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

// Server output lines kept to explain a failed start in the launch log.
const ERROR_TAIL: usize = 20;
// The server log is moved to server.log.1 at a start past this size, keeping at most two files.
const LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;

/// Opens the server log the user reaches from Settings › Server (02 A-61). Writing is best
/// effort, so a log that can't open leaves the server output on stderr only.
fn open_log(path: &Path) -> Option<File> {
    let dir = path.parent()?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .ok()?;
    if fs::metadata(path).is_ok_and(|meta| meta.len() >= LOG_MAX_BYTES) {
        let _ = fs::rename(path, path.with_extension("log.1"));
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(path)
        .ok()
}

/// A start failure with the server's last error output, which otherwise only reaches stderr.
fn start_error(e: impl std::fmt::Display, tail: &Mutex<VecDeque<String>>) -> String {
    let lines = tail
        .lock()
        .map(|lines| lines.iter().cloned().collect::<Vec<_>>().join(" | "))
        .unwrap_or_default();
    if lines.is_empty() {
        e.to_string()
    } else {
        format!("{e}; server output: {lines}")
    }
}

pub struct Running {
    child: Child,
    output: Receiver<String>,
    pub proof: [u8; 32],
    pub origin: String,
}

impl Running {
    pub fn launch(
        runtime: &Path,
        node: &Path,
        profile: &Path,
        log: Option<&Path>,
    ) -> Result<Self, String> {
        let mut proof = [0; 32];
        File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut proof))
            .map_err(error)?;
        let mut child = Command::new(node)
            .arg(runtime.join("integrated-server.mjs"))
            .arg(profile)
            .arg("--native-parent")
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(error)?;
        // Forward the server's errors as before and keep the last lines for a failed start.
        let tail = Arc::new(Mutex::new(VecDeque::with_capacity(ERROR_TAIL)));
        let (tail_done, tail_closed) = sync_channel(1);
        let errors = child
            .stderr
            .take()
            .ok_or("Missing embedded server errors")?;
        let kept = Arc::clone(&tail);
        let mut file = log.and_then(open_log);
        std::thread::spawn(move || {
            for line in BufReader::new(errors).lines().map_while(Result::ok) {
                let _ = writeln!(std::io::stderr(), "{line}");
                if let Some(file) = file.as_mut() {
                    let _ = writeln!(file, "{line}");
                }
                if let Ok(mut lines) = kept.lock() {
                    if lines.len() == ERROR_TAIL {
                        lines.pop_front();
                    }
                    lines.push_back(line);
                }
            }
            let _ = tail_done.send(());
        });
        let reader = BufReader::new(
            child
                .stdout
                .take()
                .ok_or("Missing embedded server output")?,
        );
        let (tx, output) = sync_channel(4);
        std::thread::spawn(move || {
            for line in reader.lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let mut running = Self {
            child,
            output,
            proof,
            origin: String::new(),
        };
        let sent = running
            .child
            .stdin
            .as_mut()
            .ok_or_else(|| "Missing embedded server pipe".to_string())
            .and_then(|stdin| stdin.write_all(&proof).map_err(error));
        let started = sent.and_then(|()| {
            running
                .output
                .recv_timeout(Duration::from_secs(90))
                .map_err(error)
        });
        running.origin = match started {
            Ok(origin) => origin,
            Err(e) => {
                // Let the server finish writing why it stopped before reading the last lines.
                drop(running.child.stdin.take());
                let _ = running.child.wait();
                let _ = tail_closed.recv_timeout(Duration::from_secs(2));
                return Err(start_error(e, &tail));
            }
        };
        if !running
            .origin
            .strip_prefix("http://127.0.0.1:")
            .and_then(|port| port.parse::<u16>().ok())
            .is_some_and(|p| p != 0 && running.origin == format!("http://127.0.0.1:{p}"))
        {
            return Err("Invalid embedded server origin".into());
        }
        Ok(running)
    }

    pub fn live(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub fn backup(mut self, profile: &Path, build: &str) -> Result<PathBuf, ApplyError> {
        self.child
            .stdin
            .as_mut()
            .ok_or_else(ApplyError::backup)?
            .write_all(format!("backup {build}\n").as_bytes())
            .map_err(|_| ApplyError::backup())?;
        drop(self.child.stdin.take());
        let status = self.child.wait().map_err(|_| ApplyError::backup())?;
        if !status.success() {
            return Err(ApplyError::from_status(Stage::Backup, status.code()));
        }
        let line = self
            .output
            .recv_timeout(Duration::from_secs(1))
            .map_err(|_| ApplyError::backup())?;
        let path = PathBuf::from(
            line.strip_prefix("WORK_SYSTEM_BACKUP=")
                .ok_or_else(ApplyError::backup)?,
        );
        if path.parent()
            != Some(
                profile
                    .canonicalize()
                    .map_err(|_| ApplyError::backup())?
                    .join("backups")
                    .as_path(),
            )
            || path.canonicalize().map_err(|_| ApplyError::backup())? != path
            || !path.join("db/first/postgres/PG_VERSION").is_file()
        {
            return Err(ApplyError::backup());
        }
        Ok(path)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        let _ = self.child.wait();
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Stage {
    Backup,
    Preflight,
    Swap,
}

#[derive(Clone, Copy, Debug)]
pub struct ApplyError {
    pub stage: Stage,
    pub code: i32,
}

impl ApplyError {
    pub fn from_status(stage: Stage, status: Option<i32>) -> Self {
        let code = match status {
            Some(code @ (73 | 74)) => code,
            _ if stage == Stage::Backup => 75,
            _ => 76,
        };
        Self { stage, code }
    }
    pub fn backup() -> Self {
        Self::from_status(Stage::Backup, None)
    }
}

pub struct Server {
    pub origin: String,
    profile: PathBuf,
    runtime: PathBuf,
    node: PathBuf,
    log: Option<PathBuf>,
    pub running: Option<Running>,
}

impl Server {
    pub fn start(
        runtime: PathBuf,
        node: PathBuf,
        profile: PathBuf,
        log: Option<PathBuf>,
    ) -> Result<Self, String> {
        let running = Running::launch(&runtime, &node, &profile, log.as_deref())?;
        Ok(Self {
            origin: running.origin.clone(),
            profile,
            runtime,
            node,
            log,
            running: Some(running),
        })
    }

    /// Stops the server and starts it again at the same address (02 A-61).
    pub fn restart(&mut self) -> Result<(), String> {
        drop(self.running.take());
        let running = self.launch()?;
        if running.origin != self.origin {
            return Err("The built-in server started at another address.".into());
        }
        self.running = Some(running);
        Ok(())
    }

    fn launch(&self) -> Result<Running, String> {
        Running::launch(
            &self.runtime,
            &self.node,
            &self.profile,
            self.log.as_deref(),
        )
    }

    // The candidate is already signature-checked and the installation lock is held.
    pub fn apply(
        &mut self,
        candidate: &Path,
        build: &str,
        notify: impl Fn(Stage),
        swap: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), ApplyError> {
        let result = (|| {
            notify(Stage::Backup);
            let backup = self
                .running
                .take()
                .ok_or_else(ApplyError::backup)?
                .backup(&self.profile, build)?;
            notify(Stage::Preflight);
            let checked = Command::new(&self.node)
                .arg(self.runtime.join("updates/preflight.mjs"))
                .args([candidate, &backup])
                .arg(build)
                .env_remove("NODE_OPTIONS")
                .env_remove("NODE_PATH")
                .status()
                .map_err(|_| ApplyError::from_status(Stage::Preflight, None))?;
            if !checked.success() {
                return Err(ApplyError::from_status(Stage::Preflight, checked.code()));
            }
            swap().map_err(|_| ApplyError::from_status(Stage::Swap, None))
        })();
        if let Err(failure) = result {
            let restored = self.launch().map_err(|e| {
                eprintln!("Could not restart the original server: {e}");
                failure
            })?;
            if restored.origin != self.origin {
                return Err(failure);
            }
            self.running = Some(restored);
            return Err(failure);
        }
        Ok(())
    }
}

pub fn swap_apps(bundle: &Path, candidate: &Path) -> Result<(), String> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    extern "C" {
        fn renamex_np(
            old: *const std::ffi::c_char,
            new: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
    }
    let path = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(|e| e.to_string());
    let (old, new) = (path(bundle)?, path(candidate)?);
    if unsafe { renamex_np(old.as_ptr(), new.as_ptr(), 2) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::Running;
    use std::fs;

    #[test]
    fn failed_start_keeps_the_server_error_output_and_log() {
        let runtime = std::env::temp_dir().join(format!("ws-start-error-{}", std::process::id()));
        fs::create_dir_all(&runtime).unwrap();
        fs::write(
            runtime.join("integrated-server.mjs"),
            "head -c 32 >/dev/null
echo 'FATAL: could not create shared memory segment' >&2
exit 1
",
        )
        .unwrap();
        let log = runtime.join("logs/server.log");
        let error = Running::launch(&runtime, "/bin/sh".as_ref(), &runtime, Some(&log))
            .err()
            .expect("the start fails");
        let written = fs::read_to_string(&log).unwrap_or_default();
        let _ = fs::remove_dir_all(&runtime);
        assert!(
            error.contains("could not create shared memory segment"),
            "{error}"
        );
        assert_eq!(written, "FATAL: could not create shared memory segment\n");
    }
}
