use crate::registrations::{self, Key, Record, ServerIdentity};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    time::Duration,
};
use tauri::{AppHandle, Manager, Url};

pub struct Host {
    child: Child,
    input: Option<ChildStdin>,
    output: Receiver<String>,
    pub origin: Url,
    pub cookie_prefix: String,
    pub remote: String,
    pub slot: String,
    pub github_open: bool,
    pub unread_restored: bool,
}
impl Host {
    pub fn start(
        app: &AppHandle,
        node: &Path,
        script: &Path,
        remote: &Url,
        slot: &str,
        management_only: bool,
        verified_origins: &[String],
    ) -> Result<Self, String> {
        let mut command = Command::new(node);
        command.env_remove("WORK_SYSTEM_DESKTOP_LEGACY_STORAGE");
        command.env_remove("WORK_SYSTEM_INTEGRATED_ORIGIN");
        let embedded = app.try_state::<crate::embedded::Embedded>();
        let proof = embedded
            .as_ref()
            .and_then(|s| s.live_proof(&remote.origin().ascii_serialization()))
            .filter(|_| !management_only);
        if let Some(server) = &embedded {
            command.env("WORK_SYSTEM_INTEGRATED_ORIGIN", &server.origin);
            command.env(
                "WORK_SYSTEM_LOCAL_DATA_DIR",
                app.path()
                    .app_data_dir()
                    .map_err(|e| e.to_string())?
                    .join("local"),
            );
        } else if let Ok(home) = app.path().home_dir() {
            command.env(
                "WORK_SYSTEM_DESKTOP_LEGACY_STORAGE",
                home.join("Library/WebKit/app.work-system.desktop/WebsiteData/Default"),
            );
        }
        command.env(
            "WORK_SYSTEM_VERIFIED_ORIGINS",
            serde_json::to_string(verified_origins).unwrap_or_else(|_| "[]".into()),
        );
        let mut child = command
            .arg(script)
            .arg(remote.origin().ascii_serialization())
            .arg(slot)
            .args(management_only.then_some("--manage-registration"))
            .args(proof.map(|_| "--native-parent"))
            .env(
                "WORK_SYSTEM_DESKTOP_STATE_DIR",
                app.path()
                    .app_config_dir()
                    .map_err(|e| e.to_string())?
                    .join("shell"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Could not start the bundled runtime.")?;
        let mut input = child.stdin.take();
        if let Some(bytes) = proof {
            if input
                .as_mut()
                .is_none_or(|stream| stream.write_all(&bytes).is_err())
            {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Integrated server bootstrap failed.".into());
            }
        }
        let stdout = child.stdout.take().ok_or("Missing runtime pipe.")?;
        let (tx, output) = mpsc::channel();
        let app = app.clone();
        let expected_slot = slot.to_owned();
        let expected_origin = remote.origin().ascii_serialization();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(msg) = serde_json::from_str::<Value>(&line) {
                    if msg["event"] == "github-connected" {
                        let app = app.clone();
                        let slot = expected_slot.clone();
                        let origin = expected_origin.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let state = app.state::<crate::Session>();
                            if let Ok(mut guard) = state.lock() {
                                if let Some(host) = guard.as_mut().filter(|h| {
                                    h.slot == slot && h.remote == origin && h.github_open
                                }) {
                                    host.github_open = false;
                                    if let Some(w) = app.get_webview_window("workspace") {
                                        let _ = w.show();
                                        let _ = w.set_focus();
                                    }
                                }
                            };
                        });
                        continue;
                    }
                    if msg["event"] == "ended" {
                        if let (Ok(key), Some(slot)) = (
                            serde_json::from_value::<Key>(msg["record"].clone()),
                            msg["record"]["slot"].as_str(),
                        ) {
                            if let Some(cookie) = msg["record"]["cookie"].as_str() {
                                let _ = registrations::expire(&key, slot, cookie);
                            }
                        }
                        continue;
                    }
                    if msg["event"] == "unread-changed" {
                        if let Some(w) = app.get_webview_window("workspace") {
                            let _=w.eval("window.dispatchEvent(new Event('work-system:desktop-unread-changed'))");
                        }
                        continue;
                    }
                    if msg["event"] == "workspace-renamed" {
                        if let (Ok(key), Some(name)) = (
                            serde_json::from_value::<Key>(msg["record"].clone()),
                            msg["record"]["workspaceName"].as_str(),
                        ) {
                            if registrations::rename(&key, name).unwrap_or(false) {
                                if let Some(w) = app.get_webview_window("register") {
                                    let _ = w.eval(
                                        "window.dispatchEvent(new Event('work-system:registrations-changed'))",
                                    );
                                }
                            }
                        }
                        continue;
                    }
                    if msg["event"] == "server-identity-pinned" {
                        if let (Ok(key), Ok(identity)) = (
                            serde_json::from_value::<Key>(msg["record"].clone()),
                            serde_json::from_value::<ServerIdentity>(
                                msg["record"]["serverIdentity"].clone(),
                            ),
                        ) {
                            if registrations::pin_server_identity(&key, &identity).unwrap_or(false)
                            {
                                if let Some(w) = app.get_webview_window("register") {
                                    let _ = w.eval(
                                        "window.dispatchEvent(new Event('work-system:registrations-changed'))",
                                    );
                                }
                            }
                        }
                        continue;
                    }
                }
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let mut host = Self {
            child,
            input,
            output,
            origin: remote.clone(),
            cookie_prefix: String::new(),
            remote: remote.origin().ascii_serialization(),
            slot: slot.to_owned(),
            github_open: false,
            unread_restored: false,
        };
        let ready = host.read()?;
        if let Some(code) = ready["registrationError"].as_str() {
            return Err(code.to_owned());
        }
        let url = Url::parse(
            ready["origin"]
                .as_str()
                .ok_or("Could not connect to this Work System server.")?,
        )
        .map_err(|_| "Invalid client listener.")?;
        if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none() {
            return Err("Invalid client listener.".into());
        }
        let prefix = ready["cookiePrefix"]
            .as_str()
            .ok_or("Missing workspace cookie scope.")?;
        if prefix.len() != 33 || !prefix.starts_with("desktop-") || !prefix.ends_with('-') {
            return Err("Invalid workspace cookie scope.".into());
        }
        host.cookie_prefix = prefix.to_owned();
        host.origin = url;
        Ok(host)
    }
    const LIVENESS_POLL: Duration = Duration::from_millis(250);
    const EXIT_DRAIN: Duration = Duration::from_millis(250);

