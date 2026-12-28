mod credential_io;
mod order;
use crate::{native_request, Session};
pub(crate) use credential_io::UNAVAILABLE as CREDENTIAL_UNAVAILABLE;
pub(crate) use order::initialize as initialize_order;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::{c_char, CStr, CString},
    sync::Mutex,
};
use tauri::{Manager, WebviewWindow};

extern "C" {
    fn ws_registration_list() -> *mut c_char;
    fn ws_registration_read(key: *const c_char, status: *mut i32) -> *mut c_char;
    fn ws_registration_write(key: *const c_char, row: *const c_char) -> i32;
    fn ws_registrations_free(data: *mut c_char);
}
static VAULT: Mutex<()> = Mutex::new(());
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct Key {
    pub origin: String,
    pub workspace_id: String,
    pub member_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerIdentity {
    pub public_key: String,
    pub fingerprint: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    #[serde(flatten)]
    pub key: Key,
    pub workspace_name: String,
    pub member_email: String,
    pub slot: String,
    pub cookie: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_device_key: Option<String>,
    #[serde(default)]
    pub document_device_bound: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_identity: Option<ServerIdentity>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub verified_origins: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    #[serde(flatten)]
    pub key: Key,
    pub(crate) workspace_name: Option<String>,
    member_email: Option<String>,
    pub slot: Option<String>,
    #[serde(default)]
    pub signed_in: Option<bool>,
    #[serde(default)]
    pub server_identity: Option<ServerIdentity>,
    #[serde(default)]
    pub verified_origins: Vec<String>,
}

impl Summary {
    fn menu_row(&self) -> Value {
        json!({
            "origin": self.key.origin,
            "workspaceId": self.key.workspace_id,
            "memberId": self.key.member_id,
            "workspaceName": self.workspace_name.as_ref().unwrap_or(&self.key.origin),
            "memberEmail": self.member_email.as_ref().unwrap_or(&self.key.member_id),
            "signedIn": self.signed_in.unwrap_or(true),
            "verifiedOrigins": self.verified_origins,
            "hasServerIdentity": self.server_identity.is_some(),
        })
    }

    fn display(
        &self,
        active: Option<&(String, String)>,
        used: &serde_json::Map<String, Value>,
    ) -> Value {
        let mut row = self.menu_row();
        // Rows from builds that stored the slot only inside the credential cannot report these fields.
        if let Some(slot) = &self.slot {
            row["current"] = json!(active == Some(&(self.key.origin.clone(), slot.clone())));
            if let Some(at) = used.get(&crate::used_key(&self.key.origin, slot)) {
                row["lastUsedAt"] = at.clone();
            }
        }
        row
    }
}

fn decode<T: serde::de::DeserializeOwned>(raw: *mut c_char) -> Result<T, String> {
    if raw.is_null() {
        return Err("Could not read the registration data.".into());
    }
    let result = serde_json::from_slice(unsafe { CStr::from_ptr(raw) }.to_bytes())
        .map_err(|_| "Invalid registration data.".into());
    unsafe {
        ws_registrations_free(raw);
    }
    result
}

// Recovery must verify its destination before a missing source can lose its rank.
pub(crate) fn attributes() -> Result<Vec<Summary>, String> {
    credential_io::run(|| decode(unsafe { ws_registration_list() }))
}

pub fn list() -> Result<Vec<Summary>, String> {
    // Serialize the attribute snapshot and its ordering with committed removals.
    // This lock never takes VAULT, which may already be held by the caller.
    let mut order = order::lock();
    let mut rows = attributes()?;
    order.reconcile(&mut rows);
    Ok(rows)
}

// Access denied is not a missing item. In particular it must not permit a
// migration rollback or replacement of an existing device identity.
pub(crate) const ACCESS_UNAVAILABLE: &str =
    "This Mac can't access the saved account. Try again when keychain access is available.";

fn read_status(status: i32) -> Result<bool, String> {
    match status {
        0 => Ok(true),
        -25300 => Ok(false), // errSecItemNotFound
        -25308 | -25315 | -25293 | -128 => Err("registration_locked".into()),
        _ => Err("Could not read the registration data.".into()),
    }
}

fn read(key: &Key) -> Result<Option<Record>, String> {
    let account = CString::new(serde_json::to_string(key).map_err(|e| e.to_string())?)
        .map_err(|_| "Invalid workspace.")?;
    let Some(row) = credential_io::run(move || {
        let mut status = 0;
        let raw = unsafe { ws_registration_read(account.as_ptr(), &mut status) };
        if !read_status(status)? {
            return Ok(None);
        }
        decode::<Record>(raw).map(Some)
    })?
    else {
        return Ok(None);
    };
    if row.key != *key {
        return Err("Registration identity mismatch.".into());
    }
    Ok(Some(row))
}

pub fn resume(origin: &str, slot: &str) -> Result<Option<Record>, String> {
    let rows = list()?;
    let Some(row) = resume_candidate(&rows, origin, slot) else {
        return Ok(None);
    };
    let record = read(&row.key)?.ok_or_else(|| String::from("registration_locked"))?;
    Ok((record.slot == slot).then_some(record))
}

fn resume_candidate<'a>(rows: &'a [Summary], origin: &str, slot: &str) -> Option<&'a Summary> {
    let mut same = rows.iter().filter(|row| row.key.origin == origin);
    if let Some(row) = same.clone().find(|row| row.slot.as_deref() == Some(slot)) {
        return Some(row);
    }
    // Old summaries kept the slot only in the credential. Only one account at
    // this origin can be considered, and its stored slot must still match.
    let row = same.next()?;
    (row.slot.is_none() && same.next().is_none()).then_some(row)
}

