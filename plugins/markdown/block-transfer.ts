import type { MarkdownBlockTransfer } from "@work-system/markdown/block-links";
import type { connectHost } from "./bridge.ts";

type BoundInput = {
  writeMarkdownBlocks?(
    event: ClipboardEvent | DragEvent,
    text: string,
  ): boolean;
  takeMarkdownBlocks?(event: ClipboardEvent | DragEvent): boolean;
};

export function fileBlockTransfer(
  host: Pick<ReturnType<typeof connectHost>, "request">,
  input: () => BoundInput | undefined,
) {
  const pending: Array<{ deliver: (text: string) => void; active: boolean }> =
    [];
  const transfer: MarkdownBlockTransfer = {
    write(event, text) {
      if (!input()?.writeMarkdownBlocks?.(event, text)) return false;
      void host
        .request("work-system/clipboard.write", {
          format: "markdownBlocks",
          operation: event.type === "dragstart" ? "drag" : "copy",
          text,
        })
        .catch(() => {});
      return true;
    },
    read(event) {
      if (!input()?.takeMarkdownBlocks?.(event)) return;
      return new Promise<string>((deliver) =>
        pending.push({ deliver, active: true }),
      );
    },
  };
  return {
    transfer,
    deliver(text: string) {
      const entry = pending.shift();
      if (entry?.active) entry.deliver(text);
    },
    cancel() {
      // Keep FIFO slots for replies already in flight when the view changed.
      for (const entry of pending) {
        if (entry.active) entry.deliver("");
        entry.active = false;
      }
    },
  };
}

export function pluginBlockInput() {
  const frame: Window & { workSystemPluginInput?: BoundInput } = window;
  return frame.workSystemPluginInput;
}
