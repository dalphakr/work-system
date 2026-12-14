import { getEntity, listEntities } from "@work-system/protocol/entities";
import { dataCommands } from "@work-system/protocol/rdb";
import {
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import { z } from "zod";
import { LocalError } from "./http.ts";
import type { listRunChanges } from "./run-data-read.ts";

// 04 9-12, 08 DA-05, DV-05: the runtime answers the Agent's data reads that
// read a data branch. It picks the branch the run is on unless the Agent
// names one and sends this registration's changes on that branch with the
// read. The Agent never supplies changes itself.
const branch = z
  .union([z.literal("original"), z.uuid()])
  .optional()
  .describe(
    "original or an Issue ID. Omit to use the current project Issue on this device, or Original if there is no current Issue.",
  );
const branchNote =
  "Omit branch to use the current project Issue on this device, or Original if there is no current Issue. This registration's unsent changes on that branch are included.";
const [rowRequest] = tableCommands.rows.input.options;
// Every read sends the branch and this registration's changes on it.
const onBranch = (input: Record<string, unknown>, snapshot: Snapshot) => ({
  ...input,
  branch: snapshot.branch,
  local_changes: snapshot.changes,
});

type Snapshot = Awaited<ReturnType<typeof listRunChanges>>;
type BranchRead = {
  command: string;
  input: z.ZodObject;
  description: string;
  // The server's input for this branch and these changes.
  wire(input: Record<string, unknown>, snapshot: Snapshot): unknown;
};

const reads: Record<string, BranchRead> = {
  schema_list: {
    command: schemaCommands.list.name,
    input: schemaCommands.list.input
      .omit({ local_changes: true })
      .extend({ branch }),
    description: `Lists the schemas of a database and their table counts on a database branch. ${branchNote}`,
    wire: onBranch,
  },
  table_list: {
    command: tableCommands.list.name,
    input: tableCommands.list.input
      .omit({ local_changes: true })
      .extend({ branch }),
    description: `Lists the tables and views of a schema on a database branch. Tables the branch adds have branch_status "added". ${branchNote}`,
    wire: onBranch,
  },
  table_describe: {
    command: tableCommands.describe.name,
    input: tableCommands.describe.input
      .omit({ local_changes: true })
      .extend({ branch }),
    description: `Describes a table's columns, keys, indexes and constraints on a database branch. ${branchNote}`,
    wire: onBranch,
  },
  data_query: {
    command: dataCommands.query.name,
    input: dataCommands.query.input
      .omit({ local_changes: true })
      .extend({ branch }),
    description: `Runs read-only SQL on a database branch and returns columns, rows and whether they were cut. ${branchNote}`,
    wire: onBranch,
  },
  table_rows: {
    command: tableCommands.rows.name,
    input: rowRequest
      .omit({ local_changes: true, includeEditSource: true })
      .extend({ branch }),
    description: `Reads a page of a table's rows on a database branch. ${branchNote}`,
    // Original rows with this device's changes come with their edit source,
    // and rows found from an Entity link keep that request's shape.
    wire: (input, snapshot) =>
      snapshot.branch !== "original"
        ? { ...input, branch: snapshot.branch, local_changes: snapshot.changes }
        : !snapshot.changes.length
          ? { ...input, branch: "original" }
          : input.entityLink
            ? {
                ...input,
                branch: "original",
                local_changes: snapshot.changes,
              }
            : {
                ...input,
                branch: "original",
                includeEditSource: true,
                local_changes: snapshot.changes,
              },
  },
  entity_list: {
    command: listEntities.name,
    input: listEntities.input.omit({ local_changes: true }).extend({ branch }),
    description: `Reads the Entities of a database with their keys and links on a database branch. ${branchNote}`,
    wire: onBranch,
  },
  entity_get: {
    command: getEntity.name,
    input: getEntity.input.omit({ local_changes: true }).extend({ branch }),
    description: `Reads an Entity's key row, its related rows and row threads on a database branch. ${branchNote}`,
    wire: onBranch,
  },
};

export const branchReadTools = Object.entries(reads).map(([name, read]) => ({
  name,
  description: read.description,
  inputSchema: z.toJSONSchema(read.input, { io: "input" }),
}));

export function isBranchRead(name: string) {
  return Object.hasOwn(reads, name);
}

export async function readRunBranch(
  name: string,
  raw: unknown,
  read: (scope: { rdb: string; branch?: string }) => Promise<Snapshot>,
  post: (name: string, input: unknown) => Promise<unknown>,
  signal: AbortSignal,
) {
  const tool = reads[name];
  if (!tool)
    throw new LocalError("not_found", "This tool is unavailable.", 404);
  const parsed = tool.input.safeParse(raw);
  if (!parsed.success)
    throw new LocalError("invalid_input", z.prettifyError(parsed.error));
  const input: Record<string, unknown> = parsed.data;
  const scope = z
    .object({ rdb: z.string(), branch: z.string().optional() })
    .parse(input);
  const snapshot = await read(scope);
  const result = await post(tool.command, tool.wire(input, snapshot));
  const current = await read(scope);
  signal.throwIfAborted();
  // The answer stands for the changes it was read with.
  if (current.branch !== snapshot.branch || current.hash !== snapshot.hash)
    throw new LocalError(
      "conflict",
      "The data branch changed during this read. Read it again.",
      409,
    );
  return result;
}
