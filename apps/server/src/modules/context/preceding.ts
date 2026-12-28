import { createHash } from "node:crypto";
import { threadContexts } from "@work-system/db/schema/context";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { CommandContext } from "../../registry.js";

// 04 8-14: the earlier context is stored with the pieces it was built from, so
// an edited copy can report what changed in those pieces afterwards.
export type PrecedingPiece = { text: string; ids: string[]; kind: string };
export type PrecedingSource = { key: string; ids: string[]; hash: string };
export type EditedPreceding = {
  threadId: string;
  text: string;
  sources: PrecedingSource[];
  editedBy: string;
  updatedAt: Date;
};

export function precedingSources(pieces: PrecedingPiece[]): PrecedingSource[] {
  return pieces.map((p) => ({
    key: `${p.kind}:${p.ids.join(",")}`,
    ids: p.ids,
    hash: createHash("sha256").update(p.text).digest("hex"),
  }));
}

// Pieces that appeared or changed since the edit, and sources that disappeared.
export function changesSinceEdit(
  saved: PrecedingSource[],
  current: PrecedingPiece[],
) {
  const before = new Map(saved.map((s) => [s.key, s.hash]));
  const now = precedingSources(current);
  const changed: PrecedingPiece[] = [];
  now.forEach((source, index) => {
    const piece = current[index];
    if (piece && before.get(source.key) !== source.hash) changed.push(piece);
  });
  const keys = new Set(now.map((s) => s.key));
  return { changed, removed: saved.filter((s) => !keys.has(s.key)) };
}

export const changeCount = (changes: ReturnType<typeof changesSinceEdit>) =>
  changes.changed.length + changes.removed.length;

export function renderChanges(changes: ReturnType<typeof changesSinceEdit>) {
  if (!changeCount(changes)) return "";
  const lines = [
    ...changes.changed.map((p) => p.text),
    ...changes.removed.map((s) => `<removed ids="${s.ids.join(" ")}" />`),
  ];
  return `<changed_after_edit>\n${lines.join("\n")}\n</changed_after_edit>`;
}

export async function editedPreceding(
  ctx: CommandContext,
  threadIds: string[],
): Promise<Map<string, EditedPreceding>> {
  if (!threadIds.length) return new Map();
  const rows = await ctx.db
    .select({
      threadId: threadContexts.threadId,
      text: threadContexts.preceding,
      sources: threadContexts.precedingSources,
      editedBy: threadContexts.precedingEditedBy,
      updatedAt: threadContexts.precedingUpdatedAt,
    })
    .from(threadContexts)
    .where(
      and(
        inArray(threadContexts.threadId, threadIds),
        isNotNull(threadContexts.precedingEditedBy),
      ),
    );
  const result = new Map<string, EditedPreceding>();
  for (const row of rows)
    if (row.text !== null && row.editedBy && row.updatedAt)
      result.set(row.threadId, {
        threadId: row.threadId,
        text: row.text,
        sources: row.sources,
        editedBy: row.editedBy,
        updatedAt: row.updatedAt,
      });
  return result;
}

// Saves the automatically built earlier context when its sources changed (8-14, 2).
export async function rememberPreceding(
  ctx: CommandContext,
  threadId: string,
  pieces: PrecedingPiece[],
  markdown: string,
) {
  const sources = precedingSources(pieces);
  const [saved] = await ctx.db
    .select({
      sources: threadContexts.precedingSources,
      builtAt: threadContexts.precedingBuiltAt,
      editedBy: threadContexts.precedingEditedBy,
    })
    .from(threadContexts)
    .where(eq(threadContexts.threadId, threadId));
  if (
    saved?.editedBy ||
    (saved?.builtAt &&
      JSON.stringify(saved.sources) === JSON.stringify(sources))
  )
    return saved?.builtAt ?? null;
  const values = {
    preceding: markdown,
    precedingSources: sources,
    precedingBuiltAt: new Date(),
  };
  await ctx.db
    .insert(threadContexts)
    .values({ threadId, ...values })
    .onConflictDoUpdate({
      target: threadContexts.threadId,
      set: values,
      setWhere: isNull(threadContexts.precedingEditedBy),
    });
  return values.precedingBuiltAt;
}
