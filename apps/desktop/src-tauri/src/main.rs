mod embedded;
mod embedded_process;
mod host;
mod launch_log;
mod migration;
mod notifications;
mod registrations;
mod updates;
mod workspace_failure;
#[cfg(target_os = "macos")]
mod workspace_media;

use host::Host;
use migration::{MigrationJournal, MigrationPhase};
use registrations::{Key, Record, ServerIdentity};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, process::Command, sync::Mutex};
use tauri::{
    ipc::CapabilityBuilder, AppHandle, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use workspace_failure::WorkspaceFailure;

#[derive(Default)]
struct Session {
    host: Mutex<Option<Host>>,
    // WK navigation policy runs on the UI thread. Never hold this lock across host or Keychain IO.
    gateway: Mutex<Option<Url>>,
}

impl Session {
    fn lock(&self) -> std::sync::LockResult<std::sync::MutexGuard<'_, Option<Host>>> {
        self.host.lock()
    }

    fn with_workspace_host(
        &self,
        url: &Url,
        request: impl FnOnce(&mut Host) -> Result<Value, String>,
    ) -> Result<Value, String> {
        let mut guard = self.lock().map_err(|_| "Runtime unavailable.")?;
        let host = guard.as_mut().ok_or("Connect to a workspace first.")?;
        if url.origin() != host.origin.origin() {
            return Err("This window cannot use the local runtime.".into());
        }
        request(host)
    }

    fn replace(&self, next: Option<Host>) -> Result<Option<Host>, String> {
        let mut host = self.lock().map_err(|_| "Workspace unavailable.")?;
        self.replace_locked(&mut host, next)
    }

    fn replace_locked(
        &self,
        host: &mut std::sync::MutexGuard<'_, Option<Host>>,
        next: Option<Host>,
    ) -> Result<Option<Host>, String> {
        let mut gateway = self.gateway.lock().map_err(|_| "Workspace unavailable.")?;
        *gateway = next.as_ref().map(|h| h.origin.clone());
        Ok(std::mem::replace(&mut **host, next))
    }

    fn matches_origin(&self, url: &Url) -> bool {
        !self.host.is_poisoned()
            && self.gateway.lock().is_ok_and(|gateway| {
                gateway
                    .as_ref()
                    .is_some_and(|active| active.origin() == url.origin())
            })
    }

    fn is_open(&self) -> bool {
        !self.host.is_poisoned() && self.gateway.lock().is_ok_and(|gateway| gateway.is_some())
    }

    fn allows_navigation(&self, url: &Url) -> bool {
        matches!(url.as_str(), "about:blank" | "about:srcdoc") || self.matches_origin(url)
    }
}

extern "C" {
    fn CC_SHA256(data: *const u8, len: u32, digest: *mut u8) -> *mut u8;
}

/// Same value as cookiePrefix(upstream, slot) in native/gateway.mjs.
fn cookie_prefix(origin: &str, slot: &str) -> String {
    let seed = if slot == "legacy" {
        origin.to_owned()
    } else {
        json!([origin, slot]).to_string()
    };
    let mut digest = [0u8; 32];
    unsafe {
        CC_SHA256(seed.as_ptr(), seed.len() as u32, digest.as_mut_ptr());
    }
    let hex: String = digest[..12].iter().map(|b| format!("{b:02x}")).collect();
    format!("desktop-{hex}-")
}

fn restored_cookie(prefix: &str, name: &str, value: &str) -> tauri::webview::Cookie<'static> {
    tauri::webview::Cookie::build((format!("{prefix}{name}"), value.to_owned()))
        .domain("127.0.0.1")
        .path("/")
        .secure(true)
        .http_only(true)
        .build()
}

fn is_gateway_cookie(cookie: &tauri::webview::Cookie<'_>) -> bool {
    cookie
        .domain()
        .is_some_and(|d| d.trim_start_matches('.') == "127.0.0.1")
        && cookie.name().starts_with("desktop-")
}

/// Delete desktop session cookies that neither a saved registration nor the open workspace can use.
/// Unregistered slots (abandoned sign-ins, test servers) otherwise accumulate until requests fail with HTTP 431.
fn prune_cookies(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let mut keep = std::collections::HashSet::new();
    if let Some(host) = app
        .state::<Session>()
        .lock()
        .map_err(|_| "Workspace unavailable.")?
        .as_ref()
    {
        keep.insert(host.cookie_prefix.clone());
    }
    for row in registrations::list()? {
        // Keep every session a saved registration may resume; stop if a slot cannot be read without prompting.
        let slot = match row.slot {
            Some(slot) => slot,
            None => registrations::saved_slot(&row.key)?,
        };
        for slot in [slot.as_str(), "legacy", "management"] {
            keep.insert(cookie_prefix(&row.key.origin, slot));
        }
    }
    for cookie in window.cookies().map_err(|e| e.to_string())? {
        if is_gateway_cookie(&cookie) && !keep.iter().any(|p| cookie.name().starts_with(p)) {
            window.delete_cookie(cookie).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn registration_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("workspace"))
}

/// Milliseconds since the epoch at which each (origin, slot) was last opened.
fn last_used(app: &AppHandle) -> serde_json::Map<String, Value> {
    registration_path(app)
        .ok()
        .and_then(|file| fs::read(file.with_file_name("registration-used")).ok())
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}

fn used_key(origin: &str, slot: &str) -> String {
    format!("{origin} {slot}")
}

#[tauri::command]
fn last_workspace(app: AppHandle) -> Option<String> {
    fs::read_to_string(registration_path(&app).ok()?)
        .ok()
        .or_else(|| {
            app.try_state::<embedded::Embedded>()
                .map(|s| s.origin.clone())
        })
}

/// The origin and slot the next start restores, read the way connect(resume) reads them.
fn last_workspace_key(app: &AppHandle) -> Option<(String, String)> {
    let file = registration_path(app).ok()?;
    let origin = fs::read_to_string(&file).ok()?;
    let slot = fs::read(file.with_file_name("workspace-slot"))
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
        .filter(|v| v["origin"] == origin)
        .and_then(|v| v["slot"].as_str().map(str::to_owned))
        .unwrap_or_else(|| "legacy".into());
    Some((origin, slot))
}

struct Transition(Mutex<()>);

/// Enters a workspace transition. Clicks fail at once while another switch runs, and a received
/// address waits for it, so a link that opens the app is not lost to the startup restore (A-58 6).
fn enter_transition<'a>(
    transition: &'a Transition,
    wait: Option<bool>,
    busy: &str,
) -> Result<std::sync::MutexGuard<'a, ()>, String> {
    if wait == Some(true) {
        transition
            .0
            .lock()
            .map_err(|_| "Workspace unavailable.".into())
    } else {
        transition.0.try_lock().map_err(|_| busy.into())
    }
}

/// Registration counting and confirmed removal wait for a startup restore, link switch, or
/// post-open session bind instead of failing transiently while `Transition` is held.
fn enter_registration_work(
    transition: &Transition,
) -> Result<std::sync::MutexGuard<'_, ()>, String> {
    enter_transition(transition, Some(true), "Workspace switch in progress.")
}

/// Addresses received through the worksystem:// scheme (A-56) wait until the registration page takes them.
#[derive(Default)]
struct ReceivedAddresses {
    page_ready: bool,
    pending: Vec<String>,
}

fn deliver_address(app: &AppHandle, address: &str) {
    let Some(window) = app.get_webview_window("register") else {
        return;
    };
    if let Ok(argument) = serde_json::to_string(address) {
        let _ = window.eval(format!("window.__workSystemOpenAddress?.({argument})"));
    }
}

/// The registration page takes the addresses that arrived before it could receive them,
/// including the link that started the app (A-58 6). Later addresses are delivered directly.
#[tauri::command]
fn take_received_addresses(
    window: WebviewWindow,
    received: tauri::State<'_, Mutex<ReceivedAddresses>>,
) -> Result<Vec<String>, String> {
    if window.label() != "register" {
        return Err("Open the registration window.".into());
    }
    let mut received = received.lock().map_err(|_| "Registration unavailable.")?;
    received.page_ready = true;
    Ok(std::mem::take(&mut received.pending))
}

fn authorized_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "register" {
        return Ok(());
    }
    let url = window.url().map_err(|e| e.to_string())?;
    let state = window.state::<Session>();
    if window.label() == "workspace" && state.matches_origin(&url) {
        return Ok(());
    }
    Err("Open the workspace menu first.".into())
}

