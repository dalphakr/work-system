import { isDeepStrictEqual } from "node:util";
import type { openDatabase } from "@work-system/db/connection";
import { consumeMemberQuery } from "@work-system/db/consume-member-query";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { UnsupportedRowPreview } from "@work-system/db/row-preview";
import {
  prepareStructuredSql,
  SqlPolicyError,
} from "@work-system/db/sql-policy";
import {
  readViewBranch,
  ViewPreviewUnsupported,
} from "@work-system/db/view-ddl";
import { dataCommands } from "@work-system/protocol/rdb";
import type { CommandContext, Registry } from "../../registry.ts";
import { CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import {
  isNewSchema,
  isNewTable,
  isViewChange,
} from "../projects/data-pull-table-create.ts";
import { branchChanges } from "./branch-changes.ts";
import { branchQueryTables } from "./branch-query-tables.ts";
import { executeBranchRead } from "./branch-read.ts";
import { queryExternalSql } from "./external-sql.ts";
import { readableBuiltin } from "./rdb.ts";
import type { RowOverlay } from "./row-edits.ts";
import { viewBranchRelations } from "./view-ddl.ts";

type Pool = Awaited<ReturnType<typeof openDatabase>>["userSql"];
const unavailable = () =>
  new CommandError(
    "rdb_unavailable",
    "Database reads are unavailable during maintenance.",
    503,
  );
const setupRequired = () =>
  new CommandError(
    "sql_setup_required",
    "Database roles are required to run SQL or change the schema.",
    503,
  );
const busy = () =>
  new CommandError("conflict", "Database is busy. Try again.", 409);
const cancelled = () =>
  new CommandError("query_cancelled", "Query canceled.", 409);
const timeout = () =>
  new CommandError("query_timeout", "Query timed out after 30 seconds.", 408);

export function queryKey(ctx: CommandContext, id: string) {
  return JSON.stringify([ctx.actor.workspaceId, ctx.actor.memberId, id]);
}
function postgresCode(error: unknown) {
  if (!(error instanceof Error)) return undefined;
  if ("code" in error) return error.code;
  const cause = error.cause;
  return cause instanceof Error && "code" in cause ? cause.code : undefined;
}

export class QueryRequests {
  get accepting(): boolean {
    return true;
  }
  private readonly running = new Map<
    string,
    { abort: AbortController; done: Promise<void> }
  >();
  private readonly recent = new Map<
    string,
    { until: number; cancelled: boolean }
  >();
  protected async abortRunning() {
    const reads = Array.from(this.running.values());
    for (const read of reads) read.abort.abort(cancelled());
    await Promise.all(reads.map((read) => read.done));
  }
  private prune() {
    for (const [id, record] of this.recent)
      if (record.until <= Date.now()) this.recent.delete(id);
  }
  cancel(id: string) {
    this.prune();
    const read = this.running.get(id);
    if (read) read.abort.abort(cancelled());
    else if (!this.recent.has(id))
      this.recent.set(id, { until: Date.now() + 60_000, cancelled: true });
  }
  async run<T>(id: string, work: (signal: AbortSignal) => Promise<T>) {
    this.prune();
    if (this.recent.get(id)?.cancelled) throw cancelled();
    if (!this.accepting) throw unavailable();
    if (this.running.size >= 2 || this.running.has(id)) throw busy();
    const abort = new AbortController();
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.running.set(id, { abort, done });
    try {
      const result = await work(abort.signal);
      abort.signal.throwIfAborted();
      return result;
    } catch (error) {
      abort.signal.throwIfAborted();
      if (postgresCode(error) === "57014") {
        if (error instanceof Error && error.message.includes("user request"))
          throw cancelled();
        throw timeout();
      }
      throw error;
    } finally {
      this.running.delete(id);
      this.recent.set(id, { until: Date.now() + 60_000, cancelled: false });
      finish();
    }
  }
}

// Managed launches retire the runtime on parent loss. External reads and writes
// obtain their database-wide DB-15 maintenance lease inside every transaction.
export class QueryRuntime extends QueryRequests {
  private state: "pending" | "active" | "retired" = "pending";
  private boundWorkspaceId: string;
  private readonly parentLost = () => {
    void this.drainForMaintenance();
  };
  constructor(
    readonly pool: Pool,
    workspaceId: string,
    private readonly generation: string | { externalReads: true },
    private readonly parent: AbortSignal,
  ) {
    super();
    if (!generation)
      throw new Error("A verified launch generation is required.");
    this.boundWorkspaceId = workspaceId;
    if (typeof generation !== "string") {
      if (!pool.externalReads)
        throw new Error("External reads require a fenced pool.");
      this.state = "active";
    }
    if (parent.aborted) this.state = "retired";
    else parent.addEventListener("abort", this.parentLost, { once: true });
  }
  get workspaceId() {
    return this.boundWorkspaceId;
  }
  get externalReads() {
    return typeof this.generation !== "string";
  }
  /** Binds the single workspace created after startup on an external DB. */
  bindWorkspaceId(workspaceId: string) {
    if (
      typeof this.generation === "string" ||
      this.boundWorkspaceId ||
      !workspaceId
    )
      return;
    this.boundWorkspaceId = workspaceId;
  }
  // Only the startup owner may call this after authenticating the active
  // launch, physical database and workspace on the parent's control channel.
  activateVerifiedGeneration(generation: string) {
    if (this.state !== "pending" || generation !== this.generation)
      throw new Error("This database read generation cannot be activated.");
    this.state = "active";
  }
  override get accepting() {
    return this.state === "active";
  }
  async drainForMaintenance() {
    this.state = "retired";
    this.parent.removeEventListener("abort", this.parentLost);
    await this.abortRunning();
  }
}

export function registerDataQuery(
  registry: Registry,
  current: (workspaceId: string) => QueryRuntime | undefined,
  sqlAvailable: () => Promise<boolean>,
  overlay?: RowOverlay,
  external?: QueryRequests,
) {
  registry.register(dataCommands.cancel, async ({ query_id }, ctx) => {
    const key = queryKey(ctx, query_id);
    current(ctx.actor.workspaceId)?.cancel(key);
    external?.cancel(key);
    return {};
  });
  registry.register(
    dataCommands.query,
    async (
      { query_id, rdb, sql, limit, branch = "original", local_changes = [] },
      ctx,
    ) => {
      const runtime = current(ctx.actor.workspaceId);
      const replay = branch !== "original" || local_changes.length > 0;
      // The host verifies a plugin view's source. Guest-supplied device data
      // or an Issue ID is not a binding from that host.
      if (ctx.pluginSqlView && replay)
        throw new CommandError(
          "invalid_input",
          "Plugin SQL does not accept a device data branch.",
        );
      if (external && rdb !== "workspace" && rdb !== ctx.actor.workspaceId)
        return queryExternalSql(
          ctx,
          { query_id, rdb, sql, limit, branch, local_changes },
          external,
          runtime,
          overlay,
        );
      const id = rdb === "workspace" ? ctx.actor.workspaceId : rdb;
      if (
        id !== ctx.actor.workspaceId ||
        !(await readableBuiltin(ctx, id, false))
      )
        throw new CommandError("not_found", "Database not found.", 404);
      if (runtime && runtime.workspaceId !== id)
        throw new CommandError("not_found", "Database not found.", 404);
      if (!runtime) {
        if (!(await sqlAvailable())) throw setupRequired();
        throw unavailable();
      }
      const viewer = {
        db: ctx.db,
        actor: ctx.actor,
        sessionId: currentRequest().sessionId,
      };
      try {
        return await runtime.run(queryKey(ctx, query_id), async (signal) => {
          const original = () =>
            runtime.pool.withProductViewer(
              viewer,
              ctx.pluginSqlView ?? "member",
              (conn) => consumeMemberQuery(conn, sql, limit, signal),
              { signal },
            );
          if (!replay) return original();
          // 08 DE-09. A write goes to data.execute even when the branch holds
          // structure changes, such as a new view, that a read can't replay.
          await prepareStructuredSql(sql, "read", async (batch) =>
            batch.map(() => true),
          );
          const resolve = () =>
            branchChanges({ rdb, branch, local_changes }, ctx, runtime, "read");
          const changes = await resolve();
          let result: Awaited<ReturnType<typeof consumeMemberQuery>>;
          try {
            // No effective changes: keep original multi-statement semantics
            // after confirming that the member can read this branch.
            if (
              overlay &&
              changes.some(
                (c) => isNewTable(c) || isNewSchema(c) || isViewChange(c),
              )
            ) {
              const catalog = viewBranchRelations(
                changes,
                ctx.actor.workspaceId,
              );
              result = await runtime.pool.withProductViewer(
                viewer,
                "member",
                async (conn) =>
                  readViewBranch(
                    conn,
                    overlay,
                    catalog,
                    sql,
                    limit,
                    signal,
                    await branchQueryTables(
                      ctx,
                      conn,
                      overlay,
                      changes,
                      signal,
                    ),
                  ),
                { signal },
              );
            } else
              result = changes.length
                ? await executeBranchRead(
                    ctx,
                    runtime,
                    overlay,
                    changes,
                    sql,
                    limit,
                    signal,
                  )
                : await original();
          } catch (error) {
            signal.throwIfAborted();
            await resolve();
            throw error;
          }
          signal.throwIfAborted();
          if (!isDeepStrictEqual(changes, await resolve()))
            throw new CommandError(
              "conflict",
              "The data branch changed. Run the query again.",
              409,
            );
          const { columns, rows, truncated, elapsed_ms } = result;
          return { columns, rows, truncated, elapsed_ms };
        });
      } catch (error) {
        if (
          error instanceof UnsupportedRowPreview ||
          error instanceof ViewPreviewUnsupported
        )
          throw new CommandError("invalid_input", error.message);
        throw queryError(error);
      }
    },
  );
}

export function queryError(error: unknown) {
  const code = postgresCode(error);
  if (code === "sql_setup_required" || code === "28P01" || code === "28000")
    return setupRequired();
  if (
    code === "57P01" ||
    code === "57P02" ||
    code === "57P03" ||
    code === "CONNECTION_CLOSED" ||
    code === "ECONNREFUSED"
  )
    return unavailable();
  if (error instanceof SqlPolicyError)
    return new CommandError(error.code, error.message, 400, {
      sqlstate: error.sqlstate,
      statement_index: error.statement_index ?? 1,
      line: error.line ?? 1,
      position: error.position,
    });
  if (error instanceof OrdinaryDdlGuardError)
    return error.reason === "busy" ? busy() : unavailable();
  return error;
}
