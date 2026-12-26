import { fixedRowSource } from "@work-system/db/fixed-row-source";
import { members, workspaces } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import {
  privatePullDrafts,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import {
  and,
  count,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { visiblePost } from "../conversations/access.ts";
import { projectVisibility } from "../projects/access.ts";
import { branchChanges, externalBranch } from "./branch-changes.ts";
import { branchCatalog } from "./branch-structure.ts";
import { readBranchTableRows } from "./branch-table-rows.ts";
import { listedSchema, observeStructure } from "./catalog-cache.ts";
import { readableDataRdb } from "./data-channel-access.ts";
import { readEntityLinkedRows } from "./entity-linked-rows.ts";
import { readExternalIssueRows } from "./external-issue-rows.ts";
import { externalCatalog, externalEnumTypes } from "./external-rdb.ts";
import { describeExternalTable, readExternalRows } from "./external-table.ts";
import type { QueryRuntime } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";
import { reconcileTableChannels } from "./table-channel-identity.ts";
import { tableCommentCounts } from "./table-comments.ts";
import { describeTable } from "./table-describe.ts";
import { readTableRows } from "./table-rows.ts";

// The installed product views have fixed, viewer-scoped reads. Do not
// cache their counts or use product-table statistics in the structure snapshot.
async function productCounts(
  ctx: CommandContext,
  relations: readonly { name: string }[],
) {
  if (ctx.pluginSqlView) {
    // Read only proved catalog views, using the same transaction-bound signer as table.rows.
    const counts = new Map<string, number>();
    for (const { name } of relations) {
      const source = await fixedRowSource(
        ctx.db,
        ctx.actor,
        currentRequest().sessionId,
        { schema: "work_system", table: name },
        ctx.pluginSqlView,
      );
      const [row] = await source.query<{ n: number }>(
        sql`select count(*)::int as n from work_system.${sql.identifier(name)}`,
      );
      if (!row) throw new Error("Missing product view count.");
      counts.set(name, row.n);
    }
    return counts;
  }
  const { db, actor } = ctx;
  const visible = db
    .select({ id: projects.id })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, actor.memberId),
      ),
    )
    .where(projectVisibility(actor));
  const joinedRooms = db
    .select({ id: channelMembers.channelId })
    .from(channelMembers)
    .where(eq(channelMembers.userId, actor.memberId));
  const readableFilePost = db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.channelId, channels.id),
        isNull(threads.deletedAt),
        visiblePost(actor.memberId),
      ),
    );
  const visibleRooms = db.$with("visible_channels").as(
    db
      .select({ id: channels.id, projectId: channels.projectId })
      .from(channels)
      .where(
        and(
          eq(channels.workspaceId, actor.workspaceId),
          or(isNull(channels.projectId), inArray(channels.projectId, visible)),
          or(
            inArray(channels.type, ["workspace", "project", "file"]),
            and(
              inArray(channels.type, ["dm", "group_dm", "self"]),
              inArray(channels.id, joinedRooms),
            ),
          ),
          or(ne(channels.type, "file"), exists(readableFilePost)),
        ),
      ),
  );
  const posts = db.$with("visible_posts").as(
    db
      .select({
        id: threads.id,
        parentId: threads.parentThreadId,
        type: threads.type,
        isPrivate: threads.isPrivate,
        projectId: visibleRooms.projectId,
      })
      .from(threads)
      .innerJoin(visibleRooms, eq(visibleRooms.id, threads.channelId))
      .where(and(isNull(threads.deletedAt), visiblePost(actor.memberId))),
  );
  const issues = db.$with("visible_issues").as(
    db
      .select({
        threadId: projectIssues.threadId,
        projectId: projectIssues.projectId,
      })
      .from(projectIssues)
      .innerJoin(
        posts,
        and(
          eq(posts.id, projectIssues.threadId),
          eq(posts.projectId, projectIssues.projectId),
        ),
      ),
  );
  // The three PR stores all require a readable thread and its direct Issue.
  const replies = db.$with("issue_replies").as(
    db
      .select({
        id: posts.id,
        issueId: issues.threadId,
        projectId: issues.projectId,
        type: posts.type,
        isPrivate: posts.isPrivate,
      })
      .from(posts)
      .innerJoin(issues, eq(issues.threadId, posts.parentId)),
  );
  const github = db
    .select({ id: replies.id })
    .from(replies)
    .innerJoin(
      projectPulls,
      and(
        eq(projectPulls.threadId, replies.id),
        eq(projectPulls.issueId, replies.issueId),
        eq(projectPulls.projectId, replies.projectId),
      ),
    );
  const drafts = db
    .select({ id: replies.id })
    .from(replies)
    .innerJoin(
      privatePullDrafts,
      and(
        eq(privatePullDrafts.threadId, replies.id),
        eq(privatePullDrafts.issueId, replies.issueId),
      ),
    )
    .where(
      and(
        eq(replies.type, "pr"),
        eq(replies.isPrivate, true),
        notExists(
          db
            .select({ id: projectPulls.threadId })
            .from(projectPulls)
            .where(eq(projectPulls.threadId, replies.id)),
        ),
      ),
    );
  const data = db
    .select({ id: replies.id })
    .from(replies)
    .innerJoin(
      dataOnlyPulls,
      and(
        eq(dataOnlyPulls.threadId, replies.id),
        eq(dataOnlyPulls.issueId, replies.issueId),
      ),
    )
    .where(eq(replies.type, "pr"));
  const [counts] = await db
    .with(visibleRooms, posts, issues, replies)
    .select({
      members: count(),
      channels: db.$count(visibleRooms),
      threads: db.$count(posts),
      issues: db.$count(issues),
      pull_requests: db.$count(
        github.unionAll(drafts).unionAll(data).as("visible_pulls"),
      ),
      projects: db.$count(visible.as("visible_projects")),
      project_members: db.$count(
        projectMembers,
        inArray(projectMembers.projectId, visible),
      ),
    })
    .from(members)
    .where(eq(members.workspaceId, actor.workspaceId));
  if (!counts) throw new Error("Missing database catalog counts.");
  return new Map<string, number>(Object.entries(counts));
}

