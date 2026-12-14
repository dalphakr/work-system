import { randomUUID } from "node:crypto";
import { observeSchemaCreate } from "@work-system/db/schema-create";
import { checkSchema } from "@work-system/db/sql-policy";
import { createSchema } from "@work-system/protocol/schema-create";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { branchChanges } from "./branch-changes.ts";
import {
  calculateExternalSchemaCreate,
  isExternalRdb,
} from "./external-structure-calculate.ts";
import type { QueryRuntime } from "./query.ts";
import { recordingProofs } from "./recording-moves.ts";
import { columnError } from "./table-column-add.ts";
import { inspect } from "./table-column-drop.ts";

export function registerSchemaCreate(
  registry: Registry,
  current: () => QueryRuntime | undefined,
  ready: () => Promise<boolean>,
) {
  const calculateSchemaCreate = async (
    input: z.output<typeof createSchema.input>,
    ctx: CommandContext,
  ) => {
    if (isExternalRdb(ctx, input.rdb))
      return calculateExternalSchemaCreate(ctx, input);
    const runtime = current();
    const { schema, ...scope } = input;
    const changes = await branchChanges(scope, ctx, runtime, "write");
    try {
      checkSchema(schema, false);
      if (!(await ready()))
        throw new CommandError(
          "sql_setup_required",
          "Database roles are required to run SQL or change the schema.",
          503,
        );
      if (!runtime)
        throw new CommandError(
          "rdb_unavailable",
          "The database is unavailable.",
          503,
        );
      if (
        changes.some(
          (c) =>
            c.op === "structure" &&
            c.targetKind === "schema" &&
            c.schemaName === schema,
        )
      )
        throw new CommandError(
          "conflict",
          "This branch already changes the schema.",
          409,
        );
      const structureReadAt = await runtime.run(randomUUID(), (signal) =>
        inspect(ctx, runtime, signal, (c) => observeSchemaCreate(c, schema)),
      );
      return createSchema.output.parse({
        changes: [
          {
            op: "structure",
            targetKind: "schema",
            rdbId: ctx.actor.workspaceId,
            branch: input.branch,
            schemaName: schema,
            name: schema,
            structureReadAt,
            before: null,
            after: { name: schema },
          },
        ],
      });
    } catch (e) {
      throw columnError(e);
    }
  };
  registry.register(createSchema, recordingProofs(calculateSchemaCreate));
}
