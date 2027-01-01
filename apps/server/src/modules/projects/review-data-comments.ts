import { isDeepStrictEqual } from "node:util";
import { threads } from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullReviews,
} from "@work-system/db/schema/data-pulls";
import { dataChange } from "@work-system/protocol/data-pulls";
import {
  isRowChange,
  type RowChange,
} from "@work-system/protocol/fold-row-change";
import type { pullCommands } from "@work-system/protocol/projects";
import { savedDataComment } from "@work-system/protocol/review-data-comments";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { sharedLinkOrigin } from "../../public-origin.ts";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { visibleDataReview, visiblePost } from "../conversations/access.ts";
import { postThread } from "../conversations/threads.ts";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import { withExternalCatalogRead } from "../structured-data/external-rdb.ts";
import {
  isNewTable,
  matchesCreatedTable,
  parseNewTable,
} from "./data-pull-table-create.ts";
import { externalPullAccess } from "./pull-rdb-access.ts";
import { dataCommentFooter } from "./review-data-footer.ts";

type Review = Pick<
  z.output<typeof pullCommands.review.input>,
  "pullId" | "expectedDataVersion" | "dataComments"
>;
type Comment = Omit<z.output<typeof savedDataComment>, "threadId">;
const inaccessible = () =>
  new CommandError(
    "not_found",
    "Database not found or you don't have access.",
    404,
  );
const invalid = () =>
  new CommandError(
    "invalid_input",
    "Choose a changed row identified by its primary key.",
  );
const changed = () =>
  new CommandError(
    "pull_request_changed",
    "The pull request has changed.",
    409,
  );
function snapshot(r: RowChange, column?: string) {
  const cells =
    r.op === "delete"
      ? r.before
      : r.op === "update"
        ? { ...r.before, ...r.after }
        : r.after;
  if (column !== undefined && !Object.hasOwn(cells, column)) return undefined;
  return r.op === "delete"
    ? null
    : column === undefined
      ? cells
      : cells[column];
}

export function commentContext(
  anchor: Comment["data_anchor"],
  change: RowChange | undefined,
  pullId: string,
  version: number,
  reviewVersion: number,
) {
  if (
    !change ||
    change.id !== anchor.changeId ||
    change.rdbId !== anchor.rdb ||
    change.schemaName !== anchor.schema ||
    change.tableName !== anchor.table ||
    !isDeepStrictEqual(change.primaryKey, anchor.primaryKey) ||
    !isDeepStrictEqual(snapshot(change, anchor.column), anchor.newValue)
  )
    return;

  const context = { pullId, dataVersion: version, targetId: change.targetId };
  if (reviewVersion !== version || change.op !== "update") return context;
  const previous = Object.entries(change.before).filter(
    ([column, value]) =>
      (anchor.column === undefined || column === anchor.column) &&
      Object.hasOwn(change.after, column) &&
      !isDeepStrictEqual(value, change.after[column]),
  );
  return previous.length
    ? { ...context, previousValues: Object.fromEntries(previous) }
    : context;
}

// Both the table identity and the member's current PR snapshot are server inputs.
async function physicalKeys(ctx: CommandContext, selected: RowChange[]) {
  const oids = [
    ...new Set(selected.flatMap((c) => (c.relationOid ? [c.relationOid] : []))),
  ];
  if (!oids.length)
    return new Map<
      number,
      { schema: string; table: string; columns: string[] }
    >();
  const keys = await ctx.db.execute<{
    oid: string;
    schema: string;
    table: string;
    columns: string[];
  }>(sql`
    select c.oid::text as oid, n.nspname as schema, c.relname as table,
      array_agg(a.attname::text order by k.pos) as columns
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    join pg_catalog.pg_index i on i.indrelid=c.oid and i.indisprimary and i.indisvalid
    cross join lateral unnest(i.indkey) with ordinality as k(attnum,pos)
    join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum=k.attnum and not a.attisdropped
    where c.oid in (${sql.join(
      oids.map((oid) => sql`${oid}::oid`),
      sql`, `,
    )})
      and c.relkind='r' and k.pos<=i.indnkeyatts
    group by c.oid,n.nspname,c.relname`);
  return new Map(keys.map((key) => [Number(key.oid), key]));
}