fn restored_host(
    app: &AppHandle,
    remote: &Url,
    slot: &str,
    management_only: bool,
) -> Result<Host, String> {
    let node = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .with_file_name("work-system-node");
    let script = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("runtime/host.mjs");
    let verified = if management_only {
        vec![]
    } else {
        registrations::verified_origins_for(&remote.origin().ascii_serialization(), slot)
    };
    Host::start(
        app,
        &node,
        &script,
        remote,
        slot,
        management_only,
        &verified,
    )
}

const SAVE_FAILED: &str = "workspace_save_failed";

fn save_departing_shell(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Session>();
    let previous = state
        .lock()
        .map_err(|_| SAVE_FAILED)?
        .as_ref()
        .map(|h| h.origin.clone());
    let Some(previous) = previous else {
        return Ok(());
    };
    let window = app.get_webview_window("workspace").ok_or(SAVE_FAILED)?;
    let url = window.url().map_err(|_| SAVE_FAILED)?;
    // A window that has not started loading the departing workspace has no tabs to save.
    if url.as_str() == "about:blank" {
        return Ok(());
    }
    if url.origin() != previous.origin() {
        return Err(SAVE_FAILED.into());
    }
    // Read the outgoing document while the transition lock still owns this window.
    let origin =
        serde_json::to_string(&previous.origin().ascii_serialization()).map_err(|_| SAVE_FAILED)?;
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .eval_with_callback(
            format!("location.origin === {origin} ? window.__workSystemReadShells() : null"),
            move |value| {
                let _ = tx.send(value);
            },
        )
        .map_err(|_| SAVE_FAILED)?;
    let raw = rx
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| SAVE_FAILED)?;
    // The document is still the blank page while the workspace loads, so it has no tabs yet.
    if raw == "null" {
        return Ok(());
    }
    let shells: std::collections::HashMap<String, String> =
        serde_json::from_str(&raw).map_err(|_| SAVE_FAILED)?;
    if shells.is_empty() {
        return Ok(());
    }
    let cookies = window.cookies().map_err(|_| SAVE_FAILED)?;
    let mut guard = state.lock().map_err(|_| SAVE_FAILED)?;
    let outgoing = guard
        .as_mut()
        .filter(|h| h.origin == previous)
        .ok_or(SAVE_FAILED)?;
    let cookie = cookie_header(&cookies, outgoing);
    outgoing
        .send(json!({"type":"saveShell","cookie":cookie,"shells":shells,"required":true}))
        .map_err(|_| SAVE_FAILED)?;
    Ok(())
}

fn open_workspace(
    app: &AppHandle,
    remote: &Url,
    slot: &str,
    record: Option<&Record>,
    verify_session: bool,
) -> Result<(), String> {
    if verify_session && record.is_none_or(|r| r.cookie.is_empty()) {
        return Err("Choose a saved workspace.".into());
    }
    let mut host = restored_host(app, remote, slot, false)?;
    let (known, menu) = registrations::registration_bootstrap(&host.remote);
    host.send(json!({
        "type": "initializeRegistration",
        "record": record,
        "known": known,
        "menu": menu,
        "verifySession": verify_session,
    }))?;
    save_departing_shell(app)?;
    let local = host.origin.clone();
    let prefix = host.cookie_prefix.clone();
    // Open the received location in full: invite and reset links, files, comments and hash routes (A-58).
    let mut entry = local.clone();
    entry.set_path(remote.path());
    entry.set_query(remote.query());
    entry.set_fragment(remote.fragment());
    let capability = CapabilityBuilder::new(format!("workspace-{}", uuid::Uuid::new_v4()))
        .window("workspace")
        .local(false)
        .remote(format!("{}/*", local.origin().ascii_serialization()))
        .permission("core:window:allow-start-dragging")
        .permission("core:window:allow-internal-toggle-maximize")
        .permission("allow-embedded-restart")
        .permission("allow-embedded-open-log")
        .permission("allow-embedded-shown")
        .permission("allow-integrated-host-ticket")
        .permission("allow-open-verification")
        .permission("allow-open-external")
        .permission("allow-notification")
        .permission("allow-discover")
        .permission("allow-choose-folder")
        .permission("allow-choose-harness-executable")
        .permission("allow-manage-registrations")
        .permission("allow-select-registration")
        .permission("allow-count-local-work")
        .permission("allow-remove-if-unchanged")
        .permission("allow-update-server-address")
        .permission("allow-resolve-address-link")
        .permission("allow-verify-workspace-origin")
        .permission("allow-open-add-workspace")
        .permission("allow-unread-snapshot")
        .permission("allow-open-github")
        .permission("allow-download-update-installer")
        .permission("allow-update-state")
        .permission("allow-update-restart")
        .permission("allow-update-exit-seen")
        .permission("allow-update-exit-answer");
    app.add_capability(capability).map_err(|e| e.to_string())?;
    let state = app.state::<Session>();
    let old = state.replace(Some(host))?;
    let result = (|| -> Result<(), String> {
        let window = if let Some(w) = app.get_webview_window("workspace") {
            w
        } else {
            let owner = app.clone();
            let builder = WebviewWindowBuilder::new(
                app,
                "workspace",
                WebviewUrl::External(Url::parse("about:blank").map_err(|e| e.to_string())?),
            );
            #[cfg(target_os = "macos")]
            let builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                // Wry adds the vertical inset to the native button height.
                // Align the button centers with the 44-point App Menu.
                .traffic_light_position(tauri::LogicalPosition::new(8.0, 24.0));
            builder
                .title("Work System")
                .inner_size(1280.0, 800.0)
                // 02 S-01: the window never gets smaller than 800 by 720.
                .min_inner_size(800.0, 720.0)
                .visible(false)
                .on_navigation(move |url| owner.state::<Session>().allows_navigation(url))
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                // Wry's file drop handler swallows every native drag, so the page never gets
                // HTML5 dragenter/dragover/drop. The web app handles drops itself, and a file
                // dropped elsewhere becomes a file:// navigation that on_navigation rejects.
                .disable_drag_drop_handler()
                .initialization_script(include_str!("bridge.js"))
                .build()
                .map_err(|e| e.to_string())?
        };
        #[cfg(target_os = "macos")]
        {
            let port = local.port().ok_or("Workspace unavailable.")?;
            workspace_media::install(&window, port)?;
            window
                .with_webview(move |native| {
                    extern "C" {
                        fn ws_configure_frame_pages(
                            view: *mut std::ffi::c_void,
                            port: u16,
                            script: *const u8,
                            length: usize,
                        );
                    }
                    let script = include_bytes!("frame-pages.js");
                    unsafe {
                        ws_configure_frame_pages(
                            native.inner().cast(),
                            port,
                            script.as_ptr(),
                            script.len(),
                        );
                    }
                })
                .map_err(|e| e.to_string())?;
        }
        // Seed only the selected verified registration; other session cookies remain opaque to this gateway.
        if let Some(row) = record {
            for cookie in row.cookie.split("; ").filter(|s| !s.is_empty()) {
                let Some((name, value)) = cookie.split_once('=') else {
                    continue;
                };
                window
                    .set_cookie(restored_cookie(&prefix, name, value))
                    .map_err(|_| "Could not restore the workspace session.")?;
            }
        }
        window.navigate(entry).map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        if let Some(w) = app.get_webview_window("register") {
            w.hide().map_err(|e| e.to_string())?;
        }
        Ok(())
    })();
    if result.is_err() {
        state.replace(old)?;
        return result;
    }
    drop(old);
    if let Some(window) = app.get_webview_window("workspace") {
        // Best effort: a failed cleanup must not undo a successful switch.
        let _ = prune_cookies(app, &window);
    }
    let file = registration_path(app)?;
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    let origin = remote.origin().ascii_serialization();
    let mut used = last_used(app);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    used.insert(used_key(&origin, slot), json!(now));
    fs::write(
        file.with_file_name("registration-used"),
        Value::Object(used).to_string(),
    )
    .map_err(|e| e.to_string())?;
    fs::write(
        file.with_file_name("workspace-slot"),
        json!({"slot":slot,"origin":origin}).to_string(),
    )
    .map_err(|e| e.to_string())?;
    fs::write(file, origin).map_err(|e| e.to_string())?;
    updates::check(app, false);
    Ok(())
}

