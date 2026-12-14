import type { createToastManager } from "@work-system/ui/components/ui/toast";
import { cn } from "@work-system/ui/lib/utils";

type ToastOptions = Parameters<ReturnType<typeof createToastManager>["add"]>[0];

/**
 * Git's own text, shown as is (LF-07). It keeps Git's line breaks, breaks long
 * paths and URLs anywhere, and scrolls once it reaches its height limit.
 */
export function GitMessage({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <span
      data-slot="git-message"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the scrollable Git output needs keyboard access.
      tabIndex={0}
      className={cn(
        "block max-h-50 overflow-y-auto whitespace-pre-wrap wrap-anywhere select-text",
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * The toast for setting or clearing the current issue that failed outside a
 * Dialog: from the issue header, a menu or the composer (BR-04, BR-05, LF-07,
 * P-280). It stays until closed so Git's text can be read. Add Try again only
 * when fetch couldn't reach the remote (P-257). An authentication failure opens
 * Connect GitHub instead (GH-07).
 */
export function branchSwitchFailedToast({
  target,
  message,
}: {
  /** The Issue ID, or the default branch when clearing the current issue. */
  target: string;
  /** Git's text. */
  message: string;
}): ToastOptions {
  return {
    type: "error",
    title: `Couldn't switch to ${target}.`,
    description: <GitMessage className="max-h-24">{message}</GitMessage>,
    timeout: 0,
  };
}

/**
 * The toast after the switch (BR-04 6–8, BR-07). Without problems it is a
 * success that closes by itself. When the branch and origin diverged or the
 * saved changes couldn't be restored, the member has to act, so it says what to
 * do and stays until closed.
 */
export function branchSwitchedToast({
  target,
  branch,
  diverged = false,
  restoreFailed = false,
}: {
  /** The Issue ID, or the default branch when clearing the current issue. */
  target: string;
  /** The branch switched to. */
  branch: string;
  /** Neither the local branch nor origin contains the other (BR-04 6). */
  diverged?: boolean;
  /** The stash saved for this branch conflicted and was kept (BR-07). */
  restoreFailed?: boolean;
}): ToastOptions {
  const title = `Switched to ${target}`;
  if (!diverged && !restoreFailed) return { type: "success", title };
  return {
    type: "warning",
    title,
    description: (
      <span className="flex flex-col gap-1 wrap-anywhere select-text">
        {diverged && (
          <span>
            Your branch and origin have diverged. Merge or rebase it before you
            push.
          </span>
        )}
        {restoreFailed && (
          <span>
            Couldn't restore your saved changes on {branch}. They're still in
            git stash.
          </span>
        )}
      </span>
    ),
    timeout: 0,
  };
}
