import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  type MarkdownBlockTransfer,
  markdownBlockDestinations,
  maskPrivateBlockLinks,
  rewriteMarkdownBlockLinks,
} from "@work-system/markdown/block-links";
import {
  relativeFilePath as relativeToDocument,
  resolveFile,
} from "@work-system/markdown/syntax";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { navigationCommands } from "@work-system/protocol/navigation";
import {
  pluginCommands,
  pluginCommitSha,
  pluginRefOrigin,
} from "@work-system/protocol/plugins";
import {
  projectCommands,
  relativeFilePath,
} from "@work-system/protocol/projects";
import { z } from "zod";
import { callCommand } from "../../api.ts";
import type { Session } from "../../feature";
import { fileUrl, parseFileLink } from "../../file-route.ts";
import { workspaceOrigin } from "../../registered-workspaces.ts";
import { createUuid } from "../../uuid.ts";
import { conversationLinkResolver } from "../conversations/conversation-link-resolver.ts";
import { localCommand } from "../local/client.ts";
import { fileLoc } from "../local/file-navigation.ts";

export const blockMime = "application/x-work-system-markdown-blocks";
const file = z.object({
  kind: z.literal("file"),
  projectId: z.string(),
  path: relativeFilePath,
  fileSource: z.enum(["local", "remote"]),
  ref: pluginCommitSha.optional(),
  refOrigin: pluginRefOrigin.optional(),
});
const thread = z.object({
  kind: z.literal("thread"),
  channelId: z.string(),
  projectId: z.string().optional(),
  parentThreadId: z.string().optional(),
});
const context = z.discriminatedUnion("kind", [file, thread]);
type Context = z.output<typeof context>;
export type BlockScope = { workspaceId: string; memberId: string };
export type FileBlockContext = z.output<typeof file> & { viewId: string };
type Destination = FileBlockContext | z.output<typeof thread>;
type Operation = "copy" | "drag";
const record = z.object({ id: z.uuid(), hash: z.string(), source: context });
function key(scope: BlockScope, operation: Operation) {
  return JSON.stringify([
    "markdown-blocks",
    workspaceOrigin(),
    scope.workspaceId,
    scope.memberId,
    operation,
  ]);
}
function digest(text: string) {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

// Keep only the latest receipt for each medium. The OS and the opaque plugin
// see an opaque nonce. The host stores the digest, never the clipboard body.
export function rememberBlocks(
  scope: BlockScope,
  source: Context,
  operation: Operation,
  id: string,
  text: string,
) {
  localStorage.setItem(
    key(scope, operation),
    JSON.stringify({ id, hash: digest(text), source: context.parse(source) }),
  );
}

async function accessible(
  place: Destination,
  writing: boolean,
  command: typeof callCommand,
) {
  if (place.kind === "file") {
    const status = await command(pluginCommands.viewStatus, {
      viewId: place.viewId,
    });
    return (
      status.state === "active" && (!writing || (status.writable && !place.ref))
    );
  }
  const channel = await command(conversationCommands.getChannel, {
    channelId: place.channelId,
  });
  if (
    channel.id !== place.channelId ||
    (channel.projectId ?? undefined) !== place.projectId ||
    (writing && !channel.canPost)
  )
    return false;
  if (!place.parentThreadId) return true;
  const { thread } = await command(conversationCommands.getThread, {
    threadId: place.parentThreadId,
  });
  return !thread.deletedAt && thread.channelId === channel.id;
}

// Closing the source frame ends its plugin grant, but a copy can outlive the
// frame. Recheck the original address under the receiving member's session.
async function readableSource(
  source: Context,
  scope: BlockScope,
  command: typeof callCommand,
  local: typeof localCommand,
) {
  if (source.kind === "thread") return accessible(source, false, command);
  const { projectId, path, ref, refOrigin } = source;
  if (ref && !refOrigin) return false;
  if (source.fileSource === "remote") {
    const { readable } = await command(navigationCommands.checkLocations, {
      locations: [{ kind: "file", projectId, path, ref, refOrigin }],
    });
    return readable[0] === true;
  }
  const { readable } = await command(navigationCommands.checkLocations, {
    locations: [
      { kind: "project", id: projectId },
      ...(refOrigin?.kind === "pull"
        ? [{ kind: "pull-request" as const, id: refOrigin.pullId }]
        : []),
    ],
  });
  if (
    readable.length !== (refOrigin?.kind === "pull" ? 2 : 1) ||
    !readable.every(Boolean)
  )
    return false;
  const info = await local("local.files.info", {
    projectId,
    path,
    ...(ref && { ref }),
    expectedMemberId: scope.memberId,
    expectedWorkspaceId: scope.workspaceId,
  });
  return z.object({ regular: z.boolean() }).parse(info).regular;
}

export async function readBlocks(
  scope: BlockScope,
  destination: Destination,
  operation: Operation,
  id: string,
  text: string,
  command = callCommand,
  local = localCommand,
) {
  const session = await command(accountCommands.getSession, {});
  if (
    session.workspace.id !== scope.workspaceId ||
    session.member.id !== scope.memberId ||
    !(await accessible(destination, true, command))
  )
    return "";
  let entry: z.output<typeof record> | undefined;
  try {
    entry = record.safeParse(
      JSON.parse(localStorage.getItem(key(scope, operation)) ?? "null"),
    ).data;
  } catch {
    // The OS clipboard can outlive the receipt in this registration.
  }
  const source =
    entry?.id === id && entry.hash === digest(text) ? entry.source : undefined;
  const origin = workspaceOrigin();
  const destinations = markdownBlockDestinations(text);
  const resolver = conversationLinkResolver({ origin, command });
  const privateUrls = new Set<string>();
  const signal = new AbortController().signal;
  for (const raw of destinations) {
    const conversation = resolver(raw);
    if (
      conversation &&
      (await conversation.resolve(signal).catch(() => undefined)) === undefined
    )
      privateUrls.add(raw);
  }
  const safeText = maskPrivateBlockLinks(text, privateUrls);
  let converted = safeText;
  try {
    if (
      source?.projectId &&
      (await readableSource(source, scope, command, local))
    ) {
      const project = await command(projectCommands.get, {
        projectId: source.projectId,
      });
      const from = source.kind === "file" ? source : undefined;
      const links = new Map<string, string>();
      for (const raw of destinations) {
        let reference = resolveFile(raw, { documentPath: from?.path });
        let ref = from?.ref,
          refOrigin = from?.refOrigin;
        if (
          !reference &&
          destination.kind === "file" &&
          destination.projectId === project.id
        ) {
          // A thread may already contain a canonical Work System file URL.
          // Rebase it only when the destination itself verifies that project and revision.
          try {
            const url = new URL(raw, origin);
            if (url.origin !== origin || url.username || url.password) continue;
            const link = parseFileLink(url);
            if (
              !link ||
              link.comments ||
              link.identifier !== project.identifier ||
              link.address.ref !== destination.ref
            )
              continue;
            reference = { path: link.address.path };
            ref = link.address.ref;
            refOrigin = link.address.refOrigin;
          } catch {
            continue;
          }
        }
        if (!reference || !relativeFilePath.safeParse(reference.path).success)
          continue;
        const hash = raw.indexOf("#");
        const fragment =
          hash < 0
            ? reference.line
              ? `#L${reference.line}`
              : ""
            : raw.slice(hash);
        if (
          destination.kind === "file" &&
          destination.projectId === project.id &&
          destination.ref === ref &&
          (refOrigin?.kind !== "pull" ||
            (destination.refOrigin?.kind === "pull" &&
              destination.refOrigin.pullId === refOrigin.pullId))
        ) {
          links.set(
            raw,
            relativeToDocument(reference.path, destination.path)
              .split("/")
              .map(encodeURIComponent)
              .join("/") + fragment,
          );
        } else {
          const url = fileUrl(
            fileLoc(project.id, reference.path, { ref, refOrigin }),
            project.identifier,
            origin,
          );
          if (url) {
            url.hash = fragment;
            links.set(raw, url.href);
          }
        }
      }
      converted = rewriteMarkdownBlockLinks(safeText, links);
    }
  } catch {
    // Source access can expire between copy and paste.
  }
  return (await accessible(destination, true, command)) ? converted : "";
}

function eventTransfer(event: ClipboardEvent | DragEvent) {
  return "clipboardData" in event ? event.clipboardData : event.dataTransfer;
}

export function threadBlockTransfer({
  session,
  command,
  channelId,
  projectId,
  parentThreadId,
}: {
  session: Session;
  command: typeof callCommand;
  channelId: string;
  projectId?: string;
  parentThreadId?: string;
}): MarkdownBlockTransfer {
  const scope = {
    workspaceId: session.workspace.id,
    memberId: session.member.id,
  };
  const place = {
    kind: "thread" as const,
    channelId,
    projectId,
    parentThreadId,
  };
  return {
    write(event, text) {
      if (
        !event.isTrusted ||
        !event.eventPhase ||
        !["copy", "dragstart"].includes(event.type) ||
        !text ||
        text.length > 1048576
      )
        return false;
      const data = eventTransfer(event);
      if (!data) return false;
      const id = createUuid();
      try {
        rememberBlocks(
          scope,
          place,
          event.type === "copy" ? "copy" : "drag",
          id,
          text,
        );
        data.setData("text/plain", text);
        data.setData(blockMime, id);
        return true;
      } catch {
        return false;
      }
    },
    read(event) {
      if (
        !event.isTrusted ||
        !event.eventPhase ||
        !["paste", "drop"].includes(event.type)
      )
        return;
      const data = eventTransfer(event);
      if (!data || data.files.length) return;
      const id = data.getData(blockMime),
        text = data.getData("text/plain");
      if (!z.uuid().safeParse(id).success || !text || text.length > 1048576)
        return;
      return readBlocks(
        scope,
        place,
        event.type === "paste" ? "copy" : "drag",
        id,
        text,
        command,
      );
    },
  };
}