fn write(key: &Key, row: Option<&Record>) -> Result<(), String> {
    let key = CString::new(serde_json::to_string(key).map_err(|e| e.to_string())?)
        .map_err(|_| "Invalid workspace.")?;
    let value = row
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())?
        .map(CString::new)
        .transpose()
        .map_err(|_| "Invalid registration.")?;
    credential_io::run(move || {
        let result = unsafe {
            ws_registration_write(
                key.as_ptr(),
                value.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
            )
        };
        if result != 0 {
            return Err("Could not update the macOS keychain.".into());
        }
        Ok(())
    })
}
pub(crate) fn menu_rows(rows: &[Summary]) -> Vec<Value> {
    rows.iter().map(Summary::menu_row).collect()
}

// Other registrations supply a login hint and key to their origin's native host.
// Their session cookies stay in the vault.
pub fn registration_bootstrap(origin: &str) -> (Vec<Value>, Vec<Value>) {
    let rows = list().unwrap_or_default();
    // Reuse the same ordered attributes. The menu must never receive a slot or device key.
    let menu = menu_rows(&rows);
    let devices = rows
        .into_iter()
        .filter(|row| row.key.origin == origin)
        .filter_map(|row| {
            let record = read(&row.key).ok().flatten()?;
            let key = record.document_device_key?;
            Some(json!({
                "origin": record.key.origin,
                "workspaceId": record.key.workspace_id,
                "memberId": record.key.member_id,
                "memberEmail": record.member_email,
                "documentDeviceKey": key,
            }))
        })
        .collect();
    (devices, menu)
}

pub fn remember(record: &Record) -> Result<(), String> {
    let _lock = VAULT
        .lock()
        .map_err(|_| "Registration store unavailable.")?;
    let mut record = record.clone();
    let rows = list()?;
    let previous = read(&record.key)?;
    if previous.is_none() && rows.iter().any(|row| row.key == record.key) {
        return Err(ACCESS_UNAVAILABLE.into());
    }
    if let Some(previous) = previous {
        if let Some(prev_key) = previous.document_device_key {
            match &record.document_device_key {
                Some(current) if *current != prev_key => {
                    return Err(
                        "Open the existing workspace registration and sign in again.".into(),
                    );
                }
                None => {
                    record.document_device_key = Some(prev_key);
                    record.document_device_bound = false;
                }
                _ => {}
            }
        }
        // Pinned server identity is only removed when the registration itself is deleted (02 A-63).
        if let Some(prev_identity) = previous.server_identity {
            match &record.server_identity {
                Some(current) if *current != prev_identity => {
                    return Err("The server identity does not match this registration.".into());
                }
                None => {
                    record.server_identity = Some(prev_identity);
                }
                _ => {}
            }
        }
        for origin in previous.verified_origins {
            if origin != record.key.origin && !record.verified_origins.contains(&origin) {
                record.verified_origins.push(origin);
            }
        }
    }
    // A re-login in a different account must not retain the previous account's credential for this slot.
    for row in rows {
        if row.key.origin != record.key.origin || row.key == record.key {
            continue;
        }
        if row.slot.as_ref().is_some_and(|slot| slot != &record.slot) {
            continue;
        }
        if let Some(mut old) = read(&row.key)?.filter(|old| old.slot == record.slot) {
            old.cookie.clear();
            old.document_device_bound = false;
            old.slot = uuid::Uuid::new_v4().to_string();
            write(&old.key, Some(&old))?;
        }
    }
    write(&record.key, Some(&record))?;
    order::lock().append(&record.key);
    Ok(())
}
pub fn expire(key: &Key, slot: &str, cookie: &str) -> Result<(), String> {
    let _lock = VAULT
        .lock()
        .map_err(|_| "Registration store unavailable.")?;
    if let Some(mut record) = read(key)?.filter(|r| r.slot == slot && r.cookie == cookie) {
        record.cookie.clear();
        record.document_device_bound = false;
        write(key, Some(&record))?;
    }
    Ok(())
}

