//! Keeps the reason a launch failed in a file the user can send,
//! because an app opened from Finder has no visible stderr.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const FILE: &str = "launch-errors.log";
const PREVIOUS: &str = "launch-errors.log.1";
// One previous file is kept, so the log never grows past about twice this size.
const MAX_BYTES: u64 = 256 * 1024;
const MAX_DETAIL_CHARS: usize = 4000;
const SECRET_KEYS: [&str; 10] = [
    "token",
    "secret",
    "password",
    "passwd",
    "cookie",
    "authorization",
    "bearer",
    "apikey",
    "api_key",
    "credential",
];
const MASK: &str = "[redacted]";

/// Appends one line for a failed launch. Writing is best effort: a failure here
/// must not stop the alert that tells the user what happened.
pub fn append(dir: &Path, name: &str, detail: &str) {
    let line = format!(
        "{} {name} couldn't open: {}\n",
        utc_now(),
        redact(&truncate(detail))
    );
    if let Err(error) = write(dir, &line) {
        eprintln!("Couldn't write the launch log: {error}");
    }
}

fn write(dir: &Path, line: &str) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let path = dir.join(FILE);
    if fs::metadata(&path).is_ok_and(|meta| meta.len() >= MAX_BYTES) {
        fs::rename(&path, dir.join(PREVIOUS))?;
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?
        .write_all(line.as_bytes())
}

fn truncate(detail: &str) -> String {
    let one_line = detail.replace(['\n', '\r'], " ");
    match one_line.char_indices().nth(MAX_DETAIL_CHARS) {
        Some((end, _)) => format!("{}…", &one_line[..end]),
        None => one_line,
    }
}

/// Hides values that follow a secret-looking key and long opaque strings, keeping paths readable.
fn redact(text: &str) -> String {
    let mut hide_next = false;
    let mut words = Vec::new();
    for word in text.split(' ') {
        let lower = word.to_ascii_lowercase();
        if hide_next && !word.is_empty() {
            // "Authorization: Bearer <token>" hides the token after the scheme.
            if lower == "bearer" {
                words.push(word.to_string());
            } else {
                words.push(MASK.to_string());
                hide_next = false;
            }
            continue;
        }
        let names_secret = SECRET_KEYS.iter().any(|key| lower.contains(key));
        if let Some((key, _)) = word.split_once(['=', ':']).filter(|_| names_secret) {
            let separator = &word[key.len()..key.len() + 1];
            if word.len() > key.len() + 1 {
                words.push(format!("{key}{separator}{MASK}"));
            } else {
                words.push(word.to_string());
                hide_next = true;
            }
            continue;
        }
        hide_next = names_secret && lower.trim_end_matches(':') == "bearer";
        words.push(
            word.split('/')
                .map(|part| if opaque(part) { MASK } else { part })
                .collect::<Vec<_>>()
                .join("/"),
        );
    }
    words.join(" ")
}

fn opaque(part: &str) -> bool {
    part.len() >= 32
        && part
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.+=".contains(c))
        && part.chars().any(|c| c.is_ascii_digit())
        && part.chars().any(|c| c.is_ascii_alphabetic())
}

fn utc_now() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    utc(seconds)
}

/// Formats Unix seconds as UTC ISO 8601 (days-to-civil conversion by Howard Hinnant).
fn utc(seconds: u64) -> String {
    let days = (seconds / 86_400) as i64;
    let time = seconds % 86_400;
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        time / 3600,
        time % 3600 / 60,
        time % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_secrets_and_keeps_paths() {
        let detail = "failed token=abc123 password: hunter2 Authorization: Bearer xyz cookie=ws_session=1 at /Users/a/Library/server/serve.lock id 4f9c2a7e1b3d4c5e6f708192a3b4c5d6e7f8";
        assert_eq!(
            redact(detail),
            "failed token=[redacted] password: [redacted] Authorization: Bearer [redacted] cookie=[redacted] at /Users/a/Library/server/serve.lock id [redacted]"
        );
    }

    #[test]
    fn rotates_and_keeps_one_previous_file() {
        let dir = std::env::temp_dir().join(format!("ws-launch-log-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(FILE), vec![b'x'; MAX_BYTES as usize]).unwrap();
        append(&dir, "Work System Server", "first\nline");
        append(&dir, "Work System Server", "second");
        let current = fs::read_to_string(dir.join(FILE)).unwrap();
        assert_eq!(current.lines().count(), 2);
        assert!(current.contains("Work System Server couldn't open: first line"));
        assert_eq!(fs::metadata(dir.join(PREVIOUS)).unwrap().len(), MAX_BYTES);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn formats_utc_and_caps_long_detail() {
        assert_eq!(utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc(1_796_369_445), "2026-12-04T07:30:45Z");
        assert_eq!(
            truncate(&"a".repeat(5000)).chars().count(),
            MAX_DETAIL_CHARS + 1
        );
    }
}
