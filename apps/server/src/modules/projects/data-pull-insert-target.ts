import { createHmac, timingSafeEqual } from "node:crypto";
import { OriginalInsertError } from "@work-system/db/apply-original-inserts";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { observeInsertConflictTarget } from "@work-system/db/original-row-edits";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import type { dataPullCommands } from "@work-system/protocol/data-pulls";
import type { RowChange } from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-key";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { deriveSecretKey } from "../../secret-key.ts";
import { currentRequest } from "../account/request.ts";

type Select = z.output<typeof dataPullCommands.prepareInsertTarget.input>;
type Target = z.output<
  typeof dataPullCommands.prepareInsertTarget.output
>["insertTarget"];

export async function selectInsertTarget(
  ctx: CommandContext,
  input: Select,
  row: Extract<RowChange, { op: "insert" }>,
  expected?: Target,
) {
  const after = z.record(z.string(), sqlCell).parse(row.after);
  if (!row.relationOid)
    throw new CommandError("conflict", "The original table has changed.", 409);
  const scope = {
    workspaceId: ctx.actor.workspaceId,
    rdbId: row.rdbId,
    memberId: ctx.actor.memberId,
  };
  function confirmation(observed: Pick<Target, "originalRowId" | "before">) {
    return createHmac(
      "sha256",
      deriveSecretKey(currentRequest().secret, "pr-insert-conflict-target"),
    )
      .update(
        canonicalJson([scope, input, observed.originalRowId, observed.before]),
      )
      .digest("hex");
  }
  if (
    expected &&
    !timingSafeEqual(
      Buffer.from(expected.confirmation, "hex"),
      Buffer.from(confirmation(expected), "hex"),
    )
  )
    throw new CommandError(
      "pull_request_changed",
      "Confirm this row for the current pull request.",
      409,
    );
  try {
    const observed = await observeInsertConflictTarget(
      ctx.db,
      scope,
      {
        relationOid: row.relationOid,
        schema: row.schemaName,
        table: row.tableName,
      },
      input.selectedKey,
      after,
      expected,
    );
    const selected = input.selectedKey;
    const newValues = selected.columns.map((col) => {
      const value = after[col.name];
      if (!value)
        throw new CommandError(
          "conflict",
          "The selected key has changed.",
          409,
        );
      return value;
    });
    const changedColumns = Object.fromEntries(
      Object.entries(after).filter(
        ([name, v]) => v.text !== observed.before[name]?.text,
      ),
    );
    const update: RowChange = {
      ...row,
      op: "update",
      originalRowId: observed.originalRowId,
      before: observed.before,
      // An explicitly selected identical row remains a witnessed edit, including at merge.
      after: Object.keys(changedColumns).length ? changedColumns : after,
      rowKey: { ...selected, newValues },
      primaryKey:
        selected.kind === "primary"
          ? Object.fromEntries(
              Object.entries(observed.before).filter(([n]) =>
                selected.columns.some((c) => c.name === n),
              ),
            )
          : undefined,
    };
    return {
      update,
      insertTarget: {
        selectedKey: selected,
        ...observed,
        confirmation: confirmation(observed),
      },
    };
  } catch (error) {
    if (error instanceof OriginalInsertError)
      throw new CommandError(
        error.code,
        error.message,
        error.code === "forbidden"
          ? 403
          : error.code === "conflict"
            ? 409
            : 503,
      );
    if (error instanceof OrdinaryDdlGuardError)
      throw new CommandError(
        error.reason === "busy" ? "busy" : "rdb_unavailable",
        error.message,
        503,
      );
    throw error;
  }
}