#[tauri::command]
async fn connect(
    app: AppHandle,
    window: WebviewWindow,
    address: String,
    resume: Option<bool>,
    wait: Option<bool>,
) -> Result<(), WorkspaceFailure> {
    if window.label() != "register" {
        return Err("Open the registration window.".into());
    }
    let transition = app.state::<Transition>();
    let _changing = enter_transition(
        &transition,
        wait,
        "A workspace switch is already in progress.",
    )?;
    let input = address.trim();
    let addresses = if input.contains("://") {
        vec![input.to_owned()]
    } else {
        vec![format!("https://{input}"), format!("http://{input}")]
    };
    let mut reason = String::from("not_work_system");
    for address in addresses {
        let Ok(remote) = Url::parse(&address) else {
            continue;
        };
        if !matches!(remote.scheme(), "http" | "https")
            || remote.host_str().is_none()
            || !remote.username().is_empty()
            || remote.password().is_some()
        {
            continue;
        }
        let origin = remote.origin().ascii_serialization();
        let mut slot = uuid::Uuid::new_v4().to_string();
        let mut verify_session = false;
        if resume == Some(true) {
            if let Some((_, saved)) = last_workspace_key(&app).filter(|(last, _)| *last == origin) {
                slot = saved;
                verify_session = true;
            } else if app
                .try_state::<embedded::Embedded>()
                .is_none_or(|s| s.origin != origin)
            {
                return Err("Choose a workspace.".into());
            }
        }
        let restored = if resume == Some(true) {
            registrations::resume(&origin, &slot)?
        } else {
            None
        };
        match open_workspace(&app, &remote, &slot, restored.as_ref(), verify_session) {
            Ok(()) => return Ok(()),
            Err(e)
                if matches!(
                    e.as_str(),
                    "not_work_system" | "server_denied" | "server_unavailable" | SAVE_FAILED
                ) =>
            {
                return Err(e.into())
            }
            Err(e) => reason = e,
        }
    }
    Err(reason.into())
}

#[tauri::command]
fn manage_registrations(window: WebviewWindow) -> Result<(), String> {
    authorized_window(&window)?;
    let w = window
        .get_webview_window("register")
        .ok_or("Registration unavailable.")?;
    w.show()
        .and_then(|_| w.set_focus())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn back_to_workspace(window: WebviewWindow) -> Result<(), String> {
    authorized_window(&window)?;
    let w = window
        .get_webview_window("workspace")
        .ok_or("Open a workspace first.")?;
    w.show()
        .and_then(|_| w.set_focus())
        .map_err(|e| e.to_string())?;
    window.hide().map_err(|e| e.to_string())
}

#[tauri::command]
async fn select_registration(
    app: AppHandle,
    window: WebviewWindow,
    key: Key,
    path: Option<String>,
    wait: Option<bool>,
) -> Result<(), WorkspaceFailure> {
    authorized_window(&window)?;
    let transition = app.state::<Transition>();
    let _changing = enter_transition(&transition, wait, "Workspace switch in progress.")?;
    let row = registrations::find(&key)?;
    let mut remote = Url::parse(&key.origin).map_err(|_| "Invalid workspace.")?;
    // The path, query and fragment of a received address open inside this registration (A-58).
    if let Some(path) = path.filter(|p| !p.is_empty()) {
        let target = remote.join(&path).map_err(|_| "Invalid location.")?;
        if !path.starts_with('/') || target.origin() != remote.origin() {
            return Err("Invalid location.".into());
        }
        remote = target;
    }
    open_workspace(&app, &remote, &row.slot, Some(&row), false).map_err(Into::into)
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Counts {
    data_changes: u64,
    agent_threads: u64,
}

fn migration_journal_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("address-migration.json"))
}

fn rewrite_workspace_metadata(
    app: &AppHandle,
    old_origin: &str,
    new_origin: &str,
    slot: &str,
) -> Result<(), String> {
    let file = registration_path(app)?;
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    let mut used = last_used(app);
    let old_used_key = used_key(old_origin, slot);
    let new_used_key = used_key(new_origin, slot);
    if let Some(ts) = used.remove(&old_used_key) {
        used.insert(new_used_key, ts);
        fs::write(
            file.with_file_name("registration-used"),
            Value::Object(used).to_string(),
        )
        .map_err(|e| e.to_string())?;
    }
    if last_workspace_key(app) == Some((old_origin.to_owned(), slot.to_owned())) {
        fs::write(
            file.with_file_name("workspace-slot"),
            json!({"slot": slot, "origin": new_origin}).to_string(),
        )
        .map_err(|e| e.to_string())?;
        fs::write(&file, new_origin).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn clear_gateway_cookies_with_prefix(app: &AppHandle, prefix: &str) {
    let Some(cookies_window) = app
        .get_webview_window("workspace")
        .or_else(|| app.get_webview_window("register"))
    else {
        return;
    };
    if let Ok(cookies) = cookies_window.cookies() {
        for cookie in cookies {
            if is_gateway_cookie(&cookie) && cookie.name().starts_with(prefix) {
                let _ = cookies_window.delete_cookie(cookie);
            }
        }
    }
}

fn notify_registrations_changed(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("register") {
        let _ = w.eval("window.dispatchEvent(new Event('work-system:registrations-changed'))");
    }
}

fn send_management_request(
    app: &AppHandle,
    origin: &str,
    slot: &str,
    message: Value,
) -> Result<Value, String> {
    let state = app.state::<Session>();
    let mut guard = state.lock().map_err(|_| "Workspace unavailable.")?;
    if let Some(host) = guard.as_mut() {
        host.send(message)
    } else {
        let remote = Url::parse(origin).map_err(|_| "Invalid workspace.")?;
        restored_host(app, &remote, slot, true)?.send(message)
    }
}

/// Reconciles any interrupted server-address migration journal so every crash leaves
/// exactly one registration (original or migrated) and never strands duplicate state.
fn reconcile_pending_migration(app: &AppHandle) -> Result<(), String> {
    let path = migration_journal_path(app)?;
    if !path.exists() {
        return Ok(());
    }
    let outcome = migration::reconcile_journal(
        &path,
        |new_key, expected_slot| {
            let rows = registrations::attributes()?;
            if let Some(summary) = rows.into_iter().find(|r| r.key == *new_key) {
                if let Some(slot) = summary.slot {
                    return Ok(slot == expected_slot);
                }
                return Ok(registrations::read_non_interactive(new_key)?
                    .is_some_and(|rec| rec.slot == expected_slot));
            }
            Ok(false)
        },
        |old, new| registrations::delete(old, Some(new)),
        |journal| {
            let mut message = json!({
                "type": "finalizeAddressMigration",
                "oldKey": journal.old_key,
                "newOrigin": journal.new_origin,
                "slot": journal.slot,
                "legacyUnique": journal.legacy_unique,
                "migrationId": journal.migration_id,
            });
            if app.state::<Session>().is_open() {
                // A retry can finish while another account is open. Refresh only
                // display attributes and check the already bound destination slot.
                let rows = registrations::list()?;
                let destination = journal.new_key();
                message["destinationMatches"] = json!(rows.iter().any(|row| {
                    row.key == destination && row.slot.as_ref() == Some(&journal.slot)
                }));
                message["order"] = json!(registrations::menu_rows(&rows));
            }
            let result =
                send_management_request(app, &journal.old_key.origin, &journal.slot, message)?;
            if let Some(old_prefix) = result["oldPrefix"].as_str() {
                clear_gateway_cookies_with_prefix(app, old_prefix);
            }
            Ok(())
        },
        |journal| {
            let _ = send_management_request(
                app,
                &journal.old_key.origin,
                &journal.slot,
                json!({
                    "type": "abortAddressMigration",
                    "oldKey": journal.old_key,
                    "newOrigin": journal.new_origin,
                    "slot": journal.slot,
                    "migrationId": journal.migration_id,
                }),
            )?;
            Ok(())
        },
        |journal| {
            rewrite_workspace_metadata(
                app,
                &journal.old_key.origin,
                &journal.new_origin,
                &journal.slot,
            )
        },
    )?;
    if outcome != migration::RecoveryOutcome::None {
        notify_registrations_changed(app);
    }
    Ok(())
}

#[tauri::command]
async fn update_server_address(
    app: AppHandle,
    window: WebviewWindow,
    key: Key,
    new_address: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        update_server_address_sync(&app, &window, key, new_address)
    })
    .await
    .map_err(|_| "Workspace unavailable.".to_owned())?
}

