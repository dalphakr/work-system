import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { SelectedFileMention } from "@work-system/protocol/conversations";
import {
  type FileAddress,
  type FileAnchor,
  fileCommentCommands,
} from "@work-system/protocol/file-comments";
import { pluginCommands } from "@work-system/protocol/plugins";
import { fileCommands } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError, callCommand } from "../../api.ts";
import type { Navigate, ScreenLocation, Session } from "../../feature";
import { createUuid } from "../../uuid.ts";
import { localCommand, tree } from "../local/client.ts";
import {
  originalCommentPath,
  resolveRenamedCommentPath,
} from "../local/file-comment-address.ts";
import { type PluginTarget, pluginLocation, pluginTarget } from "./location.ts";

const fileTarget = pluginTarget.refine(
  (t) =>
    t.entrypoint === "file" && !!t.projectId && !!t.filePath && !t.attachmentId,
);
export const pluginCommentOrigin = z.object({
  workspaceId: z.string(),
  memberId: z.string(),
  frameId: z.string(),
  target: fileTarget,
  checkout: z.string().nullable(),
});
export type PluginCommentOrigin = z.output<typeof pluginCommentOrigin>;
type Surface = {
  origin: PluginCommentOrigin;
  reveal: (threadId: string) => Promise<void>;
};
const surfaces = new Map<string, Surface>();
const quotes = new Map<
  string,
  { surface: Surface; viewId: string; anchor: FileAnchor }
>();
const promotingQuotes = new Map<
  string,
  {
    origin: PluginCommentOrigin;
    release: string;
    previousViewId: string;
    anchor: FileAnchor;
    finished: AbortController;
  }
>();

export function bindPluginQuote(
  key: string,
  origin: PluginCommentOrigin,
  viewId: string,
  anchor: FileAnchor,
  expandingRelease?: string,
) {
  const surface = surfaces.get(origin.frameId);
  if (!surface || !sameFile(surface.origin, origin))
    throw new CommandError("not_found", "File unavailable.", 404);
  for (const [previous, draft] of quotes)
    if (draft.surface === surface) quotes.delete(previous);
  if (expandingRelease) {
    promotingQuotes.set(key, {
      origin,
      release: expandingRelease,
      previousViewId: viewId,
      anchor,
      finished: new AbortController(),
    });
    if (promotingQuotes.size > 64)
      cancelQuoteExpansion(promotingQuotes.keys().next().value ?? "");
  } else quotes.set(key, { surface, viewId, anchor });
}

export function finishQuoteExpansion(
  key: string,
  origin: PluginCommentOrigin,
  release: string,
  viewId: string,
) {
  const draft = promotingQuotes.get(key);
  if (
    !draft ||
    surfaces.get(origin.frameId)?.origin !== origin ||
    draft.previousViewId === viewId ||
    draft.release !== release ||
    !sameFile(draft.origin, origin)
  )
    return;
  bindPluginQuote(key, origin, viewId, draft.anchor);
  cancelQuoteExpansion(key);
}

export function cancelQuoteExpansion(key: string) {
  const draft = promotingQuotes.get(key);
  promotingQuotes.delete(key);
  draft?.finished.abort();
}

export async function commitPluginQuote(
  key: string,
  session: Session,
  file: FileAddress,
  input: {
    requestId: string;
    body: string;
    isPrivate: boolean;
    file_mentions?: SelectedFileMention[];
  },
  signal: AbortSignal,
) {
  // The Drawer composer can receive Send before the adjacent File finishes opening.
  const expanding = promotingQuotes.get(key);
  if (expanding) {
    const ready = AbortSignal.any([
      signal,
      expanding.finished.signal,
      AbortSignal.timeout(10_000),
    ]);
    if (!ready.aborted)
      await new Promise<void>((resolve) =>
        ready.addEventListener("abort", () => resolve(), { once: true }),
      );
    signal.throwIfAborted();
  }
  const draft = quotes.get(key);
  if (!draft)
    throw new CommandError(
      "not_found",
      "Open the original file to comment.",
      404,
    );
  const { origin } = draft.surface;
  const current = () =>
    quotes.get(key) === draft &&
    surfaces.get(origin.frameId) === draft.surface &&
    origin.workspaceId === session.workspace.id &&
    origin.memberId === session.member.id &&
    origin.target.projectId === file.projectId &&
    origin.target.filePath === file.path;
  if (
    !current() ||
    (await checkoutStamp(origin.target, session.member.id)) !== origin.checkout
  )
    throw new CommandError("not_found", "File unavailable.", 404);
  const { viewId, anchor } = draft;
  const status = await callCommand(
    pluginCommands.viewStatus,
    { viewId },
    signal,
  );
  signal.throwIfAborted();
  if (!current() || status.state !== "active" || !status.canComment)
    throw new CommandError("forbidden", "Commenting is unavailable.", 403);
  const row = await callCommand(
    pluginCommands.commentsCreate,
    { viewId, anchor, ...input },
    signal,
  );
  return row;
}
const pending = new Map<
  string,
  { origin: PluginCommentOrigin; threadId: string }
>();

