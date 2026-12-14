export type BranchSaveScope = {
  workspaceId: string;
  memberId: string;
  projectId: string;
};

type OpenFile = {
  scope: BranchSaveScope;
  save: () => Promise<boolean>;
};

const openFiles = new Set<OpenFile>();

/** Register a mounted working copy. The host resolves after its latest edit is on disk. */
export function registerBranchSave(
  scope: BranchSaveScope,
  save: OpenFile["save"],
): () => void {
  const file = { scope, save };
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
