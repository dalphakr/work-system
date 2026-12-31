import { createHash } from "node:crypto";
import { type Database, lockTarget, type Transaction } from "@work-system/db";
import { threads } from "@work-system/db/schema/conversations";
import { threadBodyParts } from "@work-system/db/schema/thread-directory";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import {
  type Conversation,
  conversationSpans,
} from "./conversation-link-spans.ts";

type Part = {
  start: number;
  length: number;
  kind?: Conversation["kind"];
  id?: string;
  hidden?: string;
};

// PostgreSQL substr counts Unicode characters. mdast positions index UTF-16 units.
function pieces(body: string): Part[] {
  const found = new Map<string, Conversation>();
  const spans = conversationSpans(body, found).sort(
    (a, b) => a.start - b.start,
  );
  if (!spans.length) return [];
  const result: Part[] = [];
  let offset = 0,
    start = 0;
  function append(end: number, target?: Conversation, hidden?: string) {
    if (end === offset) return;
    const length = Array.from(body.slice(offset, end)).length;
    result.push(
      target
        ? {
            start,
            length,
            ...target,
            id: target.id.includes("\0") ? "" : target.id,
            hidden,
          }
        : { start, length },
    );
    offset = end;
    start += length;
  }
  for (const span of spans) {
    append(span.start);
    if (span.kind === "definition") append(span.end, span.target, "");
    else {
      const target = found.get(span.key);
      if (!target) throw Error("Missing parsed conversation target.");
      // Expanding hidden references also removes a potentially identifying
      // reference label. Visible links and their definitions stay byte-exact.
      const address = span.url
        .replaceAll("\\", "%5C")
        .replaceAll("<", "%3C")
        .replaceAll(">", "%3E");
      append(span.end, target, `[Private conversation](<${address}>)`);
    }
  }
  append(body.length);
  return result;
}

function bodyIndex(id: string, body: string) {
  return {
    threadId: id,
    bodyHash: createHash("sha256").update(body).digest("hex"),
    parts: pieces(body),
  };
}

// Newly inserted posts cannot have an earlier index. Build their SQL link
// masks in the same bounded batch as the native replies.
export async function indexNewThreadBodies(
  tx: Transaction,
  posts: readonly { id: string; body: string }[],
) {
  const rows = posts
    .filter(({ body }) => body.includes("["))
    .map(({ id, body }) => bodyIndex(id, body));
  if (rows.length) await tx.insert(threadBodyParts).values(rows);
}

export async function indexThreadBody(
  tx: Transaction,
  id: string,
  body: string,
) {
  if (!body.includes("[")) return;
  const { bodyHash, parts } = bodyIndex(id, body);
  await tx
    .insert(threadBodyParts)
    .values({ threadId: id, bodyHash, parts })
    .onConflictDoUpdate({
      target: threadBodyParts.threadId,
      set: { bodyHash, parts },
      setWhere: sql`${threadBodyParts.bodyHash} <> ${bodyHash}`,
    });
}

// Old installations can have Markdown without offsets. Lock the current
// post before parsing it so an edit on another server always wins in order.
export async function backfillThreadBodies(db: Database) {
  let after: string | undefined;
  const pending = and(
    isNull(threads.deletedAt),
    sql`strpos(${threads.body},'[')>0`,
    isNull(threadBodyParts.threadId),
  );
  for (;;) {
    const batch: { id: string }[] = await db
      .select({ id: threads.id })
      .from(threads)
      .leftJoin(threadBodyParts, eq(threadBodyParts.threadId, threads.id))
      .where(
        and(pending, after === undefined ? undefined : gt(threads.id, after)),
      )
      .orderBy(asc(threads.id))
      .limit(100);
    if (!batch.length) return;
    for (const { id } of batch) {
      await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ body: threads.body })
          .from(threads)
          .leftJoin(threadBodyParts, eq(threadBodyParts.threadId, threads.id))
          .where(and(pending, eq(threads.id, id)))
          .for("update", { of: lockTarget(threads) });
        if (current) await indexThreadBody(tx, id, current.body);
      });
      after = id;
    }
  }
}
