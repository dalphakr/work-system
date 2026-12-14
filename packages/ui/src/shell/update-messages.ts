export const updateProgress = {
  downloading: "Downloading update…",
  "backing-up": "Backing up workspace…",
  "checking-update": "Checking update…",
};

export interface BackupFailure {
  failureStage?: "backup" | "preflight";
  failureReason?: string;
}

export function backupFailureTitle(stage: BackupFailure["failureStage"]) {
  return stage === "preflight"
    ? "Couldn't start the new version."
    : "Couldn't back up the workspace.";
}
