// Only fixed public reasons cross the IPC boundary. A runtime error may contain
// a local path, a server URL or other information about a saved account.
#[derive(serde::Serialize)]
#[serde(untagged)]
pub(crate) enum WorkspaceFailure {
    // Both editions use this sentinel to defer a non-interactive Keychain read.
    Deferred(&'static str),
    Open {
        code: &'static str,
        reason: &'static str,
    },
}

impl From<String> for WorkspaceFailure {
    fn from(error: String) -> Self {
        Self::from(error.as_str())
    }
}

impl From<&str> for WorkspaceFailure {
    fn from(error: &str) -> Self {
        let (code, reason) = match error {
            "unreachable" => ("unreachable", "Can't reach the server."),
            "server_timeout" => ("server_timeout", "The server took too long to respond."),
            "server_denied" => ("server_denied", "The server denied access."),
            "server_unavailable" => (
                "server_unavailable",
                "The server is temporarily unavailable.",
            ),
            "not_work_system" => ("not_work_system", "Couldn't read the server's response."),
            "Workspace switch in progress." | "A workspace switch is already in progress." => (
                "workspace_busy",
                "A workspace operation is already in progress.",
            ),
            crate::registrations::CREDENTIAL_UNAVAILABLE => (
                "registration_unavailable",
                crate::registrations::CREDENTIAL_UNAVAILABLE,
            ),
            "registration_locked" => return Self::Deferred("registration_locked"),
            crate::registrations::ACCESS_UNAVAILABLE => (
                "registration_locked",
                crate::registrations::ACCESS_UNAVAILABLE,
            ),
            "Workspace registration not found." => (
                "registration_missing",
                "This account is no longer saved on this Mac.",
            ),
            "Registration identity mismatch."
            | "Invalid registration data."
            | "Could not read the registration data." => (
                "registration_invalid",
                "Couldn't read the saved account on this Mac.",
            ),
            "Sign in to use the local runtime." => (
                "registration_check_failed",
                "Couldn't verify the saved session.",
            ),
            "Could not restore the workspace session." => (
                "session_restore_failed",
                "Couldn't restore the saved session.",
            ),
            "Could not start the bundled runtime."
            | "The runtime did not respond."
            | "Invalid runtime response." => (
                "runtime_failed",
                "The local runtime didn't start correctly.",
            ),
            super::SAVE_FAILED => (
                super::SAVE_FAILED,
                "Couldn't save your current tabs. Return to the workspace to check them.",
            ),
            _ => ("workspace_open_failed", ""),
        };
        Self::Open { code, reason }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_distinguish_denial_transport_and_contention_without_leaking_details() {
        for (input, code) in [
            ("server_denied", "server_denied"),
            ("unreachable", "unreachable"),
            (
                crate::registrations::CREDENTIAL_UNAVAILABLE,
                "registration_unavailable",
            ),
            ("server_timeout", "server_timeout"),
            ("not_work_system", "not_work_system"),
            ("Workspace switch in progress.", "workspace_busy"),
            (
                "A workspace switch is already in progress.",
                "workspace_busy",
            ),
            (
                crate::registrations::ACCESS_UNAVAILABLE,
                "registration_locked",
            ),
            ("Workspace registration not found.", "registration_missing"),
            ("Could not start the bundled runtime.", "runtime_failed"),
            ("workspace_save_failed", "workspace_save_failed"),
        ] {
            let failure = serde_json::json!(WorkspaceFailure::from(input));
            assert_eq!(failure["code"], code);
            assert!(failure["reason"].as_str().is_some_and(|s| !s.is_empty()));
        }
        let unknown = WorkspaceFailure::from("Unexpected error: /private/path?secret=hidden");
        assert_eq!(
            serde_json::json!(unknown),
            serde_json::json!({"code": "workspace_open_failed", "reason": ""})
        );
        assert_eq!(
            serde_json::json!(WorkspaceFailure::from("registration_locked")),
            "registration_locked"
        );
    }
}
