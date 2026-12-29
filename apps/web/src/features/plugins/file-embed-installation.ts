import { pluginCommands } from "@work-system/protocol/plugins";
import { CommandError, callCommand } from "../../api.ts";
import { isIPad } from "../../ipad/platform.ts";
import type { parentDocument } from "./document-reference.ts";
import type { PreparedEmbed } from "./embed-lease.ts";
import type { PluginView } from "./gateway.ts";
import { iPadInstallation } from "./ipad-gateway.ts";
import { savedWidgetReleaseChanged } from "./saved-widget.ts";
import type { viewAccess } from "./view-access.ts";

// A permission check can remount the Markdown iframe without replacing the parent grant.
type Viewer = NonNullable<PreparedEmbed["viewer"]>;
const previous = new WeakMap<PluginView, Map<string, Viewer>>();
export function previousFileViewer(view: PluginView, markdown: string) {
  return previous.get(view)?.get(markdown);
}
export async function fileViewerStatus(
  pluginId: string,
  signal: AbortSignal,
  knownName?: string,
) {
  try {
    if (isIPad()) return await iPadInstallation(pluginId, signal);
    return await callCommand(
      {
        ...pluginCommands.get,
        output: pluginCommands.get.output.pick({
          status: true,
          displayName: true,
        }),
      },
      { pluginId },
      signal,
    );
  } catch (cause) {
    // A disabled installation is absent from a Member's catalog. Only reuse an
    // identity already observed for this parent and exact reference.
    if (
      knownName &&
      cause instanceof CommandError &&
      cause.code === "not_found"
    ) {
      return { status: "disabled", displayName: knownName };
    }
    throw cause;
  }
}

export function trackFileViewer(
  view: PluginView,
  markdown: string,
  viewer: Viewer,
  child: PreparedEmbed,
  access: ReturnType<typeof viewAccess>,
  source: ReturnType<typeof parentDocument>,
  disabled: boolean,
  sizeChanged: (height: number) => void,
): PreparedEmbed {
  let entries = previous.get(view);
  if (!entries) {
    entries = new Map();
    previous.set(view, entries);
  }
  entries.set(markdown, viewer);
  let stop: (() => void) | undefined;
  return {
    mount(peer, port, reload) {
      const lifetime = new AbortController();
      let pending: AbortController | undefined;
      const readable = () =>
        access.get().state === "active" && source.hasEmbed(markdown);
      let changed = true;
      function check() {
        if (!readable()) {
          port.postMessage({ hidden: true });
          pending?.abort();
          if (!source.hasEmbed(markdown)) previous.get(view)?.delete(markdown);
          return;
        }
        if (disabled) port.postMessage({ hidden: false });
        if (!changed) return;
        pending?.abort();
        const request = new AbortController();
        pending = request;
        void fileViewerStatus(
          viewer.pluginId,
          request.signal,
          viewer.displayName,
        ).then(
          (row) => {
            if (request.signal.aborted || !readable()) return;
            changed = false;
            if ((row.status === "disabled") !== disabled) reload();
          },
          () => {},
        );
      }
      function onChange(event: Event) {
        if (event instanceof CustomEvent && event.detail !== viewer.pluginId)
          return;
        changed = true;
        queueMicrotask(() => {
          if (!lifetime.signal.aborted) check();
        });
      }
      window.addEventListener(savedWidgetReleaseChanged, onChange, {
        signal: lifetime.signal,
      });
      window.addEventListener("work-system:reconnected", onChange, {
        signal: lifetime.signal,
      });
      if (disabled)
        port.addEventListener(
          "message",
          ({ data }) => {
            if (
              readable() &&
              Number.isFinite(data?.widgetHeight) &&
              data.widgetHeight > 0
            )
              sizeChanged(data.widgetHeight);
          },
          { signal: lifetime.signal },
        );
      const unparent = access.subscribe(check);
      const undeclare = source.watchEmbed(markdown, check);
      stop = () => {
        lifetime.abort();
        pending?.abort();
        unparent();
        undeclare();
      };
      child.mount(peer, port, reload);
      // Catch a toggle between preparing the child and binding the wrapper's port.
      check();
    },
    close() {
      stop?.();
      child.close();
    },
  };
}
