import type { ConversationLinkResolution } from "@work-system/markdown";
import { firstLine } from "@work-system/markdown/first-line";
import {
  type ConversationChannel,
  type ConversationThread,
  conversationCommands,
} from "@work-system/protocol/conversations";
import { navigationCommands } from "@work-system/protocol/navigation";
import { z } from "zod";
import type { callCommand } from "../../api.ts";
import type { ScreenLocation } from "../../feature";
import { browserLocation } from "../../location-url.ts";
import { isRecordingPlaceholder } from "./transcription/posts-title.ts";

export const PRIVATE_CONVERSATION_LABEL = "Private conversation";

export type ConversationLocation = { kind: "thread" | "channel"; id: string };

type OriginInput = string | readonly string[];

function normalizeOrigins(origin: OriginInput): string[] {
  const list = typeof origin === "string" ? [origin] : origin;
  const result: string[] = [];
  for (const item of list) {
    try {
      const normalized = new URL(item).origin;
      if (!result.includes(normalized)) result.push(normalized);
    } catch {
      /* ignore invalid origin */
    }
  }
  return result;
}

/** A cheap test before a posted body gets a link renderer. */
export function mayLinkConversation(source: string) {
  return (
    source.includes("thread://") ||
    source.includes("#/thread/") ||
    source.includes("#/channel/") ||
    source.includes("#/issue/") ||
    source.includes("#/pull-request/") ||
    source.includes("/threads/") ||
    source.includes("/tables/") ||
    source.includes("/entities/") ||
    source.includes("/data/") ||
    source.includes("/projects/") ||
    // The created-thread app directive shows its thread as a link (상세 기획 11).
    source.includes("::created-thread{")
  );
}

export function postedDataLocation(target: string, origin: OriginInput) {
  if (!target.includes("/tables/") && !target.includes("/entities/")) return;
  const origins = normalizeOrigins(origin);
  const primary = origins[0];
  if (!primary) return;
  let url: URL;
  try {
    url = new URL(target, primary);
  } catch {
    return;
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    !origins.includes(url.origin) ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith("/data/")
  )
    return;
  const location = browserLocation(url);
  if (
    location?.id &&
    (location.kind === "database-table" ||
      location.kind === "database-entity-row")
  )
    return { kind: location.kind, id: location.id };
}

/**
 * Parses an HTTP(S) Work System location address belonging to any of `origin`
 * (the active origin or A-63 1 cryptographically verified additional origins).
 */
export function workspaceLocation(
  target: string,
  origin: OriginInput,
): ScreenLocation | undefined {
  const origins = normalizeOrigins(origin);
  const primary = origins[0];
  if (!primary) return;
  let url: URL;
  try {
    url = target.startsWith("/") ? new URL(target, primary) : new URL(target);
  } catch {
    return;
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    !origins.includes(url.origin) ||
    url.username ||
    url.password
  )
    return;
  return browserLocation(url);
}

/**
 * Parses an HTTP(S) URL with a Work System location path on an unverified origin
 * so the desktop app can verify it on click via A-63 1 (0 credentials) before opening.
 */
export function candidateWorkspaceLocation(
  target: string,
  origin: OriginInput,
): { origin: string; location: ScreenLocation } | undefined {
  if (!/^https?:\/\//i.test(target)) return;
  const origins = normalizeOrigins(origin);
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return;
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    origins.includes(url.origin) ||
    url.username ||
    url.password
  )
    return;
  const location = browserLocation(url);
  return location ? { origin: url.origin, location } : undefined;
}

function decodedId(value: string | undefined) {
  try {
    return z.uuid().parse(decodeURIComponent(value ?? ""));
  } catch {
    return;
  }
}

/**
 * The conversation a link points to: a thread reference (01 T-10) or a thread
 * or channel location address of this workspace (02). Channels include DMs
 * and the self chat.
 */