fn rename_in_store<L, R, W>(
    key: &Key,
    workspace_name: &str,
    list_rows: L,
    read_record: R,
    mut write_record: W,
) -> Result<bool, String>
where
    L: FnOnce() -> Result<Vec<Summary>, String>,
    R: FnOnce(&Key) -> Result<Option<Record>, String>,
    W: FnMut(&Key, &Record) -> Result<(), String>,
{
    if workspace_name.trim().is_empty() {
        return Ok(false);
    }
    let Some(summary) = list_rows()?.into_iter().find(|row| row.key == *key) else {
        return Ok(false);
    };
    if summary.workspace_name.as_deref() == Some(workspace_name) {
        return Ok(false);
    }
    let Some(mut record) = read_record(key)? else {
        return Ok(false);
    };
    if record.workspace_name == workspace_name && summary.workspace_name.is_some() {
        return Ok(false);
    }
    record.workspace_name = workspace_name.to_owned();
    write_record(key, &record)?;
    Ok(true)
}

/// Refreshes only the display name of an existing registration in the active keychain store
/// (`registrations.v1` or `registrations.developer-id.v1`), keeping identity and credentials intact.
pub fn rename(key: &Key, workspace_name: &str) -> Result<bool, String> {
    if workspace_name.trim().is_empty() {
        return Ok(false);
    }
    let _lock = VAULT
        .lock()
        .map_err(|_| "Registration store unavailable.")?;
    rename_in_store(key, workspace_name, list, read, |k, r| write(k, Some(r)))
}
pub fn delete(key: &Key, replacement: Option<Key>) -> Result<(), String> {
    let _lock = VAULT
        .lock()
        .map_err(|_| "Registration store unavailable.")?;
    let mut order = order::lock();
    write(key, None)?;
    order.remove(key, replacement);
    Ok(())
}
pub fn find(key: &Key) -> Result<Record, String> {
    match read(key) {
        Ok(Some(row)) => Ok(row),
        Ok(None) => Err("Workspace registration not found.".into()),
        Err(error) if error == "registration_locked" => Err(ACCESS_UNAVAILABLE.into()),
        Err(error) => Err(error),
    }
}

pub fn read_non_interactive(key: &Key) -> Result<Option<Record>, String> {
    read(key)
}

/// Writes a migrated registration record directly under the vault lock.
pub fn put(record: &Record) -> Result<(), String> {
    let _lock = VAULT
        .lock()
        .map_err(|_| "Registration store unavailable.")?;
    write(&record.key, Some(record))
}

fn pin_server_identity_in_store<L, R, W>(
    key: &Key,
    identity: &ServerIdentity,
    list_rows: L,
    read_record: R,
    mut write_record: W,
) -> Result<bool, String>
where
    L: FnOnce() -> Result<Vec<Summary>, String>,
    R: FnOnce(&Key) -> Result<Option<Record>, String>,
    W: FnMut(&Key, &Record) -> Result<(), String>,
{
    if identity.public_key.trim().is_empty() || identity.fingerprint.len() != 64 {
        return Ok(false);
    }
    let Some(summary) = list_rows()?.into_iter().find(|row| row.key == *key) else {
        return Ok(false);
    };
    if summary.server_identity.as_ref() == Some(identity) {
        return Ok(false);
    }
    if summary.server_identity.is_some() {
        // Never overwrite a previously pinned identity with a different key.
        return Ok(false);
    }
    let Some(mut record) = read_record(key)? else {
        return Ok(false);
    };
    if let Some(existing) = &record.server_identity {
        if existing != identity {
            return Ok(false);
        }
        // Backfill generic metadata so unlock-free list reports the pinned identity.
        write_record(key, &record)?;
        return Ok(true);
    }
    record.server_identity = Some(identity.clone());
    write_record(key, &record)?;
    Ok(true)
}

