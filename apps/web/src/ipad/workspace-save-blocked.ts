// An editor has retained changes that must be resolved in the current
// workspace. Do not treat this as a missing workspace or a transport error.
export class WorkspaceSaveBlocked extends Error {
  readonly code = "unsaved_files";
  constructor() {
    super(
      "Resolve the unsaved changes in your open files before changing workspaces.",
    );
    this.name = "WorkspaceSaveBlocked";
  }
}
