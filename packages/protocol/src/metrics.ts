import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataChange } from "./data-pulls.ts";
import { dataCommands } from "./rdb.ts";
import { tableCalculationProof } from "./table-create.ts";

export const metricViewName = z.string().min(1).max(200);
const yaml = z.string().min(1).max(65536);
export const metricViewSnapshot = z.strictObject({ yaml });

const branch = z.union([z.literal("original"), z.uuid()]);
export const metricViewBranchInput = z.strictObject({
  rdb: z.string().min(1),
  branch,
  local_changes: z.array(dataChange).max(10000),
  name: metricViewName,
});
export const calculatedMetricViewChange = z.strictObject({
  op: z.literal("metric_view"),
  targetKind: z.literal("metric_view"),
  targetId: z.uuidv7().optional(),
  rdbId: z.uuid(),
  branch,
  name: metricViewName,
  before: metricViewSnapshot.nullable(),
  after: metricViewSnapshot.nullable(),
});
const edit = metricViewBranchInput.extend({
  includeTargetId: z.literal(true).optional(),
  // A local Agent run binds the server's calculated change to its recording.
  recordingRunId: z.uuid().optional(),
});
const output = z.strictObject({
  changes: z.array(calculatedMetricViewChange).max(1),
  calculationProof: tableCalculationProof.optional(),
});

export const saveMetricView = defineCommand({
  name: "metricView.save",
  description: "Calculate a change to this device's Metric View definition",
  input: edit.extend({ yaml }),
  output,
});

export const deleteMetricView = defineCommand({
  name: "metricView.delete",
  description: "Calculate removal of a Metric View on this device's branch",
  input: edit,
  output,
});

const metricSummary = z.strictObject({
  name: z.string(),
  label: z.string(),
  description: z.string(),
});
const metricDefinition = z.strictObject({
  base: z.string().optional(),
  baseSql: z.string().optional(),
  date: z.string().optional(),
  defaultDateGrain: z.string().optional(),
  dimensions: z.array(z.strictObject({ name: z.string(), source: z.string() })),
  metrics: z.array(
    z.strictObject({
      name: z.string(),
      sql: z.string(),
      label: z.string().optional(),
      description: z.string().optional(),
      fmt: z.string().optional(),
      filter: z.string().optional(),
      synonyms: z.array(z.string()).optional(),
      date: z.string().optional(),
    }),
  ),
});

export const listMetrics = defineCommand({
  name: "metric.list",
  description: "List visible Metrics by name, label, and description",
  input: z.strictObject({ rdb: z.string().min(1).optional() }),
  output: z.strictObject({
    metrics: z.array(
      metricSummary.extend({ rdbId: z.uuid(), viewName: metricViewName }),
    ),
  }),
});

export const getMetricView = defineCommand({
  name: "metricView.get",
  description:
    "Read a Metric View and its validation on the selected data branch",
  input: metricViewBranchInput,
  output: z.strictObject({
    yaml,
    definition: metricDefinition.nullable(),
    validation: z.enum(["valid", "invalid", "unavailable"]),
    errors: z.array(z.string()),
  }),
});

export const metricQueryOptions = z.object({
  date_grain: z.enum(["day", "week", "month", "quarter", "year"]).optional(),
  period: z
    .strictObject({ from: z.iso.date(), to: z.iso.date() })
    .refine((p) => p.from < p.to, "Choose an exclusive end after the start.")
    .optional(),
  filters: z
    .array(
      z.strictObject({
        dimension: metricViewName,
        op: z.enum(["eq", "ne", "lt", "lte", "gt", "gte"]),
        value: z.string().max(2048).nullable(),
      }),
    )
    .max(32)
    .optional(),
});

export const queryMetric = defineCommand({
  name: "metric.query",
  description: "Read selected Metrics grouped by dimensions on a data branch",
  agentReadable: true,
  input: metricViewBranchInput.omit({ name: true }).extend({
    ...metricQueryOptions.shape,
    query_id: z.uuidv7(),
    metrics: z.array(metricViewName).min(1).max(64),
    dimensions: z.array(metricViewName).max(32).default([]),
    limit: z.int().min(1).max(1000).default(100),
  }),
  output: dataCommands.query.output.extend({ sql: z.string() }),
});

export const previewMetricView = defineCommand({
  name: "metricView.preview",
  description:
    "Preview selected Metrics from an unsaved Metric View definition",
  input: queryMetric.input.extend({ name: metricViewName, yaml }),
  output: queryMetric.output,
});