/// Backfills the pinned Ed25519 identity on an existing registration without overwriting a pinned key.
pub fn pin_server_identity(key: &Key, identity: &ServerIdentity) -> Result<bool, String> {
    let _lock = VAULT
        .lock()
        .map_err(|_| "Registration store unavailable.")?;
    pin_server_identity_in_store(key, identity, list, read, |k, r| write(k, Some(r)))
}

fn add_verified_origin_in_store<R, W>(
    key: &Key,
    origin: &str,
    read_record: R,
    mut write_record: W,
) -> Result<Vec<String>, String>
where
    R: FnOnce(&Key) -> Result<Option<Record>, String>,
    W: FnMut(&Key, &Record) -> Result<(), String>,
{
    let Some(mut record) = read_record(key)? else {
        return Err("Workspace registration not found.".into());
    };
    if origin != record.key.origin && !record.verified_origins.iter().any(|o| o == origin) {
        record.verified_origins.push(origin.to_owned());
        write_record(key, &record)?;
    }
    Ok(record.verified_origins)
}

/// Persists an A-63 1 cryptographically verified additional origin without moving the registration.
pub fn add_verified_origin(key: &Key, origin: &str) -> Result<Vec<String>, String> {
    let _lock = VAULT
        .lock()
        .map_err(|_| "Registration store unavailable.")?;
    add_verified_origin_in_store(key, origin, read, |k, r| write(k, Some(r)))
}

/// Returns verified alternate origins stored for an `(origin, slot)` registration.
pub fn verified_origins_for(origin: &str, slot: &str) -> Vec<String> {
    list()
        .unwrap_or_default()
        .into_iter()
        .find(|row| row.key.origin == origin && row.slot.as_deref() == Some(slot))
        .map(|row| row.verified_origins)
        .unwrap_or_default()
}

/// Slot of a registration saved before the slot was stored as an attribute, without prompting.
pub fn saved_slot(key: &Key) -> Result<String, String> {
    read(key)?
        .map(|record| record.slot)
        .ok_or("registration_locked".into())
}

pub fn bind_session(window: &WebviewWindow, member: Option<&str>) -> Result<(), String> {
    let transition = window.state::<crate::Transition>();
    let _settled = transition.0.lock().map_err(|_| "Workspace unavailable.")?;
    let raw = native_request(window, "register", None)?;
    let record: Record =
        serde_json::from_value(raw).map_err(|_| "Incomplete workspace identity.")?;
    if member.is_some_and(|id| id != record.key.member_id) {
        return Err("Account changed.".into());
    }
    let session = window.state::<Session>();
    session.persist_registration(&record, remember)?;
    if session
        .lock()
        .map_err(|_| "Workspace unavailable.")?
        .as_ref()
        .is_some_and(|host| host.unread_restored)
    {
        return Ok(());
    }
    let mut watchers = Vec::new();
    let rows = list()?;
    // A missing unread subscription must not remove a saved menu row or shift shortcuts.
    let order = menu_rows(&rows);
    for row in &rows {
        // Restore other unread subscriptions only after the active session is bound, without UI.
        if row.key != record.key {
            let mut watcher = match read(&row.key) {
                Ok(Some(record)) => record,
                Ok(None) => continue,
                Err(error) if error == "registration_locked" => continue,
                Err(error) => return Err(error),
            };
            watcher.document_device_key = None;
            watcher.document_device_bound = false;
            watchers.push(watcher);
        }
    }
    let mut guard = session.lock().map_err(|_| "Workspace unavailable.")?;
    if let Some(host) = guard.as_mut() {
        host.send(json!({
            "type": "restore", "active": record.key, "records": watchers, "order": order,
        }))?;
        host.unread_restored = true;
    }
    Ok(())
}