    /// Wait for the next reply while the host process is alive.
    /// File access on removable volumes can block on a macOS permission dialog past 15s,
    /// so a live host must not be killed; an exited host fails once stdout closes or `try_wait` observes exit.
    fn read(&mut self) -> Result<Value, String> {
        let line = loop {
            match self.output.recv_timeout(Self::LIVENESS_POLL) {
                Ok(line) => break line,
                Err(mpsc::RecvTimeoutError::Timeout) => match self.child.try_wait() {
                    Ok(None) => continue,
                    Ok(Some(_)) | Err(_) => match self.output.recv_timeout(Self::EXIT_DRAIN) {
                        Ok(line) => break line,
                        Err(_) => return Err("The runtime did not respond.".into()),
                    },
                },
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("The runtime did not respond.".into());
                }
            }
        };
        serde_json::from_str(&line).map_err(|_| "Invalid runtime response.".into())
    }
    pub fn call(
        &mut self,
        kind: &str,
        cookie: &str,
        known: Option<Vec<registrations::Summary>>,
        path_selection: Option<(&str, &str, Option<&str>)>,
    ) -> Result<Value, String> {
        let mut message = json!({"type":kind,"cookie":cookie});
        if let Some(rows) = known {
            message["knownKeys"] = json!(rows
                .into_iter()
                .filter(|row| row.key.origin == self.remote)
                .map(|row| {
                    json!({
                        "origin": row.key.origin,
                        "workspaceId": row.key.workspace_id,
                        "memberId": row.key.member_id,
                        "workspaceName": row.workspace_name,
                    })
                })
                .collect::<Vec<_>>());
        }
        if let Some((id, path, token)) = path_selection {
            message["accountId"] = json!(id);
            message["path"] = json!(path);
            if let Some(token) = token {
                message["expectedToken"] = json!(token);
            }
        }
        self.send(message)
    }
    pub fn send(&mut self, message: Value) -> Result<Value, String> {
        let input = self.input.as_mut().ok_or("Runtime closed.")?;
        if writeln!(input, "{message}").is_err() {
            self.input.take();
            let _ = self.child.kill();
            let _ = self.child.wait();
            return Err("Runtime closed.".into());
        }
        let response = match self.read() {
            Ok(value) => value,
            Err(reason) => {
                self.input.take();
                let _ = self.child.kill();
                let _ = self.child.wait();
                return Err(reason);
            }
        };
        response
            .get("result")
            .cloned()
            .ok_or_else(|| "Sign in to use the local runtime.".into())
    }
}
impl Host {
    /// Close the runtime's input and give it `limit` to stop its local runtime and exit, then kill it.
    pub fn stop(&mut self, limit: Duration) {
        self.input.take();
        let deadline = std::time::Instant::now() + limit;
        while std::time::Instant::now() < deadline {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl crate::Session {
    // Both the authenticated bind and the pending-device path own Transition.
    // Keep the host pipe available to unrelated requests while waiting on macOS.
    pub fn persist_registration(
        &self,
        record: &Record,
        remember: impl FnOnce(&Record) -> Result<(), String>,
    ) -> Result<(), String> {
        let matches = |host: &Host| host.remote == record.key.origin && host.slot == record.slot;
        let changed = "Workspace registration changed.";
        let gateway = {
            let guard = self.lock().map_err(|_| changed)?;
            let host = guard.as_ref().filter(|h| matches(h)).ok_or(changed)?;
            host.origin.clone()
        };
        remember(record)?;
        let mut guard = self.lock().map_err(|_| changed)?;
        let host = guard
            .as_mut()
            .filter(|h| matches(h) && h.origin == gateway)
            .ok_or(changed)?;
        if record.document_device_bound {
            host.send(json!({"type":"registrationStored", "record":record}))?;
        }
        Ok(())
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.stop(Duration::from_millis(300));
    }
}

#[cfg(test)]
mod tests {
    use super::Host;
    use serde_json::json;
    use std::{
        io::{BufRead, BufReader},
        process::{Command, Stdio},
        sync::mpsc,
        time::{Duration, Instant},
    };
    use tauri::Url;

    fn spawn_host(script: &str) -> Host {
        let mut child = Command::new("/bin/sh")
            .args(["-c", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn test host");
        let input = child.stdin.take();
        let stdout = child.stdout.take().expect("test host stdout");
        let (tx, output) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Host {
            child,
            input,
            output,
            origin: Url::parse("http://127.0.0.1:1").expect("origin"),
            cookie_prefix: String::new(),
            remote: "http://127.0.0.1:1".into(),
            slot: "test".into(),
            github_open: false,
            unread_restored: false,
        }
    }

    #[test]
    fn navigation_during_host_io_keeps_the_active_gateway_boundary() {
        use std::{sync::Arc, thread};

        let mut first = spawn_host("cat >/dev/null");
        first.origin = Url::parse("http://127.0.0.1:41001/").unwrap();
        let session = Arc::new(crate::Session::default());
        session.replace(Some(first)).unwrap();
        let busy = session.lock().unwrap();
        let policy = Arc::clone(&session);
        let (done, result) = mpsc::channel();
        let callback = thread::spawn(move || {
            assert!(policy.is_open());
            let check = |raw| policy.allows_navigation(&tauri::Url::parse(raw).unwrap());
            done.send([
                check("http://127.0.0.1:41001/plugins/bits-and-bolts"),
                check("about:blank"),
                check("about:srcdoc"),
                check("http://127.0.0.1:41002/"),
                check("https://127.0.0.1:41001/"),
                check("https://example.org/"),
                check("file:///tmp/plugin.html"),
            ])
            .unwrap();
        });
        let decisions = result.recv_timeout(Duration::from_secs(2));
        drop(busy);
        callback.join().unwrap();
        assert_eq!(
            decisions.unwrap(),
            [true, true, true, false, false, false, false]
        );
        let first_tab = Url::parse("http://127.0.0.1:41001/threads/1").unwrap();
        let next_tab = Url::parse("http://127.0.0.1:41002/threads/2").unwrap();
        let mut second = spawn_host("cat >/dev/null");
        second.origin = next_tab.join("/").unwrap();
        let previous = session.replace(Some(second)).unwrap();
        assert!(session.matches_origin(&next_tab));
        assert!(!session.matches_origin(&first_tab));

        // A failed workspace transition restores exactly the departing host.
        session.replace(previous).unwrap();
        assert!(session.matches_origin(&first_tab));
        assert!(!session.matches_origin(&next_tab));
        session.replace(None).unwrap();
        assert!(!session.is_open());
        assert!(!session.allows_navigation(&first_tab));
    }

    #[test]
    fn send_keeps_live_host_and_delivers_response_past_15s_limit() {
        let mut host = spawn_host(
            r#"read line; sleep 20; printf '{"result":{"delayed":true}}\n'; read line; printf '{"result":{"second":true}}\n'"#,
        );
        let started = Instant::now();
        let first = host.send(json!({"type":"discover"}));
        assert_eq!(first, Ok(json!({"delayed":true})));
        assert!(started.elapsed() >= Duration::from_secs(19));
        assert!(
            host.child.try_wait().expect("try_wait").is_none(),
            "live host must not be killed after 15s"
        );
        assert_eq!(
            host.send(json!({"type":"snapshot"})),
            Ok(json!({"second":true}))
        );
    }

    #[test]
    fn send_fails_promptly_when_host_exits() {
        let mut host = spawn_host("read line; exit 1");
        let started = Instant::now();
        assert_eq!(
            host.send(json!({"type":"discover"})),
            Err("The runtime did not respond.".into())
        );
        assert!(started.elapsed() < Duration::from_secs(3));
        assert!(host.input.is_none());
    }

    #[test]
    fn send_fails_promptly_when_host_exits_with_open_stdout() {
        let mut host = spawn_host("read line; (sleep 3) & exit 1");
        let started = Instant::now();
        assert_eq!(
            host.send(json!({"type":"discover"})),
            Err("The runtime did not respond.".into())
        );
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "dead host should be detected via process exit even if stdout stays open"
        );
        assert!(host.input.is_none());
    }

    #[test]
    fn send_keeps_host_alive_on_error_response() {
        let mut host = spawn_host(
            r#"read line; printf '{"error":"unavailable"}\n'; read line; printf '{"result":{"alive":true}}\n'"#,
        );
        assert_eq!(
            host.send(json!({"type":"discover"})),
            Err("Sign in to use the local runtime.".into())
        );
        assert!(host.child.try_wait().expect("try_wait").is_none());
        assert_eq!(
            host.send(json!({"type":"snapshot"})),
            Ok(json!({"alive":true}))
        );
    }

    #[test]
    fn read_captures_final_message_written_right_before_exit() {
        let mut host = spawn_host(r#"printf '{"registrationError":"unreachable"}\n'; exit 1"#);
        assert_eq!(host.read(), Ok(json!({"registrationError":"unreachable"})));
    }

    fn pending() -> crate::registrations::Record {
        serde_json::from_value(json!({
            "origin":"http://127.0.0.1:1","slot":"test","workspaceId":"fixture",
            "memberId":"first","memberEmail":"first@example.test","workspaceName":"QA",
            "cookie":"fixture","documentDeviceKey":"fixture","documentDeviceBound":true
        }))
        .unwrap()
    }

    #[test]
    fn pending_write_leaves_snapshot_available_and_only_success_acknowledges() {
        use std::sync::Arc;
        let host = spawn_host(
            r#"while read line; do
          case "$line" in
            *registrationStored*) stored=true ;;
          esac
          printf '{"result":{"stored":%s}}\n' "${stored:-false}"
        done"#,
        );
        let session = Arc::new(crate::Session::default());
        session.replace(Some(host)).unwrap();
        let saving = session.clone();
        let (entered, started) = mpsc::channel();
        let (release, blocked) = mpsc::channel();
        let write = std::thread::spawn(move || {
            saving.persist_registration(&pending(), |_| {
                entered.send(()).unwrap();
                blocked.recv_timeout(Duration::from_secs(3)).unwrap();
                Err("cancelled".to_owned())
            })
        });
        started.recv_timeout(Duration::from_secs(1)).unwrap();
        let url = Url::parse("http://127.0.0.1:1").unwrap();
        let snapshot = || {
            session
                .with_workspace_host(&url, |host| host.call("snapshot", "", None, None))
                .unwrap()["stored"]
                .clone()
        };
        assert_eq!(snapshot(), false);
        release.send(()).unwrap();
        assert_eq!(write.join().unwrap().unwrap_err(), "cancelled");
        assert_eq!(snapshot(), false);
        session
            .persist_registration(&pending(), |_| Ok(()))
            .unwrap();
        assert_eq!(snapshot(), true);
    }

    #[test]
    fn changed_slot_is_rejected_before_save_and_replaced_gateway_never_gets_ack() {
        let session = crate::Session::default();
        session.replace(Some(spawn_host("cat >/dev/null"))).unwrap();
        let mut other = pending();
        other.slot = "other".into();
        assert!(session
            .persist_registration(&other, |_| panic!("wrong slot"))
            .is_err());
        let result = session.persist_registration(&pending(), |_| {
            let mut replacement =
                spawn_host(r#"while read line; do printf '{"result":{}}\n';done"#);
            replacement.origin = Url::parse("http://127.0.0.1:2").unwrap();
            session.replace(Some(replacement))?;
            Ok(())
        });
        assert!(result.is_err());
    }
}
