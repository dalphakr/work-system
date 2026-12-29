export type BranchSaveScope = {
  workspaceId: string;
  memberId: string;
  projectId: string;
};

type OpenFile = {
  scope: BranchSaveScope;
  save: (reason?: "workspace") => Promise<boolean>;
  settled?: () => boolean;
};

const openFiles = new Set<OpenFile>();

/** Register a mounted working copy. The host resolves after its latest edit is on disk. */
export function registerBranchSave(
  scope: BranchSaveScope,
  save: OpenFile["save"],
  settled?: OpenFile["settled"],
): () => void {
  const file = { scope, save, settled };
  openFiles.add(file);
  return () => {
    openFiles.delete(file);
  };
}

export async function saveBeforeBranchSwitch(
  scope: BranchSaveScope,
): Promise<void> {
  const files = [...openFiles].filter(
    ({ scope: other }) =>
      other.projectId === scope.projectId &&
      other.workspaceId === scope.workspaceId &&
      other.memberId === scope.memberId,
  );
  for (const file of files) {
    if (!(await file.save()))
      throw new Error(
        "Resolve the unsaved changes in your open files before switching branches.",
      );
  }
}

// A workspace transition releases every project in the outgoing account.
// A tab replaced during a flush, or edited while another tab saves, has
// not acknowledged this transition. Leave the current registration intact.
export async function saveBeforeWorkspaceChange(
  account: Pick<BranchSaveScope, "workspaceId" | "memberId"> | undefined,
): Promise<boolean> {
  if (!account) return openFiles.size === 0;
  const registered = () =>
    [...openFiles].filter(
      ({ scope }) =>
        scope.workspaceId === account.workspaceId &&
        scope.memberId === account.memberId,
    );
  const files = registered();
  for (const file of files) {
    if (!openFiles.has(file) || !(await file.save("workspace"))) return false;
  }
  return (
    registered().length === files.length &&
    files.every((file) => openFiles.has(file) && (file.settled?.() ?? true))
  );
}
