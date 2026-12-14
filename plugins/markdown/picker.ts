import type { MarkdownHostPicker } from "@work-system/editor";
import {
  pluginBridge,
  pluginBridgeResults,
} from "@work-system/protocol/plugins";
import type { connectHost } from "./bridge";

export function markdownHostPicker(
  host: ReturnType<typeof connectHost>,
): MarkdownHostPicker {
  return (input, signal) => {
    const pickerId = crypto.randomUUID();
    const open = "work-system/picker.open";
    const close = () => {
      const method = "work-system/picker.close";
      void host
        .request(method, pluginBridge[method].parse({ pickerId }))
        .catch(() => {});
    };
    signal.addEventListener("abort", close, { once: true });
    return {
      result: host
        .request(open, pluginBridge[open].parse({ ...input, pickerId }), signal)
        .then((value) => pluginBridgeResults[open].parse(value).markdown)
        .finally(() => signal.removeEventListener("abort", close)),
      update(query) {
        if (signal.aborted) return;
        const method = "work-system/picker.update";
        void host
          .request(method, pluginBridge[method].parse({ pickerId, query }))
          .catch(() => {});
      },
      key(key) {
        if (signal.aborted) return;
        const method = "work-system/picker.key";
        void host
          .request(method, pluginBridge[method].parse({ pickerId, key }))
          .catch(() => {});
      },
    };
  };
}
