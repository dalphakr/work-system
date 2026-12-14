import type { AccountWindow } from "@work-system/protocol/account-windows";

/** A harness failure that 04 6-2 names with its own sentence. */
export type AccountFailure =
  | { kind: "signed_out" }
  | { kind: "usage_limit"; resetsAt?: number };

/** Classifies a failed Codex turn by its codexErrorInfo, never its prose. */
export function codexAccountFailure(info: unknown): AccountFailure | undefined {
  const status =
    info && typeof info === "object"
      ? Object.values(info).find(
          (value): value is { httpStatusCode: number } =>
            !!value &&
            typeof value === "object" &&
            "httpStatusCode" in value &&
            typeof value.httpStatusCode === "number",
        )?.httpStatusCode
      : undefined;
  if (info === "unauthorized" || status === 401 || status === 403)
    return { kind: "signed_out" };
  if (
    info === "usageLimitExceeded" ||
    info === "rateLimitExceeded" ||
    status === 429
  )
    return { kind: "usage_limit" };
}

/** Classifies a failed Claude Code turn by the assistant message's error field. */
export function claudeAccountFailure(
  error: unknown,
  resetsAt?: number,
): AccountFailure | undefined {
  if (error === "authentication_failed") return { kind: "signed_out" };
  if (error === "rate_limit") return { kind: "usage_limit", resetsAt };
}

/** The latest reset among the account windows the harness reported as used up. */
function exhaustedReset(windows: readonly AccountWindow[]) {
  const resets = windows.flatMap((w) =>
    w.usedPercent >= 100 && w.resetsAt ? [w.resetsAt] : [],
  );
  return resets.length ? Math.max(...resets) : undefined;
}

function resetText(resetsAt: number) {
  const reset = new Date(resetsAt * 1000);
  if (reset.getTime() <= Date.now()) return "";
  const sameDay = reset.toDateString() === new Date().toDateString();
  const at = reset.toLocaleString("en-US", {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
  return ` Resets ${at}.`;
}

/** The error sentence under a failed run's status line (04 6-2). */
export function accountFailureMessage(
  failure: AccountFailure,
  harness: "Codex" | "Claude Code",
  run: { agentName?: string; accountLimits?: AccountWindow[] },
) {
  // Runs on this device use the harness's own sign-in, so the harness is what to sign in to.
  if (failure.kind === "signed_out")
    return `Sign in to ${harness} and try again.`;
  const resetsAt = failure.resetsAt ?? exhaustedReset(run.accountLimits ?? []);
  return `Usage limit reached for ${run.agentName ?? harness}.${
    resetsAt ? resetText(resetsAt) : ""
  }`;
}

/** Work System's MCP server did not start for this run (04 6-2). */
export const toolsUnavailable = "Work System tools are unavailable.";