fn update_server_address_sync(
    app: &AppHandle,
    window: &WebviewWindow,
    key: Key,
    new_address: String,
) -> Result<Value, String> {
    authorized_window(window)?;
    let transition = app.state::<Transition>();
    let _changing = enter_registration_work(&transition)?;
    reconcile_pending_migration(app)?;

    let rows = registrations::list()?;
    let same_pair_count = rows
        .iter()
        .filter(|r| r.key.origin == key.origin && r.key.member_id == key.member_id)
        .count();
    let legacy_unique = same_pair_count == 1;
    let old_record = registrations::find(&key)?;

    // Determine whether this registration is currently open in the workspace window.
    let active = app
        .state::<Session>()
        .lock()
        .map_err(|_| "Workspace unavailable.")?
        .as_ref()
        .is_some_and(|h| h.remote == key.origin && h.slot == old_record.slot);

    // Step 1: Verify server identity BEFORE touching any local data or sending credentials to candidate.
    let verified = send_management_request(
        app,
        &key.origin,
        &old_record.slot,
        json!({
            "type": "verifyAddressMove",
            "record": old_record,
            "newOrigin": new_address,
        }),
    )?;
    if verified["ok"] != true {
        return Ok(verified);
    }
    let new_origin = verified["newOrigin"]
        .as_str()
        .ok_or("Missing verified server address.")?
        .to_owned();
    let verified_identity: ServerIdentity =
        serde_json::from_value(verified["serverIdentity"].clone())
            .map_err(|_| "Missing verified server identity.")?;
    let session_valid = verified["sessionValid"] == true;
    let migrated_cookie = verified["cookie"].as_str().unwrap_or("").to_owned();
    let migrated_name = verified["workspaceName"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&old_record.workspace_name)
        .to_owned();
    let migrated_email = verified["memberEmail"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&old_record.member_email)
        .to_owned();

    let new_key = Key {
        origin: new_origin.clone(),
        workspace_id: key.workspace_id.clone(),
        member_id: key.member_id.clone(),
    };
    if rows.iter().any(|r| r.key == new_key) {
        return Ok(json!({
            "ok": false,
            "code": "already_registered",
            "reason": "This account is already registered at the new server address.",
        }));
    }

    // If this registration is open right now, flush its latest tabs/focus/history into shell storage first.
    if active {
        save_departing_shell(app)?;
    }

    let journal_path = migration_journal_path(app)?;
    let migration_id = uuid::Uuid::new_v4().to_string();
    let mut journal = MigrationJournal {
        migration_id: migration_id.clone(),
        old_key: key.clone(),
        new_origin: new_origin.clone(),
        slot: old_record.slot.clone(),
        legacy_unique,
        phase: MigrationPhase::Preparing,
    };
    migration::write_journal(&journal_path, &journal)?;

    // Phase 1: Stage local data and shell copy while keeping original completely untouched.
    let prepared = send_management_request(
        app,
        &key.origin,
        &old_record.slot,
        json!({
            "type": "prepareAddressMigration",
            "oldKey": key,
            "newOrigin": new_origin,
            "slot": old_record.slot,
            "legacyUnique": legacy_unique,
            "migrationId": migration_id,
        }),
    )?;
    if prepared["ok"] != true {
        let _ = send_management_request(
            app,
            &key.origin,
            &old_record.slot,
            json!({
                "type": "abortAddressMigration",
                "oldKey": key,
                "newOrigin": new_origin,
                "slot": old_record.slot,
                "migrationId": migration_id,
            }),
        );
        let _ = migration::remove_journal(&journal_path);
        return Ok(prepared);
    }

    let verified_origins: Vec<String> = old_record
        .verified_origins
        .iter()
        .filter(|o| o.as_str() != new_origin)
        .cloned()
        .collect();
    let new_record = Record {
        key: new_key,
        workspace_name: migrated_name,
        member_email: migrated_email,
        slot: old_record.slot.clone(),
        cookie: migrated_cookie,
        document_device_key: old_record.document_device_key.clone(),
        document_device_bound: session_valid && old_record.document_device_bound,
        server_identity: Some(verified_identity),
        verified_origins,
    };

    // Commit point: write migrated record to Keychain.
    if let Err(err) = registrations::put(&new_record) {
        let _ = send_management_request(
            app,
            &key.origin,
            &old_record.slot,
            json!({
                "type": "abortAddressMigration",
                "oldKey": key,
                "newOrigin": new_origin,
                "slot": old_record.slot,
                "migrationId": migration_id,
            }),
        );
        let _ = migration::remove_journal(&journal_path);
        return Err(err);
    }

    // Phase 2: Mark journal Committed, delete old Keychain entry, finalize local/shell cleanup.
    journal.phase = MigrationPhase::Committed;
    migration::write_journal(&journal_path, &journal)?;
    registrations::delete(&key, Some(journal.new_key()))?;

    // Bind the verified destination before fallible local cleanup. A live
    // retry can then reuse that exact watcher without another secret read.
    if !active {
        let state = app.state::<Session>();
        let mut guard = state.lock().map_err(|_| "Workspace unavailable.")?;
        if let Some(host) = guard.as_mut() {
            let mut watcher = new_record.clone();
            watcher.document_device_key = None;
            watcher.document_device_bound = false;
            let order: Vec<_> = rows
                .iter()
                .map(|row| {
                    if row.key == key {
                        &watcher.key
                    } else {
                        &row.key
                    }
                })
                .collect();
            host.send(json!({"type": "restore", "records": [watcher], "order": order}))?;
        }
    }
    let finalized = send_management_request(
        app,
        &key.origin,
        &old_record.slot,
        json!({
            "type": "finalizeAddressMigration",
            "oldKey": key,
            "newOrigin": new_origin,
            "sessionValid": session_valid,
            "slot": old_record.slot,
            "legacyUnique": legacy_unique,
            "migrationId": migration_id,
        }),
    )?;
    if let Some(old_prefix) = finalized["oldPrefix"].as_str() {
        clear_gateway_cookies_with_prefix(app, old_prefix);
    }
    rewrite_workspace_metadata(app, &key.origin, &new_origin, &old_record.slot)?;
    let _ = migration::remove_journal(&journal_path);
    notify_registrations_changed(app);

    if active {
        let state = app.state::<Session>();
        let old_host = state.replace(None)?;
        drop(old_host);
        let remote = Url::parse(&new_origin).map_err(|_| "Invalid workspace.")?;
        open_workspace(app, &remote, &new_record.slot, Some(&new_record), false)?;
    }

    Ok(json!({
        "ok": true,
        "origin": new_origin,
        "sessionValid": session_valid,
    }))
}

#[tauri::command]
async fn resolve_address_link(
    app: AppHandle,
    window: WebviewWindow,
    address: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || resolve_address_link_sync(&app, &window, address))
        .await
        .map_err(|_| "Workspace unavailable.".to_owned())?
}

fn unwrap_app_link_url(input: &str) -> Option<Url> {
    let trimmed = input.trim();
    let target = if trimmed.to_ascii_lowercase().starts_with("worksystem:") {
        let parsed = Url::parse(trimmed).ok()?;
        if parsed.host_str() != Some("open") {
            return None;
        }
        parsed
            .query_pairs()
            .find(|(k, _)| k == "url")
            .map(|(_, v)| v.into_owned())?
    } else {
        trimmed.to_owned()
    };
    let url = Url::parse(&target).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    Some(url)
}

