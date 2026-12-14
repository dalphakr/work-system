import { randomUUID } from "node:crypto";
import type { Transaction } from "@work-system/db";
import { describeExternalMetricSql } from "@work-system/db/external-metric-read";
import type { ExternalSession } from "@work-system/db/external-rdb";
import {
  OrdinaryDdlGuardError,
  withCheckedOrdinaryDdlRead,
} from "@work-system/db/ordinary-ddl-read";
import { metricViewNames, metricViews } from "@work-system/db/schema/metrics";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  deleteMetricView,
  getMetricView,
  listMetrics,
  metricViewName,
  metricViewSnapshot,
  saveMetricView,
} from "@work-system/protocol/metrics";
import { and, asc, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type Actor,
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { branchChanges, collectBranchChanges } from "./branch-changes.ts";
import { builtinReader, readableBuiltin } from "./builtin-access.ts";
import {
  externalDetail,
  externalHistoryReader,
  externalMembershipTarget,
  externalVisibleReaders,
  withExternalCatalogRead,
} from "./external-rdb.ts";
import { issueMetricReader } from "./issue-metric-reader.ts";
import {
  MetricValidationError,
  metricValidationSql,
  parseMetricDefinition,
} from "./metric-definition.ts";
import { type QueryRuntime, queryError } from "./query.ts";
import { tablePreviewProof } from "./recording-moves.ts";
import type { RowOverlay } from "./row-edits.ts";

type Change = Extract<z.infer<typeof dataChange>, { op: "metric_view" }>;
export type MetricViewChange = Change;
type Writer = Pick<Actor, "workspaceId" | "memberId">;

export function isMetricViewChange(c: z.infer<typeof dataChange>): c is Change {
  if (c.op !== "metric_view" || !metricViewName.safeParse(c.name).success)
    return false;
  const before = metricViewSnapshot.nullable().safeParse(c.before);
  const after = metricViewSnapshot.nullable().safeParse(c.after);
  return (
    before.success && after.success && before.data?.yaml !== after.data?.yaml
  );
}

export async function emitUpdatedMetricViews(
  ctx: CommandContext,
  changes: z.infer<typeof dataChange>[],
) {
  const seen = new Set<string>();
  for (const c of changes) {
    if (c.op !== "metric_view") continue;
    const key = `${c.rdbId}\0${c.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await ctx.emit(
      "metricView.updated",
      { rdbId: c.rdbId, name: c.name },
      { type: "rdb", id: c.rdbId },
    );
  }
}

export function metricSnapshot(value: unknown) {
  return value === null ? null : metricViewSnapshot.parse(value);
}

export function validationError(error: MetricValidationError) {
  return new CommandError("invalid_input", error.message, 400, {
    validationErrors: error.errors,
  });
}

export function metricConflict(name: string) {
  return `A metric named ${name} already exists.`;
}

export async function validateMetricExpressions(
  definition: ReturnType<typeof parseMetricDefinition>,
  describe: (sql: string) => Promise<void>,
) {
  const failures: string[] = [];
  for (const check of metricValidationSql(definition)) {
    try {
      await describe(check.sql);
    } catch (error) {
      if (error instanceof SqlPolicyError) {
        failures.push(`${check.path}: ${error.message}`);
        continue;
      }
      if (error instanceof MetricValidationError) {
        failures.push(...error.errors);
        continue;
      }
      // Backend parse failures abort this transaction, so report and stop.
      if (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string" &&
        /^(22|42)[0-9A-Z]{3}$/.test(error.code)
      )
        throw new MetricValidationError([
          ...failures,
          `${check.path}: ${error.message}`,
        ]);
      throw error;
    }
  }
  if (failures.length) throw new MetricValidationError(failures);
}

export async function validateMetricSql(
  definition: ReturnType<typeof parseMetricDefinition>,
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  runSignal?: AbortSignal,
  staged?: ReturnType<typeof issueMetricReader>,
  rdbId = ctx.actor.workspaceId,
) {
  if (rdbId !== ctx.actor.workspaceId) {
    await withExternalCatalogRead(
      ctx,
      rdbId,
      async (session, schemas) => {
        try {
          await validateMetricExpressions(definition, (sql) =>
            describeExternalMetricSql(session.tx, schemas, sql, runSignal),
          );
        } catch (error) {
          if (runSignal?.aborted) throw queryError(runSignal.reason);
          if (error instanceof MetricValidationError)
            throw validationError(error);
          if (error instanceof CommandError) throw error;
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "57014"
          )
            throw new CommandError(
              "query_timeout",
              "Query timed out after 30 seconds.",
              408,
            );
          if (error instanceof SqlPolicyError) throw queryError(error);
          throw error;
        }
      },
      {
        queryTimeoutSeconds: 35,
        statementTimeoutMs: 30000,
        signal: runSignal,
      },
    );
    return;
  }
  try {
    if (!runtime || runtime.workspaceId !== ctx.actor.workspaceId)
      throw new CommandError(
        "rdb_unavailable",
        "Metric validation is unavailable.",
        503,
      );
    const inspect = (signal: AbortSignal) =>
      runtime.pool.withProductViewer(
        {
          db: ctx.db,
          actor: ctx.actor,
          sessionId: currentRequest().sessionId,
        },
        ctx.pluginSqlView ?? "member",
        async (conn) => {
          if (staged)
            return staged(conn, signal, (reader) =>
              validateMetricExpressions(definition, reader.describe),
            );
          await validateMetricExpressions(definition, (sql) =>
            withCheckedOrdinaryDdlRead(
              conn,
              sql,
              async (lease, _original, statements) => {
                if (statements.length !== 1)
                  throw new MetricValidationError([
                    "Choose one SQL expression.",
                  ]);
                await lease.unsafe(sql).signal(signal).describe();
              },
            ),
          );
        },
        { signal },
      );
    if (runSignal) await inspect(runSignal);
    else await runtime.run(randomUUID(), inspect);
  } catch (error) {
    if (error instanceof MetricValidationError) throw validationError(error);
    if (error instanceof OrdinaryDdlGuardError)
      throw new CommandError(
        error.reason === "busy" ? "conflict" : "rdb_unavailable",
        error.message,
        error.reason === "busy" ? 409 : 503,
      );
    throw error;
  }
}

export function parseForWrite(yaml: string) {
  try {
    return parseMetricDefinition(yaml);
  } catch (error) {
    if (error instanceof MetricValidationError) throw validationError(error);
    throw error;
  }
}

function ownView(workspaceId: string, rdbId: string, name?: string) {
  return and(
    eq(metricViews.workspaceId, workspaceId),
    eq(metricViews.rdbId, rdbId),
    name === undefined ? undefined : eq(metricViews.name, name),
  );
}

// Join the reader in the same snapshot as the definitions. A visible empty
// database has one null-extended row; a revoked, archived or foreign RDB has no rows.
export async function savedDefinitions(
  ctx: CommandContext,
  rdbId = ctx.actor.workspaceId,
  name?: string,
) {
  if (rdbId !== ctx.actor.workspaceId) {
    const reader = externalHistoryReader(ctx, rdbId).as("metric_reader");
    const rows = await ctx.db
      .select({ name: metricViews.name, yaml: metricViews.yaml })
      .from(reader)
      .leftJoin(
        metricViews,
        and(
          eq(metricViews.workspaceId, reader.rdb.workspaceId),
          eq(metricViews.rdbId, reader.rdb.id),
          name === undefined ? undefined : eq(metricViews.name, name),
        ),
      )
      .orderBy(asc(metricViews.name));
    if (!rows.length) return null;
    return new Map(
      rows.flatMap(({ name, yaml }) =>
        name !== null && yaml !== null ? [[name, yaml] as const] : [],
      ),
    );
  }
  const reader = builtinReader(ctx, ctx.actor.workspaceId, false).as(
    "metric_reader",
  );
  const rows = await ctx.db
    .select({ name: metricViews.name, yaml: metricViews.yaml })
    .from(reader)
    .leftJoin(
      metricViews,
      and(
        eq(metricViews.workspaceId, reader.workspaceId),
        eq(metricViews.rdbId, reader.workspaceId),
        name === undefined ? undefined : eq(metricViews.name, name),
      ),
    )
    .orderBy(asc(metricViews.name));
  if (!rows.length) return null;
  return new Map(
    rows.flatMap(({ name, yaml }) =>
      name !== null && yaml !== null ? [[name, yaml] as const] : [],
    ),
  );
}

function databaseNotFound() {
  return new CommandError("not_found", "Database not found.", 404);
}

export async function resolveMetricRdb(
  ctx: CommandContext,
  rdb: string,
  intent: "read" | "write",
  hasLocalChanges: boolean,
) {
  const { workspaceId } = ctx.actor;
  if (rdb === "workspace" || rdb === workspaceId) {
    const access = await readableBuiltin(ctx, workspaceId, false);
    if (!access) throw databaseNotFound();
    if (!access.summary.my_role && (intent !== "read" || hasLocalChanges))
      throw new CommandError("forbidden", "Join the database to edit it.", 403);
    return { id: workspaceId, builtin: true as const, summary: access.summary };
  }
  if (ctx.pluginSqlView) throw databaseNotFound();
  const target = await externalMembershipTarget(ctx, rdb, false);
  const detail = await externalDetail(ctx, target.id);
  if (!detail.my_role && (intent !== "read" || hasLocalChanges))
    throw new CommandError("forbidden", "Join the database to edit it.", 403);
  return { id: target.id, builtin: false as const, summary: detail };
}

export async function metricBranchChanges(
  input: {
    rdb: string;
    branch: string;
    local_changes: unknown[];
    publishedPull?: { id: string; version: number };
  },
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  intent: "read" | "write",
) {
  const resolved = await resolveMetricRdb(
    ctx,
    input.rdb,
    intent,
    input.local_changes.length > 0,
  );
  if (resolved.builtin)
    return {
      rdb: resolved.id,
      builtin: true as const,
      changes: await branchChanges(input, ctx, runtime, intent),
    };
  if (
    input.branch === "original" &&
    intent !== "read" &&
    resolved.summary.require_review
  )
    throw new CommandError(
      "review_required",
      "Use an Issue branch to make this change.",
      409,
    );
  return {
    rdb: resolved.id,
    builtin: false as const,
    changes: await collectBranchChanges(input, ctx, intent, resolved.id),
  };
}

async function definitionsOnBranch(
  input: z.infer<typeof deleteMetricView.input>,
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  intent: "read" | "write",
) {
  const { rdb, builtin, changes } = await metricBranchChanges(
    input,
    ctx,
    runtime,
    intent,
  );
  const name = intent === "read" ? input.name : undefined;
  const definitions = await savedDefinitions(ctx, rdb, name);
  if (!definitions) throw databaseNotFound();
  return {
    rdb,
    builtin,
    definitions: overlayMetricDefinitions(definitions, changes, rdb, name),
    changes,
    targetId: input.includeTargetId
      ? changes.find(
          (c) =>
            c.op === "metric_view" && c.name === input.name && c.rdbId === rdb,
        )?.targetId
      : undefined,
  };
}

export function overlayMetricDefinitions(
  definitions: Map<string, string>,
  changes: z.infer<typeof dataChange>[],
  rdbId: string,
  name?: string,
) {
  for (const change of changes) {
    if (
      change.op !== "metric_view" ||
      change.rdbId !== rdbId ||
      (name !== undefined && change.name !== name)
    )
      continue;
    const after = metricSnapshot(change.after);
    if (after === null) definitions.delete(change.name);
    else definitions.set(change.name, after.yaml);
  }
  return definitions;
}

// The caller verifies a local Agent's recording proof for its branch.
export function ownedMetricChange(
  change: Change,
  ctx: CommandContext,
  expectedRdbId?: string,
) {
  if (
    change.recordedBy !== ctx.actor.memberId ||
    (expectedRdbId !== undefined && change.rdbId !== expectedRdbId)
  )
    throw new CommandError(
      "forbidden",
      "Choose this member's recorded changes.",
      403,
    );
  metricViewName.parse(change.name);
  const before = metricSnapshot(change.before);
  const after = metricSnapshot(change.after);
  if (before?.yaml === after?.yaml)
    throw new CommandError("invalid_input", "Choose a changed Metric View.");
  return change;
}

// `retry` accepts a definition this same change already saved.
export async function writeMetricView(
  tx: Transaction,
  actor: Writer,
  change: Change,
  definition: ReturnType<typeof parseMetricDefinition> | undefined,
  retry: boolean,
): Promise<string | undefined> {
  const { workspaceId, memberId } = actor;
  const where = ownView(workspaceId, change.rdbId, change.name);
  const [current] = await tx
    .select()
    .from(metricViews)
    .where(where)
    .for("update");
  const before = metricSnapshot(change.before);
  const after = metricSnapshot(change.after);
  if (retry && (current?.yaml ?? null) === (after?.yaml ?? null)) {
    if (!after) return;
    if (current && definition) {
      const existing = await tx
        .select({ name: metricViewNames.name })
        .from(metricViewNames)
        .where(
          and(
            eq(metricViewNames.workspaceId, workspaceId),
            eq(metricViewNames.viewId, current.id),
          ),
        );
      const savedNames = new Set(existing.map((r) => r.name));
      if (
        savedNames.size === definition.metrics.length &&
        definition.metrics.every(({ name }) => savedNames.has(name))
      )
        return;
    }
  }
  if ((current?.yaml ?? null) !== (before?.yaml ?? null))
    return "The original Metric View changed.";
  if (!after) {
    await tx.delete(metricViews).where(where);
    return;
  }
  if (!definition)
    throw new CommandError("invalid_input", "Choose a valid Metric View.");
  const id = current?.id ?? randomUUID();
  if (current) {
    await tx
      .update(metricViews)
      .set({
        yaml: after.yaml,
        updatedBy: memberId,
        updatedAt: sql`statement_timestamp()`,
      })
      .where(where);
    await tx
      .delete(metricViewNames)
      .where(
        and(
          eq(metricViewNames.workspaceId, workspaceId),
          eq(metricViewNames.viewId, id),
        ),
      );
  } else {
    await tx.insert(metricViews).values({
      id,
      workspaceId,
      rdbId: change.rdbId,
      name: change.name,
      yaml: after.yaml,
      updatedBy: memberId,
    });
  }
  const added = await tx
    .insert(metricViewNames)
    .values(
      definition.metrics.map(({ name }) => ({ workspaceId, viewId: id, name })),
    )
    .onConflictDoNothing()
    .returning({ name: metricViewNames.name });
  const names = new Set(added.map(({ name }) => name));
  const duplicate = definition.metrics.find(({ name }) => !names.has(name));
  if (duplicate) return metricConflict(duplicate.name);
}

/** Caller holds the existing workspace apply lock and owns History and the ACK. */
export async function applyMetricChange(
  tx: Transaction,
  ctx: CommandContext,
  change: Change,
  runtime: QueryRuntime | undefined,
  signal: AbortSignal,
) {
  const after = metricSnapshot(change.after);
  let definition: ReturnType<typeof parseMetricDefinition> | undefined;
  if (after) {
    if (change.rdbId === ctx.actor.workspaceId) {
      // Keep ordinary DDL fenced through commit as well as through the parse-only
      // restricted lease. Nothing from the YAML is executed in the apply tx.
      const [lock] = await tx.execute<{ acquired: boolean }>(sql`
        select pg_catalog.pg_try_advisory_xact_lock_shared(128006::pg_catalog.int4, 12::pg_catalog.int4) as acquired
      `);
      if (!lock?.acquired) throw new OrdinaryDdlGuardError("busy");
    }
    definition = parseForWrite(after.yaml);
    await validateMetricSql(
      definition,
      ctx,
      runtime,
      signal,
      undefined,
      change.rdbId,
    );
  }
  return writeMetricView(tx, ctx.actor, change, definition, false);
}

const metricNotMergeable = (message = "The original Metric View changed.") =>
  new CommandError("not_mergeable", message, 409);

// External Metric View definitions live in Work System. The reviewed apply checks
// them against the external transaction's live schema, then saves them in the
// same Work System commit as its witness, so the two commit or retry together.
export async function checkExternalMetricChanges(
  ctx: CommandContext,
  session: ExternalSession,
  schemas: string[],
  changes: Change[],
  signal: AbortSignal,
) {
  if (!changes.length) return;
  const rdbId = changes[0]?.rdbId;
  if (!rdbId || changes.some((c) => c.rdbId !== rdbId))
    throw new CommandError(
      "invalid_input",
      "Choose this database's Metric View.",
    );
  const definitions = await savedDefinitions(ctx, rdbId);
  if (!definitions) throw databaseNotFound();
  const owners = await metricOwners(ctx, rdbId, definitions);
  for (const c of changes) {
    if (!isMetricViewChange(c))
      throw new CommandError(
        "invalid_input",
        "Choose this database's Metric View.",
      );
    const before = metricSnapshot(c.before);
    const after = metricSnapshot(c.after);
    const current = definitions.get(c.name) ?? null;
    const retryMatch = current === (after?.yaml ?? null);
    if (current !== (before?.yaml ?? null) && !retryMatch)
      throw metricNotMergeable();
    let definition: ReturnType<typeof parseMetricDefinition> | undefined;
    if (after) {
      try {
        definition = parseMetricDefinition(after.yaml);
      } catch (error) {
        if (error instanceof MetricValidationError)
          throw metricNotMergeable(error.message);
        throw error;
      }
      if (!retryMatch) {
        const duplicate = definition.metrics.find(
          (m) => owners.has(m.name) && owners.get(m.name) !== c.name,
        );
        if (duplicate) throw metricNotMergeable(metricConflict(duplicate.name));
      }
      try {
        await validateMetricExpressions(definition, (sql) =>
          describeExternalMetricSql(session.tx, schemas, sql, signal),
        );
      } catch (error) {
        if (signal.aborted) throw queryError(signal.reason);
        if (error instanceof MetricValidationError)
          throw metricNotMergeable(error.message);
        if (error instanceof CommandError) throw error;
        if (error instanceof Error && "code" in error && error.code === "57014")
          throw new CommandError(
            "query_timeout",
            "Query timed out after 30 seconds.",
            408,
          );
        if (error instanceof SqlPolicyError) throw queryError(error);
        throw error;
      }
    }
    if (!retryMatch) {
      if (current !== null)
        for (const m of parseForWrite(current).metrics) owners.delete(m.name);
      if (after && definition) {
        definitions.set(c.name, after.yaml);
        for (const m of definition.metrics) owners.set(m.name, c.name);
      } else definitions.delete(c.name);
    }
  }
}

export async function saveExternalMetricChanges(
  db: Transaction,
  actor: Writer,
  changes: Change[],
) {
  for (const c of changes) {
    const after = metricSnapshot(c.after);
    const definition = after ? parseForWrite(after.yaml) : undefined;
    const conflict = await writeMetricView(db, actor, c, definition, true);
    if (conflict) throw metricNotMergeable(conflict);
  }
}

// Undo only definitions this apply saved, when its external transaction did not commit.
export async function revertExternalMetricChanges(
  db: Transaction,
  actor: Writer,
  changes: Change[],
) {
  for (const c of [...changes].reverse()) {
    const where = ownView(actor.workspaceId, c.rdbId, c.name);
    const [current] = await db
      .select()
      .from(metricViews)
      .where(where)
      .for("update");
    const before = metricSnapshot(c.before);
    const after = metricSnapshot(c.after);
    if (after === null) {
      if (!current && before) {
        const id = randomUUID();
        const definition = parseMetricDefinition(before.yaml);
        await db.insert(metricViews).values({
          id,
          workspaceId: actor.workspaceId,
          rdbId: c.rdbId,
          name: c.name,
          yaml: before.yaml,
          updatedBy: actor.memberId,
        });
        await db
          .insert(metricViewNames)
          .values(
            definition.metrics.map(({ name }) => ({
              workspaceId: actor.workspaceId,
              viewId: id,
              name,
            })),
          )
          .onConflictDoNothing();
      }
      continue;
    }
    if (!current || current.yaml !== after.yaml) continue;
    if (before === null) {
      await db.delete(metricViews).where(where);
    } else {
      const definition = parseMetricDefinition(before.yaml);
      await db
        .update(metricViews)
        .set({ yaml: before.yaml, updatedBy: actor.memberId })
        .where(where);
      await db
        .delete(metricViewNames)
        .where(
          and(
            eq(metricViewNames.workspaceId, actor.workspaceId),
            eq(metricViewNames.viewId, current.id),
          ),
        );
      await db
        .insert(metricViewNames)
        .values(
          definition.metrics.map(({ name }) => ({
            workspaceId: actor.workspaceId,
            viewId: current.id,
            name,
          })),
        )
        .onConflictDoNothing();
    }
  }
}

// A Metric name belongs to one view in the workspace. Do not expose the owner
// of a reservation in another RDB.
async function metricOwners(
  ctx: CommandContext,
  rdbId: string,
  definitions: ReadonlyMap<string, string>,
  omittedView?: string,
) {
  const outside = await ctx.db
    .select({ name: metricViewNames.name })
    .from(metricViewNames)
    .innerJoin(metricViews, eq(metricViewNames.viewId, metricViews.id))
    .where(
      and(
        eq(metricViewNames.workspaceId, ctx.actor.workspaceId),
        sql`${metricViews.rdbId} <> ${rdbId}`,
      ),
    );
  const owners = new Map<string, string | null>();
  for (const [view, yaml] of definitions) {
    if (view === omittedView) continue;
    for (const m of parseForWrite(yaml).metrics) owners.set(m.name, view);
  }
  for (const m of outside) owners.set(m.name, null);
  return owners;
}

export async function inspectMetricChanges(
  ctx: CommandContext,
  changes: Change[],
  rdbId = ctx.actor.workspaceId,
) {
  const conflicts = new Set<string>();
  if (!changes.length) return conflicts;
  const definitions = await savedDefinitions(ctx, rdbId);
  if (!definitions) throw databaseNotFound();
  const owners = await metricOwners(ctx, rdbId, definitions);
  for (const c of changes) {
    const old = definitions.get(c.name);
    const after = metricSnapshot(c.after);
    const metrics = after ? parseForWrite(after.yaml).metrics : [];
    if (
      old !== metricSnapshot(c.before)?.yaml ||
      metrics.some((m) => owners.has(m.name) && owners.get(m.name) !== c.name)
    ) {
      conflicts.add(c.id);
      continue;
    }
    if (old !== undefined)
      for (const m of parseForWrite(old).metrics) owners.delete(m.name);
    if (after) {
      definitions.set(c.name, after.yaml);
      for (const m of metrics) owners.set(m.name, c.name);
    } else definitions.delete(c.name);
  }
  return conflicts;
}

export async function createMetricViewReverter(
  ctx: CommandContext,
  rdbId: string,
  branch: string,
  branchChanges: z.infer<typeof dataChange>[],
  runtime: QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  signal: AbortSignal,
) {
  const saved = await savedDefinitions(ctx, rdbId);
  if (!saved) throw databaseNotFound();
  const definitions = overlayMetricDefinitions(saved, branchChanges, rdbId);
  const owners = await metricOwners(ctx, rdbId, definitions);
  const builtin = rdbId === ctx.actor.workspaceId;
  return async (change: Change) => {
    if (!isMetricViewChange(change) || change.rdbId !== rdbId) return null;
    const before = metricSnapshot(change.before);
    const after = metricSnapshot(change.after);
    const current = definitions.get(change.name) ?? null;
    if (current !== (after?.yaml ?? null)) return null;
    if (before !== null) {
      let definition: ReturnType<typeof parseMetricDefinition>;
      try {
        definition = parseMetricDefinition(before.yaml);
      } catch (error) {
        if (error instanceof MetricValidationError) return null;
        throw error;
      }
      if (
        definition.metrics.some(
          (m) => owners.has(m.name) && owners.get(m.name) !== change.name,
        )
      )
        return null;
      try {
        await validateMetricSql(
          definition,
          ctx,
          runtime,
          signal,
          builtin
            ? issueMetricReader(
                definition.base,
                branch,
                branchChanges,
                ctx,
                overlay,
              )
            : undefined,
          rdbId,
        );
      } catch (error) {
        if (
          error instanceof CommandError &&
          (error.code === "invalid_input" || error.code === "conflict")
        )
          return null;
        throw error;
      }
      if (current !== null)
        for (const m of parseForWrite(current).metrics) owners.delete(m.name);
      definitions.set(change.name, before.yaml);
      for (const m of definition.metrics) owners.set(m.name, change.name);
    } else {
      if (current !== null)
        for (const m of parseForWrite(current).metrics) owners.delete(m.name);
      definitions.delete(change.name);
    }
    return {
      op: "metric_view" as const,
      targetKind: "metric_view" as const,
      rdbId,
      branch,
      name: change.name,
      before: after,
      after: before,
    };
  };
}

export function validateMetricProposal(change: Change, ctx: CommandContext) {
  ownedMetricChange(change, ctx);
  const after = metricSnapshot(change.after);
  if (after) parseForWrite(after.yaml);
}

export async function validateMetricNames(
  viewName: string,
  next: ReturnType<typeof parseMetricDefinition>,
  definitions: ReadonlyMap<string, string>,
  ctx: CommandContext,
  rdbId = ctx.actor.workspaceId,
) {
  const owners = await metricOwners(ctx, rdbId, definitions, viewName);
  const duplicate = next.metrics.find((m) => owners.has(m.name));
  if (duplicate)
    throw validationError(
      new MetricValidationError([metricConflict(duplicate.name)]),
    );
}

export function registerMetricViewWrites(
  registry: Registry,
  activeRuntime: () => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  async function calculate(
    input: z.infer<typeof deleteMetricView.input>,
    ctx: CommandContext,
    yaml?: string,
  ) {
    const runtime = activeRuntime();
    const { rdb, builtin, definitions, changes, targetId } =
      await definitionsOnBranch(input, ctx, runtime, "write");
    const previous = definitions.get(input.name);
    if (previous === yaml) return { changes: [] };
    if (yaml !== undefined) {
      const next = parseForWrite(yaml);
      await validateMetricSql(
        next,
        ctx,
        runtime,
        undefined,
        builtin
          ? issueMetricReader(next.base, input.branch, changes, ctx, overlay)
          : undefined,
        rdb,
      );
      await validateMetricNames(input.name, next, definitions, ctx, rdb);
    }
    const change = {
      op: "metric_view" as const,
      targetKind: "metric_view" as const,
      ...(targetId && { targetId }),
      rdbId: rdb,
      branch: input.branch,
      name: input.name,
      before: previous === undefined ? null : { yaml: previous },
      after: yaml === undefined ? null : { yaml },
    };
    return {
      changes: [change],
      ...(input.recordingRunId && {
        calculationProof: tablePreviewProof(
          ctx,
          input.recordingRunId,
          change,
          "metric_view",
        ),
      }),
    };
  }
  registry.register(saveMetricView, (input, ctx) =>
    calculate(input, ctx, input.yaml),
  );
  registry.register(deleteMetricView, (input, ctx) => calculate(input, ctx));
}

export function metricLabel(name: string) {
  return name
    .replaceAll("_", " ")
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

export function registerMetricViewReads(
  registry: Registry,
  activeRuntime: () => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
) {
  registry.register(listMetrics, async ({ rdb }, ctx) => {
    const { workspaceId } = ctx.actor;
    const toSummaries = (
      rdbId: string,
      entries: Iterable<readonly [string, string]>,
    ) =>
      Array.from(entries).flatMap(([viewName, yaml]) =>
        parseMetricDefinition(yaml).metrics.map(
          ({ name, label, description }) => ({
            name,
            label: label ?? metricLabel(name),
            description: description ?? "",
            rdbId,
            viewName,
          }),
        ),
      );
    if (rdb !== undefined) {
      const target = await resolveMetricRdb(ctx, rdb, "read", false);
      const saved = await savedDefinitions(ctx, target.id);
      if (!saved) throw databaseNotFound();
      return {
        metrics: toSummaries(target.id, saved).sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      };
    }
    const builtinSaved = await savedDefinitions(ctx, workspaceId);
    const items = toSummaries(workspaceId, builtinSaved ?? []);
    if (!ctx.pluginSqlView) {
      const visibleExternal = externalVisibleReaders(ctx).as(
        "visible_external_rdbs",
      );
      const externalRows = await ctx.db
        .select({
          rdbId: metricViews.rdbId,
          name: metricViews.name,
          yaml: metricViews.yaml,
        })
        .from(visibleExternal)
        .innerJoin(
          metricViews,
          and(
            eq(metricViews.workspaceId, workspaceId),
            eq(metricViews.rdbId, visibleExternal.id),
          ),
        )
        .orderBy(asc(metricViews.name));
      for (const row of externalRows) {
        items.push(...toSummaries(row.rdbId, [[row.name, row.yaml]]));
      }
    }
    return {
      metrics: items.sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
  registry.register(
    getMetricView,
    async (input, ctx): Promise<z.infer<typeof getMetricView.output>> => {
      const runtime = activeRuntime();
      const { rdb, builtin, definitions, changes } = await definitionsOnBranch(
        input,
        ctx,
        runtime,
        "read",
      );
      const yaml = definitions.get(input.name);
      if (yaml === undefined)
        throw new CommandError("not_found", "Metric View not found.", 404);
      let definition: ReturnType<typeof parseMetricDefinition>;
      try {
        definition = parseMetricDefinition(yaml);
      } catch (error) {
        if (!(error instanceof MetricValidationError)) throw error;
        return {
          yaml,
          definition: null,
          validation: "invalid",
          errors: error.errors,
        };
      }
      try {
        await validateMetricSql(
          definition,
          ctx,
          runtime,
          undefined,
          builtin
            ? issueMetricReader(
                definition.base,
                input.branch,
                changes,
                ctx,
                overlay,
              )
            : undefined,
          rdb,
        );
        return { yaml, definition, validation: "valid", errors: [] };
      } catch (error) {
        if (error instanceof CommandError) {
          if (error.code === "invalid_input")
            return {
              yaml,
              definition,
              validation: "invalid",
              errors: error.httpDetails?.validationErrors ?? [error.message],
            };
          if (["conflict", "rdb_unavailable"].includes(error.code))
            return { yaml, definition, validation: "unavailable", errors: [] };
        }
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "sql_setup_required"
        )
          return { yaml, definition, validation: "unavailable", errors: [] };
        throw error;
      }
    },
  );
}