export async function prepareDataReviewComments(
  ctx: CommandContext,
  input: Review,
  // A data-only pull request has no repository; its reviewers need data access.
  projectWrite: true | "data-only" = true,
) {
  const drafts = input.dataComments ?? [];
  const comments: Comment[] = [];
  if (drafts.length) {
    const [pull] = await ctx.db
      .select({
        changes: dataOnlyPulls.changes,
        version: dataOnlyPulls.version,
      })
      .from(dataOnlyPulls)
      .where(eq(dataOnlyPulls.threadId, input.pullId))
      .for("share");
    if (!pull || input.expectedDataVersion !== pull.version) throw changed();
    const all = z.array(dataChange).parse(pull.changes);
    const byId = new Map(all.map((c) => [c.id, c]));
    const selected = drafts.map((d) => {
      const c = byId.get(d.data_anchor.changeId);
      if (!c || !isRowChange(c) || !c.primaryKey || c.rowKey?.kind === "unique")
        throw invalid();
      return c;
    });
    const databases = [...new Set(selected.map((c) => c.rdbId))];
    const keysByDatabase = new Map<
      string,
      Awaited<ReturnType<typeof physicalKeys>>
    >();
    for (const rdb of databases) {
      const rows = selected.filter((c) => c.rdbId === rdb);
      if (rdb === ctx.actor.workspaceId) {
        if (!(await readableBuiltin(ctx, rdb, false))) throw inaccessible();
        keysByDatabase.set(rdb, await physicalKeys(ctx, rows));
        continue;
      }
      const keys = await withExternalCatalogRead(
        ctx,
        rdb,
        async ({ tx }, schemas) => {
          const oids = rows.flatMap((row) =>
            row.relationOid ? [row.relationOid] : [],
          );
          const keys: Awaited<ReturnType<typeof physicalKeys>> = new Map();
          const parts = await tx<
            { oid: string; schema: string; table: string; column: string }[]
          >`
            select c.oid::text as oid, n.nspname::text as schema,
              c.relname::text as table, a.attname::text as column
            from pg_catalog.pg_class c
            join pg_catalog.pg_namespace n on n.oid=c.relnamespace
            join pg_catalog.pg_index i on i.indrelid=c.oid and i.indisprimary and i.indisvalid
            cross join lateral unnest(i.indkey) with ordinality as k(attnum,pos)
            join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum=k.attnum and not a.attisdropped
            where c.oid in (select value::oid from jsonb_array_elements_text(${JSON.stringify(oids)}::text::jsonb))
              and n.nspname in (select value from jsonb_array_elements_text(${JSON.stringify(schemas)}::text::jsonb))
              and c.relkind='r' and k.pos<=i.indnkeyatts
              and has_schema_privilege(n.oid,'USAGE') and has_table_privilege(c.oid,'SELECT')
            order by c.oid,k.pos`;
          for (const part of parts) {
            const oid = Number(part.oid);
            const key = keys.get(oid);
            if (key) key.columns.push(part.column);
            else keys.set(oid, { ...part, columns: [part.column] });
          }
          return keys;
        },
      );
      keysByDatabase.set(rdb, keys);
    }
    for (const [i, draft] of drafts.entries()) {
      const c = selected[i];
      if (!c?.primaryKey) throw invalid();
      let columns: string[] | undefined;
      if (c.createdTable) {
        const create = byId.get(c.createdTable.id);
        if (
          c.op === "insert" &&
          create &&
          isNewTable(create) &&
          matchesCreatedTable(c, create)
        )
          columns = parseNewTable(create)
            .definition.columns.filter((col) => col.primaryKey)
            .map((col) => col.name);
      } else if (c.relationOid) {
        const key = keysByDatabase.get(c.rdbId)?.get(c.relationOid);
        if (key?.schema === c.schemaName && key.table === c.tableName)
          columns = key.columns;
      }
      const pk = c.primaryKey;
      const source = c.op === "insert" ? c.after : c.before;
      if (
        !columns?.length ||
        columns.length !== Object.keys(pk).length ||
        !columns.every(
          (n) =>
            Object.hasOwn(pk, n) &&
            Object.hasOwn(source, n) &&
            pk[n] != null &&
            isDeepStrictEqual(pk[n], source[n]),
        )
      )
        throw invalid();
      const { column } = draft.data_anchor;
      const newValue = snapshot(c, column);
      if (newValue === undefined) throw invalid();
      comments.push({
        body: draft.body,
        data_anchor: {
          changeId: c.id,
          rdb: c.rdbId,
          schema: c.schemaName,
          table: c.tableName,
          primaryKey: pk,
          ...(column !== undefined && { column }),
          newValue,
        },
      });
    }
  }
  const suffix = comments.length
    ? dataCommentFooter(
        comments.length,
        input.pullId,
        sharedLinkOrigin(currentRequest().origin),
      )
    : undefined;
  return {
    suffix,
    databaseForChange: new Map(
      comments.map(({ data_anchor }) => [
        data_anchor.changeId,
        data_anchor.rdb,
      ]),
    ),
    async save(
      reviewId: string,
      existing: boolean,
      eventThreads: string[] = [reviewId],
      privateThreadIds?: string[],
    ) {
      for (const rdb of new Set(
        comments.map((comment) => comment.data_anchor.rdb),
      )) {
        const readable =
          rdb === ctx.actor.workspaceId
            ? await readableBuiltin(ctx, rdb, false)
            : await externalPullAccess(ctx, rdb);
        if (!readable) throw inaccessible();
      }
      if (existing) {
        const [prior] = await ctx.db
          .select({ saved: dataPullReviews.dataComments })
          .from(dataPullReviews)
          .where(
            and(
              eq(dataPullReviews.threadId, reviewId),
              eq(dataPullReviews.pullId, input.pullId),
            ),
          );
        const saved = z.array(savedDataComment).parse(prior?.saved ?? []);
        if (
          !isDeepStrictEqual(
            saved.map(({ threadId: _id, ...c }) => c),
            comments,
          )
        )
          throw changed();
      } else if (comments.length) {
        const saved = [];
        if (privateThreadIds && privateThreadIds.length !== comments.length)
          throw changed();
        for (const [i, comment] of comments.entries()) {
          // Private publication already locked and validated these component posts.
          const id =
            privateThreadIds?.[i] ??
            (
              await postThread(
                ctx,
                {
                  parentThreadId: reviewId,
                  body: comment.body,
                  dataReviewRdbId: comment.data_anchor.rdb,
                  dedupEventThreads: eventThreads,
                },
                projectWrite,
              )
            ).id;
          eventThreads.push(id);
          saved.push({ ...comment, threadId: id });
        }
        const updated = await ctx.db
          .update(dataPullReviews)
          .set({ dataComments: saved })
          .where(
            and(
              eq(dataPullReviews.threadId, reviewId),
              eq(dataPullReviews.pullId, input.pullId),
              sql`${dataPullReviews.dataComments} is null`,
            ),
          )
          .returning({ id: dataPullReviews.threadId });
        if (!updated.length) throw changed();
      }
    },
  };
}