export function conversationLocation(
  target: string,
  origin: OriginInput,
): ConversationLocation | undefined {
  const reference = /^thread:\/\/([^/?#]+)$/i.exec(target);
  if (reference) {
    const id = decodedId(reference[1]);
    return id ? { kind: "thread", id } : undefined;
  }
  const origins = normalizeOrigins(origin);
  const primary = origins[0];
  if (!primary) return;
  let url: URL;
  const relative = /^\/(?:threads\/|#\/(?:thread|channel)\/)/.test(target);
  try {
    url = relative ? new URL(target, primary) : new URL(target);
  } catch {
    return;
  }
  if (!origins.includes(url.origin) || url.username || url.password) return;
  const path = /^\/threads\/([^/]+)\/?$/.exec(url.pathname);
  const hash = /^#\/(thread|channel)\/([^/]+)$/.exec(url.hash);
  if (path && !url.hash) {
    const id = decodedId(path[1]);
    return id ? { kind: "thread", id } : undefined;
  }
  if (url.pathname === "/" && hash) {
    const id = decodedId(hash[2]);
    const kind = hash[1] === "channel" ? "channel" : "thread";
    return id ? { kind, id } : undefined;
  }
}

// The row link, chip, and paste resolver share the same immutable query result.
const firstLines = new WeakMap<ConversationThread, string>();

export function threadFirstLine(row: ConversationThread) {
  if (row.deletedAt || isRecordingPlaceholder(row)) return "";
  const cached = firstLines.get(row);
  if (cached !== undefined) return cached;
  const title = firstLine(row.body);
  firstLines.set(row, title);
  return title;
}

export function isDirectChannelType(type: ConversationChannel["type"]) {
  return type === "dm" || type === "group_dm" || type === "self";
}

/**
 * The host side of MarkdownFileContext.resolveConversationLink (01 T-10, D-44).
 * Inserts "Private conversation" fail-closed and only updates the label after
 * confirming the target is readable, not Private (nor under a Private ancestor),
 * and not in a DM, group DM, or self chat.
 */
export function conversationLinkResolver({
  origin,
  command,
  postedData = false,
}: {
  origin: OriginInput | (() => OriginInput);
  command: typeof callCommand;
  postedData?: boolean;
}) {
  return (target: string): ConversationLinkResolution | undefined => {
    const resolvedOrigin = typeof origin === "function" ? origin() : origin;
    const data = postedData && postedDataLocation(target, resolvedOrigin);
    if (data) {
      // The destination stays verbatim. Each reader resolves the visible chip.
      return {
        href: target,
        placeholder: data.kind === "database-table" ? "Table" : "Entity",
        resolve: async () => undefined,
      };
    }
    const location = conversationLocation(target, resolvedOrigin);
    if (!location) return;
    if (location.kind === "thread") {
      return {
        href: `thread://${location.id}`,
        placeholder: PRIVATE_CONVERSATION_LABEL,
        resolve: async (signal) => {
          const access = await command(
            navigationCommands.checkLocations,
            { locations: [location] },
            signal,
          );
          if (access.readable[0] !== true) return;
          const detail = await command(
            conversationCommands.getThread,
            { threadId: location.id },
            signal,
          );
          const { thread, ancestors } = detail;
          if (
            thread.deletedAt ||
            thread.isPrivate ||
            ancestors.some((ancestor) => ancestor.isPrivate)
          ) {
            return;
          }
          const channel = await command(
            conversationCommands.getChannel,
            { channelId: thread.channelId },
            signal,
          );
          if (isDirectChannelType(channel.type)) return;
          return threadFirstLine(thread) || "Thread";
        },
      };
    }
    return {
      href: target,
      placeholder: PRIVATE_CONVERSATION_LABEL,
      resolve: async (signal) => {
        const access = await command(
          navigationCommands.checkLocations,
          { locations: [location] },
          signal,
        );
        if (access.readable[0] !== true) return;
        const channel = await command(
          conversationCommands.getChannel,
          { channelId: location.id },
          signal,
        );
        if (isDirectChannelType(channel.type)) return;
        return null;
      },
    };
  };
}
