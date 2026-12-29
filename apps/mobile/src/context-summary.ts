import { contextCommands } from "@work-system/protocol/context";
import type { Channel, CommandOutput, Thread } from "./api";
import { type Caret, tokens } from "./composer-text";

export type ThreadSummary = CommandOutput<typeof contextCommands.getThread>;
export type SummaryPart = keyof ThreadSummary["summaries"];

// Older servers answer the summary request with the Agent's envelope too.
// Their generated preceding summary can contain the same private routing
// metadata. Only show a member's own Markdown or the summary-only format.
export function contextPart(
  data: ThreadSummary | undefined,
  part: SummaryPart,
) {
  const saved = data?.summaries[part];
  const unavailable =
    part === "preceding" && data?.preceding !== undefined && !saved?.editedBy;
  return { unavailable, saved: unavailable ? undefined : saved };
}

export function canEditSummary(
  channel: Pick<Channel, "joined" | "canPost" | "archived"> | undefined,
  data: ThreadSummary | undefined,
  part: SummaryPart,
) {
  const { saved } = contextPart(data, part);
  return (
    !!channel?.joined &&
    !!channel.canPost &&
    !channel.archived &&
    !!saved &&
    (part === "preceding" || !!saved.summary)
  );
}

type Reference = Caret & { source: string };
export type SummaryDraft = { text: string; references: Reference[] };