fn resolve_address_link_sync(
    app: &AppHandle,
    window: &WebviewWindow,
    address: String,
) -> Result<Value, String> {
    authorized_window(window)?;
    let Some(url) = unwrap_app_link_url(&address) else {
        return Ok(json!({"matched": false}));
    };
    let candidate_origin = url.origin().ascii_serialization();
    let mut path = url.path().to_owned();
    if let Some(q) = url.query() {
        path.push('?');
        path.push_str(q);
    }
    if let Some(f) = url.fragment() {
        path.push('#');
        path.push_str(f);
    }

    let rows = registrations::list()?;
    if rows.is_empty() {
        return Ok(json!({"matched": false, "origin": candidate_origin, "path": path}));
    }
    let candidates: Vec<Value> = rows
        .iter()
        .map(|row| {
            let cookie = registrations::read_non_interactive(&row.key)
                .ok()
                .flatten()
                .map(|r| r.cookie)
                .unwrap_or_default();
            json!({
                "origin": row.key.origin,
                "workspaceId": row.key.workspace_id,
                "memberId": row.key.member_id,
                "slot": row.slot.as_deref().unwrap_or("legacy"),
                "serverIdentity": row.server_identity,
                "verifiedOrigins": row.verified_origins,
                "cookie": cookie,
            })
        })
        .collect();

    let first_origin = &rows[0].key.origin;
    let first_slot = rows[0].slot.as_deref().unwrap_or("management");
    let verified = send_management_request(
        app,
        first_origin,
        first_slot,
        json!({
            "type": "verifyOriginForRegistrations",
            "origin": candidate_origin,
            "candidates": candidates,
        }),
    )?;
    if verified["ok"] != true {
        return Ok(json!({"matched": false, "origin": candidate_origin, "path": path}));
    }
    let matches = verified["matches"].as_array().cloned().unwrap_or_default();
    if matches.is_empty() {
        return Ok(json!({"matched": false, "origin": candidate_origin, "path": path}));
    }

    let active = app
        .state::<Session>()
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|h| (h.remote.clone(), h.slot.clone())));
    let used = last_used(app);

    let mut best: Option<(Key, String, bool, u64)> = None;
    for entry in &matches {
        let Ok(m_key) = serde_json::from_value::<Key>(entry.clone()) else {
            continue;
        };
        if let Ok(identity) =
            serde_json::from_value::<ServerIdentity>(entry["serverIdentity"].clone())
        {
            let _ = registrations::pin_server_identity(&m_key, &identity);
        }
        let updated_origins =
            registrations::add_verified_origin(&m_key, &candidate_origin).unwrap_or_default();
        let slot = entry["slot"].as_str().unwrap_or("legacy").to_owned();
        let is_current = active.as_ref() == Some(&(m_key.origin.clone(), slot.clone()));
        if is_current {
            if let Ok(mut guard) = app.state::<Session>().lock() {
                if let Some(host) = guard.as_mut() {
                    let _ = host.send(json!({
                        "type": "updateVerifiedOrigins",
                        "key": m_key,
                        "origins": updated_origins,
                    }));
                }
            }
            if let Some(w) = app.get_webview_window("workspace") {
                if let Ok(serialized) = serde_json::to_string(&updated_origins) {
                    let _ = w.eval(format!(
                        "window.dispatchEvent(new CustomEvent('work-system:set-verified-origins', {{ detail: {serialized} }}))"
                    ));
                }
            }
        }
        let ts = used
            .get(&used_key(&m_key.origin, &slot))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let replace = match &best {
            None => true,
            Some((_, _, best_current, best_ts)) => {
                (is_current && !*best_current) || (is_current == *best_current && ts > *best_ts)
            }
        };
        if replace {
            best = Some((m_key, slot, is_current, ts));
        }
    }
    notify_registrations_changed(app);
    let Some((best_key, _, _, _)) = best else {
        return Ok(json!({"matched": false, "origin": candidate_origin, "path": path}));
    };
    Ok(json!({
        "matched": true,
        "registration": best_key,
        "path": path,
        "verifiedOrigin": candidate_origin,
    }))
}

#[tauri::command]
async fn verify_workspace_origin(
    app: AppHandle,
    window: WebviewWindow,
    candidate_origin: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        verify_workspace_origin_sync(&app, &window, candidate_origin)
    })
    .await
    .map_err(|_| "Workspace unavailable.".to_owned())?
}

fn verify_workspace_origin_sync(
    app: &AppHandle,
    window: &WebviewWindow,
    candidate_origin: String,
) -> Result<Value, String> {
    if window.label() != "workspace" {
        return Err("Open the workspace window.".into());
    }
    authorized_window(window)?;
    let (active_origin, active_slot) = {
        let state = app.state::<Session>();
        let guard = state.lock().map_err(|_| "Workspace unavailable.")?;
        let host = guard.as_ref().ok_or("Open a workspace first.")?;
        (host.remote.clone(), host.slot.clone())
    };
    let rows = registrations::list()?;
    let Some(summary) = rows
        .into_iter()
        .find(|r| r.key.origin == active_origin && r.slot.as_deref() == Some(active_slot.as_str()))
    else {
        return Ok(json!({"verified": false}));
    };
    if summary.key.origin == candidate_origin
        || summary.verified_origins.contains(&candidate_origin)
    {
        return Ok(json!({"verified": true, "origins": summary.verified_origins}));
    }
    let cookie = registrations::read_non_interactive(&summary.key)
        .ok()
        .flatten()
        .map(|r| r.cookie)
        .unwrap_or_default();
    let verified = send_management_request(
        app,
        &active_origin,
        &active_slot,
        json!({
            "type": "verifyOriginForRegistrations",
            "origin": candidate_origin,
            "candidates": [{
                "origin": summary.key.origin,
                "workspaceId": summary.key.workspace_id,
                "memberId": summary.key.member_id,
                "slot": active_slot,
                "serverIdentity": summary.server_identity,
                "verifiedOrigins": summary.verified_origins,
                "cookie": cookie,
            }],
        }),
    )?;
    if verified["ok"] != true {
        return Ok(json!({"verified": false}));
    }
    if let Some(first) = verified["matches"].as_array().and_then(|arr| arr.first()) {
        if let Ok(identity) =
            serde_json::from_value::<ServerIdentity>(first["serverIdentity"].clone())
        {
            let _ = registrations::pin_server_identity(&summary.key, &identity);
        }
    }
    let updated_origins =
        registrations::add_verified_origin(&summary.key, &candidate_origin).unwrap_or_default();
    if let Ok(mut guard) = app.state::<Session>().lock() {
        if let Some(host) = guard.as_mut() {
            let _ = host.send(json!({
                "type": "updateVerifiedOrigins",
                "key": summary.key,
                "origins": updated_origins,
            }));
        }
    }
    Ok(json!({"verified": true, "origins": updated_origins}))
}

#[tauri::command]
fn open_add_workspace(
    app: AppHandle,
    window: WebviewWindow,
    address: String,
) -> Result<(), String> {
    authorized_window(&window)?;
    let register = app
        .get_webview_window("register")
        .ok_or("Registration unavailable.")?;
    register
        .show()
        .and_then(|_| register.set_focus())
        .map_err(|e| e.to_string())?;
    let argument = serde_json::to_string(&address).map_err(|e| e.to_string())?;
    register
        .eval(format!("window.__workSystemFillAddWorkspace?.({argument})"))
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn count_local_work(
    app: AppHandle,
    window: WebviewWindow,
    key: Key,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || registration_work(&app, &window, key, None))
        .await
        .map_err(|_| "Workspace unavailable.".to_owned())?
}

#[tauri::command]
async fn remove_if_unchanged(
    app: AppHandle,
    window: WebviewWindow,
    key: Key,
    expected_counts: Counts,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        registration_work(&app, &window, key, Some(expected_counts))
    })
    .await
    .map_err(|_| "Workspace unavailable.".to_owned())?
}

