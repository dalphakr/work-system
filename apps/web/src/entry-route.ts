import { accountCommands } from "@work-system/protocol/account";
import { CommandError, callCommand } from "./api.ts";
import type { AuthRoute } from "./feature";
import { type FileEntry, resolveFileLink } from "./file-route.ts";
import type { ServerInfo } from "./release";

type EntrySession = ReturnType<typeof accountCommands.getSession.output.parse>;

export type EntryState =
  | { kind: "account"; route: AuthRoute; message?: string }
  | {
      kind: "ready";
      session: EntrySession;
      initialReadStamp?: string;
      file?: FileEntry;
    };

function accountToken(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    // Keep incomplete escapes intact so the server rejects the exact token
    // and the account screen offers recovery instead of a connection retry.
    return segment;
  }
}

export async function resolveEntry(
  path: string,
  signal: AbortSignal,
  getInfo: () => Promise<ServerInfo> = () =>
    callCommand(accountCommands.getInfo, {}, signal),
): Promise<EntryState> {
  const url = new URL(path, "http://localhost");
  const link = /^\/(invite|reset)\/([^/]+)\/?$/.exec(url.pathname);
  if (link?.[2]) {
    const token = accountToken(link[2]);
    return {
      kind: "account",
      route:
        link[1] === "reset"
          ? { kind: "reset", token }
          : { kind: "invite", token },
    };
  }
  // Both reads use the existing session cookie. Setup still takes precedence
  // over a failed session read, including when a new workspace has no Owner.
  const infoRequest = getInfo();
  const sessionRequest = callCommand(
    accountCommands.getSession,
    { includeReadStamp: true },
    signal,
  ).then(
    (session) => ({ session }),
    (error: unknown) => ({ error }),
  );
  const info = await infoRequest;
  if (info.setupRequired) return { kind: "account", route: { kind: "setup" } };
  try {
    const result = await sessionRequest;
    if ("error" in result) throw result.error;
    const { initialReadStamp, ...session } = result.session;
    if (info.workspaceModelRequired)
      return { kind: "account", route: { kind: "workspace-model", session } };
    const file = await resolveFileLink(url, signal);
    return {
      kind: "ready",
      session,
      ...(initialReadStamp && { initialReadStamp }),
      ...(file && { file }),
    };
  } catch (error) {
    if (error instanceof CommandError && error.code === "unauthenticated")
      return { kind: "account", route: { kind: "sign-in" } };
    throw error;
  }
}
