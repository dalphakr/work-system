import type { ComposerAgentLookup } from "@work-system/ui/patterns/composer/composer-context";
import { failureReason, retryableFailure } from "../../action-failure.ts";
import { CommandError } from "../../api.ts";
import { LocalCommandError } from "../local/client.ts";

// The device bridge can reject a fetch before it has a command response.
// Never render a raw exception, or retry a denied registration.
export function agentLookupFailure(
  error: unknown,
  retry: () => void,
): ComposerAgentLookup {
  const network = error instanceof TypeError;
  const canRetry =
    network ||
    retryableFailure(error) ||
    (error instanceof LocalCommandError &&
      [
        "timeout",
        "runtime_unavailable",
        "server_unreachable",
        "invalid_response",
      ].includes(error.code)) ||
    (error instanceof CommandError &&
      (error.status === 408 || error.status >= 500));
  return {
    state: "failed",
    reason: network ? "Can't reach the server." : failureReason(error),
    onRetry: canRetry ? retry : undefined,
  };
}
