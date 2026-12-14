import { createHmac } from "node:crypto";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import type { OriginalRowsPage } from "@work-system/protocol/rdb-structure";
import type { CommandContext } from "../../registry.ts";
import { deriveSecretKey } from "../../secret-key.ts";
import { currentRequest } from "../account/request.ts";

type Row = OriginalRowsPage["rows"][number];

export function rowEditSource(
  ctx: CommandContext,
  input: {
    branch?: string;
    schema: string;
    table: string;
    local_changes?: unknown[];
  },
  oid: number,
  effective: unknown[],
) {
  const { sessionId, secret } = currentRequest();
  const key = createHmac("sha256", deriveSecretKey(secret, "physical-row-edit"))
    .update(
      canonicalJson([
        ctx.actor.workspaceId,
        ctx.actor.memberId,
        sessionId,
        input.branch ?? "original",
        input.schema,
        input.table,
        oid,
        input.local_changes ?? [],
        effective,
      ]),
    )
    .digest();
  return (row: Pick<Row, "rowKey" | "values">, identity: string) =>
    createHmac("sha256", key)
      .update(canonicalJson([row.rowKey, row.values, identity]))
      .digest("base64url");
}