fn registration_work(
    app: &AppHandle,
    window: &WebviewWindow,
    key: Key,
    expected: Option<Counts>,
) -> Result<Value, String> {
    authorized_window(window)?;
    let transition = app.state::<Transition>();
    let _changing = enter_registration_work(&transition)?;
    let keys: Vec<Key> = registrations::list()?
        .into_iter()
        .map(|r| r.key)
        .filter(|k| k.origin == key.origin && k.member_id == key.member_id)
        .collect();
    if !keys.contains(&key) {
        return Err("Workspace registration not found.".into());
    }
    let removing = expected.is_some();
    // Reading counts needs only the registration attributes, including when locked or signed out.
    let row = if removing {
        Some(registrations::find(&key)?)
    } else {
        None
    };
    let record = match &row {
        Some(row) => json!(row),
        None => json!(key),
    };
    let message = json!({
        "type": if removing { "removeIfUnchanged" } else { "countLocalWork" },
        "record":record,"legacyUnique":keys.len()==1,"expectedCounts":expected,
    });
    let state = app.state::<Session>();
    let mut guard = state.lock().map_err(|_| "Workspace unavailable.")?;
    let active = guard.as_ref().is_some_and(|h| {
        row.as_ref()
            .is_some_and(|r| h.remote == key.origin && h.slot == r.slot)
    });
    let erased = if let Some(host) = guard.as_mut() {
        host.send(message)?
    } else {
        let remote = Url::parse(&key.origin).map_err(|_| "Invalid workspace.")?;
        let slot = row.as_ref().map_or("management", |r| r.slot.as_str());
        restored_host(app, &remote, slot, true)?.send(message)?
    };
    if !removing || erased["removed"] == false {
        return Ok(erased);
    }
    if erased["removed"] != true || erased["prefix"].as_str().is_none() {
        return Err("Device did not confirm removal.".into());
    }
    // Windows share the default WebKit cookie store, so the registration window can clear
    // a removed session when no workspace window is open.
    let cookies_window = app
        .get_webview_window("workspace")
        .or_else(|| app.get_webview_window("register"))
        .ok_or("Could not read workspace cookies.")?;
    let prefix = erased["prefix"].as_str().unwrap_or_default();
    for cookie in cookies_window
        .cookies()
        .map_err(|_| "Could not read workspace cookies.")?
    {
        if is_gateway_cookie(&cookie) && cookie.name().starts_with(prefix) {
            cookies_window
                .delete_cookie(cookie)
                .map_err(|_| "Could not remove the workspace cookie.")?;
        }
    }
    if active {
        if let Some(w) = app.get_webview_window("workspace") {
            w.eval("localStorage.clear();sessionStorage.clear()")
                .map_err(|e| e.to_string())?;
        }
    }
    registrations::delete(&key, None)?;
    // The next start must not restore a removed registration, including one that is not open.
    let restores_removed = row
        .as_ref()
        .is_some_and(|r| last_workspace_key(app) == Some((key.origin.clone(), r.slot.clone())));
    if active || restores_removed {
        let file = registration_path(app)?;
        for f in [file.with_file_name("workspace-slot"), file] {
            if f.exists() {
                fs::remove_file(f).map_err(|e| e.to_string())?;
            }
        }
    }
    if active {
        state.replace_locked(&mut guard, None)?;
        drop(guard);

        if let Some(next) = registrations::list()?.into_iter().next() {
            let opened = (|| {
                let next = registrations::find(&next.key)?;
                open_workspace(
                    app,
                    &Url::parse(&next.key.origin).map_err(|_| "Invalid workspace.")?,
                    &next.slot,
                    Some(&next),
                    false,
                )
            })();
            if opened.is_ok() {
                return Ok(json!({"removed":true}));
            }
        }
        if let Some(w) = app.get_webview_window("workspace") {
            w.destroy().map_err(|e| e.to_string())?;
        }
        if let Some(w) = app.get_webview_window("register") {
            w.show()
                .and_then(|_| w.set_focus())
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(json!({"removed":true}))
}

fn cookie_header(cookies: &[tauri::webview::Cookie<'_>], host: &Host) -> String {
    cookies
        .iter()
        // Wry's URL cookie filter treats an IPv4 host as a DNS domain and drops it.
        .filter(|c| {
            c.domain()
                .is_some_and(|d| d.trim_start_matches('.') == "127.0.0.1")
                && c.name().starts_with(&host.cookie_prefix)
                && c.path()
                    .is_none_or(|p| "/api/commands/me.get".starts_with(p))
        })
        .map(|c| format!("{}={}", c.name(), c.value()))
        .collect::<Vec<_>>()
        .join("; ")
}

fn native_request(
    window: &WebviewWindow,
    kind: &str,
    path_selection: Option<(&str, &str, Option<&str>)>,
) -> Result<Value, String> {
    let needs_registration = matches!(
        kind,
        "discover" | "folder" | "codexExecutable" | "claudeExecutable"
    );
    let url = window.url().map_err(|e| e.to_string())?;
    let current_cookies = || {
        window
            .cookies()
            .map_err(|_| "Cannot read the workspace session.")
    };
    let cookies = current_cookies()?;
    let state = window.state::<Session>();
    if window.label() != "workspace" {
        return Err("This window cannot use the local runtime.".into());
    }
    let registration = if needs_registration {
        // Bind, removal and workspace switches also own Transition. Take it
        // before querying pending state, never across the final runtime call.
        let transition = window.state::<Transition>();
        let changing = enter_registration_work(&transition)?;
        let pending = state.with_workspace_host(&url, |host| {
            let cookie = cookie_header(&cookies, host);
            host.send(json!({"type":"pendingRegistration","cookie":cookie}))
        })?;
        if !pending.is_null() {
            let record =
                serde_json::from_value(pending).map_err(|_| "Incomplete workspace identity.")?;
            state.persist_registration(&record, registrations::remember)?;
        }
        drop(changing);
        Some((registrations::list()?, current_cookies()?))
    } else {
        None
    };
    state.with_workspace_host(&url, |host| {
        let cookie = cookie_header(&cookies, host);
        // A sign-out or sign-in can complete over HTTP during credential I/O.
        // Never resume the old request against the replacement session.
        let known = match registration {
            Some((rows, fresh)) if cookie_header(&fresh, host) == cookie => Some(rows),
            Some(_) => return Err("Workspace registration changed.".into()),
            None => None,
        };
        host.call(kind, &cookie, known, path_selection)
    })
}

fn github_approval(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "Invalid GitHub approval link.")?;
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || url.port().is_some()
        || url.path() != "/login/oauth/authorize"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("Unrecognized GitHub approval link.".into());
    }
    for key in ["state", "client_id", "redirect_uri", "code_challenge"] {
        if !url.query_pairs().any(|(k, v)| k == key && !v.is_empty()) {
            return Err("Incomplete GitHub approval link.".into());
        }
    }
    if !url
        .query_pairs()
        .any(|(k, v)| k == "code_challenge_method" && v == "S256")
    {
        return Err("Missing GitHub PKCE challenge.".into());
    }
    Ok(url)
}

#[tauri::command]
async fn open_github(
    window: WebviewWindow,
    address: Option<String>,
    setup: Option<String>,
) -> Result<(), String> {
    if window.label() != "workspace" {
        return Err("Open the link from the workspace.".into());
    }
    let window_url = window.url().map_err(|e| e.to_string())?;
    let cookies = window
        .cookies()
        .map_err(|_| "Cannot read current workspace session.")?;
    let state = window.state::<Session>();
    let mut guard = state.lock().map_err(|_| "Workspace unavailable.")?;
    let host = guard.as_mut().ok_or("Open a workspace first.")?;
    if host.origin.origin() != window_url.origin() {
        return Err("Open the link from the current workspace.".into());
    }
    let app_setup = match setup.as_deref() {
        Some("create-app" | "install") => true,
        None => false,
        _ => return Err("Unknown GitHub App setup step.".into()),
    };
    let Some(value) = address else {
        if app_setup {
            host.send(json!({"type":"cancelGitHubApp"}))?;
        } else {
            host.github_open = false;
            host.send(json!({"type":"cancelGitHub"}))?;
        }
        return Ok(());
    };
    let cookie = cookie_header(&cookies, host);
    let url = if app_setup {
        let result = host.send(
            json!({"type":"confirmGitHubApp","setup":setup,"address":value,"cookie":cookie}),
        )?;
        let ticket = result["ticket"]
            .as_str()
            .filter(|t| t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("Invalid GitHub App setup ticket.")?;
        host.origin
            .join(&format!("/__desktop/github-app/{ticket}"))
            .map_err(|e| e.to_string())?
    } else {
        let url = github_approval(&value)?;
        host.send(json!({"type":"confirmGitHub","address":value,"cookie":cookie}))?;
        url
    };
    let result = Command::new("/usr/bin/open")
        .arg(url.as_str())
        .status()
        .map_err(|e| e.to_string())?;
    if !result.success() {
        return Err("Could not open GitHub.".into());
    }
    if !app_setup {
        host.github_open = true;
    }
    Ok(())
}

#[tauri::command]
async fn open_verification(window: WebviewWindow, address: String) -> Result<(), String> {
    let url = Url::parse(&address).map_err(|_| "Invalid verification link.")?;
    let official = url.host_str().is_some_and(|h| {
        h == "openai.com"
            || h.ends_with(".openai.com")
            || h == "chatgpt.com"
            || h.ends_with(".chatgpt.com")
    });
    if url.scheme() != "https"
        || !official
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Unrecognized verification link.".into());
    }
    let web = window.url().map_err(|e| e.to_string())?;
    {
        let state = window.state::<Session>();
        let guard = state.lock().map_err(|_| "Workspace unavailable.")?;
        let host = guard.as_ref().ok_or("Open a workspace first.")?;
        if window.label() != "workspace" || web.origin() != host.origin.origin() {
            return Err("Open the link from the workspace.".into());
        }
    }
    let result = Command::new("/usr/bin/open")
        .arg(url.as_str())
        .status()
        .map_err(|e| e.to_string())?;
    if !result.success() {
        return Err("Could not open the verification link.".into());
    }
    Ok(())
}

/// Links the member opens leave the app for any http, https or mailto address,
/// including team-internal hosts (02). Sign-in details in the address and
/// other schemes stay out.
fn external_link(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "This link isn't valid.")?;
    match url.scheme() {
        "mailto" => return Ok(url),
        "http" | "https" if url.host().is_some() => {}
        "http" | "https" => return Err("This link isn't valid.".into()),
        _ => return Err("Only http, https and mailto links can open from Work System.".into()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Links with sign-in details can't open from Work System.".into());
    }
    Ok(url)
}

#[tauri::command]
async fn open_external(window: WebviewWindow, address: String) -> Result<(), String> {
    let url = external_link(&address)?;
    let web = window.url().map_err(|e| e.to_string())?;
    {
        let state = window.state::<Session>();
        let guard = state.lock().map_err(|_| "Workspace unavailable.")?;
        let host = guard.as_ref().ok_or("Open a workspace first.")?;
        if window.label() != "workspace" || web.origin() != host.origin.origin() {
            return Err("Open the link from the workspace.".into());
        }
    }
    let result = Command::new("/usr/bin/open")
        .arg(url.as_str())
        .status()
        .map_err(|_| "Couldn't open the link in your browser.")?;
    if !result.success() {
        return Err("Couldn't open the link in your browser.".into());
    }
    Ok(())
}

#[tauri::command]
async fn discover(window: WebviewWindow) -> Result<Value, String> {
    let mut result =
        tauri::async_runtime::spawn_blocking(move || native_request(&window, "discover", None))
            .await
            .map_err(|_| "Runtime unavailable.")??;
    if let Some(obj) = result.as_object_mut() {
        obj.remove("accountId");
    }
    Ok(result)
}

#[tauri::command]
async fn integrated_host_ticket(window: WebviewWindow, command: String) -> Result<Value, String> {
    let state = window.state::<Session>();
    let mut session = state.lock().map_err(|_| "Workspace unavailable.")?;
    let host = session.as_mut().ok_or("Workspace unavailable.")?;
    let source = window.url().map_err(|e| e.to_string())?;
    let app = window.app_handle();
    if window.label() != "workspace"
        || source.origin() != host.origin.origin()
        || app
            .try_state::<embedded::Embedded>()
            .is_none_or(|s| s.live_proof(&host.remote).is_none())
    {
        return Err("This window cannot manage the embedded server.".into());
    }
    host.send(json!({"type":"hostTicket", "command":command}))
}

#[tauri::command]
async fn choose_folder(window: WebviewWindow) -> Result<Value, String> {
    let session = native_request(&window, "discover", None)?;
    let id = session["accountId"].as_str().ok_or("Sign in first.")?;
    let result = Command::new("/usr/bin/osascript").args(["-e",
        "try\nreturn POSIX path of (choose folder with prompt \"Choose a project folder\")\non error number -128\nreturn \"\"\nend try"])
        .output().map_err(|_| "Could not open the folder picker.")?;
    if !result.status.success() {
        return Err("Could not open the folder picker.".into());
    }
    let raw = String::from_utf8(result.stdout).map_err(|_| "Invalid folder.")?;
    let path = raw.trim_end_matches('\n');
    if path.is_empty() {
        return Ok(Value::Null);
    }
    native_request(&window, "folder", Some((id, path, None)))
}

#[tauri::command]
async fn choose_harness_executable(
    window: WebviewWindow,
    harness: String,
) -> Result<Value, String> {
    let kind = match harness.as_str() {
        "codex" => "codexExecutable",
        "claude" => "claudeExecutable",
        _ => return Err("Unknown harness.".into()),
    };
    let session = native_request(&window, "discover", None)?;
    let id = session["accountId"].as_str().ok_or("Sign in first.")?;
    let token = session["token"].as_str().ok_or("Sign in first.")?;
    let result = Command::new("/usr/bin/osascript").args(["-e",
        "try\nreturn POSIX path of (choose file with prompt \"Choose a harness executable\")\non error number -128\nreturn \"\"\nend try"])
        .output().map_err(|_| "Couldn't open the executable picker.")?;
    if !result.status.success() {
        return Err("Couldn't open the executable picker.".into());
    }
    let raw = String::from_utf8(result.stdout).map_err(|_| "Invalid file.")?;
    let path = raw.trim_end_matches('\n');
    if path.is_empty() {
        return Ok(Value::Null);
    }
    native_request(&window, kind, Some((id, path, Some(token))))
}

enum LaunchError {
    AlreadyOpen,
    // The reason is shown to the user. The detail can hold paths and goes to stderr and the launch log only.
    Failed {
        reason: &'static str,
        detail: String,
    },
}

fn setup(app: &mut tauri::App) -> Result<(), LaunchError> {
    #[cfg(target_os = "macos")]
    workspace_media::start_vault(app.handle());
    registrations::initialize_order(app.path().app_config_dir().ok());
    // Reconcile any interrupted address migration journal before restoring or listing registrations.
    let _ = reconcile_pending_migration(app.handle());
    if app.config().identifier == embedded::ID {
        // The registration window shows the start instead of a blank window (02 A-64).
        app.manage(embedded::Startup(Mutex::new(embedded::Status::Starting)));
        start_embedded(app.handle().clone());
    }
    notifications::setup(app.handle());
    setup_menu_and_updates(app).map_err(|error| LaunchError::Failed {
        reason: "The app couldn't finish starting.",
        detail: error.to_string(),
    })
}

/// Starts the built-in server off the main thread. Another copy that keeps the profile is a
/// launch error with the P-247 notice. Any other failure stays in the registration window, which
/// offers Try again and the saved remote registrations.
fn start_embedded(app: AppHandle) {
    std::thread::spawn(move || {
        let status = match embedded::Embedded::start(&app) {
            Ok(server) => {
                app.manage(server);
                embedded::Status::Ready
            }
            Err(embedded::StartError::InUse) => {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let log_dir = handle.path().app_log_dir().ok();
                    show_launch_error(
                        &handle.package_info().name,
                        log_dir.as_deref(),
                        LaunchError::AlreadyOpen,
                    );
                    std::process::exit(1);
                });
                return;
            }
            Err(embedded::StartError::Failed(error)) => {
                let name = &app.package_info().name;
                eprintln!("Couldn't start the built-in server of {name}: {error}");
                if let Ok(dir) = app.path().app_log_dir() {
                    launch_log::append(&dir, name, &error.to_string());
                }
                embedded::Status::Failed {
                    reason: "The built-in server didn't start.",
                }
            }
        };
        if let Some(startup) = app.try_state::<embedded::Startup>() {
            if let Ok(mut current) = startup.0.lock() {
                *current = status;
            }
        }
    });
}

