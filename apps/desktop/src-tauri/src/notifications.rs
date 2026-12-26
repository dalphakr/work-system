use crate::{registrations, Session};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    ffi::{c_char, CStr, CString},
    sync::{Mutex, OnceLock},
};
use tauri::{AppHandle, Manager, WebviewWindow};

extern "C" {
    fn ws_notification_setup(callback: extern "C" fn(*const c_char, *const c_char));
    fn ws_notification_request() -> i32;
    fn ws_notification_status() -> i32;
    fn ws_notification_open_settings() -> bool;
    fn ws_notification_badge(count: u32);
    fn ws_notification_deliver(
        scope: *const c_char,
        id: *const c_char,
        title: *const c_char,
        body: *const c_char,
        sound: bool,
    );
    fn ws_notification_remove(scope: *const c_char, id: *const c_char);
    fn ws_notification_clear(scope: *const c_char);
}

#[derive(Default)]
pub struct Notifications {
    scope: Option<String>,
    clicks: VecDeque<(String, String)>,
}
static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C" fn clicked(scope: *const c_char, id: *const c_char) {
    let Some(app) = APP.get() else { return };
    // The Objective-C delegate passes non-null UTF-8 pointers for the duration of this call.
    let (scope, id) = unsafe { (CStr::from_ptr(scope), CStr::from_ptr(id)) };
    let (Ok(scope), Ok(id)) = (scope.to_str(), id.to_str()) else {
        return;
    };
    if let Ok(mut state) = app.state::<Mutex<Notifications>>().lock() {
        let item = (scope.to_owned(), id.to_owned());
        if !state.clicks.contains(&item) {
            state.clicks.push_back(item);
        }
    }
    if let Some(window) = app
        .get_webview_window("workspace")
        .or_else(|| app.get_webview_window("register"))
    {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ =
            window.eval("window.dispatchEvent(new Event('work-system:notification-activated'))");
    }
}

pub fn setup(app: &AppHandle) {
    let _ = APP.set(app.clone());
    unsafe {
        ws_notification_setup(clicked);
        ws_notification_badge(0);
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Action {
    Start {
        account: String,
    },
    Stop,
    PermissionStatus,
    RequestPermission,
    OpenSettings,
    Badge {
        count: u32,
    },
    Deliver {
        id: String,
        title: String,
        body: String,
        #[serde(default)]
        sound: bool,
    },
    Remove {
        ids: Vec<String>,
    },
    Take,
}

fn text(input: &str) -> Result<CString, String> {
    CString::new(input).map_err(|_| "Invalid notification text.".into())
}

fn clear(state: &mut Notifications) {
    if let Some(scope) = state.scope.take() {
        if let Ok(scope) = CString::new(scope.as_str()) {
            unsafe {
                ws_notification_clear(scope.as_ptr());
            }
        }
        state.clicks.retain(|entry| entry.0 != scope);
    }
    unsafe {
        ws_notification_badge(0);
    }
}

async fn permission(request: bool) -> Result<Value, String> {
    let status = tauri::async_runtime::spawn_blocking(move || unsafe {
        let current = ws_notification_status();
        if request && current == 2 {
            ws_notification_request()
        } else {
            current
        }
    })
    .await
    .map_err(|_| "Could not read notification permission.")?;
    Ok(json!(match status {
        1 => "granted",
        0 => "denied",
        2 => "not-determined",
        _ => "unavailable",
    }))
}

#[tauri::command]
pub async fn notification(window: WebviewWindow, action: Action) -> Result<Value, String> {
    let web = window.url().map_err(|e| e.to_string())?;
    let prefix = {
        let state = window.state::<Session>();
        let guard = state.lock().map_err(|_| "Workspace unavailable.")?;
        let host = guard.as_ref().ok_or("Open a workspace first.")?;
        if window.label() != "workspace" || web.origin() != host.origin.origin() {
            return Err("Window is not the current workspace.".into());
        }
        host.cookie_prefix.clone()
    };
    let state = window.state::<Mutex<Notifications>>();
    if let Action::Start { account } = action {
        registrations::bind_session(&window, Some(&account))?;
        let scope = format!("{prefix}{account}");
        {
            let mut guard = state.lock().map_err(|_| "Notifications unavailable.")?;
            if guard.scope.as_ref() != Some(&scope) {
                clear(&mut guard);
                guard.scope = Some(scope);
            }
        }
        return permission(false).await;
    }
    if matches!(action, Action::PermissionStatus | Action::RequestPermission) {
        return permission(matches!(action, Action::RequestPermission)).await;
    }
    if matches!(action, Action::OpenSettings) {
        if permission(false).await? != "denied" {
            return Err("Notifications are not disabled for this app.".into());
        }
        return if unsafe { ws_notification_open_settings() } {
            Ok(Value::Null)
        } else {
            Err("Could not open macOS notification settings.".into())
        };
    }
    let mut guard = state.lock().map_err(|_| "Notifications unavailable.")?;
    if matches!(action, Action::Stop) {
        clear(&mut guard);
        return Ok(Value::Null);
    }
    let Some(active) = guard.scope.clone() else {
        return Ok(Value::Null);
    };
    let scope = text(&active)?;
    match action {
        Action::Badge { count } => unsafe { ws_notification_badge(count) },
        Action::Deliver {
            id,
            title,
            body,
            sound,
        } => {
            let (id, title, body) = (text(&id)?, text(&title)?, text(&body)?);
            unsafe {
                ws_notification_deliver(
                    scope.as_ptr(),
                    id.as_ptr(),
                    title.as_ptr(),
                    body.as_ptr(),
                    sound,
                );
            }
        }
        Action::Remove { ids } => {
            for id in ids {
                let key = text(&id)?;
                unsafe {
                    ws_notification_remove(scope.as_ptr(), key.as_ptr());
                }
                guard
                    .clicks
                    .retain(|entry| entry.0 != active || entry.1 != id);
            }
        }
        Action::Take => {
            if let Some(i) = guard.clicks.iter().position(|entry| entry.0 == active) {
                return Ok(json!(guard.clicks.remove(i).map(|item| item.1)));
            }
        }
        Action::Start { .. }
        | Action::Stop
        | Action::PermissionStatus
        | Action::RequestPermission
        | Action::OpenSettings => unreachable!(),
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivery_only_plays_sound_when_explicitly_requested() {
        let mut message = json!({
            "type": "deliver",
            "id": "opaque",
            "title": "Work System",
            "body": "You have a new notification."
        });
        for value in [None, Some(false), Some(true)] {
            if let Some(enabled) = value {
                message["sound"] = json!(enabled);
            }
            let Action::Deliver { id, sound, .. } =
                serde_json::from_value(message.clone()).unwrap()
            else {
                panic!("expected a delivery");
            };
            assert_eq!(id, "opaque");
            assert_eq!(sound, value == Some(true));
        }
        message["sound"] = json!("yes");
        assert!(serde_json::from_value::<Action>(message).is_err());
    }
}
