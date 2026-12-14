import type { createToastManager } from "@work-system/ui/components/ui/toast";
import { CommandError, serverUnreachable } from "./api.ts";
import { LocalCommandError } from "./features/local/client.ts";

/**
 * The reason the server or the local runtime gave for refusing an action.
 * Other errors carry raw causes, so they add no second sentence (P-257).
 */
export function failureReason(error: unknown): string | undefined {
  return error instanceof CommandError || error instanceof LocalCommandError
    ? error.message || undefined
    : undefined;
}

/** "Couldn't {verb} {object}." followed by the reason when there is one. */
export function failureText(first: string, error: unknown): string {
  const reason = failureReason(error);
  return reason ? `${first} ${reason}` : first;
}

/**
 * Failures that trying again may fix: the request never reached the server or
 * its answer couldn't be read (P-257). Refusals for access, input or a
 * conflict don't invite another try.
 */
export function retryableFailure(error: unknown): boolean {
  return (
    serverUnreachable(error) ||
    (error instanceof CommandError && error.code === "invalid_response")
  );
}

type Notices = Pick<ReturnType<typeof createToastManager>, "add" | "close">;

/**
 * A toast for an action that failed outside a Dialog: the first sentence as
 * its title and the reason as its description, with Try again when trying
 * again may help and the action can be repeated (P-257).
 */
export function notifyFailure(
  notices: Notices | undefined,
  title: string,
  error: unknown,
  retry?: () => void,
  description = failureReason(error),
) {
  if (!notices) return;
  const id = notices.add({
    type: "error",
    title,
    description,
    actionProps:
      retry && retryableFailure(error)
        ? {
            children: "Try again",
            onClick: () => {
              notices.close(id);
              retry();
            },
          }
        : undefined,
  });
}
