import { Popover } from "@base-ui/react/popover";
import {
  type createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { useState } from "react";

type TabToastManager = ReturnType<typeof createToastManager>;

export type PluginImageSaveRetry = {
  /** Abort when this input expires, its source or write grant changes, or its tab closes. */
  signal: AbortSignal;
  /** Read live host state for the retained input, original file source and write permission. */
  canRetryOriginal: () => boolean;
  /** Retry the original operation. */
  onRetry: () => void;
};

export type PluginImageFailure =
  | {
      code: "invalid_input" | "too_large" | "rate_limited" | "conflict";
      retry?: never;
    }
  | { code: "save_failed"; retry?: PluginImageSaveRetry };

const messages = {
  too_large: "This image is too large.",
  rate_limited: "Too many images. Try again in a minute.",
  conflict: "The document changed. Paste or drop the image again.",
  invalid_input: "Unsupported image format.",
  save_failed: "Couldn't add the image.",
} satisfies Record<PluginImageFailure["code"], string>;

/** PB-17. Use the manager of the file tab that received this paste or drop. */
export function showPluginImageNotice(
  failure: PluginImageFailure,
  manager: Pick<TabToastManager, "add" | "update" | "close">,
): string {
  const notice = { type: "error", title: messages[failure.code] };
  const retry = failure.code === "save_failed" ? failure.retry : undefined;
  if (!retry || retry.signal.aborted || !retry.canRetryOriginal()) {
    return manager.add(notice);
  }

  let active = true;
  const retire = () => {
    active = false;
    retry.signal.removeEventListener("abort", withdraw);
  };
  const withdraw = () => {
    if (!active) return;
    retire();
    manager.update(id, { actionProps: undefined });
  };
  const id = manager.add({
    ...notice,
    onClose: retire,
    onRemove: retire,
    actionProps: {
      children: "Try again",
      onClick: () => {
        if (!active) return;
        const eligible = retry.canRetryOriginal() && !retry.signal.aborted;
        withdraw();
        if (!eligible) return;
        manager.close(id);
        retry.onRetry();
      },
    },
  });
  retry.signal.addEventListener("abort", withdraw, { once: true });
  if (retry.signal.aborted) withdraw();
  return id;
}

export type PluginFrameToasterProps = {
  manager: TabToastManager;
  /** Same auto-dismiss duration as the base Toaster. Zero keeps notices open. */
  timeout?: number;
};

/** Mount once in a TabFrame. Its image, file and attachment notices share this manager. */
export function PluginFrameToaster({
  manager,
  timeout,
}: PluginFrameToasterProps) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  return (
    <div
      ref={setContainer}
      className="pointer-events-none absolute inset-0 z-50 overflow-hidden contain-paint [&_[data-slot=toast-viewport]]:inset-x-4 [&_[data-slot=toast-viewport]]:ml-auto [&_[data-slot=toast-viewport]]:w-auto"
    >
      {container && (
        // The default Toaster inherits the nearest Base UI portal. Anchor it to this tab in split view.
        <Popover.Root>
          <Popover.Portal container={container} keepMounted>
            <Toaster toastManager={manager} timeout={timeout} />
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}
