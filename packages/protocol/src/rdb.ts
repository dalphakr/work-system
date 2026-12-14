import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataChange } from "./data-pulls.ts";

const rdbId = z.strictObject({ rdbId: z.uuid() });
const role = z.enum(["owner", "admin", "member"]);
const membershipResult = z.object({
  rdbId: z.uuid(),
  my_role: role.nullable(),
  changed: z.boolean(),
});
const rdbSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  display_name: z.string(),
  kind: z.enum(["builtin", "postgres"]),
  visibility: z.enum(["public", "private"]),
  status: z.enum(["available", "archived", "unavailable"]),
  my_role: role.nullable(),
  can_write: z.boolean(),
  require_review: z.boolean(),
});
const rdbDetail = rdbSummary.extend({
  server_version: z.string().optional(),
  included_schemas: z.array(z.string()).optional(),
  member_count: z.int().nonnegative(),
  sql_setup_required: z.boolean(),
});
export type RdbSummary = z.infer<typeof rdbSummary>;
export type RdbDetail = z.infer<typeof rdbDetail>;
const pgText = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => !v.includes("\0"));
export const pgConnection = z.strictObject({
  host: pgText.max(253),
  port: z.int().min(1).max(65535).default(5432),
  database: pgText,
  user: pgText,
  password: z.string().max(8192),
  sslMode: z.enum(["require", "verify-full", "disable"]).default("require"),
});
export type PgConnection = z.output<typeof pgConnection>;
const selectedSchemas = z.array(pgText).max(1024);
export const rdbCommands = {
  testConnection: defineCommand({
    name: "rdb.testConnection",
    description: "Test an external PostgreSQL connection",
    input: z.strictObject({ connection: pgConnection }),
    output: z.object({
      server_version: z.string(),
      can_write: z.boolean(),
      schemas: z.array(z.string()),
    }),
  }),
  connect: defineCommand({
    name: "rdb.connect",
    description: "Register an external database",
    input: z.strictObject({
      name: z.string().regex(/^[a-z0-9_]{2,32}$/),
      display_name: z.string().trim().min(1).max(80),
      visibility: z.enum(["public", "private"]),
      connection: pgConnection,
      included_schemas: selectedSchemas.optional(),
    }),
    output: rdbId,
  }),
  disconnect: defineCommand({
    name: "rdb.disconnect",
    description: "Archive an external database connection",
    input: rdbId,
    output: rdbId,
  }),
  reconnect: defineCommand({
    name: "rdb.reconnect",
    description: "Reconnect an archived external database",
    input: rdbId.extend({ connection: pgConnection.optional() }),
    output: rdbId,
  }),
  update: defineCommand({
    name: "rdb.update",
    description: "Update database settings",
    input: rdbId
      .extend({
        require_review: z.boolean().optional(),
        visibility: z.enum(["public", "private"]).optional(),
        display_name: z.string().trim().min(1).max(80).optional(),
        connection: pgConnection.partial({ password: true }).optional(),
        included_schemas: selectedSchemas.optional(),
      })
      .refine(
        (v) =>
          v.require_review !== undefined ||
          v.visibility !== undefined ||
          v.display_name !== undefined ||
          v.connection !== undefined ||
          v.included_schemas !== undefined,
        "Choose a setting to change.",
      ),
    output: rdbId.extend({ require_review: z.boolean(), changed: z.boolean() }),
  }),
  refreshStructure: defineCommand({
    name: "rdb.refreshStructure",
    description: "Refresh the database structure and recheck SQL availability",
    input: rdbId,
    output: z.object({
      rdbId: z.uuid(),
      schema_changed: z.boolean(),
      sql_setup_required: z.boolean(),
    }),
    agentReadable: true,
  }),
  addMembers: defineCommand({
    name: "rdb.addMembers",
    description: "Add workspace members to a database",
    input: rdbId.extend({
      memberIds: z.array(z.string().min(1)).min(1).max(100),
    }),
    output: rdbId.extend({ changed: z.boolean() }),
  }),
  removeMember: defineCommand({
    name: "rdb.removeMember",
    description: "Remove a member from a database",
    input: rdbId.extend({ memberId: z.string().min(1) }),
    output: rdbId.extend({ changed: z.boolean() }),
  }),
  setMemberRole: defineCommand({
    name: "rdb.setMemberRole",
    description: "Set a database member's role",
    input: rdbId.extend({
      memberId: z.string().min(1),
      role: z.enum(["admin", "member"]),
    }),
    output: rdbId.extend({ changed: z.boolean() }),
  }),
  listMembers: defineCommand({
    name: "rdb.listMembers",
    description: "List active database members in name order",
    input: rdbId,
    output: z.object({
      members: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          avatar: z.string().nullable(),
          role,
        }),
      ),
    }),
    agentReadable: true,
  }),
  join: defineCommand({
    name: "rdb.join",
    description: "Join a public database",
    input: rdbId,
    output: membershipResult,
  }),
  leave: defineCommand({
    name: "rdb.leave",
    description: "Leave a database you belong to",
    input: rdbId,
    output: membershipResult,
  }),
  list: defineCommand({
    name: "rdb.list",
    description: "List databases visible to the current workspace member",
    input: z.strictObject({
      archived: z.boolean().optional(),
      includeExternal: z.boolean().optional(),
    }),
    output: z.object({ rdbs: z.array(rdbSummary) }),
    agentReadable: true,
  }),
  get: defineCommand({
    name: "rdb.get",
    description: "Read database settings, membership count and SQL readiness",
    input: rdbId,
    output: rdbDetail,
    agentReadable: true,
  }),
};

export const dataCommands = {
  query: defineCommand({
    name: "data.query",
    description: "Query a readable data branch with read-only SQL",
    input: z.strictObject({
      query_id: z.uuidv7(),
      rdb: z.string().min(1),
      sql: z.string().min(1),
      branch: z.union([z.literal("original"), z.uuid()]).optional(),
      local_changes: z.array(dataChange).max(10000).optional(),
      limit: z.int().min(1).max(1000).default(100),
    }),
    output: z.object({
      columns: z.array(z.object({ name: z.string(), type: z.string() })),
      rows: z.array(z.array(z.string().nullable())),
      truncated: z.boolean(),
      elapsed_ms: z.int().nonnegative(),
    }),
    agentReadable: true,
  }),
  cancel: defineCommand({
    name: "data.cancel",
    description: "Cancel your own query by its request ID",
    input: z.strictObject({ query_id: z.uuidv7() }),
    output: z.object({}),
  }),
};