/// The built-in server's start state, or None in the client app that has no built-in server.
#[tauri::command]
fn embedded_status(app: AppHandle) -> Option<embedded::Status> {
    let startup = app.try_state::<embedded::Startup>()?;
    let status = startup.0.lock().ok()?.clone();
    Some(status)
}

/// The built-in server's loopback address once it runs, for Open this Mac's workspace (02 A-60).
#[tauri::command]
fn embedded_origin(app: AppHandle) -> Option<String> {
    app.try_state::<embedded::Embedded>()
        .map(|server| server.origin.clone())
}

/// Try again after a failed start (02 A-64). A start that is running or done is left alone.
#[tauri::command]
fn embedded_retry(app: AppHandle) -> Result<(), String> {
    let startup = app
        .try_state::<embedded::Startup>()
        .ok_or("This app has no built-in server.")?;
    let mut current = startup.0.lock().map_err(|_| "Workspace unavailable.")?;
    if matches!(*current, embedded::Status::Failed { .. }) {
        *current = embedded::Status::Starting;
        drop(current);
        start_embedded(app.clone());
    }
    Ok(())
}

/// The built-in server when the workspace window shows it, for Settings › Server (02 A-61).
fn shown_embedded(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "workspace" {
        return Err("Open the workspace".into());
    }
    authorized_window(window)?;
    let server = window
        .try_state::<embedded::Embedded>()
        .ok_or("This app has no built-in server.")?;
    let session = window.state::<Session>();
    let guard = session.lock().map_err(|_| "Workspace unavailable.")?;
    if guard
        .as_ref()
        .is_some_and(|host| host.remote == server.origin)
    {
        Ok(())
    } else {
        Err("Open the workspace on this Mac's server first.".into())
    }
}

/// Whether Settings › Server shows this Mac's built-in server and can offer its actions.
#[tauri::command]
async fn embedded_shown(window: WebviewWindow) -> bool {
    shown_embedded(&window).is_ok()
}

