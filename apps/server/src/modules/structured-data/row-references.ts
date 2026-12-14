import { fixedRowSource } from "@work-system/db/fixed-row-source";
import { channelDirectory } from "@work-system/db/schema/channel-directory";
import { threadIssueDirectory } from "@work-system/db/schema/issue-pull-directory";
import { memberDirectory } from "@work-system/db/schema/member-directory";
import { projectDirectory } from "@work-system/db/schema/project-directory";
import {
  readableThreads,
  threadDirectory,
} from "@work-system/db/schema/thread-directory";
import { firstLine } from "@work-system/markdown/first-line";
import type {
  OriginalRowsPage,
  ProductCellReference,
} from "@work-system/protocol/rdb-structure";
import { eq, sql } from "drizzle-orm";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import type { CommandContext } from "../../registry.ts";

const kinds = {
  members: "member",
  projects: "project",
  channels: "channel",
  threads: "thread",
  issues: "issue",
} as const;
type Anchor = keyof typeof kinds;
const restricted = { state: "restricted" } as const;

async function targetLabels(
  ctx: CommandContext,
  anchor: Anchor,
  ids: string[],
  sessionId: string,
) {
  const found = new Map<string, ProductCellReference>();
  const kind = kinds[anchor];
  const visible = (id: string, label: string, avatarSrc?: string | null) =>
    found.set(id, {
      state: "visible",
      kind,
      id,
      label,
      ...(avatarSrc && { avatarSrc }),
    });
  // Bind and verify the directory used by this batch even when the source
  // table contained no signed columns itself. Never use an anchor as permission.
  await fixedRowSource(
    ctx.db,
    ctx.actor,
    sessionId,
    {
      schema: "work_system",
      table: anchor,
    },
    ctx.pluginSqlView,
  );
  if (anchor === "members") {
    const members = await ctx.db
      .select({
        id: memberDirectory.id,
        name: memberDirectory.name,
        photo: memberDirectory.avatarUrl,
      })
      .from(memberDirectory)
      .where(sql`${memberDirectory.id}=any(${sql.param(ids)}::text[])`);
    for (const m of members)
      if (m.id && m.name !== null) visible(m.id, m.name, m.photo);
  } else if (anchor === "projects" || anchor === "channels") {
    const source = anchor === "projects" ? projectDirectory : channelDirectory;
    const items = await ctx.db
      .select({ id: source.id, name: source.name })
      .from(source)
      .where(sql`${source.id}=any(${sql.param(ids)}::text[])`);
    for (const s of items) if (s.id && s.name !== null) visible(s.id, s.name);
  } else if (anchor === "threads") {
    // The public view supplies the masked body. Read only the id and tombstone
    // flag from its permission-filtered source for the deleted-thread marker.
    const items = await ctx.db
      .select({
        id: readableThreads.id,
        body: threadDirectory.body,
        deleted: readableThreads.deleted,
      })
      .from(readableThreads)
      .leftJoin(threadDirectory, eq(threadDirectory.id, readableThreads.id))
      .where(sql`${readableThreads.id}=any(${sql.param(ids)}::text[])`);
    for (const item of items) {
      if (!item.id) continue;
      if (item.deleted) found.set(item.id, { state: "deleted" });
      else if (item.body !== null) visible(item.id, firstLine(item.body));
    }
  } else {
    const issues = await ctx.db
      .select({
        id: threadIssueDirectory.id,
        key: threadIssueDirectory.key,
        title: threadIssueDirectory.title,
      })
      .from(threadIssueDirectory)
      .where(sql`${threadIssueDirectory.id}=any(${sql.param(ids)}::text[])`);
    const labels = await rewriteConversationLinksForPreview(
      ctx,
      issues.flatMap((i) => (i.title === null ? [] : [i.title])),
      ctx.pluginSqlView
        ? async ({ kind, id }) => {
            const target =
              kind === "thread" ? readableThreads : channelDirectory;
            return (await ctx.db.$count(target, eq(target.id, id))) > 0;
          }
        : undefined,
    );
    for (const issue of issues) {
      if (!issue.id || !issue.key || issue.title === null) continue;
      const preview = labels.get(issue.title);
      visible(
        issue.id,
        `${issue.key} ${preview === undefined ? issue.title : firstLine(preview, undefined, Number.POSITIVE_INFINITY)}`,
      );
    }
  }
  return found;
}

export async function attachRowReferences(
  ctx: CommandContext,
  oid: number,
  page: OriginalRowsPage,
  sessionId: string,
  branchColumns?: {
    finals?: ReadonlyMap<string, string>;
    dropped?: ReadonlySet<string>;
  },
) {
  if (!page.rows.length) return page;
  const anchors = await ctx.db.execute<{ column: string; anchor: Anchor }>(sql`
   select distinct a.attname as column,t.relname as anchor from pg_catalog.pg_constraint k
   join pg_catalog.pg_class t on t.oid=k.confrelid join pg_catalog.pg_namespace n on n.oid=t.relnamespace
   join pg_catalog.pg_attribute a on a.attrelid=k.conrelid and a.attnum=k.conkey[1]
   join pg_catalog.pg_attribute b on b.attrelid=k.confrelid and b.attnum=k.confkey[1]
   where k.conrelid=${oid}::oid and k.contype='f' and cardinality(k.conkey)=1 and cardinality(k.confkey)=1
     and n.nspname='work_system_ref' and t.relname in ('members','projects','channels','threads','issues') and b.attname='id'`);
  const resolved = branchColumns
    ? anchors
        .filter((a) => !branchColumns.dropped?.has(a.column))
        .map((a) => ({
          ...a,
          column: branchColumns.finals?.get(a.column) ?? a.column,
        }))
    : anchors;
  return attachProductReferenceColumns(ctx, resolved, page, sessionId);
}

export async function attachProductReferenceColumns<
  Page extends OriginalRowsPage,
>(
  ctx: CommandContext,
  anchors: readonly { column: string; anchor: Anchor }[],
  page: Page,
  sessionId: string,
): Promise<Page> {
  const batches = new Map<Anchor, Set<string>>();
  for (const a of anchors) {
    const ids = batches.get(a.anchor) ?? new Set<string>();
    for (const row of page.rows) {
      const id = row.values[a.column];
      if (typeof id === "string") ids.add(id);
    }
    batches.set(a.anchor, ids);
  }
  const labels = new Map<Anchor, Map<string, ProductCellReference>>();
  for (const [anchor, ids] of batches)
    if (ids.size)
      labels.set(anchor, await targetLabels(ctx, anchor, [...ids], sessionId));
  for (const row of page.rows) {
    const refs = new Map<string, ProductCellReference>();
    for (const a of anchors) {
      const id = row.values[a.column];
      if (typeof id === "string")
        refs.set(
          a.column,
          refs.has(a.column)
            ? restricted
            : (labels.get(a.anchor)?.get(id) ?? restricted),
        );
    }
    if (refs.size) row.references = Object.fromEntries(refs);
  }
  return page;
}