export async function readDataReviewComments(
  ctx: CommandContext,
  pullId: string,
  reviewIds: string[],
  includeDataContext = false,
) {
  if (!reviewIds.length) return { dataComments: [], hiddenDataComments: [] };
  const visible = and(
    eq(dataPullReviews.pullId, pullId),
    inArray(dataPullReviews.threadId, reviewIds),
    sql`${dataPullReviews.dataComments} is not null`,
  );
  const canRead = visibleDataReview(
    sql`(note->'data_anchor'->>'rdb')::uuid`,
    ctx.actor.memberId,
  );
  const entries = await ctx.db
    .select({
      reviewId: dataPullReviews.threadId,
      reviewVersion: dataPullReviews.version,
      saved: sql<unknown>`(select coalesce(jsonb_agg(note order by ord), '[]'::jsonb)
        from jsonb_array_elements(${dataPullReviews.dataComments}) with ordinality as c(note, ord)
        where ${canRead})`,
      count: sql<number>`jsonb_array_length(${dataPullReviews.dataComments})`,
    })
    .from(dataPullReviews)
    .where(visible)
    .orderBy(dataPullReviews.threadId);
  const readable = entries.map(({ saved, ...entry }) => ({
    ...entry,
    saved: z.array(savedDataComment).parse(saved),
  }));
  const hiddenDataComments = readable.flatMap(({ reviewId, count, saved }) =>
    count > saved.length ? [{ reviewId, count: count - saved.length }] : [],
  );
  if (!readable.some((entry) => entry.saved.length))
    return { dataComments: [], hiddenDataComments };
  const [pull] = await ctx.db
    .select({ changes: dataOnlyPulls.changes, version: dataOnlyPulls.version })
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, pullId));
  const latest = new Map(
    z
      .array(dataChange)
      .parse(pull?.changes ?? [])
      .filter(isRowChange)
      .map((c) => [c.id, c]),
  );
  const comments = readable.flatMap(({ reviewId, reviewVersion, saved }) =>
    saved.map((comment) => {
      const a = comment.data_anchor;
      const currentChange =
        pull &&
        commentContext(
          a,
          latest.get(a.changeId),
          pullId,
          pull.version,
          reviewVersion,
        );
      return {
        ...comment,
        reviewId,
        outdated: !currentChange,
        ...(includeDataContext && currentChange && { currentChange }),
      };
    }),
  );
  if (!comments.length) return { dataComments: [], hiddenDataComments };
  const posts = await ctx.db
    .select({ id: threads.id, body: threads.body })
    .from(threads)
    .where(
      and(
        inArray(
          threads.parentThreadId,
          readable.map(({ reviewId }) => reviewId),
        ),
        isNotNull(threads.dataReviewRdbId),
        visiblePost(ctx.actor.memberId),
        isNull(threads.deletedAt),
      ),
    );
  const bodies = new Map(posts.map((post) => [post.id, post.body]));
  const dataComments = comments.flatMap((comment) => {
    const body = bodies.get(comment.threadId);
    return body === undefined ? [] : [{ ...comment, body }];
  });
  return { dataComments, hiddenDataComments };
}
