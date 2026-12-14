import {
  describeExternalMetricSql,
  queryExternalMetricSql,
} from "@work-system/db/external-metric-read";
import { UnsupportedRowPreview } from "@work-system/db/row-preview";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import { runDocMetric } from "@work-system/protocol/doc-query";
import { previewMetricView, queryMetric } from "@work-system/protocol/metrics";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { executeBranchRead } from "./branch-read.ts";
import { documentMetricSource } from "./document-metric.ts";
import { DocumentResultCache } from "./document-result-cache.ts";
import { withExternalCatalogRead } from "./external-rdb.ts";
import { issueMetricReader } from "./issue-metric-reader.ts";
import {
  compileMetrics,
  MetricValidationError,
  parseMetricDefinition,
} from "./metric-definition.ts";
import {
  metricBranchChanges,
  metricLabel,
  overlayMetricDefinitions,
  parseForWrite,
  savedDefinitions,
  validateMetricExpressions,
  validateMetricNames,
  validateMetricSql,
  validationError,
} from "./metric-views.ts";
import { type QueryRuntime, queryError, queryKey } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";

export function registerMetricQuery(
  registry: Registry,
  activeRuntime: (workspaceId: string) => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  available: () => Promise<boolean>,
) {
  const caches = new WeakMap<QueryRuntime, DocumentResultCache>();
  const externalCache = new DocumentResultCache();
  async function run(
    input: z.output<typeof queryMetric.input> & {
      publishedPull?: { id: string; version: number };
    },
    ctx: CommandContext,
    document?: { key?: string; fresh: boolean; viewName?: string },
    draft?: { name: string; yaml: string },
  ) {
    const runtime = activeRuntime(ctx.actor.workspaceId);
    const readBranch = () =>
      metricBranchChanges(input, ctx, runtime, draft ? "write" : "read");
    const { rdb, builtin, changes } = await readBranch();
    if (builtin && !runtime) {
      if (!(await available()))
        throw new CommandError(
          "sql_setup_required",
          "Database roles are required to run SQL or change the schema.",
          503,
        );
      throw new CommandError(
        "rdb_unavailable",
        "Database reads are unavailable during maintenance.",
        503,
      );
    }
    const execute = async (signal: AbortSignal) => {
      const saved = await savedDefinitions(ctx, rdb);
      if (!saved)
        throw new CommandError("not_found", "Database not found.", 404);
      const definitions = overlayMetricDefinitions(saved, changes, rdb);
      // A posted card can resolve an original definition through the workspace name index,
      // or a new/replaced definition through this PR's own published changes.
      if (document) {
        const visibleNames = new Set(
          changes.flatMap((change) =>
            change.op === "metric_view" && change.rdbId === rdb
              ? [change.name]
              : [],
          ),
        );
        if (document.viewName) visibleNames.add(document.viewName);
        for (const name of definitions.keys())
          if (!visibleNames.has(name)) definitions.delete(name);
      }
      const draftView = draft && parseForWrite(draft.yaml);
      if (draft && draftView)
        await validateMetricNames(draft.name, draftView, definitions, ctx, rdb);
      const candidates = draftView
        ? [draftView]
        : Array.from(definitions.values(), parseMetricDefinition);
      const matches = candidates.filter((view) =>
        view.metrics.some((m) => input.metrics.includes(m.name)),
      );
      const [view] = matches;
      if (
        !view ||
        input.metrics.some(
          (name) =>
            !matches.some((v) => v.metrics.some((m) => m.name === name)),
        )
      )
        throw new CommandError("not_found", "Metric not found.", 404);
      if (matches.length !== 1)
        throw new CommandError(
          "invalid_input",
          "Choose Metrics from one view.",
        );
      const sql = compileMetrics(view, input.metrics, input.dimensions, input);
      const result = !builtin
        ? await withExternalCatalogRead(
            ctx,
            rdb,
            async ({ tx }, schemas) => {
              try {
                await validateMetricExpressions(view, (checkSql) =>
                  describeExternalMetricSql(tx, schemas, checkSql, signal),
                );
                const read = () =>
                  queryExternalMetricSql(tx, schemas, sql, input.limit, signal);
                return document?.key
                  ? await externalCache.readExternal(
                      JSON.stringify([document.key, sql]),
                      document.fresh,
                      tx,
                      signal,
                      read,
                    )
                  : await read();
              } catch (e) {
                if (signal.aborted) throw queryError(signal.reason);
                if (e instanceof MetricValidationError)
                  throw validationError(e);
                if (e instanceof CommandError) throw e;
                if (e instanceof Error && "code" in e && e.code === "57014")
                  throw new CommandError(
                    "query_timeout",
                    "Query timed out after 30 seconds.",
                    408,
                  );
                if (e instanceof SqlPolicyError) throw queryError(e);
                throw e;
              }
            },
            {
              queryTimeoutSeconds: 35,
              statementTimeoutMs: 30000,
              signal,
              repeatableRead: !!document?.key,
            },
          )
        : await (async () => {
            if (!runtime)
              throw new CommandError(
                "rdb_unavailable",
                "Database reads are unavailable during maintenance.",
                503,
              );
            let cache = caches.get(runtime);
            if (!cache) {
              cache = new DocumentResultCache();
              caches.set(runtime, cache);
            }
            const staged = issueMetricReader(
              view.base,
              input.branch,
              changes,
              ctx,
              overlay,
            );
            if (!staged) await validateMetricSql(view, ctx, runtime, signal);
            return staged
              ? await runtime.pool.withProductViewer(
                  {
                    db: ctx.db,
                    actor: ctx.actor,
                    sessionId: currentRequest().sessionId,
                  },
                  "member",
                  async (conn) => {
                    const read = () =>
                      staged(conn, signal, async (reader) => {
                        await validateMetricExpressions(view, reader.describe);
                        return reader.query(sql, input.limit);
                      });
                    // The proposed table does not exist on the source. Fence its
                    // database generation on the same signed lease used for replay.
                    if (document?.key)
                      return cache.read(
                        document.key,
                        document.fresh,
                        conn,
                        "select 1",
                        signal,
                        read,
                      );
                    return {
                      ...(await read()),
                      resultAt: new Date().toISOString(),
                    };
                  },
                  { signal },
                )
              : await executeBranchRead(
                  ctx,
                  runtime,
                  overlay,
                  changes,
                  sql,
                  input.limit,
                  signal,
                  document?.key
                    ? { cache, key: document.key, fresh: document.fresh }
                    : undefined,
                );
          })();
      if (
        JSON.stringify((await readBranch()).changes) !== JSON.stringify(changes)
      )
        throw new CommandError(
          "conflict",
          "The branch changes have changed.",
          409,
        );
      return { output: { sql, ...result }, metrics: view.metrics };
    };
    try {
      return runtime
        ? await runtime.run(queryKey(ctx, input.query_id), execute)
        : await execute(new AbortController().signal);
    } catch (e) {
      if (e instanceof MetricValidationError) throw validationError(e);
      if (e instanceof UnsupportedRowPreview)
        throw new CommandError("invalid_input", e.message);
      throw queryError(e);
    }
  }
  registry.register(
    queryMetric,
    async (input, ctx) => (await run(input, ctx)).output,
  );
  registry.register(
    previewMetricView,
    async (input, ctx) => (await run(input, ctx, undefined, input)).output,
  );
  registry.register(runDocMetric, async (input, ctx) => {
    const source = await documentMetricSource(ctx, input);
    const recheck = async () => {
      if ((await documentMetricSource(ctx, input)).key !== source.key)
        throw new CommandError("conflict", "The document has changed.", 409);
    };
    const { output, metrics } = await run(
      {
        query_id: input.query_id,
        metrics: [input.metric],
        dimensions: [],
        limit: 1,
        rdb: source.rdbId,
        branch: source.branch,
        publishedPull: source.publishedPull,
        local_changes: source.deviceWork?.changes ?? [],
      },
      ctx,
      {
        key: source.deviceWork ? undefined : source.key,
        viewName: source.viewName,
        fresh: input.fresh === true,
      },
    ).catch(async (error) => {
      await recheck();
      throw error;
    });
    await recheck();
    return {
      label:
        metrics.find((m) => m.name === input.metric)?.label ??
        metricLabel(input.metric),
      value: output.rows[0]?.[0] ?? null,
      resultAt: output.resultAt,
      branch: source.branch,
      rdbId: source.rdbId,
    };
  });
}