export async function checkoutStamp(
  target: PluginTarget,
  memberId: string,
  workspaceId?: string,
) {
  if (target.fileSource !== "local" || target.ref) return null;
  const { folderPath, branch } = z
    .object({ folderPath: z.string().min(1), branch: z.string().min(1) })
    .parse(
      await localCommand("local.getStatus", {
        checkoutOnly: true,
        projectId: target.projectId,
        expectedMemberId: memberId,
        expectedWorkspaceId: workspaceId,
      }),
    );
  return bytesToHex(
    sha256(new TextEncoder().encode(JSON.stringify([folderPath, branch]))),
  );
}

export async function workingCopyCommentAddress(
  file: FileAddress,
  memberId: string,
  workspaceId: string,
  signal: AbortSignal,
) {
  const listing = tree.parse(
    await localCommand("local.files.listTree", {
      projectId: file.projectId,
      expectedMemberId: memberId,
      expectedWorkspaceId: workspaceId,
    }),
  );
  signal.throwIfAborted();
  const original = originalCommentPath(listing, file.path);
  if (!original) return file;
  return resolveRenamedCommentPath(
    file,
    original,
    (address) => callCommand(fileCommentCommands.get, address, signal),
    async () =>
      (
        await callCommand(
          fileCommands.listTree,
          { projectId: file.projectId },
          signal,
        )
      ).paths,
  );
}

export function registerCommentFrame(
  origin: PluginCommentOrigin,
  reveal: Surface["reveal"],
) {
  const entry = { origin, reveal };
  surfaces.set(origin.frameId, entry);
  return () => {
    if (surfaces.get(origin.frameId) === entry) surfaces.delete(origin.frameId);
    for (const [key, draft] of quotes)
      if (draft.surface === entry) quotes.delete(key);
  };
}

export function commentsDrawer(
  origin: PluginCommentOrigin,
  quoteKey?: string,
): ScreenLocation {
  return {
    kind: "fileComments",
    id: JSON.stringify({
      projectId: origin.target.projectId,
      path: origin.target.filePath,
      pluginOrigin: origin,
      ...(quoteKey && { quoteKey }),
    }),
    title: "Comments",
  };
}

function sameFile(a: PluginCommentOrigin, b: PluginCommentOrigin) {
  return (
    a.memberId === b.memberId &&
    a.workspaceId === b.workspaceId &&
    a.checkout === b.checkout &&
    pluginLocation(a.target).id === pluginLocation(b.target).id
  );
}

/** The file Drawer calls this only for a quote that originated in a plugin File. */
export async function openPluginCommentQuote(
  value: unknown,
  file: { projectId: string; path: string },
  threadId: string,
  session: Session,
  navigate: Navigate,
  signal: AbortSignal,
) {
  const origin = pluginCommentOrigin.parse(value);
  const { target } = origin;
  if (
    origin.workspaceId !== session.workspace.id ||
    origin.memberId !== session.member.id ||
    target.projectId !== file.projectId ||
    target.filePath !== file.path
  )
    return;
  const address =
    target.fileSource === "local" && !target.ref
      ? await workingCopyCommentAddress(
          file,
          origin.memberId,
          origin.workspaceId,
          signal,
        )
      : file;
  const { anchors } = await callCommand(
    fileCommentCommands.get,
    address,
    signal,
  );
  if (!anchors.some((a) => a.threadId === threadId)) return;
  if (
    (await checkoutStamp(target, origin.memberId, origin.workspaceId)) !==
    origin.checkout
  )
    return;
  signal.throwIfAborted();
  if (target.fileSource === "local" && !target.ref) {
    await localCommand("local.files.info", {
      ...file,
      expectedMemberId: origin.memberId,
      expectedWorkspaceId: origin.workspaceId,
    });
  } else {
    const check = (kind: "file" | "folder") =>
      callCommand(
        pluginCommands.resolveProjectFile,
        {
          projectId: file.projectId,
          filePath: file.path,
          ref: target.ref,
          refOrigin: target.refOrigin,
          kind,
        },
        signal,
      );
    if (!(await check("folder")).viewer && !(await check("file")).viewer)
      return;
  }
  signal.throwIfAborted();
  const live = surfaces.get(origin.frameId);
  if (live && sameFile(origin, live.origin)) {
    await live.reveal(threadId);
    return;
  }
  const ticket = createUuid();
  pending.set(ticket, { origin, threadId });
  if (pending.size > 64) pending.delete(pending.keys().next().value ?? "");
  navigate(
    {
      ...pluginLocation(target, file.path.split("/").at(-1)),
      id: JSON.stringify({ ...target, commentJump: ticket }),
    },
    { target: "current" },
  );
}

export function commentJump(location: ScreenLocation) {
  if (!location.id) return;
  try {
    return z
      .object({ commentJump: z.string() })
      .safeParse(JSON.parse(location.id)).data?.commentJump;
  } catch {
    return;
  }
}

export function takeCommentJump(ticket: string, origin: PluginCommentOrigin) {
  const request = pending.get(ticket);
  if (!request || !sameFile(request.origin, origin)) return;
  pending.delete(ticket);
  return request.threadId;
}
