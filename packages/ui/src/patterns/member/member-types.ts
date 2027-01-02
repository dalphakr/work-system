/** Workspace role (P-034). */
export type WorkspaceRole = "owner" | "admin" | "member";

export interface WorkspaceMember {
  id: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  /** False after Deactivate (A-42). */
  active: boolean;
  /** Only reported for deactivated members who still own projects. */
  needsOwnerTransfer?: boolean;
  avatarUrl?: string;
}

export const roleLabels: Record<WorkspaceRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

/** What the viewer can do to a member from the profile, the row menu, or the right-click menu. */
export type MemberAction =
  | "view-profile"
  | "copy-email"
  | "message"
  | "edit-profile"
  | "set-role-admin"
  | "set-role-member"
  | "create-reset-link"
  | "transfer-ownership"
  | "deactivate"
  | "reassign"
  | "reactivate";

export interface MemberPermissions {
  /** Message. Opens a DM in flow 2. */
  message: boolean;
  /** Change role submenu (A-41). */
  changeRole: boolean;
  /** Create password reset link (A-52). */
  resetLink: boolean;
  /** Transfer ownership (A-44). */
  transferOwnership: boolean;
  /** Deactivate or Reactivate, whichever fits the member's state (A-42, A-43). */
  changeStatus: boolean;
  reassign: boolean;
}

/** Menu items the viewer gets for a member, following A-41 to A-44 and A-52. Items without permission are left out (S-92). */
export function memberPermissions(
  viewer: { id: string; role: WorkspaceRole },
  member: WorkspaceMember,
): MemberPermissions {
  const isSelf = viewer.id === member.id;
  const isOwner = viewer.role === "owner";
  const manages =
    !isSelf &&
    member.role !== "owner" &&
    (isOwner || (viewer.role === "admin" && member.role === "member"));
  const changeRole = isOwner && manages;
  return {
    message: !isSelf && member.active,
    changeRole,
    resetLink: manages,
    transferOwnership: changeRole && member.active,
    changeStatus: manages,
    reassign: manages && !member.active && member.needsOwnerTransfer === true,
  };
}
