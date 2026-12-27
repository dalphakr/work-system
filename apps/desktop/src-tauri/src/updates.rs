use crate::embedded_process::{ApplyError, Stage};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Default)]
enum Exit {
    #[default]
    Idle,
    Asking {
        id: String,
        restart: bool,
        // The page confirmed it received the request and may be showing a confirmation.
        seen: bool,
    },
    Installing,
    Allowed,
}

// A page that does not acknowledge the quit request within this time cannot confirm it.
const UNANSWERED_QUIT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Updates {
    snapshot: Value,
    checking: bool,
    pending_failure: Option<Value>,
    queued_manual: Option<bool>,
    exit: Exit,
    // macOS is waiting for an answer to a logout, restart or shutdown quit.
    system_reply: bool,
}
type State = Mutex<Updates>;

fn initial(app: &AppHandle) -> Value {
    json!({"app":{"version":app.package_info().version.to_string(),
        "build":option_env!("WORK_SYSTEM_RELEASE_BUILD").unwrap_or("development")},
        "status":"up-to-date","target":null})
}

fn cache(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("signed-updates"))
}

fn save_failure(app: &AppHandle, note: &Value) -> Result<(), String> {
    let dir = cache(app)?;
    let temp = dir.join("install-failure.tmp");
    let data = note
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| note.to_string());
    fs::write(&temp, data)
        .and_then(|()| fs::rename(temp, dir.join("install-failure.json")))
        .map_err(|e| e.to_string())
}

fn worker(
    app: &AppHandle,
    op: &str,
    manual: bool,
    expected: Option<&Value>,
    mut receive: impl FnMut(Value),
) -> Result<(), String> {
    let exe = tauri::process::current_binary(&app.env()).map_err(|e| e.to_string())?;
    let bundle = exe.ancestors().nth(3).ok_or("Missing application bundle")?;
    let script = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("runtime/updates/worker.mjs");
    let request = json!({"manual":manual,"expected":expected}).to_string();
    let mut child = Command::new(exe.with_file_name("work-system-node"))
        .arg(script)
        .arg(op)
        .arg(cache(app)?)
        .arg(bundle)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let result = (|| {
        child
            .stdin
            .take()
            .ok_or("Missing update input")?
            .write_all(request.as_bytes())
            .map_err(|e| e.to_string())?;
        let output = child.stdout.take().ok_or("Missing update output")?;
        for line in BufReader::new(output).lines() {
            receive(
                serde_json::from_str(&line.map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?,
            );
        }
        Ok::<(), String>(())
    })();
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    result?;
    if status.success() {
        Ok(())
    } else {
        Err("Update worker did not complete".into())
    }
}

fn notify(app: &AppHandle, snapshot: &Value) {
    if let Some(window) = app.get_webview_window("workspace") {
        let _=window.eval(format!("window.dispatchEvent(new CustomEvent('work-system:update-state',{{detail:{snapshot}}}))"));
    }
}
fn set_snapshot(app: &AppHandle, snapshot: Value) {
    let state = app.state::<State>();
    if let Ok(mut guard) = state.lock() {
        guard.snapshot = snapshot.clone();
    }
    notify(app, &snapshot);
}
pub fn check(app: &AppHandle, manual: bool) {
    let state = app.state::<State>();
    let Ok(mut guard) = state.lock() else { return };
    if !matches!(guard.exit, Exit::Idle) {
        return;
    }
    if guard.checking {
        // Preserve an explicit retry when it overlaps a background check.
        guard.queued_manual = Some(manual || guard.queued_manual == Some(true));
        return;
    }
    // A full disk can also prevent writing the receipt. Keep it in memory and
    // retry persistence on the next poll, before invoking the disk-based worker.
    if let Some(note) = guard.pending_failure.as_ref() {
        if save_failure(app, note).is_ok() {
            guard.pending_failure = None;
        }
    }
    guard.checking = true;
    if guard.snapshot.is_null() {
        guard.snapshot = initial(app);
    }
    let mut status = guard.snapshot.clone();
    if status["status"] != "ready" && status["status"] != "backup-error" {
        status["status"] = json!("checking");
    }
    guard.snapshot = status.clone();
    drop(guard);
    notify(app, &status);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = worker(&app, "check", manual, None, |snap| {
            let state = app.state::<State>();
            let Ok(mut guard) = state.lock() else { return };
            if !matches!(guard.exit, Exit::Idle) {
                return;
            }
            if guard.pending_failure.is_some()
                && guard.snapshot["status"] == "backup-error"
                && snap["target"] == guard.snapshot["target"]
            {
                return;
            }
            guard.snapshot = snap.clone();
            drop(guard);
            notify(&app, &snap);
        });
        if result.is_err() {
            let mut snap = initial(&app);
            snap["status"] = json!("download-error");
            set_snapshot(&app, snap);
        }
        let state = app.state::<State>();
        let queued = state.lock().ok().and_then(|mut s| {
            s.checking = false;
            s.queued_manual.take()
        });
        if let Some(manual) = queued {
            check(&app, manual);
        }
    });
}
static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C" {
    fn ws_reply_terminate(proceed: bool);
}

