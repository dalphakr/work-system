import { accountCommands } from "@work-system/protocol/account";
import { CommandError } from "../../api";
import type { Session } from "../../feature";

export const commands = accountCommands;
export type Identity = Session;
export type Invitation = ReturnType<typeof commands.getInvite.output.parse>;
export type Member = Identity["member"];

export function isErrorCode(error: unknown, code: string) {
  return error instanceof CommandError && error.code === code;
}

export function accountKey(session: Session) {
  return ["account", session.workspace.id, session.member.id] as const;
}