#[tauri::command]
pub async fn unread_snapshot(window: WebviewWindow, ready: bool) -> Result<Value, String> {
    if ready {
        bind_session(&window, None)?;
    }
    native_request(&window, "snapshot", None)
}
#[tauri::command]
pub async fn registration_list(window: WebviewWindow) -> Result<Value, String> {
    if window.label() != "register" {
        return Err("Open the registration window.".into());
    }
    let used = crate::last_used(window.app_handle());
    let active = window
        .state::<Session>()
        .lock()
        .map_err(|_| "Workspace unavailable.")?
        .as_ref()
        .map(|host| (host.remote.clone(), host.slot.clone()));
    let rows: Vec<_> = list()?
        .iter()
        .map(|r| r.display(active.as_ref(), &used))
        .collect();
    Ok(json!({"rows":rows,"active":active.is_some()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_denied_read_does_not_look_like_a_missing_registration() {
        assert_eq!(read_status(0), Ok(true));
        assert_eq!(read_status(-25300), Ok(false));
        for status in [-25308, -25315, -25293, -128] {
            assert_eq!(read_status(status).unwrap_err(), "registration_locked");
        }
        assert!(read_status(-25291).is_err());
    }

    fn sample_key() -> Key {
        Key {
            origin: "https://workspace.example".into(),
            workspace_id: "ws-1".into(),
            member_id: "member-1".into(),
        }
    }

    #[test]
    fn restore_uses_the_saved_slot_and_never_guesses_between_accounts() {
        let mut first = sample_summary(None);
        let mut second = sample_summary(None);
        first.slot = Some("one".into());
        second.slot = Some("two".into());
        second.key.member_id = "another-member".into();
        let origin = first.key.origin.clone();
        let mut rows = [first, second];
        assert_eq!(
            resume_candidate(&rows, &origin, "two").unwrap().key,
            rows[1].key
        );
        assert!(resume_candidate(&rows, &origin, "deleted").is_none());
        assert!(resume_candidate(&rows, "https://elsewhere.example", "one").is_none());
        rows[0].slot = None;
        rows[1].slot = None;
        assert!(resume_candidate(&rows, &origin, "legacy").is_none());
        assert_eq!(
            resume_candidate(&rows[..1], &origin, "legacy").unwrap().key,
            rows[0].key
        );
    }

    fn sample_record(name: &str) -> Record {
        Record {
            key: sample_key(),
            workspace_name: name.into(),
            member_email: "member@example.test".into(),
            slot: "slot-1".into(),
            cookie: "session=secret-token".into(),
            document_device_key: None,
            document_device_bound: false,
            server_identity: None,
            verified_origins: vec![],
        }
    }

    fn sample_summary(name: Option<&str>) -> Summary {
        Summary {
            key: sample_key(),
            workspace_name: name.map(str::to_owned),
            member_email: Some("member@example.test".into()),
            slot: Some("slot-1".into()),
            signed_in: Some(true),
            server_identity: None,
            verified_origins: vec![],
        }
    }

    #[test]
    fn menu_rows_only_include_display_attributes() {
        let mut row = sample_summary(Some("Saved"));
        row.signed_in = Some(false);
        row.server_identity = Some(ServerIdentity {
            public_key: "identity".into(),
            fingerprint: "fingerprint".into(),
        });
        assert_eq!(
            row.menu_row(),
            json!({
                "origin": row.key.origin,
                "workspaceId": row.key.workspace_id,
                "memberId": row.key.member_id,
                "workspaceName": "Saved",
                "memberEmail": "member@example.test",
                "signedIn": false,
                "verifiedOrigins": [],
                "hasServerIdentity": true,
            })
        );
    }

    #[test]
    fn rename_updates_only_workspace_name_and_preserves_identity_and_credentials() {
        let key = sample_key();
        let mut written: Option<(Key, Record)> = None;
        let updated = rename_in_store(
            &key,
            "Renamed Workspace",
            || Ok(vec![sample_summary(Some("Old Workspace"))]),
            |k| {
                assert!(k == &key);
                Ok(Some(sample_record("Old Workspace")))
            },
            |k, record| {
                written = Some((k.clone(), record.clone()));
                Ok(())
            },
        )
        .expect("rename should succeed");

        assert!(updated);
        let (written_key, written_record) = written.expect("record should be written");
        assert!(written_key == key);
        assert!(written_record.key == key);
        assert_eq!(written_record.workspace_name, "Renamed Workspace");
        assert_eq!(written_record.member_email, "member@example.test");
        assert_eq!(written_record.slot, "slot-1");
        assert_eq!(written_record.cookie, "session=secret-token");
    }

    #[test]
    fn rename_skips_read_and_write_when_summary_name_matches() {
        let key = sample_key();
        let updated = rename_in_store(
            &key,
            "Same Name",
            || Ok(vec![sample_summary(Some("Same Name"))]),
            |_| panic!("read should not be called when summary matches"),
            |_, _| panic!("write should not be called when summary matches"),
        )
        .expect("rename should succeed");
        assert!(!updated);
    }

    #[test]
    fn rename_ignores_unregistered_locked_and_blank_cases() {
        let key = sample_key();
        assert!(!rename_in_store(
            &key,
            "   ",
            || panic!("list should not run for blank names"),
            |_| panic!("read should not run for blank names"),
            |_, _| panic!("write should not run for blank names"),
        )
        .expect("blank name should be a no-op"));

        assert!(!rename_in_store(
            &key,
            "New Name",
            || Ok(vec![]),
            |_| panic!("read should not run for unregistered keys"),
            |_, _| panic!("write should not run for unregistered keys"),
        )
        .expect("missing registration should be a no-op"));

        assert!(!rename_in_store(
            &key,
            "New Name",
            || Ok(vec![sample_summary(Some("Old Name"))]),
            |_| Ok(None),
            |_, _| panic!("write should not run when keychain is locked"),
        )
        .expect("locked registration should be a no-op"));
    }

    #[test]
    fn rename_backfills_missing_summary_workspace_name() {
        let key = sample_key();
        let mut writes = 0;
        let updated = rename_in_store(
            &key,
            "Existing Name",
            || Ok(vec![sample_summary(None)]),
            |_| Ok(Some(sample_record("Existing Name"))),
            |_, record| {
                writes += 1;
                assert_eq!(record.workspace_name, "Existing Name");
                assert_eq!(record.cookie, "session=secret-token");
                Ok(())
            },
        )
        .expect("backfill should succeed");
        assert!(updated);
        assert_eq!(writes, 1);
    }

    #[test]
    fn pin_server_identity_pins_once_and_refuses_conflicting_key() {
        let key = sample_key();
        let id_a = ServerIdentity {
            public_key: "pub-a".into(),
            fingerprint: "a".repeat(64),
        };
        let id_b = ServerIdentity {
            public_key: "pub-b".into(),
            fingerprint: "b".repeat(64),
        };
        let initial = sample_record("Workspace");
        let mut stored = initial.clone();
        let pinned = pin_server_identity_in_store(
            &key,
            &id_a,
            || Ok(vec![sample_summary(Some("Workspace"))]),
            |_| Ok(Some(initial.clone())),
            |_, record| {
                stored = record.clone();
                Ok(())
            },
        )
        .expect("pin should succeed");
        assert!(pinned);
        assert_eq!(stored.server_identity, Some(id_a.clone()));

        let mut summary_with_id = sample_summary(Some("Workspace"));
        summary_with_id.server_identity = Some(id_a.clone());
        let overwritten = pin_server_identity_in_store(
            &key,
            &id_b,
            || Ok(vec![summary_with_id]),
            |_| panic!("must not read when conflicting identity is already pinned"),
            |_, _| panic!("must not overwrite a pinned server identity"),
        )
        .expect("conflict must be ignored safely");
        assert!(!overwritten);
        assert_eq!(stored.server_identity, Some(id_a));
    }

    #[test]
    fn add_verified_origin_deduplicates_and_excludes_primary_origin() {
        let key = sample_key();
        let mut stored = sample_record("Workspace");
        let after_primary = add_verified_origin_in_store(
            &key,
            &key.origin,
            |_| Ok(Some(stored.clone())),
            |_, _| panic!("primary origin should not trigger write"),
        )
        .expect("primary origin should be a no-op");
        assert!(after_primary.is_empty());

        let snapshot = stored.clone();
        let after_add = add_verified_origin_in_store(
            &key,
            "http://192.168.0.10:3000",
            |_| Ok(Some(snapshot.clone())),
            |_, record| {
                stored = record.clone();
                Ok(())
            },
        )
        .expect("verified origin should be persisted");
        assert_eq!(after_add, vec!["http://192.168.0.10:3000"]);

        let after_dup = add_verified_origin_in_store(
            &key,
            "http://192.168.0.10:3000",
            |_| Ok(Some(stored.clone())),
            |_, _| panic!("duplicate verified origin should not rewrite"),
        )
        .expect("duplicate should be a no-op");
        assert_eq!(after_dup, vec!["http://192.168.0.10:3000"]);
    }
}
