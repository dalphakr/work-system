import { createHash } from "node:crypto";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import { metricViewNames, metricViews } from "@work-system/db/schema/metrics";
import { parseDocumentMetricBigValues } from "@work-system/markdown/document-queries";
import { dataChange } from "@work-system/protocol/data-pulls";
import type { runDocMetric } from "@work-system/protocol/doc-query";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { readableBuiltin } from "./builtin-access.ts";
import { threadDocument } from "./document-query.ts";
import { externalDocumentTarget } from "./external-rdb.ts";
import { parseMetricDefinition } from "./metric-definition.ts";
import { isMetricViewChange, metricSnapshot } from "./metric-views.ts";

const accessDenied = () =>
  new CommandError(
    "not_found",
    "Database not found or you don't have access.",
    404,
  );

async function publishedMetricRdb(
  ctx: CommandContext,
  pullId: string,
  metricName: string,
) {
  const [pull] = await ctx.db
    .select({ changes: dataOnlyPulls.changes })
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, pullId));
  if (!pull) return undefined;
  const changes = z
    .array(dataChange)
    .parse(pull.changes)
    .filter(isMetricViewChange)
    .sort((a, b) => a.seq - b.seq);
  const views = new Map<string, { rdbId: string; yaml: string }>();
  for (const c of changes) {
    const key = `${c.rdbId}\0${c.name}`;
    const after = metricSnapshot(c.after);
    if (after === null) views.delete(key);
    else views.set(key, { rdbId: c.rdbId, yaml: after.yaml });
  }
  for (const { rdbId, yaml } of views.values()) {
    try {
      if (
        parseMetricDefinition(yaml).metrics.some((m) => m.name === metricName)
      )
        return rdbId;
    } catch {}
  }
  return undefined;
}

export async function documentMetricSource(
  ctx: CommandContext,
  input: z.output<typeof runDocMetric.input>,
) {
  if (
    isAgentActor(ctx.actor) ||
    (input.source.kind === "file"
      ? !ctx.pluginSqlView || !ctx.readQueryDocument
      : !!ctx.pluginSqlView)
  )
    throw new CommandError("forbidden", "Choose a document in the app.", 403);
  const file =
    input.source.kind === "file" ? await ctx.readQueryDocument?.() : undefined;
  if (input.source.kind === "file" && !file)
    throw new CommandError("forbidden", "Choose an open Markdown File.", 403);
  const doc =
    input.source.kind === "thread"
      ? await threadDocument(ctx, input.source.threadId, true)
      : {
          body: file?.body,
          branch: file?.deviceWork?.branch ?? "original",
          version: 0,
        };
  if (doc.body === undefined)
    throw new CommandError("not_found", "Document not found.", 404);
  if (
    !parseDocumentMetricBigValues(doc.body).some(
      (declaration) => declaration.metric === input.metric,
    )
  )
    throw new CommandError(
      "conflict",
      "The Metric declaration has changed.",
      409,
    );
  const { workspaceId } = ctx.actor;
  const [registered] = await ctx.db
    .select({
      rdbId: metricViews.rdbId,
      viewId: metricViews.id,
      viewName: metricViews.name,
      yaml: metricViews.yaml,
    })
    .from(metricViewNames)
    .innerJoin(
      metricViews,
      and(
        eq(metricViews.workspaceId, metricViewNames.workspaceId),
        eq(metricViews.id, metricViewNames.viewId),
      ),
    )
    .where(
      and(
        eq(metricViewNames.workspaceId, workspaceId),
        eq(metricViewNames.name, input.metric),
      ),
    );
  const publishedPull = "publishedPull" in doc ? doc.publishedPull : undefined;
  // A posted Issue PR can introduce a Metric before its unique name reaches the original.
  const rdbId =
    registered?.rdbId ??
    (publishedPull
      ? await publishedMetricRdb(ctx, publishedPull.id, input.metric)
      : undefined) ??
    workspaceId;
  let externalRevision: string | undefined;
  if (rdbId === workspaceId) {
    if (
      !(await readableBuiltin(ctx, rdbId, false)) ||
      (!registered && !publishedPull)
    )
      throw accessDenied();
  } else {
    try {
      const target = await externalDocumentTarget(ctx, rdbId);
      externalRevision = target.revision;
    } catch (error) {
      if (error instanceof CommandError && error.code === "not_found")
        throw accessDenied();
      throw error;
    }
  }
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        workspaceId,
        ctx.actor.memberId,
        currentRequest().sessionId,
        input.source,
        ctx.pluginSqlView,
        file?.etag,
        doc.body,
        "edition" in doc ? doc.edition : undefined,
        doc.branch,
        doc.version,
        "ref" in doc ? doc.ref : undefined,
        input.metric,
        registered,
        externalRevision,
      ]),
    )
    .digest("hex");
  return {
    key,
    rdbId,
    viewName: registered?.viewName,
    branch: doc.branch,
    publishedPull,
    deviceWork: file?.deviceWork,
  };
}
