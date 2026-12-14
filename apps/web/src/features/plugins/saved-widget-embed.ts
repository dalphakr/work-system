import type { PreparedEmbed } from "./embed-lease";
import { embedTransport } from "./embed-lease";
import type { SavedWidgetStart } from "./embed-presentation";
import { openaiCompatScript } from "./openai-compat-script";
import { connectResultGuest, type OpenedWidget } from "./result-guest";
import { watchSavedWidget } from "./saved-widget-events";
import type { viewAccess } from "./view-access";

/** The outer Markdown receives only the lease URL and wrapper size. Each check
 * replaces the result guest's port so queued messages cannot reach its successor. */
export function savedWidgetEmbed(
  widget: SavedWidgetStart,
  open: (signal: AbortSignal) => Promise<OpenedWidget>,
  access: ReturnType<typeof viewAccess>,
  onDeclarationChange: (listener: () => void) => () => void,
  sizeChanged: (height: number) => void,
): PreparedEmbed {
  let dispose: (() => void) | undefined;
  return {
    mount(_, port) {
      let pluginId: string | undefined;
      const lifetime = new AbortController();
      let stopGuest: (() => void) | undefined;
      function refresh() {
        stopGuest?.();
        stopGuest = undefined;
        port.postMessage({ savedWidget: widget, state: "checking" });
        if (access.get().state !== "active") return;

        const run = new AbortController();
        const child = new MessageChannel();
        const disconnect = connectResultGuest(
          embedTransport(child.port1),
          async (signal) => {
            const view = await open(signal);
            signal.throwIfAborted();
            pluginId = view.pluginId;
            return view;
          },
          run.signal,
          {
            startProxy: () =>
              port.postMessage({ savedWidget: widget, state: "opening" }, [
                child.port2,
              ]),
            ready: () => child.port1.postMessage({ resultReady: true }),
            resize: (height) =>
              child.port1.postMessage({ contentHeight: height }),
            expired: refresh,
            openaiScript: openaiCompatScript,
            failed: () => {
              stopGuest?.();
              stopGuest = undefined;
              port.postMessage({ savedWidget: widget, state: "unavailable" });
            },
          },
        );
        stopGuest = () => {
          run.abort();
          disconnect();
          child.port1.close();
          child.port2.close();
        };
      }
      port.addEventListener(
        "message",
        ({ data }) => {
          if (
            access.get().state === "active" &&
            Number.isFinite(data?.widgetHeight) &&
            data.widgetHeight > 0
          )
            sizeChanged(data.widgetHeight);
        },
        { signal: lifetime.signal },
      );
      const unwatch = watchSavedWidget(() => pluginId, refresh);
      const unsubscribe = access.subscribe(refresh);
      const unobserve = onDeclarationChange(refresh);
      dispose = () => {
        unobserve();
        unsubscribe();
        unwatch();
        lifetime.abort();
        stopGuest?.();
      };
      refresh();
    },
    close() {
      dispose?.();
    },
  };
}