// A project link may arrive with literal spaces. CommonMark needs those
// escaped in its input. Remember the original by position, never by label.
export function summaryLinks(source: string) {
  const originals = new Map<number, string>();
  let extra = 0;
  const markdown = source.replace(
    /\[((?:\\.|[^\\[\]\r\n])*)\]\((\/projects\/[^/\s]+\/files\/[^()"\r\n]+)\)/gu,
    (raw: string, label: string, url: string, offset: number) => {
      if (!url.includes(" ")) return raw;
      const link = `[${label}](${url.replaceAll(" ", "%20")})`;
      originals.set(offset + extra, raw);
      extra += link.length - raw.length;
      return link;
    },
  );
  return { markdown, originals };
}

// The editor uses displayed UTF-16 offsets. Two people with the same name
// (or filenames on different branches) must keep separate destinations.
export function summaryDraft(markdown: string, origin: string): SummaryDraft {
  const references: Reference[] = [];
  const { markdown: source, originals } = summaryLinks(
    markdown.replace(/\r\n?/gu, "\n"),
  );
  let text = "";
  let at = 0;
  for (const token of tokens(source, origin)) {
    if (token.start < at) continue;
    text += source.slice(at, token.start);
    const start = text.length;
    text += token.label;
    references.push({
      start,
      end: text.length,
      source:
        originals.get(token.start) ?? source.slice(token.start, token.end),
    });
    at = token.end;
  }
  return { text: text + source.slice(at), references };
}

export function changeSummary(
  draft: SummaryDraft,
  text: string,
  anchor?: Caret,
): SummaryDraft {
  const old = draft.text;
  if (text === old) return draft;
  const delta = text.length - old.length;
  // Limit the common prefix and suffix to the actual selection when it
  // changed. Otherwise deleting either occurrence of "@Alex @Alex" can
  // silently relink the surviving label to the wrong member.
  let left = 0;
  const prefix = Math.min(anchor?.start ?? old.length, text.length);
  while (left < prefix && old[left] === text[left]) left++;
  let right = old.length;
  const suffix = Math.max(left, anchor?.end ?? 0, left - delta);
  while (right > suffix && old[right - 1] === text[right - 1 + delta]) right--;
  const references: Reference[] = [];
  for (const ref of draft.references) {
    if (ref.end <= left) references.push(ref);
    else if (ref.start >= right)
      references.push({
        ...ref,
        start: ref.start + delta,
        end: ref.end + delta,
      });
  }
  return { text, references };
}

export function summaryMarkdown({ text, references }: SummaryDraft) {
  let at = 0;
  let source = "";
  for (const ref of references) {
    source += text.slice(at, ref.start) + ref.source;
    at = ref.end;
  }
  return source + text.slice(at);
}

// The public Earlier material has its own explicit source list. A missing
// summary, absent bylines or a blank post alone say nothing about that list.
export function emptyEarlier(data: ThreadSummary | undefined) {
  const earlier = data?.summaries.preceding;
  return (
    data?.preceding === undefined &&
    earlier?.editedBy === null &&
    earlier.summary === "" &&
    earlier.sources?.length === 0 &&
    !earlier.bylines?.length &&
    earlier.changesSinceEdit === 0
  );
}

export function earlierSource(
  thread: Pick<Thread, "channelId" | "parentThreadId">,
  channel: Pick<Channel, "id" | "type" | "name">,
) {
  if (thread.parentThreadId !== null || channel.id !== thread.channelId) return;
  const name = channel.name.trim();
  if (!name) return;
  return {
    id: channel.id,
    label:
      channel.type === "workspace" || channel.type === "project"
        ? `# ${name}`
        : name,
  };
}

export function replySources<
  T extends Pick<
    Thread,
    "channelId" | "parentThreadId" | "deletedAt" | "isPrivate" | "type"
  >,
>(
  thread: Pick<Thread, "id" | "channelId"> & Partial<Pick<Thread, "isPrivate">>,
  replies: readonly T[],
) {
  return replies.filter(
    (reply) =>
      reply.isPrivate === !!thread.isPrivate &&
      !reply.deletedAt &&
      reply.type !== "activity" &&
      reply.parentThreadId === thread.id &&
      reply.channelId === thread.channelId,
  );
}

// Offsets describe the original Markdown, including blank lines and links.
// A partial or stale set of bylines must never misattribute a message.
export function writtenMessages(data: ThreadSummary | undefined) {
  const part = data?.summaries.preceding;
  if (!part?.bylines?.length || data?.preceding !== undefined || part.editedBy)
    return;
  const sources = new Set(part.sources);
  const items = [];
  let at = 0;
  for (const { threadId, author, postedAt, codeUnits } of part.bylines) {
    if (
      !sources.delete(threadId) ||
      !Number.isFinite(Date.parse(postedAt)) ||
      codeUnits < 1
    )
      return;
    if (at) {
      if (!part.summary.startsWith("\n\n", at)) return;
      at += 2;
    }
    const body = part.summary.slice(at, at + codeUnits);
    if (body.length !== codeUnits) return;
    at += codeUnits;
    items.push({ threadId, author, postedAt, body });
  }
  if (at !== part.summary.length) return;
  return items.sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
}

export function summaryRequest(
  threadId: string,
  part: SummaryPart,
  privateThread = false,
) {
  return {
    threadId,
    parts: [part],
    summariesOnly: true as const,
    ...(!privateThread && { excludePrivateThreads: true }),
  };
}

// The body the author posted is available through thread.get. The other
// top-level parts are Agent payloads, including on older workspaces.
export function summaryContent(
  data: ThreadSummary,
  part: SummaryPart,
  body: string,
) {
  const { saved, unavailable } = contextPart(data, part);
  return {
    saved,
    unavailable,
    original: part === "body" && !saved?.summary ? body : undefined,
  };
}

// The protocol counts trimmed Markdown in UTF-16 units, including every
// destination. Checking visible text alone lets overlong edits through.
export function validSummary(
  threadId: string,
  part: SummaryPart,
  summary: string,
) {
  return (
    !!summary.trim() &&
    contextCommands.editThread.input.safeParse({
      threadId,
      part,
      summary,
    }).success
  );
}

export const summarySections = [
  { value: "preceding", label: "Earlier", source: "its sources" },
  { value: "body", label: "Body", source: "the original post" },
  { value: "following", label: "Replies", source: "the replies" },
] as const;

export function summaryResetCopy(part: SummaryPart, own: boolean) {
  const section = summarySections.find((item) => item.value === part);
  if (!section) throw new Error("Unknown summary section.");
  const edits = own ? "Your edits" : "The edits";
  return {
    title: `Reset the ${section.label} summary?`,
    description: `${edits} will be discarded. The summary will be rebuilt from ${section.source}.`,
  };
}

type Access = Pick<Channel, "joined" | "canPost" | "archived">;
export type ContextAction =
  | { kind: "refresh" }
  | { kind: "save"; summary: string }
  | { kind: "reset"; updatedAt: string; editedBy: string };

export function permitsContextAction(
  channel: Access | undefined,
  data: ThreadSummary | undefined,
  part: SummaryPart,
  action: ContextAction,
) {
  if (!channel || !data) return false;
  const { saved, unavailable } = contextPart(data, part);
  if (unavailable) return false;
  if (action.kind === "refresh") return true;
  if (!canEditSummary(channel, data, part)) return false;
  if (action.kind === "save")
    return validSummary(data.threadId, part, action.summary);
  // The confirmation can stay open across a peer's edit.
  return (
    !!saved?.editedBy &&
    saved.editedBy === action.editedBy &&
    saved.updatedAt === action.updatedAt
  );
}

// An event or a refresh can replace the read model while a save is in
// flight. Only retire the exact revision submitted by this editor.
export async function saveSummaryDraft(
  draft: SummaryDraft,
  submit: (
    action: Extract<ContextAction, { kind: "save" }>,
  ) => Promise<boolean>,
  current: () => SummaryDraft | undefined,
) {
  const summary = summaryMarkdown(draft);
  if (!summary.trim() || current() !== draft) return false;
  const accepted = await submit({ kind: "save", summary });
  return accepted && current() === draft;
}