// 0 quits now, 1 cancels this quit while the app asks, 2 answers macOS later.
extern "C" fn macos_quit(system: bool) -> u8 {
    let Some(app) = APP.get() else { return 0 };
    if allowed(app) {
        return 0;
    }
    // Answer macOS later only when this quit itself will finish or cancel the request.
    // An update restart or install already in progress ends the app on its own.
    let later = system
        && app.state::<State>().lock().is_ok_and(|mut guard| {
            let owned = matches!(guard.exit, Exit::Idle | Exit::Asking { restart: false, .. });
            guard.system_reply = owned;
            owned
        });
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = ask(&app, false);
    });
    if later {
        2
    } else {
        1
    }
}

pub fn setup(app: &AppHandle) -> Result<(), &'static str> {
    extern "C" {
        fn ws_install_quit_handler(callback: extern "C" fn(bool) -> u8) -> bool;
    }
    APP.set(app.clone()).map_err(|_| "Duplicate quit handler")?;
    if !unsafe { ws_install_quit_handler(macos_quit) } {
        return Err("Could not register the macOS quit handler");
    }
    let state = app.state::<State>();
    if let Ok(mut guard) = state.lock() {
        guard.snapshot = initial(app);
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        check(&app, false);
        std::thread::sleep(Duration::from_secs(30 * 60));
    });
    Ok(())
}

pub fn about(app: &AppHandle, menu: &tauri::menu::Menu<tauri::Wry>) -> tauri::Result<()> {
    use tauri::menu::{AboutMetadata, MenuItem, PredefinedMenuItem};
    if let Some(section) = menu.items()?.first().and_then(|i| i.as_submenu()).cloned() {
        let version = app.package_info().version.to_string();
        let build = option_env!("WORK_SYSTEM_RELEASE_BUILD").unwrap_or("development");
        let about = PredefinedMenuItem::about(
            app,
            Some("About Work System"),
            Some(AboutMetadata {
                name: Some("Work System".into()),
                version: Some(build.into()),
                short_version: Some(version),
                copyright: Some(
                    "© 2026 주식회사 달파 (DALPHA Inc.) and Jinsu Choi · Elastic License 2.0"
                        .into(),
                ),
                ..Default::default()
            }),
        )?;
        section.remove_at(0)?;
        section.insert(&about, 0)?;
        let licenses =
            MenuItem::with_id(app, "licenses", "Licenses and Notices…", true, None::<&str>)?;
        section.insert(&licenses, 1)?;
    }
    Ok(())
}

fn workspace(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "workspace" {
        return Err("Open the workspace".into());
    }
    crate::authorized_window(window)
}
#[tauri::command]
pub async fn update_state(
    window: WebviewWindow,
    refresh: bool,
    manual: Option<bool>,
) -> Result<Value, String> {
    workspace(&window)?;
    if refresh {
        check(window.app_handle(), manual.unwrap_or(true));
    }
    let state = window.state::<State>();
    let snap = state
        .lock()
        .map_err(|_| "Update state unavailable")?
        .snapshot
        .clone();
    Ok(snap)
}

pub fn allowed(app: &AppHandle) -> bool {
    app.state::<State>()
        .lock()
        .is_ok_and(|s| matches!(s.exit, Exit::Allowed))
}