// Enum types a member's new or changed Column can use, with their labels in
// declared order (08 DE-02, P-309). The same types the column type check
// accepts: in a listed user schema and usable by the SQL writer role.
async function builtinEnumTypes(ctx: CommandContext) {
  return ctx.db.execute<{ schema: string; name: string; labels: string[] }>(
    sql`select n.nspname::text as schema,t.typname::text as name,
      array(select e.enumlabel::text from pg_catalog.pg_enum e where e.enumtypid=t.oid order by e.enumsortorder) as labels
    from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid=t.typnamespace
    where t.typtype='e' and ${listedSchema} and n.nspname<>'work_system'
      and case when pg_catalog.to_regrole('ws_sql_writer') is null then false
        else pg_catalog.has_schema_privilege('ws_sql_writer',n.oid,'USAGE')
          and pg_catalog.has_type_privilege('ws_sql_writer',t.oid,'USAGE') end
    order by 1,2`,
  );
}

export function registerRdbStructure(
  registry: Registry,
  sqlAvailable: () => Promise<boolean>,
  current: () => QueryRuntime | undefined,
  overlay?: RowOverlay,
) {
  const read = (ctx: CommandContext, rdb: string) =>
    rdb !== "workspace" && rdb !== ctx.actor.workspaceId
      ? externalCatalog(ctx, rdb).then((schemas) => ({ schemas }))
      : observeStructure(
          ctx,
          rdb === "workspace" ? ctx.actor.workspaceId : rdb,
          sqlAvailable,
          false,
        );
  // 08 DA-05: a database read on an Issue branch, or with the reader's own
  // device changes, replays that branch's structure changes. External
  // databases record the same structure changes (08 DX-05, P-311).
  const branchStructure = async (
    input: { rdb: string; branch?: string; local_changes?: unknown[] },
    ctx: CommandContext,
  ) => {
    const branch = input.branch ?? "original";
    const local_changes = input.local_changes ?? [];
    if (branch === "original" && !local_changes.length) return undefined;
    if (input.rdb !== "workspace" && input.rdb !== ctx.actor.workspaceId) {
      const external = await externalBranch(
        ctx,
        { rdb: input.rdb, branch, local_changes },
        current(),
        "read",
      );
      if (!external.changes.some((c) => c.op === "structure")) return undefined;
      const schemas = await externalCatalog(ctx, external.rdb);
      return {
        rdb: external.rdb,
        catalog: (track?: Parameters<typeof branchCatalog>[3]) =>
          branchCatalog(schemas, external.changes, external.rdb, track),
      };
    }
    const rdb = ctx.actor.workspaceId;
    const changes = await branchChanges(
      { rdb: input.rdb, branch, local_changes },
      ctx,
      current(),
      "read",
    );
    if (!changes.some((c) => c.rdbId === rdb && c.op === "structure"))
      return undefined;
    const { schemas } = await read(ctx, rdb);
    return {
      rdb,
      catalog: (track?: Parameters<typeof branchCatalog>[3]) =>
        branchCatalog(schemas, changes, rdb, track),
    };
  };
  registry.register(rdbCommands.refreshStructure, async ({ rdbId }, ctx) => {
    if (rdbId !== ctx.actor.workspaceId) {
      const schemas = await externalCatalog(ctx, rdbId);
      await ctx.db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, ctx.actor.workspaceId))
        .for("no key update");
      const current = await readableDataRdb(ctx, rdbId);
      if (!current || current.kind !== "postgres")
        throw new CommandError("not_found", "Database not found.", 404);
      const changed = await reconcileTableChannels(
        ctx,
        current.summary.id,
        schemas,
      );
      if (changed)
        await ctx.emit(
          "rdb.schemaChanged",
          { rdbId: current.summary.id },
          { type: "rdb", id: current.summary.id },
        );
      return {
        rdbId: current.summary.id,
        schema_changed: changed,
        sql_setup_required: false,
      };
    }
    const snapshot = await observeStructure(ctx, rdbId, sqlAvailable, true);
    return {
      rdbId,
      schema_changed: snapshot.changed,
      sql_setup_required: snapshot.sqlSetupRequired,
    };
  });
  registry.register(schemaCommands.list, async (input, ctx) => {
    const { rdb } = input;
    const branch = await branchStructure(input, ctx);
    const schemas = branch
      ? [...branch.catalog()]
          .map(([name, tables]) => ({ name, table_count: tables.size }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      : (await read(ctx, rdb)).schemas.map(({ name, tables }) => ({
          name,
          table_count: tables.length,
        }));
    if (rdb !== "workspace" && rdb !== ctx.actor.workspaceId)
      return { schemas, enum_types: await externalEnumTypes(ctx, rdb) };
    return { schemas, enum_types: [...(await builtinEnumTypes(ctx))] };
  });
  registry.register(tableCommands.rows, (input, ctx) => {
    if (input.includeEditSource && ctx.pluginSqlView)
      throw new CommandError(
        "forbidden",
        "Open the table in the app to edit it.",
        403,
      );
    if (input.entityLink)
      return readEntityLinkedRows(
        {
          ...input,
          branch: input.branch ?? "original",
          local_changes: input.local_changes ?? [],
        },
        input.entityLink,
        ctx,
        current(),
        overlay,
      );
    if (input.rdb !== "workspace" && input.rdb !== ctx.actor.workspaceId) {
      // Original with this device's changes reads them like an Issue branch
      // (08 DE-13, Require review off).
      if (
        input.branch &&
        (input.branch !== "original" || input.local_changes?.length)
      )
        return readExternalIssueRows(
          {
            ...input,
            branch: input.branch,
            local_changes: input.local_changes ?? [],
          },
          ctx,
          current(),
          overlay,
        );
      return readExternalRows(
        { ...input, branch: "original", local_changes: [] },
        ctx,
      );
    }
    const runtime = current();
    return input.branch &&
      (input.branch !== "original" || input.includeEditSource)
      ? readBranchTableRows(
          input.branch === "original"
            ? {
                ...input,
                branch: "original",
                includeEditSource: true,
                local_changes: input.local_changes ?? [],
              }
            : {
                ...input,
                branch: input.branch,
                local_changes: input.local_changes ?? [],
              },
          ctx,
          runtime,
          overlay,
        )
      : readTableRows(
          { ...input, branch: "original", local_changes: [] },
          ctx,
          runtime,
        );
  });
  registry.register(tableCommands.describe, async (input, ctx) => {
    const external =
      input.rdb !== "workspace" && input.rdb !== ctx.actor.workspaceId;
    const branch = await branchStructure(input, ctx);
    if (!branch)
      return external
        ? describeExternalTable(input, ctx)
        : describeTable(input, ctx);
    const notFound = () =>
      new CommandError("not_found", "Table not found.", 404);
    const found = branch.catalog().get(input.schema)?.get(input.table);
    if (!found) throw notFound();
    const original = found.source
      ? external
        ? await describeExternalTable({ rdb: input.rdb, ...found.source }, ctx)
        : await describeTable({ rdb: input.rdb, ...found.source }, ctx)
      : undefined;
    const detail = branch
      .catalog({ key: found.key, original })
      .get(input.schema)
      ?.get(input.table)?.detail;
    if (!detail) throw notFound();
    return { ...detail, schema: input.schema, name: input.table };
  });
  registry.register(tableCommands.list, async (input, ctx) => {
    const { rdb, schema, excludePrivateThreads } = input;
    const branch =
      schema === "work_system" ? undefined : await branchStructure(input, ctx);
    if (branch) {
      const tables = branch.catalog().get(schema);
      if (!tables)
        throw new CommandError("not_found", "Schema not found.", 404);
      // Comments stay on a table's original address until the change is applied.
      const comments = new Map<string, Map<string, number>>();
      for (const { source } of tables.values())
        if (source && !comments.has(source.schema))
          comments.set(
            source.schema,
            await tableCommentCounts(
              ctx,
              source.schema,
              branch.rdb,
              excludePrivateThreads,
            ),
          );
      return {
        tables: [...tables.values()]
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .map((table) => ({
            oid: table.oid,
            name: table.name,
            kind: table.kind,
            description: table.description,
            estimated_rows: table.estimated_rows,
            thread_count: table.source
              ? (comments.get(table.source.schema)?.get(table.source.table) ??
                0)
              : 0,
            branch_status: table.added ? ("added" as const) : null,
          })),
      };
    }
    const relations = (await read(ctx, rdb)).schemas.find(
      (row) => row.name === schema,
    )?.tables;
    if (!relations)
      throw new CommandError("not_found", "Schema not found.", 404);
    if (rdb !== "workspace" && rdb !== ctx.actor.workspaceId) {
      const target = await readableDataRdb(ctx, rdb);
      if (!target)
        throw new CommandError("not_found", "Database not found.", 404);
      const comments = await tableCommentCounts(
        ctx,
        schema,
        target.summary.id,
        excludePrivateThreads,
      );
      return {
        tables: relations.map((row) => ({
          ...row,
          thread_count: comments.get(row.name) ?? 0,
          branch_status: null,
        })),
      };
    }
    const comments = await tableCommentCounts(
      ctx,
      schema,
      ctx.actor.workspaceId,
      excludePrivateThreads,
    );
    const counts =
      schema === "work_system" ? await productCounts(ctx, relations) : null;
    return {
      tables: relations.map((row) => ({
        ...row,
        estimated_rows: counts
          ? (counts.get(row.name) ?? null)
          : row.estimated_rows,
        thread_count: comments.get(row.name) ?? 0,
        branch_status: null,
      })),
    };
  });
}
