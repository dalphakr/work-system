import type { Session } from "../../feature";

export function account(session: Session) {
  return {
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
  };
}
