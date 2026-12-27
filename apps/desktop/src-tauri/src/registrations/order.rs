use super::{Key, Summary};
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, MutexGuard},
};

// Match the app profile and the two independent registration stores used by macOS builds.
pub(crate) fn initialize(directory: Option<PathBuf>) {
    if let Some(directory) = directory {
        let file = if option_env!("WORK_SYSTEM_CREDENTIAL_TEAM").is_some_and(|s| !s.is_empty()) {
            "registration-order.developer-id.v1.json"
        } else {
            "registration-order.v1.json"
        };
        *lock() = Order::open(directory.join(file));
    }
}

pub(super) fn lock() -> MutexGuard<'static, Order> {
    static ORDER: LazyLock<Mutex<Order>> = LazyLock::new(Mutex::default);
    ORDER.lock().unwrap_or_else(|err| err.into_inner())
}

#[derive(Default)]
pub(super) struct Order {
    path: Option<PathBuf>,
    keys: Vec<Key>,
    dirty: bool,
    // While the file is unreadable, keep a provisional order and record
    // explicit removals/moves to apply to the original ranks once readable.
    deferred: Option<Vec<(Key, Option<Key>)>>,
}

impl Order {
    fn open(path: PathBuf) -> Self {
        let keys = Self::load(&path);
        Self {
            path: Some(path),
            deferred: keys.is_err().then(Vec::new),
            keys: keys.unwrap_or_default(),
            dirty: false,
        }
    }

