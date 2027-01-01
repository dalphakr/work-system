use crate::{cookie_header, Session};
use std::{
    ffi::{c_char, c_void, CStr},
    sync::OnceLock,
};
use tauri::{AppHandle, Manager, WebviewWindow};

static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C" {
    fn ws_start_transcription_vault(path: *const u8, length: usize);
    fn ws_configure_transcription(
        view: *mut c_void,
        port: u16,
        owner: extern "C" fn(u16, *const c_char, *const c_char, *mut u8) -> bool,
        script: *const u8,
        length: usize,
    );
    fn ws_configure_printing(
        view: *mut c_void,
        port: u16,
        authorize: extern "C" fn(u16, *const c_char) -> bool,
    );
}

pub fn start_vault(app: &AppHandle) {
    // Register the local directory without opening any recordings. Tauri's
    // profile also works for a development executable without an app bundle.
    if let Ok(directory) = app.path().app_local_data_dir() {
        let root = directory.join("MeetingAudio");
        let path = root.as_os_str().as_encoded_bytes();
        unsafe { ws_start_transcription_vault(path.as_ptr(), path.len()) }
    }
}

pub fn install(window: &WebviewWindow, port: u16) -> Result<(), String> {
    APP.get_or_init(|| window.app_handle().clone());
    window
        .with_webview(move |view| unsafe {
            let script = include_bytes!("transcription.js");
            ws_configure_printing(view.inner().cast(), port, authorize);
            ws_configure_transcription(
                view.inner().cast(),
                port,
                recording_owner,
                script.as_ptr(),
                script.len(),
            );
        })
        .map_err(|_| "Could not enable workspace media.".into())
}

// The ephemeral WebKit port selects the current native host. It must never
// enter the persistent key, which is stable across desktop restarts.
fn recording_scope(
    server: &str,
    slot: &str,
    identity: &serde_json::Value,
    workspace: &str,
    member: &str,
) -> Option<[u8; 32]> {
    if server.is_empty()
        || slot.is_empty()
        || workspace.is_empty()
        || member.is_empty()
        || identity["workspaceId"].as_str() != Some(workspace)
        || identity["memberId"].as_str() != Some(member)
    {
        return None;
    }
    let namespace = serde_json::json!([server, slot, workspace, member]).to_string();
    let mut digest = [0; 32];
    unsafe {
        crate::CC_SHA256(
            namespace.as_ptr(),
            namespace.len() as u32,
            digest.as_mut_ptr(),
        );
    }
    Some(digest)
}

// Only identity and the scope digest cross this boundary. No call to
// registration storage, browser cookies or an upstream identity endpoint.
extern "C" fn recording_owner(
    port: u16,
    workspace: *const c_char,
    member: *const c_char,
    out: *mut u8,
) -> bool {
    if workspace.is_null() || member.is_null() || out.is_null() {
        return false;
    }
    let (Ok(workspace), Ok(member)) = (
        unsafe { CStr::from_ptr(workspace) }.to_str(),
        unsafe { CStr::from_ptr(member) }.to_str(),
    ) else {
        return false;
    };
    let Some(app) = APP.get() else { return false };
    let session = app.state::<Session>();
    let Ok(mut guard) = session.lock() else {
        return false;
    };
    let Some(host) = guard
        .as_mut()
        .filter(|host| host.origin.port() == Some(port))
    else {
        return false;
    };
    let Ok(active) = host.send(serde_json::json!({"type":"transcriptionScope"})) else {
        return false;
    };
    let Some(scope) = recording_scope(&host.remote, &host.slot, &active, workspace, member) else {
        return false;
    };
    // The native caller supplies 32 writable bytes and retains both strings.
    unsafe { std::ptr::copy_nonoverlapping(scope.as_ptr(), out, scope.len()) };
    true
}

// Printing still performs its own live authorization check.
extern "C" fn authorize(port: u16, member: *const c_char) -> bool {
    let Some(window) = APP
        .get()
        .and_then(|app| app.get_webview_window("workspace"))
    else {
        return false;
    };
    // The native handler keeps the validated NSString alive throughout this call.
    let Ok(expected) = (unsafe { CStr::from_ptr(member) }).to_str() else {
        return false;
    };
    signed_in(&window, port, expected).unwrap_or(false)
}

fn signed_in(window: &WebviewWindow, port: u16, expected: &str) -> Result<bool, String> {
    let url = window.url().map_err(|_| "Workspace unavailable.")?;
    let state = window.state::<Session>();
    if window.label() != "workspace" || url.port() != Some(port) || !state.matches_origin(&url) {
        return Ok(false);
    }
    let cookies = window.cookies().map_err(|_| "Session unavailable.")?;
    let mut scoped = String::new();
    let identity = state.with_workspace_host(&url, |host| {
        scoped = cookie_header(&cookies, host);
        if scoped.is_empty() {
            return Err("Sign in first.".into());
        }
        // identity checks me.get without starting a runtime or opening the registration store.
        host.call("identity", &scoped, None, None)
    })?;
    if identity["accountId"].as_str() != Some(expected) {
        return Ok(false);
    }
    // Don't hold Session across WebKit calls. A sign-out or switch can finish during me.get.
    let fresh = window.cookies().map_err(|_| "Session unavailable.")?;
    let active = state.lock().map_err(|_| "Workspace unavailable.")?;
    Ok(active.as_ref().is_some_and(|host| {
        host.origin.origin() == url.origin() && cookie_header(&fresh, host) == scoped
    }))
}

#[cfg(test)]
mod tests {
    use super::recording_scope;
    use serde_json::json;

    #[test]
    fn recording_owner_requires_matching_bound_server_slot_member_and_workspace() {
        let identity = json!({"memberId":"a", "workspaceId":"w"});
        let key = |server, slot| recording_scope(server, slot, &identity, "w", "a").unwrap();
        assert_eq!(key("https://a", "slot"), key("https://a", "slot"));
        assert_ne!(key("https://a", "slot"), key("https://b", "slot"));
        assert_ne!(key("https://a", "slot"), key("https://a", "other"));
        assert!(recording_scope("https://a", "slot", &identity, "w", "b").is_none());
        assert!(recording_scope("https://a", "slot", &identity, "v", "a").is_none());
        assert!(recording_scope("https://a", "slot", &json!(null), "w", "a").is_none());
    }
}
