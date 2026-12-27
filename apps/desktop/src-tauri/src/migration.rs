use crate::registrations::Key;
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MigrationPhase {
    Preparing,
    Committed,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MigrationJournal {
    pub migration_id: String,
    pub old_key: Key,
    pub new_origin: String,
    pub slot: String,
    pub legacy_unique: bool,
    pub phase: MigrationPhase,
}

impl MigrationJournal {
    pub fn new_key(&self) -> Key {
        Key {
            origin: self.new_origin.clone(),
            workspace_id: self.old_key.workspace_id.clone(),
            member_id: self.old_key.member_id.clone(),
        }
    }
}

pub fn read_journal(path: &Path) -> Result<Option<MigrationJournal>, String> {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data)
            .map(Some)
            .map_err(|_| "Invalid migration journal.".into()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

pub fn write_journal(path: &Path, journal: &MigrationJournal) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    let encoded = serde_json::to_vec(journal).map_err(|e| e.to_string())?;
    fs::write(&tmp, encoded).map_err(|e| e.to_string())?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    Ok(())
}

pub fn remove_journal(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum RecoveryOutcome {
    None,
    RolledBack,
    RolledForward,
}

/// Crash-safe reconciliation of an interrupted A-63 server address move:
/// - `Preparing` with no committed target key -> roll back staged local/shell data and preserve original.
/// - `Preparing` with target key already written to Keychain -> roll forward idempotently.
/// - `Committed` -> roll forward idempotently (delete old key, finalize local/shell, rewrite metadata).
///
/// Guarantees exactly one registration (original or migrated) after any crash point.
pub fn reconcile_journal<CheckNew, DeleteOld, Finalize, Abort, UpdateMeta>(
    path: &Path,
    mut check_new_exists: CheckNew,
    mut delete_old: DeleteOld,
    mut finalize: Finalize,
    mut abort: Abort,
    mut update_meta: UpdateMeta,
) -> Result<RecoveryOutcome, String>
where
    CheckNew: FnMut(&Key, &str) -> Result<bool, String>,
    DeleteOld: FnMut(&Key, Key) -> Result<(), String>,
    Finalize: FnMut(&MigrationJournal) -> Result<(), String>,
    Abort: FnMut(&MigrationJournal) -> Result<(), String>,
    UpdateMeta: FnMut(&MigrationJournal) -> Result<(), String>,
{
    let Some(mut journal) = read_journal(path)? else {
        return Ok(RecoveryOutcome::None);
    };
    let should_roll_forward = match journal.phase {
        MigrationPhase::Committed => true,
        MigrationPhase::Preparing => check_new_exists(&journal.new_key(), &journal.slot)?,
    };
    if should_roll_forward {
        if journal.phase != MigrationPhase::Committed {
            journal.phase = MigrationPhase::Committed;
            write_journal(path, &journal)?;
        }
        delete_old(&journal.old_key, journal.new_key())?;
        finalize(&journal)?;
        update_meta(&journal)?;
        remove_journal(path)?;
        return Ok(RecoveryOutcome::RolledForward);
    }
    abort(&journal)?;
    remove_journal(path)?;
    Ok(RecoveryOutcome::RolledBack)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn sample_journal(phase: MigrationPhase) -> MigrationJournal {
        MigrationJournal {
            migration_id: "mig-1".into(),
            old_key: Key {
                origin: "http://192.168.0.10:3000".into(),
                workspace_id: "ws-1".into(),
                member_id: "mem-1".into(),
            },
            new_origin: "https://work.example.com".into(),
            slot: "slot-1".into(),
            legacy_unique: true,
            phase,
        }
    }

    fn temp_journal_path(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ws-mig-test-{}-{}", name, uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("temp dir");
        dir.join("address-migration.json")
    }

    #[test]
    fn crash_during_preparing_before_keychain_commit_rolls_back_leaving_one_original() {
        let path = temp_journal_path("rollback");
        let journal = sample_journal(MigrationPhase::Preparing);
        write_journal(&path, &journal).expect("write journal");

        let keychain = HashSet::from([journal.old_key.origin.clone()]);
        let mut aborted = false;
        let outcome = reconcile_journal(
            &path,
            |new_key, _| Ok(keychain.contains(&new_key.origin)),
            |_, _| panic!("must not delete old key on rollback"),
            |_| panic!("must not finalize on rollback"),
            |_| {
                aborted = true;
                Ok(())
            },
            |_| panic!("must not rewrite metadata on rollback"),
        )
        .expect("reconcile rollback");

        assert_eq!(outcome, RecoveryOutcome::RolledBack);
        assert!(aborted);
        assert_eq!(keychain.len(), 1);
        assert!(keychain.contains(&journal.old_key.origin));
        assert!(read_journal(&path).expect("read").is_none());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn crash_during_preparing_after_keychain_write_rolls_forward_leaving_one_migrated() {
        let path = temp_journal_path("rollforward-preparing");
        let journal = sample_journal(MigrationPhase::Preparing);
        write_journal(&path, &journal).expect("write journal");

        // Both old and new keys exist momentarily after crash right after writing new_key.
        let keychain = std::cell::RefCell::new(HashSet::from([
            journal.old_key.origin.clone(),
            journal.new_origin.clone(),
        ]));
        let mut finalized = false;
        let mut meta_updated = false;
        let outcome = reconcile_journal(
            &path,
            |new_key, _| Ok(keychain.borrow().contains(&new_key.origin)),
            |old_key, new_key| {
                assert_eq!(new_key, journal.new_key());
                keychain.borrow_mut().remove(&old_key.origin);
                Ok(())
            },
            |_| {
                finalized = true;
                Ok(())
            },
            |_| panic!("must not abort when new key is committed"),
            |_| {
                meta_updated = true;
                Ok(())
            },
        )
        .expect("reconcile rollforward");

        assert_eq!(outcome, RecoveryOutcome::RolledForward);
        assert!(finalized);
        assert!(meta_updated);
        assert_eq!(keychain.borrow().len(), 1);
        assert!(keychain.borrow().contains(&journal.new_origin));
        assert!(read_journal(&path).expect("read").is_none());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn crash_during_committed_after_old_deleted_rolls_forward_idempotently() {
        let path = temp_journal_path("rollforward-committed");
        let journal = sample_journal(MigrationPhase::Committed);
        write_journal(&path, &journal).expect("write journal");

        let mut keychain = HashSet::from([journal.new_origin.clone()]);
        let mut finalize_calls = 0;
        let outcome = reconcile_journal(
            &path,
            |_, _| panic!("Committed phase does not need check_new"),
            |old_key, new_key| {
                assert_eq!(new_key, journal.new_key());
                keychain.remove(&old_key.origin);
                Ok(())
            },
            |_| {
                finalize_calls += 1;
                Ok(())
            },
            |_| panic!("must not abort in Committed phase"),
            |_| Ok(()),
        )
        .expect("reconcile committed");

        assert_eq!(outcome, RecoveryOutcome::RolledForward);
        assert_eq!(finalize_calls, 1);
        assert_eq!(keychain.len(), 1);
        assert!(keychain.contains(&journal.new_origin));
        assert!(read_journal(&path).expect("read").is_none());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