    fn load(path: &Path) -> io::Result<Vec<Key>> {
        match fs::read(path) {
            Ok(data) => Ok(serde_json::from_slice(&data).unwrap_or_default()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(err) => Err(err),
        }
    }

    fn retry_load(&mut self) {
        let (Some(path), Some(changes)) = (&self.path, &self.deferred) else {
            return;
        };
        let Ok(mut saved) = Self::load(path) else {
            return;
        };
        for (old, replacement) in changes {
            Self::transfer(&mut saved, old, replacement.as_ref());
        }
        for key in &self.keys {
            if !saved.contains(key) {
                saved.push(key.clone());
            }
        }
        self.keys = saved;
        self.deferred = None;
        self.dirty = true;
    }

    // Only a successful, complete attribute list determines membership. A stable
    // sort preserves the first observed order, including ties between new rows.
    pub(super) fn reconcile(&mut self, rows: &mut [Summary]) {
        self.retry_load();
        let ranks: HashMap<_, _> = self
            .keys
            .iter()
            .enumerate()
            .map(|(index, key)| (key, index))
            .collect();
        rows.sort_by_key(|row| ranks.get(&row.key).copied().unwrap_or(usize::MAX));
        if self.keys.iter().ne(rows.iter().map(|row| &row.key)) {
            self.keys = rows.iter().map(|row| row.key.clone()).collect();
            self.dirty = true;
        }
        self.flush();
    }

    pub(super) fn append(&mut self, key: &Key) {
        if !self.keys.contains(key) {
            self.keys.push(key.clone());
            self.dirty = true;
            self.flush();
        }
    }

    pub(super) fn remove(&mut self, old: &Key, replacement: Option<Key>) {
        if let Some(changes) = &mut self.deferred {
            changes.push((old.clone(), replacement.clone()));
        }
        if Self::transfer(&mut self.keys, old, replacement.as_ref()) {
            self.dirty = true;
            self.flush();
        }
    }

    fn transfer(keys: &mut Vec<Key>, old: &Key, replacement: Option<&Key>) -> bool {
        if !keys.contains(old) {
            return false;
        }
        // Recovery can see both keys. Only a committed migration transfers a rank.
        if let Some(new) = replacement {
            keys.retain(|key| key != new);
            for key in keys {
                if key == old {
                    *key = new.clone();
                }
            }
        } else {
            keys.retain(|key| key != old);
        }
        true
    }

    fn flush(&mut self) {
        // A preference write must not fail a login or replay a credential
        // operation. Keep the in-memory order and retry on the next list.
        if self.dirty && self.deferred.is_none() {
            if let Some(path) = &self.path {
                self.dirty = save(path, &self.keys).is_err();
            }
        }
    }
}

fn save(path: &Path, keys: &[Key]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    let mut file = fs::File::options()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        file.write_all(&serde_json::to_vec(keys)?)?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn file() -> PathBuf {
        std::env::temp_dir().join(format!("ws-order-{}.json", uuid::Uuid::new_v4()))
    }

    fn row(origin: &str, workspace: &str, member: &str) -> Summary {
        serde_json::from_value(json!({
            "origin": format!("https://{origin}.example"),
            "workspaceId": workspace,
            "memberId": member,
            "workspaceName": "Team",
            "memberEmail": "shared@example.test",
            "signedIn": true
        }))
        .unwrap()
    }

    fn keys(rows: &[Summary]) -> Vec<Key> {
        rows.iter().map(|row| row.key.clone()).collect()
    }

    #[test]
    fn first_list_and_shortcut_order_survive_switches_refresh_and_restart() {
        let path = file();
        let mut rows = [
            row("z", "w", "m"),
            row("a", "w", "m"),
            row("z", "w", "another"),
            row("z", "second", "m"),
        ];
        let initial = keys(&rows);
        let mut order = Order::open(path.clone());
        order.reconcile(&mut rows);
        assert_eq!(keys(&rows), initial);

        rows[1].signed_in = Some(false);
        rows[2].slot = Some("new-session".into());
        rows[2].workspace_name = Some("Renamed".into());
        rows[2].verified_origins = vec!["https://verified.example".into()];
        rows.reverse();
        order.reconcile(&mut rows);
        assert_eq!(keys(&rows), initial);
        let active = ("https://z.example".to_owned(), "new-session".to_owned());
        let mut used = serde_json::Map::new();
        used.insert(crate::used_key(&active.0, &active.1), json!(1234));
        let display = rows[2].display(Some(&active), &used);
        assert_eq!(display["current"], true);
        assert_eq!(display["lastUsedAt"], 1234);
        assert_eq!(display["workspaceName"], "Renamed");
        assert_eq!(
            display["verifiedOrigins"],
            json!(["https://verified.example"])
        );
        let shortcuts: Vec<_> = rows
            .iter()
            .filter(|row| row.signed_in != Some(false))
            .map(|row| &row.key)
            .collect();
        assert_eq!(shortcuts, [&initial[0], &initial[2], &initial[3]]);

        rows[1].signed_in = Some(true);
        rows[1].slot = Some("re-login".into());
        order.append(&rows[1].key);
        rows.rotate_left(1);
        Order::open(path.clone()).reconcile(&mut rows);
        assert_eq!(keys(&rows), initial);
        assert_eq!(rows[1].slot.as_deref(), Some("re-login"));
        let stored: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(stored, json!(initial));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn removal_compacts_the_list_and_new_registrations_append_in_save_order() {
        let path = file();
        let mut rows = vec![row("a", "w", "m"), row("b", "w", "m"), row("c", "w", "m")];
        let mut order = Order::open(path.clone());
        order.reconcile(&mut rows);
        let removed = rows.remove(1);
        order.remove(&removed.key, None);
        let added = row("d", "w", "m");
        order.append(&added.key);
        order.append(&removed.key);
        rows.extend([added, removed]);
        let expected = keys(&rows);
        rows.reverse();
        let mut order = Order::open(path.clone());
        order.reconcile(&mut rows);
        assert_eq!(keys(&rows), expected);

        rows.remove(1);
        rows.insert(0, row("e", "w", "m"));
        order.reconcile(&mut rows);
        assert_eq!(rows[3].key.origin, "https://e.example");
        assert_eq!(Order::open(path.clone()).keys, keys(&rows));
        order.reconcile(&mut []);
        assert!(Order::open(path.clone()).keys.is_empty());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_committed_address_move_replaces_only_the_matching_account_even_after_recovery() {
        let path = file();
        let mut rows = vec![
            row("old", "w", "m"),
            row("old", "w", "second"),
            row("other", "w", "m"),
        ];
        let mut order = Order::open(path.clone());
        order.reconcile(&mut rows);
        let old = rows[0].key.clone();
        let new = row("new", "w", "m");
        // Recovery can list both records before the old key is deleted.
        rows.push(new);
        order.reconcile(&mut rows);
        rows.swap_remove(0);
        let expected = keys(&rows);
        for _ in 0..2 {
            Order::open(path.clone()).remove(&old, Some(expected[0].clone()));
        }
        rows.reverse();
        Order::open(path.clone()).reconcile(&mut rows);
        assert_eq!(keys(&rows), expected);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn an_unreadable_file_is_preserved_and_loaded_when_access_returns() {
        use std::os::unix::fs::PermissionsExt;
        let path = file();
        let mut rows = [row("a", "w", "m"), row("b", "w", "m"), row("c", "w", "m")];
        let expected = keys(&rows);
        save(&path, &expected).unwrap();
        let original = fs::read(&path).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        let mut order = Order::open(path.clone());
        rows.rotate_right(1);
        order.reconcile(&mut rows);
        assert!(order.deferred.is_some());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(fs::read(&path).unwrap(), original);
        order.reconcile(&mut rows);
        assert_eq!(keys(&rows), expected);
        rows.reverse();
        Order::open(path.clone()).reconcile(&mut rows);
        assert_eq!(keys(&rows), expected);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn preparing_recovery_with_only_the_destination_preserves_the_source_rank() {
        use crate::migration::{
            reconcile_journal, write_journal, MigrationJournal, MigrationPhase, RecoveryOutcome,
        };

        let path = file();
        let journal_path = file();
        let mut rows = [
            row("one", "w", "m"),
            row("two", "w", "m"),
            row("three", "w", "m"),
        ];
        Order::open(path.clone()).reconcile(&mut rows);
        let journal = MigrationJournal {
            migration_id: "move".into(),
            old_key: rows[0].key.clone(),
            new_origin: "https://four.example".into(),
            slot: "saved-slot".into(),
            legacy_unique: false,
            phase: MigrationPhase::Preparing,
        };
        write_journal(&journal_path, &journal).unwrap();
        rows[0].key = journal.new_key();
        rows[0].slot = Some(journal.slot.clone());
        let expected = keys(&rows);
        rows.swap(1, 2);
        let outcome = reconcile_journal(
            &journal_path,
            |new, slot| {
                Ok(rows
                    .iter()
                    .any(|row| row.key == *new && row.slot.as_deref() == Some(slot)))
            },
            |old, new| {
                Order::open(path.clone()).remove(old, Some(new));
                Ok(())
            },
            |_| Ok(()),
            |_| panic!("the destination is committed"),
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(outcome, RecoveryOutcome::RolledForward);
        for _ in 0..2 {
            rows.rotate_left(1);
            Order::open(path.clone()).reconcile(&mut rows);
            assert_eq!(keys(&rows), expected);
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn broken_preferences_cannot_hide_rows_and_failed_writes_retry_in_order() {
        let path = file();
        fs::write(&path, b"[").unwrap();
        let mut order = Order::open(path.clone());
        let mut rows = [row("b", "w", "m"), row("a", "w", "m")];
        let expected = keys(&rows);
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        order.reconcile(&mut rows);
        assert!(order.dirty);
        fs::remove_dir(&path).unwrap();
        rows.reverse();
        order.reconcile(&mut rows);
        assert_eq!(keys(&rows), expected);
        assert_eq!(Order::open(path.clone()).keys, expected);
        fs::remove_file(path).unwrap();
    }
}
