import {
  agentToolName,
  approvalBasis,
  confirmReason,
  delegatedActionGroup,
  delegatedActionName,
} from "@work-system/protocol/agent-runs";
import type {
  WorkLogToolCallItem,
  WorkLogValue,
} from "@work-system/ui/patterns/agent/index";
import { z } from "zod";
import type { RunRecord } from "./agent-run-data.ts";

export const issueApprovalMethod = "workSystem/action/requestApproval";
// The device records why a second call ran without a card (04 9-15).
export const approvalBasisMethod = "workSystem/action/approvalBasis";

const fields = z.record(z.string(), z.unknown());
function record(value: unknown) {
  return fields.safeParse(value).data ?? {};
}
function parsed(summary: unknown): unknown {
  if (typeof summary !== "string") return undefined;
  try {
    return JSON.parse(summary);
  } catch {
    return undefined;
  }
}
// The error a tool call returned. Codex records the MCP result with the error
// as JSON text in its content, Claude Code the text itself.
function resultError(summary: string | undefined) {
  const result = parsed(summary);
  const content = Array.isArray(result) ? result : record(result).content;
  const texts = Array.isArray(content)
    ? content.map((part) => parsed(record(part).text))
    : [];
  for (const value of [result, ...texts]) {
    const error = record(record(value).error);
    if (typeof error.code === "string") return error;
  }
  return undefined;
}
function workLogValue(value: unknown): WorkLogValue | undefined {
  return z.json().safeParse(value).data ?? undefined;
}
function isTwoStepCard(row: RunRecord | undefined) {
  return (
    row?.entry.kind === "request" && row.entry.method === issueApprovalMethod
  );
}
export function isApprovalBasis(row: RunRecord) {
  return (
    row.entry.kind === "unknown" && row.entry.method === approvalBasisMethod
  );
}
// The command a tool call ran. Claude Code prefixes the server's tool name.
function commandOf(tool: string) {
  return delegatedActionName.options.find((command) => {
    const name = agentToolName(command);
    return tool === name || tool.endsWith(`__${name}`);
  });
}
const approvalByScope = {
  run: "allowed-for-run",
  always: "always-allowed",
} as const;

// The second call of a two-step action carries confirm_token and reason (04
// 9-15). Its work log item shows the effect, the reason, and why it ran
// without or after an approval card.
export function twoStepConfirmation(
  rows: readonly RunRecord[],
  index: number,
): WorkLogToolCallItem["confirmation"] {
  const entry = rows[index]?.entry;
  if (entry?.kind !== "tool_call") return undefined;
  const args = record(parsed(entry.detail.argumentsSummary));
  const reason = confirmReason.safeParse(args.reason).data;
  const token = args.confirm_token;
  // A second call that failed didn't run.
  if (typeof token !== "string" || !reason) return undefined;
  if (resultError(entry.detail.resultSummary)) return undefined;
  const command = commandOf(entry.detail.name);
  const detailOf = (row: RunRecord) =>
    record(
      row.entry.kind === "request"
        ? row.entry.request.params
        : row.entry.kind === "unknown" && row.entry.detail,
    );
  // The device records the confirm_token on the card and the ruling of this
  // call, so parallel calls keep their own. The closest one wins when an
  // Agent sent the same token again.
  const closest = (match: (row: RunRecord) => boolean) => {
    let found: RunRecord | undefined;
    let distance = Number.POSITIVE_INFINITY;
    for (const [at, row] of rows.entries()) {
      if (at === index || !match(row) || Math.abs(at - index) >= distance)
        continue;
      found = row;
      distance = Math.abs(at - index);
    }
    return found;
  };
  const ownCard = closest(
    (row) => isTwoStepCard(row) && detailOf(row).confirmToken === token,
  );
  // Devices before the token on the card leave the card for this call
  // between it and the next tool call. Claude Code records the call after
  // its result, so the card comes before it.
  const isCall = (row: RunRecord) => row.entry.kind === "tool_call";
  const later = rows.slice(index + 1);
  const nextCall = later.findIndex(isCall);
  const earlier = rows.slice(0, index);
  const previousCall = earlier.findLastIndex(isCall);
  const legacyCard = (row: RunRecord) =>
    isTwoStepCard(row) &&
    detailOf(row).confirmToken === undefined &&
    detailOf(row).command === command;
  const card =
    ownCard ??
    (nextCall === -1 ? later : later.slice(0, nextCall)).find(legacyCard) ??
    earlier.slice(previousCall + 1).findLast(legacyCard);
  const ruling = closest(
    (row) =>
      isApprovalBasis(row) &&
      detailOf(row).confirmToken === token &&
      detailOf(row).command === command,
  );
  const recorded = ruling
    ? approvalBasis.safeParse(detailOf(ruling).approval).data
    : undefined;
  const issued = earlier
    .map((row) =>
      row.entry.kind === "tool_call"
        ? resultError(row.entry.detail.resultSummary)
        : undefined,
    )
    .findLast((error) => error?.confirm_token === token);
  const cardEffect =
    card?.entry.kind === "request"
      ? record(card.entry.request.params).effect
      : undefined;
  const effect = workLogValue(cardEffect ?? issued?.effect);
  if (card) {
    const resolution = card.resolution;
    if (resolution?.status !== "resolved" || resolution.outcome !== "allowed")
      return undefined;
    const scope = resolution.scope;
    return {
      effect,
      reason,
      approval:
        scope === "run" || scope === "always"
          ? approvalByScope[scope]
          : "allowed",
    };
  }
  // The server's ruling when the call ran, including an Always allow saved in
  // the Agent's settings and Full access (9-5, 9-14).
  if (recorded) return { effect, reason, approval: recorded };
  // Without a card, an earlier Allow for this run or Always allow on a card of
  // the same group in this run let it through (9-5). Devices before the
  // recorded ruling leave only this.
  const group = command && delegatedActionGroup(command, args);
  const reach = earlier.findLast((row) => {
    const scope =
      row.resolution?.status === "resolved" &&
      row.resolution.outcome === "allowed"
        ? row.resolution.scope
        : undefined;
    return (
      isTwoStepCard(row) &&
      row.entry.kind === "request" &&
      (scope === "run" || scope === "always") &&
      record(row.entry.request.params).group === group
    );
  });
  const scope =
    reach?.resolution?.status === "resolved"
      ? reach.resolution.scope
      : undefined;
  return {
    effect,
    reason,
    approval:
      scope === "run" || scope === "always"
        ? approvalByScope[scope]
        : "not-needed",
  };
}
