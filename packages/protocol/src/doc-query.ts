import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataChange } from "./data-pulls.ts";
import { metricViewName } from "./metrics.ts";
import { catalogDevice, pluginFileRevision } from "./plugins.ts";
import { relativeFilePath } from "./projects.ts";
import { dataCommands } from "./rdb.ts";

export const documentQueryVariables = z.record(
  z.string().max(200),
  z.union([z.string().max(65536), z.number(), z.boolean(), z.null()]),
);
const column = z.strictObject({
  name: z.string(),
  type: z.string(),
  displayType: z.enum(["number", "boolean", "date", "text"]),
});
export const fileDocumentMetricInput = z.strictObject({
  metric: metricViewName,
  revision: pluginFileRevision.strict(),
  fresh: z.boolean().optional(),
});

export const runDocMetric = defineCommand({
  name: "docQuery.runMetric",
  description: "Read a Metric declared in a visible post or Markdown File",
  input: z.strictObject({
    source: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("thread"),
        threadId: z.string().min(1),
      }),
      z.strictObject({ kind: z.literal("file") }),
    ]),
    metric: metricViewName,
    query_id: z.uuidv7(),
    fresh: z.boolean().optional(),
  }),
  output: z.strictObject({
    label: z.string(),
    value: z.string().nullable(),
    branch: z.union([z.literal("original"), z.uuid()]),
    rdbId: z.uuid(),
    resultAt: z.iso.datetime(),
  }),
});

export const runDocQuery = defineCommand({
  name: "docQuery.run",
  description: "Read a named query declared by a visible document",
  input: z.union([
    z.strictObject({
      query_id: z.uuidv7(),
      block: z.string().min(1).max(200),
      sql: z.string().min(1).max(65536),
      rdb: z.string().min(1).optional(),
      source: z.strictObject({
        kind: z.literal("thread"),
        threadId: z.string().min(1),
      }),
      variables: documentQueryVariables.optional(),
      fresh: z.boolean().optional(),
    }),
    z.strictObject({
      query_id: z.uuidv7(),
      block: z.string().min(1).max(200),
      source: z.strictObject({ kind: z.literal("file") }),
      variables: documentQueryVariables.optional(),
      fresh: z.boolean().optional(),
    }),
    // 01 I-19, 08 EV-09: the composer and the row being edited preview an
    // unsent query where the post is written. The server compiles the sent
    // body, so there is no declaration to compare.
    z.strictObject({
      query_id: z.uuidv7(),
      block: z.string().min(1).max(200),
      source: z.strictObject({
        kind: z.literal("draft"),
        channelId: z.string().min(1),
        threadId: z.string().min(1).optional(),
        body: z.string().max(100_000),
      }),
      variables: documentQueryVariables.optional(),
      fresh: z.boolean().optional(),
    }),
  ]),
  output: dataCommands.query.output.omit({ elapsed_ms: true }).extend({
    sql: z.string(),
    databaseName: z.string().optional(),
    rdb: z.string().optional(),
    branch: z.string(),
    issueIdentifier: z.string().optional(),
    columns: z.array(column),
    resultAt: z.iso.datetime(),
  }),
});

export const sharedSqlLimits = {
  files: 64,
  characters: 65536,
  bytes: 2 * 1024 * 1024,
} as const;
const sharedSqlFiles = z
  .array(
    z.strictObject({
      path: relativeFilePath.refine((path) => path.endsWith(".sql")),
      text: z.string().max(sharedSqlLimits.characters),
    }),
  )
  .max(sharedSqlLimits.files)
  .refine(
    (files) =>
      files.length <= sharedSqlLimits.files &&
      new Set(files.map((f) => f.path)).size === files.length &&
      files.reduce(
        (total, f) => total + new TextEncoder().encode(f.text).length,
        0,
      ) <= sharedSqlLimits.bytes,
    "Send each referenced SQL file once within the request size limit.",
  );
export const runLocalDocumentQuery = defineCommand({
  name: "plugin.runLocalDocumentQuery",
  description: "Read a document query observed by the registered File runtime",
  input: catalogDevice.extend({
    viewId: z.string().min(1).max(65536),
    query_id: z.uuidv7(),
    block: z.string().min(1).max(200),
    uri: z.string().min(1).max(4096),
    revision: pluginFileRevision.strict(),
    documentText: z.string().max(2 * 1024 * 1024),
    variables: documentQueryVariables.optional(),
    branch: z.union([z.literal("original"), z.uuid()]),
    local_changes: z.array(dataChange).max(10000),
    sharedFiles: sharedSqlFiles.optional(),
    fresh: z.boolean().optional(),
  }),
  output: runDocQuery.output,
});

export const runLocalDocumentMetric = defineCommand({
  name: "plugin.runLocalDocumentMetric",
  description: "Read a Metric observed by the registered File runtime",
  input: runLocalDocumentQuery.input
    .omit({ block: true, variables: true, sharedFiles: true })
    .extend({ metric: metricViewName }),
  output: runDocMetric.output,
});

export const localFileDocumentMetricInput = fileDocumentMetricInput.extend({
  documentText: runLocalDocumentMetric.input.shape.documentText.optional(),
});

const dropdownFields = {
  inputId: z.string().min(1).max(200),
  query: z.string().max(1000).optional(),
};

export const fileDropdownOptionsInput = z.strictObject({
  ...dropdownFields,
  revision: pluginFileRevision.strict(),
});

export const listDropdownOptions = defineCommand({
  name: "docQuery.listDropdownOptions",
  description: "Read the choices declared by a visible document dropdown",
  input: z.strictObject({
    ...dropdownFields,
    source: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("thread"),
        threadId: z.string().min(1),
      }),
      z.strictObject({ kind: z.literal("file") }),
    ]),
    query_id: z.uuidv7().optional(),
  }),
  output: z.strictObject({
    options: z.array(
      z.strictObject({
        value: z.union([z.string(), z.number(), z.boolean()]),
        label: z.string(),
      }),
    ),
    truncated: z.boolean(),
  }),
});

export const listLocalDocumentDropdownOptions = defineCommand({
  name: "plugin.listLocalDocumentDropdownOptions",
  description:
    "Read the choices declared in a File observed by the registered runtime",
  input: runLocalDocumentQuery.input
    .omit({
      block: true,
      variables: true,
      fresh: true,
      sharedFiles: true,
    })
    .extend(dropdownFields),
  output: listDropdownOptions.output,
});
