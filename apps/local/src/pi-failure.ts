import type { PiConnection } from "./pi-turn.ts";

const unknownFailure = "The model could not complete this turn.";
const secrets =
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+|\bBearer\s+\S+|\bsk-[\w-]{8,}|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

// Refusal codes from the Responses API, Sign in with ChatGPT (12-16) and the
// ChatGPT backend that mean the account has no usage left for now.
const usageLimitCodes = new Set([
  "subscription_sharing_usage_limit_exceeded",
  "usage_limit_reached",
  "usage_limit_exceeded",
  "rate_limit_exceeded",
  "insufficient_quota",
]);
const signedOutCodes = new Set([
  "token_expired",
  "invalid_token",
  "invalid_api_key",
  "unauthorized",
]);

/**
 * The refusal code the provider gave. The pi-ai patch appends "(code=…)" to an
 * HTTP error, a stream error event reads "Error Code …:", and a failed response
 * starts with its code.
 */
function refusalCode(text: string) {
  return (
    /\(code=([\w.-]+)\)/.exec(text)?.[1] ??
    /^Error Code ([\w.-]+):/.exec(text)?.[1] ??
    /^([a-z][a-z0-9_]+): /.exec(text)?.[1]
  );
}

function resetTime(text: string) {
  const resetsAt = /"?resets_at"?\s*[:=]\s*(\d{9,})/.exec(text)?.[1];
  if (resetsAt) return Number(resetsAt) * 1000;
  const resetsIn = /"?resets_in_seconds"?\s*[:=]\s*(\d+)/.exec(text)?.[1];
  if (resetsIn) return Date.now() + Number(resetsIn) * 1000;
}

// Same wording as a Codex or Claude Code run's usage limit (04 6-2).
function resetText(reset: number) {
  const at = new Date(reset);
  if (at.getTime() <= Date.now()) return "";
  const sameDay = at.toDateString() === new Date().toDateString();
  return ` Resets ${at.toLocaleString("en-US", {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  })}.`;
}

/**
 * The error sentence under a failed Work System harness run (04 6-2, 12-16),
 * without tokens or account identifiers.
 */
export function piFailure(
  message: string | undefined,
  connection: Pick<PiConnection, "model" | "chatGPTPlan">,
): string {
  if (!message?.trim()) return unknownFailure;
  const text = message.replace(secrets, "[redacted]").trim().slice(0, 600);
  const status = /^(\d{3})\b/.exec(text)?.[1];
  const code = refusalCode(text);
  const alias = connection.model.name || connection.model.id;
  if ((code && usageLimitCodes.has(code)) || status === "429") {
    const reset = resetTime(text);
    return `Usage limit reached for ${alias}.${reset ? resetText(reset) : ""}`;
  }
  if (code === "subscription_sharing_user_not_eligible")
    return "This ChatGPT plan can't be used here.";
  if ((code && signedOutCodes.has(code)) || status === "401")
    return connection.chatGPTPlan
      ? "Sign in to Work System and try again."
      : `Check the credentials for ${alias}.`;
  return `The model provider returned an error: ${text}`;
}
