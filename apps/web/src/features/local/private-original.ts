import { conversationCommands } from "@work-system/protocol/conversations";
import type { Session } from "../../feature";
import { localCommand } from "./client.ts";

function scope(session: Session, id: string) {
  return {
    id,
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
  };
}
export async function privateOriginal(session: Session, id: string) {
  return conversationCommands.attachment.output.parse(
    await localCommand("local.agent.attachment.get", scope(session, id)),
  );
}
export async function privateOriginalPart(
  session: Session,
  id: string,
  offset: number,
) {
  return conversationCommands.download.output.parse(
    await localCommand("local.agent.attachment.read", {
      ...scope(session, id),
      offset,
    }),
  );
}
