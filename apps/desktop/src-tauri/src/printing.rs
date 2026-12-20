use crate::{cookie_header, Session};
use std::{
    ffi::{c_char, c_void, CStr},
    sync::OnceLock,
};
use tauri::{AppHandle, Manager, WebviewWindow};

static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C" {
    fn ws_configure_printing(
        view: *mut c_void,
        port: u16,
        authorize: extern "C" fn(u16, *const c_char) -> bool,
    );
}

pub fn install(window: &WebviewWindow, port: u16) -> Result<(), String> {
    APP.get_or_init(|| window.app_handle().clone());
    window
        .with_webview(move |view| unsafe {
            ws_configure_printing(view.inner().cast(), port, authorize);
        })
        .map_err(|_| "Could not enable printing.".into())
}

// Called on a background queue. Print data and job names never cross this boundary.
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