pub fn ask(app: &AppHandle, restart: bool) -> Result<(), String> {
    let state = app.state::<State>();
    let mut guard = state.lock().map_err(|_| "Update state unavailable")?;
    if let Exit::Asking { id, seen: true, .. } = &guard.exit {
        // The page received the earlier request but has not answered. Ask it again.
        let id = id.clone();
        drop(guard);
        if let Some(window) = app.get_webview_window("workspace") {
            let _ = dispatch_exit(&window, &id);
        }
        return Ok(());
    }
    if !matches!(guard.exit, Exit::Idle) {
        return Ok(());
    }
    if restart && guard.snapshot["status"] != "ready" && guard.snapshot["status"] != "backup-error"
    {
        return Err("Update is not ready".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    guard.exit = Exit::Asking {
        id: id.clone(),
        restart,
        seen: false,
    };
    drop(guard);
    // Only a signed-in workspace page can hold work to confirm or save. Setup, sign-in,
    // model registration and server start screens have no session and quit at once.
    let window = app
        .get_webview_window("workspace")
        .filter(|window| crate::authorized_window(window).is_ok());
    let Some(window) = window else {
        return finish(app, &id, true);
    };
    if dispatch_exit(&window, &id).is_err() {
        return finish(app, &id, true);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(UNANSWERED_QUIT);
        let unanswered = app.state::<State>().lock().is_ok_and(
            |s| matches!(&s.exit, Exit::Asking { id: expected, seen: false, .. } if expected == &id),
        );
        if unanswered {
            let _ = finish(&app, &id, true);
        }
    });
    Ok(())
}

fn dispatch_exit(window: &WebviewWindow, id: &str) -> Result<(), String> {
    window
        .eval(format!("window.dispatchEvent(new CustomEvent('work-system:native-before-exit',{{detail:'{id}'}}))"))
        .map_err(|e| e.to_string())
}

fn installer_url(target: &Value, integrated: bool) -> Result<tauri::Url, String> {
    let address = target["installerUrl"].as_str().ok_or("Missing installer")?;
    let url = tauri::Url::parse(address).map_err(|e| e.to_string())?;
    if url.scheme() != "https" {
        return Err("Invalid installer address".into());
    }
    if !integrated {
        let version = target["version"]
            .as_str()
            .ok_or("Missing installer version")?;
        if version.split('.').count() != 3
            || !version.split('.').all(|part| {
                (1..=9).contains(&part.len())
                    && (part == "0" || !part.starts_with('0'))
                    && part.bytes().all(|b| b.is_ascii_digit())
            })
        {
            return Err("Invalid installer version".into());
        }
        let official = format!("https://github.com/dalphakr/work-system/releases/download/v{version}/Work-System-macOS-arm64.dmg");
        if address != official {
            return Err("Invalid installer address".into());
        }
    }
    Ok(url)
}

#[tauri::command]
pub async fn download_update_installer(window: WebviewWindow) -> Result<(), String> {
    workspace(&window)?;
    let state = window.state::<State>();
    let snapshot = state
        .lock()
        .map_err(|_| "Update state unavailable")?
        .snapshot
        .clone();
    if snapshot["status"] != "install-error" {
        return Err("No failed installation".into());
    }
    let url = installer_url(
        &snapshot["target"],
        window.app_handle().config().identifier == crate::embedded::ID,
    )?;
    if !Command::new("/usr/bin/open")
        .arg(url.as_str())
        .status()
        .map_err(|e| e.to_string())?
        .success()
    {
        return Err("Could not open installer".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn update_restart(window: WebviewWindow) -> Result<(), String> {
    workspace(&window)?;
    ask(window.app_handle(), true)
}
#[tauri::command]
pub async fn update_exit_seen(window: WebviewWindow, id: String) -> Result<(), String> {
    workspace(&window)?;
    let state = window.state::<State>();
    let mut guard = state.lock().map_err(|_| "Update state unavailable")?;
    if let Exit::Asking {
        id: expected, seen, ..
    } = &mut guard.exit
    {
        if *expected == id {
            *seen = true;
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn update_exit_answer(
    window: WebviewWindow,
    id: String,
    proceed: bool,
    shells: Value,
) -> Result<(), String> {
    let app = window.app_handle();
    if let Err(error) = workspace(&window) {
        // The session ended while asking, so nothing is left to confirm or save.
        finish(app, &id, true)?;
        return Err(error);
    }
    if !window
        .state::<State>()
        .lock()
        .is_ok_and(|s| matches!(&s.exit, Exit::Asking{id:expected,..} if expected==&id))
    {
        return Ok(());
    }
    if proceed && shells.as_object().is_some_and(|v| !v.is_empty()) {
        // A failed save cancels this quit and leaves the next one free to ask again.
        if let Err(error) = save_shells(&window, shells) {
            finish(app, &id, false)?;
            return Err(error);
        }
    }
    finish(app, &id, proceed)
}

fn save_shells(window: &WebviewWindow, shells: Value) -> Result<(), String> {
    let cookies = window.cookies().map_err(|e| e.to_string())?;
    let state = window.state::<crate::Session>();
    let mut guard = state.lock().map_err(|_| "Workspace unavailable")?;
    let host = guard.as_mut().ok_or("Workspace unavailable")?;
    let cookie = crate::cookie_header(&cookies, host);
    host.send(json!({"type":"saveShell","cookie":cookie,"shells":shells}))
        .map(|_| ())
}

// Both directories are on the installation volume. A failed swap leaves the running bundle in place.
fn swap_bundle(
    app: &AppHandle,
    candidate: &Path,
    target: &Value,
    failure: &mut ApplyError,
) -> Result<(), String> {
    let exe = tauri::process::current_binary(&app.env()).map_err(|e| e.to_string())?;
    let bundle = exe.ancestors().nth(3).ok_or("Invalid bundle")?;
    let stage = candidate.parent().ok_or("Invalid stage")?;
    use std::os::fd::AsRawFd;
    extern "C" {
        fn flock(fd: i32, flags: i32) -> i32;
    }
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(cache(app)?.join("install.lock"))
        .map_err(|e| e.to_string())?;
    if unsafe { flock(lock.as_raw_fd(), 2 | 4) } != 0 {
        return Err("Another install is running".into());
    }

    if candidate.file_name() != bundle.file_name()
        || stage.parent() != bundle.parent()
        || !stage
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with(".work-system-update-"))
    {
        return Err("Invalid update location".into());
    }
    let info: Value = serde_json::from_slice(
        &fs::read(bundle.join("Contents/Resources/runtime/release.json"))
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let current = initial(app);
    if info["version"] != current["app"]["version"] || info["build"] != current["app"]["build"] {
        let _ = fs::remove_dir_all(stage);
        return Err("Installed bundle changed".into());
    }
    let swap = || crate::embedded_process::swap_apps(bundle, candidate);
    let result = if app.config().identifier == crate::embedded::ID {
        let server = app
            .try_state::<crate::embedded::Embedded>()
            .ok_or("Missing integrated server")?;
        let build = target["build"].as_str().ok_or("Missing build")?;
        let result = server.apply(
            candidate,
            build,
            |stage| {
                let mut snap = initial(app);
                snap["status"] = json!(if stage == Stage::Backup {
                    "backing-up"
                } else {
                    "checking-update"
                });
                snap["target"] = target.clone();
                set_snapshot(app, snap);
            },
            swap,
        );
        if let Err(error) = result {
            *failure = error;
            // The gateway remains at its existing URL and keeps the registration cookies.
            if let Ok(mut session) = app.state::<crate::Session>().lock() {
                if let Some(host) = session.as_mut() {
                    if let Some(proof) = server.live_proof(&host.remote) {
                        host.send(json!({"type":"replaceBootProof","bytes":proof}))?;
                    }
                }
            }
            Err("Integrated update failed".into())
        } else {
            Ok(())
        }
    } else {
        swap()
    };
    // After a successful integrated swap this directory contains the previous
    // signed app. Keep it available for app-only recovery with the current DB.
    if result.is_err() || app.config().identifier != crate::embedded::ID {
        let _ = fs::remove_dir_all(stage);
    }
    result
}

fn finish(app: &AppHandle, id: &str, proceed: bool) -> Result<(), String> {
    let state = app.state::<State>();
    let mut guard = state.lock().map_err(|_| "Update state unavailable")?;
    let restart = match &guard.exit {
        Exit::Asking {
            id: expected,
            restart,
            ..
        } if expected == id => *restart,
        _ => return Ok(()),
    };
    if !proceed {
        guard.exit = Exit::Idle;
        if std::mem::take(&mut guard.system_reply) {
            unsafe { ws_reply_terminate(false) };
        }
        return Ok(());
    }
    let install = guard.snapshot["status"] == "ready"
        || (restart && guard.snapshot["status"] == "backup-error");
    let target = guard.snapshot["target"].clone();
    guard.exit = Exit::Installing;
    drop(guard);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if install {
            let mut candidate = None;
            let mut failure = ApplyError::from_status(Stage::Swap, None);
            let result = worker(&app, "stage", false, Some(&target), |v| {
                candidate = v["candidate"].as_str().map(PathBuf::from)
            })
            .and_then(|()| {
                swap_bundle(
                    &app,
                    &candidate.ok_or("Missing staged update")?,
                    &target,
                    &mut failure,
                )
            });
            if result.is_err() {
                let mut snapshot = initial(&app);
                let retryable = failure.stage != Stage::Swap;
                if retryable {
                    snapshot["status"] = json!("backup-error");
                    let stage = if failure.stage == Stage::Backup {
                        "backup"
                    } else {
                        "preflight"
                    };
                    let code = failure.code;
                    let reasons: Value =
                        serde_json::from_str(include_str!("../../native/updates/failures.json"))
                            .expect("Invalid built-in failure messages");
                    snapshot["failureStage"] = json!(stage);
                    snapshot["failureReason"] = reasons[stage][code.to_string()].clone();
                } else {
                    snapshot["status"] = json!("install-error");
                }
                snapshot["target"] = target.clone();
                if let Some(build) = target["build"].as_str() {
                    let note = if retryable {
                        json!({"build":build,"failureStage":snapshot["failureStage"], "code":failure.code})
                    } else {
                        json!(build)
                    };
                    let unsaved = save_failure(&app, &note).is_err();
                    if let Ok(mut state) = app.state::<State>().lock() {
                        state.pending_failure = unsaved.then_some(note);
                    }
                }
                set_snapshot(&app, snapshot);
                if restart || app.config().identifier == crate::embedded::ID {
                    if let Ok(mut s) = app.state::<State>().lock() {
                        s.exit = Exit::Idle;
                        // The integrated app keeps serving after a failed update, so a
                        // logout or shutdown waiting on this quit is cancelled.
                        if std::mem::take(&mut s.system_reply) {
                            unsafe { ws_reply_terminate(false) };
                        }
                    }
                    return;
                }
            } else if let Ok(dir) = cache(&app) {
                let _ = fs::remove_file(dir.join("pending.json"));
                let _ = fs::remove_file(dir.join("install-failure.json"));
                if let Some(build) = target["build"].as_str() {
                    let _ = fs::remove_file(dir.join(format!("{build}.dmg")));
                }
            }
        }
        if let Ok(mut s) = app.state::<State>().lock() {
            s.exit = Exit::Allowed;
        }
        // The local runtime holds the registration locks (.leases) until it exits.
        // Stop it before relaunching so the new app does not find them taken.
        let host = app
            .state::<crate::Session>()
            .lock()
            .ok()
            .and_then(|mut session| session.take());
        if let Some(mut host) = host {
            host.stop(std::time::Duration::from_secs(6));
        }
        if restart {
            app.request_restart();
        } else if app
            .state::<State>()
            .lock()
            .is_ok_and(|mut s| std::mem::take(&mut s.system_reply))
        {
            // macOS finishes the logout, restart or shutdown and terminates the app.
            unsafe { ws_reply_terminate(true) };
        } else {
            app.exit(0);
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_fallback_only_opens_the_official_installer_for_the_verified_version() {
        let url = "https://github.com/dalphakr/work-system/releases/download/v0.1.1676/Work-System-macOS-arm64.dmg";
        let target = json!({"version": "0.1.1676", "installerUrl": url});
        assert_eq!(installer_url(&target, false).unwrap().as_str(), url);
        for invalid in [
            url.replace("github.com", "example.org"),
            url.replace("dalphakr", "another"),
            url.replace("v0.1.1676", "v0.1.1677"),
            url.replace("download/v0.1.1676", "latest/download"),
            url.replace("-macOS", "-Integrated-macOS"),
            format!("{url}?other=true"),
        ] {
            let mut wrong = target.clone();
            wrong["installerUrl"] = json!(invalid);
            assert!(installer_url(&wrong, false).is_err());
        }
        let invalid = json!({"version": "0.1.1676/other",
            "installerUrl": url.replace("1676", "1676/other")});
        assert!(installer_url(&invalid, false).is_err());
    }

    #[test]
    fn integrated_fallback_accepts_custom_https_installers() {
        let custom = json!({"installerUrl": "https://example.org/installer.dmg"});
        assert!(installer_url(&custom, true).is_ok());
        let insecure = json!({"installerUrl": "http://example.org/installer.dmg"});
        assert!(installer_url(&insecure, true).is_err());
    }
}
