import type { DataContextLocation } from "@work-system/protocol/context";
import type { CommandContext } from "../../registry.ts";
import { rememberExcerptAccess } from "../agent-runs/context-bindings.ts";
import { references } from "./projection.ts";
import type { Piece } from "./representation.ts";

export function memberViewer(ctx: CommandContext) {
  return (
    !ctx.actor.agentId &&
    !ctx.actor.runId &&
    !ctx.pluginPosts &&
    !ctx.pluginSqlView &&
    !ctx.authenticatedMentionAgent &&
    !ctx.onBehalfOfCloudAgent
  );
}

export function delegatedContext(ctx: CommandContext) {
  return (
    !!ctx.actor.runId &&
    !ctx.authenticatedMentionAgent &&
    !ctx.onBehalfOfCloudAgent
  );
}

// A tool can read a subset of a thread or a delta. Bind the material in
// that response to the authenticated run, never a caller's replay list.
export async function bindPieces(
  ctx: CommandContext,
  pieces: Piece[],
  primary?: DataContextLocation,
) {
  const { threads: ids, dependencies } = references(pieces, primary);
  for (const piece of pieces) {
    for (const id of piece.protectedIds ?? []) ids.add(id);
    if (piece.excerptKind === "removed") continue;
    for (const id of piece.journalIds ?? piece.ids) ids.add(id);
    if (piece.editHolder) ids.add(piece.editHolder);
  }
  if (ids.size || dependencies.length)
    await rememberExcerptAccess(ctx, [...ids], dependencies);
}