/// Restart server in Settings › Server. Everyone connected reconnects once it is back (02 A-61).
#[tauri::command]
async fn embedded_restart(window: WebviewWindow) -> Result<(), String> {
    shown_embedded(&window)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<embedded::Embedded>();
        server.restart().map_err(|error| {
            let name = &app.package_info().name;
            eprintln!("Couldn't restart the built-in server of {name}: {error}");
            if let Ok(dir) = app.path().app_log_dir() {
                launch_log::append(&dir, name, &error);
            }
            "The built-in server didn't start.".to_string()
        })?;
        // The gateway keeps its address and checks the new server with the new boot proof.
        let session = app.state::<Session>();
        let mut guard = session.lock().map_err(|_| "Workspace unavailable.")?;
        if let Some(host) = guard.as_mut() {
            if let Some(proof) = server.live_proof(&host.remote) {
                host.send(json!({"type":"replaceBootProof","bytes":proof}))?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// View server log opens the log in the Mac's default viewer, from Settings › Server and from
/// the registration window after a failed start (02 A-61, A-64).
#[tauri::command]
async fn embedded_open_log(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "register" {
        shown_embedded(&window)?;
    }
    let path = embedded::log_path(window.app_handle())
        .filter(|path| path.is_file())
        .ok_or("The server log isn't available.")?;
    let opened = Command::new("/usr/bin/open")
        .arg(path)
        .status()
        .map_err(|error| error.to_string())?;
    if opened.success() {
        Ok(())
    } else {
        Err("Couldn't open the server log.".into())
    }
}

fn setup_menu_and_updates(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    updates::setup(app.handle())?;
    let menu = tauri::menu::Menu::default(app.handle())?;
    updates::about(app.handle(), &menu)?;
    menu.append(
        &tauri::menu::SubmenuBuilder::new(app, "Workspace")
            .text("manage-workspaces", "Workspaces…")
            .build()?,
    )?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == "licenses" {
            if let Ok(resources) = app.path().resource_dir() {
                let folder = resources.join("runtime/licenses");
                if folder.join("LICENSE").is_file() {
                    let _ = Command::new("/usr/bin/open").arg(folder).status();
                }
            }
        }
        if event.id().as_ref() == "manage-workspaces" {
            if let Some(w) = app.get_webview_window("register") {
                let _ = w.eval("window.dispatchEvent(new Event('work-system:choose-workspace'))");
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
    });
    Ok(())
}

fn show_launch_error(name: &str, log_dir: Option<&std::path::Path>, error: LaunchError) {
    extern "C" {
        fn ws_show_launch_error(title: *const std::ffi::c_char, message: *const std::ffi::c_char);
    }
    let (title, message, detail) = match error {
        LaunchError::AlreadyOpen => (
            format!("{name} is already open"),
            format!("Another copy is open or still shutting down. Quit it, or wait a moment, then open {name} again."),
            "Another copy holds the server profile lock.".to_string(),
        ),
        LaunchError::Failed { reason, detail } => {
            (format!("Couldn't open {name}"), reason.to_string(), detail)
        }
    };
    eprintln!("Couldn't open {name}: {detail}");
    if let Some(dir) = log_dir {
        launch_log::append(dir, name, &detail);
    }
    let title = std::ffi::CString::new(title).unwrap_or_default();
    let message = std::ffi::CString::new(message).unwrap_or_default();
    unsafe { ws_show_launch_error(title.as_ptr(), message.as_ptr()) }
}

fn main() {
    // The native build embeds AppKit resources. Other targets do not have a
    // generated macOS context. Keep the application logic independent of it.
    #[cfg(target_os = "macos")]
    run(tauri::tauri_build_context!());
    #[cfg(not(target_os = "macos"))]
    panic!("The Work System desktop application requires macOS.");
}

fn run(context: tauri::Context<tauri::Wry>) {
    tauri::Builder::default()
        .manage(Session::default())
        .manage(Mutex::new(updates::Updates::default()))
        .manage(Transition(Mutex::new(())))
        .manage(Mutex::new(ReceivedAddresses::default()))
        .manage(Mutex::new(notifications::Notifications::default()))
        .setup(|app| {
            // Tauri panics when setup returns an error, and AppKit turns that
            // panic into an abort while it handles the launch Apple event.
            if let Err(error) = setup(app) {
                let log_dir = app.path().app_log_dir().ok();
                show_launch_error(&app.package_info().name, log_dir.as_deref(), error);
                std::process::exit(1);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            updates::download_update_installer,
            updates::update_state,
            updates::update_restart,
            updates::update_exit_seen,
            updates::update_exit_answer,
            open_verification,
            open_external,
            notifications::notification,
            registrations::registration_list,
            registrations::unread_snapshot,
            integrated_host_ticket,
            embedded_status,
            embedded_origin,
            embedded_retry,
            embedded_restart,
            embedded_open_log,
            embedded_shown,
            manage_registrations,
            back_to_workspace,
            select_registration,
            update_server_address,
            resolve_address_link,
            verify_workspace_origin,
            open_add_workspace,
            count_local_work,
            remove_if_unchanged,
            open_github,
            last_workspace,
            take_received_addresses,
            connect,
            discover,
            choose_folder,
            choose_harness_executable
        ])
        .on_window_event(|window, event| {
            if window.label() == "register" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if window.state::<Session>().is_open() {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
            if window.label() == "workspace" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if !updates::allowed(window.app_handle()) {
                        api.prevent_close();
                        let _ = updates::ask(window.app_handle(), false);
                    }
                }
            }
            if window.label() == "workspace" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Ok(previous) = window.state::<Session>().replace(None) {
                    if previous.is_none() {
                        return;
                    }
                }
                window.app_handle().exit(0);
            }
        })
        .build(context)
        .expect("Could not start Work System")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => {
                if let Some(server) = app.try_state::<embedded::Embedded>() {
                    server.stop();
                }
            }
            tauri::RunEvent::ExitRequested { api, .. } => {
                if !updates::allowed(app) {
                    api.prevent_exit();
                    let _ = updates::ask(app, false);
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                let state = app.state::<Mutex<ReceivedAddresses>>();
                let Ok(mut received) = state.lock() else {
                    return;
                };
                for url in urls.iter().filter(|url| url.scheme() == "worksystem") {
                    if received.page_ready {
                        deliver_address(app, url.as_str());
                    } else {
                        received.pending.push(url.to_string());
                    }
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::{enter_registration_work, enter_transition, external_link, Transition};
    use std::{
        sync::{mpsc, Arc, Mutex},
        thread,
        time::Duration,
    };

    #[test]
    fn restored_session_is_secure_and_scoped_to_the_selected_gateway() {
        let cookie = super::restored_cookie("desktop-test-", "session", "fixture");
        assert_eq!(cookie.secure(), Some(true));
        assert_eq!(cookie.http_only(), Some(true));
        assert_eq!(cookie.domain(), Some("127.0.0.1"));
        assert_eq!(cookie.path(), Some("/"));
        assert_eq!(cookie.name(), "desktop-test-session");
    }

    #[test]
    fn registration_work_waits_for_in_progress_transition_or_bind() {
        let transition = Arc::new(Transition(Mutex::new(())));
        let active = transition.0.lock().expect("transition lock");
        let shared = Arc::clone(&transition);
        let (started_tx, started_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let worker = thread::spawn(move || {
            started_tx.send(()).expect("notify start");
            let result = enter_registration_work(&shared).map(|_| ());
            done_tx.send(result).expect("notify result");
        });
        started_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("worker started");
        assert!(
            done_rx.recv_timeout(Duration::from_millis(60)).is_err(),
            "registration work must wait while a startup switch or bind holds Transition"
        );
        drop(active);
        assert_eq!(
            done_rx
                .recv_timeout(Duration::from_secs(2))
                .expect("worker finished"),
            Ok(())
        );
        worker.join().expect("worker joined");
    }

    #[test]
    fn manual_switch_still_fails_fast_while_transition_is_busy() {
        let transition = Transition(Mutex::new(()));
        let _active = transition.0.lock().expect("transition lock");
        assert_eq!(
            enter_transition(&transition, None, "Workspace switch in progress.").unwrap_err(),
            "Workspace switch in progress."
        );
        assert_eq!(
            enter_transition(
                &transition,
                Some(false),
                "A workspace switch is already in progress."
            )
            .unwrap_err(),
            "A workspace switch is already in progress."
        );
    }

    #[test]
    fn registration_work_reports_real_failure_when_transition_is_poisoned() {
        let transition = Arc::new(Transition(Mutex::new(())));
        let poison = Arc::clone(&transition);
        let _ = thread::spawn(move || {
            let _guard = poison.0.lock().expect("lock before panic");
            panic!("simulated crash while holding transition");
        })
        .join();
        assert_eq!(
            enter_registration_work(&transition).unwrap_err(),
            "Workspace unavailable."
        );
    }

    #[test]
    fn external_links_open_http_https_and_mailto_addresses() {
        for allowed in [
            "https://github.com/acme/app/pull/3",
            "https://docs.example.com:8443/guide?x=1#top",
            "http://github.com/acme/app",
            "https://127.0.0.1:59824/",
            "http://10.0.0.8:8080/dashboard",
            "http://[::1]/",
            "http://localhost:3000/",
            "https://printer.local/",
            "http://intranet/wiki",
            "https://db.internal/",
            "mailto:team@example.com?subject=Hi",
        ] {
            assert!(external_link(allowed).is_ok(), "{allowed}");
        }
        for refused in [
            "file:///etc/hosts",
            "javascript:alert(1)",
            "ftp://files.example.com/",
            "vscode://file/etc/hosts",
            "https://user:secret@github.com/",
            "http://user@intranet/",
            "not a link",
        ] {
            assert!(external_link(refused).is_err(), "{refused}");
        }
    }
}
