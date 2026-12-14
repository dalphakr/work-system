import { createHash } from "node:crypto";
import {
  type DescriptionDataSelection,
  descriptionDataSelections,
} from "@work-system/protocol/pull-description-data";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { missing } from "../conversations/access.ts";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import { externalPullAccess } from "./pull-rdb-access.ts";

const source = z.discriminatedUnion("phase", [
  z.object({
    phase: z.literal("selected"),
    requiresGitHub: z.boolean(),
    sources: descriptionDataSelections,
    anonymousSchemaScopes: z.record(z.uuid(), z.string()).default({}),
  }),
  z.object({
    phase: z.literal("ready"),
    requiresGitHub: z.boolean(),
    reads: z.array(
      z.object({
        rdbId: z.uuid(),
        publicSchemas: z.array(z.string()).optional(),
        anonymousSchemaScope: z.string().optional(),
      }),
    ),
    description: z.string(),
  }),
]);

type DataSource = z.infer<typeof source>;
export type SelectedData = Extract<DataSource, { phase: "selected" }>;
type ReadyData = Extract<DataSource, { phase: "ready" }>;

export function readDescriptionData(data: unknown): DataSource | null {
  if (data === null) return null;
  return source.safeParse(data).data ?? missing();
}

async function accessibleDatabase(ctx: CommandContext, rdbId: string) {
  if (rdbId === ctx.actor.workspaceId) {
    const db = await readableBuiltin(ctx, rdbId, false);
    return db?.summary.my_role ? { ...db.summary, schemas: undefined } : null;
  }
  const db = await externalPullAccess(ctx, rdbId);
  return db?.my_role && db.status !== "archived"
    ? { ...db, schemas: db.included_schemas }
    : null;
}

type Target = NonNullable<DescriptionDataSelection["targets"]>[number];

function countsOf(targets: Target[]) {
  const counts = { tableCount: 0, rowCount: 0 };
  for (const target of targets) {
    if (target.kind === "table") counts.tableCount++;
    const { added, modified, deleted } = target.rowCounts;
    counts.rowCount += added + modified + deleted;
  }
  return counts;
}

function schemaScope(schemas: string[] | undefined) {
  if (schemas)
    return createHash("sha256")
      .update(JSON.stringify([...schemas].sort()))
      .digest("hex");
}

async function resolveSelections(
  ctx: CommandContext,
  selections: SelectedData["sources"],
  anonymousSchemaScopes: SelectedData["anonymousSchemaScopes"] = {},
) {
  const allowed = [];
  for (const selection of selections) {
    const db = await accessibleDatabase(ctx, selection.rdbId);
    if (!db) continue;
    const schemas = db.schemas;
    const anonymousSchemaScope = schemaScope(schemas);
    const expectedScope = anonymousSchemaScopes[selection.rdbId];
    if (expectedScope && expectedScope !== anonymousSchemaScope) continue;
    let targets = selection.targets;
    if (targets && schemas) {
      // The external proposal path only supports rows inserted into included tables.
      targets = targets
        .filter(
          ({ kind, schema }) =>
            kind === "table" && schema && schemas.includes(schema),
        )
        .map(({ structure: _structure, ...target }) => target);
    }
    if (targets?.length === 0) continue;
    allowed.push({
      rdbId: selection.rdbId,
      counts: targets ? countsOf(targets) : selection.counts,
      targets: db.visibility === "public" ? targets : undefined,
      displayName: db.display_name,
      anonymousSchemaScope,
    });
  }
  return allowed;
}

export async function selectedDescriptionData(
  ctx: CommandContext,
  requiresGitHub: boolean,
  selections: SelectedData["sources"],
): Promise<SelectedData | null> {
  const allowed = await resolveSelections(ctx, selections);
  if (!allowed.length) {
    if (requiresGitHub) return null;
    return missing();
  }
  return {
    phase: "selected",
    requiresGitHub,
    sources: allowed.map(({ rdbId, counts, targets }) => ({
      rdbId,
      counts,
      targets,
    })),
    // Counts alone cannot be split by schema. Retain only the scope digest so
    // an external schema change cannot reuse counts from the old scope.
    anonymousSchemaScopes: Object.fromEntries(
      allowed.flatMap(({ rdbId, targets, anonymousSchemaScope }) =>
        !targets && anonymousSchemaScope ? [[rdbId, anonymousSchemaScope]] : [],
      ),
    ),
  };
}

export async function prepareDescriptionData(
  ctx: CommandContext,
  data: SelectedData,
) {
  const allowed = await resolveSelections(
    ctx,
    data.sources,
    data.anonymousSchemaScopes,
  );
  if (!allowed.length && !data.requiresGitHub) return missing();
  const privateData = { tableCount: 0, rowCount: 0 };
  const publicData = [];
  const reads: ReadyData["reads"] = [];
  for (const {
    rdbId,
    counts,
    targets,
    displayName,
    anonymousSchemaScope,
  } of allowed) {
    if (targets) {
      publicData.push({ database: displayName, targets });
      reads.push({
        rdbId,
        publicSchemas: [
          ...new Set(
            targets.flatMap((target) => (target.schema ? [target.schema] : [])),
          ),
        ],
      });
    } else {
      privateData.tableCount += counts.tableCount;
      privateData.rowCount += counts.rowCount;
      reads.push({ rdbId, anonymousSchemaScope });
    }
  }
  return {
    reads,
    facts: {
      publicData: publicData.length ? publicData : undefined,
      privateData: reads.some((read) => !read.publicSchemas)
        ? privateData
        : undefined,
    },
  };
}

export async function checkDescriptionReads(
  ctx: CommandContext,
  reads: ReadyData["reads"],
) {
  for (const read of reads) {
    const db = await accessibleDatabase(ctx, read.rdbId);
    const schemas = db?.schemas;
    if (
      !db ||
      (read.anonymousSchemaScope &&
        read.anonymousSchemaScope !== schemaScope(schemas)) ||
      (read.publicSchemas &&
        (db.visibility !== "public" ||
          (schemas &&
            read.publicSchemas.some((schema) => !schemas.includes(schema)))))
    )
      return missing();
  }
}
