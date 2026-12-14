import { accountWindows } from "@work-system/protocol/account-windows";
import { z } from "zod";
import { ProviderFailure } from "../model-health.ts";

const detail = z.object({
  codexErrorInfo: z.unknown().optional(),
  httpStatusCode: z.number().optional(),
});
export function codexHealthFailure(data: unknown) {
  const parsed = detail.safeParse(data);
  if (!parsed.success) return;
  const info = parsed.data.codexErrorInfo;
  const http = z
    .object({
      httpConnectionFailed: z.object({ httpStatusCode: z.number().nullable() }),
    })
    .safeParse(info);
  const status = http.success
    ? http.data.httpConnectionFailed.httpStatusCode
    : parsed.data.httpStatusCode;
  if (info === "unauthorized" || status === 401 || status === 403)
    return new ProviderFailure(
      "signed_out",
      "Sign in to Codex on the server again.",
    );
  if (
    info === "usageLimitExceeded" ||
    info === "rateLimitExceeded" ||
    status === 429
  )
    return new ProviderFailure(
      "usage_limit",
      "Server Codex reached its usage limit.",
    );
}
export function quotaReset(data: unknown) {
  const now = new Date();
  const exhausted = accountWindows([], data, now.toISOString(), true).flatMap(
    (w) => (w.usedPercent >= 100 && w.resetsAt ? [w.resetsAt * 1000] : []),
  );
  const reset = new Date(Math.max(...exhausted));
  return reset > now ? reset : null;
}
