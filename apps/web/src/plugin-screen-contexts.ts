import type {
  PluginModelContext,
  PluginScreenContext,
} from "@work-system/protocol/plugin-screen-context";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import type { ScreenContext } from "@work-system/ui/patterns/plugin/screen-context-chips";
import { useSyncExternalStore } from "react";
import { historyAccessOf } from "./history-access";
import { current, type Layout, type WidgetState } from "./layout";

type Source = {
  frameId: string;
  locationId: string;
  id: string;
  plugin: PluginIdentity;
  entrypoint: PluginScreenContext["entrypoint"];
  resource: string;
  file?: string;
  threadId?: string;
};
type Entry = {
  source: Source;
  value: PluginModelContext;
  clear: () => void;
  active: () => boolean;
};
const empty: readonly Entry[] = [];
function hasContext(value: PluginModelContext) {
  return (
    value.content?.some((block) => block.text.trim()) ||
    !!Object.keys(value.structuredContent ?? {}).length
  );
}

export function pluginScreenContexts() {
  const listeners = new Set<() => void>();
  const entries = new Map<string, Entry>();
  const owners = new Map<string, object>();
  let snapshot: readonly Entry[] = empty;
  function publish() {
    snapshot = [...entries.values()];
    for (const notify of listeners) notify();
  }
  function remove(frameId: string) {
    if (entries.delete(frameId)) publish();
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    snapshot: () => snapshot,
    retain(layout: Layout) {
      for (const [frameId, entry] of entries) {
        const frame = layout.frames[frameId];
        const location = frame && current(frame);
        if (
          location?.kind !== "plugin" ||
          location.id !== entry.source.locationId
        ) {
          owners.delete(frameId);
          remove(frameId);
        }
      }
    },
    invalidate(frameId: string, id: string) {
      if (entries.get(frameId)?.source.id === id) remove(frameId);
    },
    refresh: publish,
    bind(source: Source, clear: () => void, active: () => boolean) {
      const { frameId, id } = source;
      const owner = {};
      owners.set(frameId, owner);
      const previous = entries.get(frameId);
      const initial = previous?.source.id === id ? previous.value : undefined;
      const authorized = () => owners.get(frameId) === owner;
      if (initial) {
        entries.set(frameId, { source, value: initial, clear, active });
        publish();
      } else remove(frameId);
      return {
        latest: () => (authorized() ? entries.get(frameId)?.value : undefined),
        update(value: PluginModelContext) {
          if (!authorized()) return;
          if (!hasContext(value)) {
            remove(frameId);
            return;
          }
          entries.set(frameId, { source, value, clear, active });
          publish();
        },
        invalidate() {
          if (authorized()) remove(frameId);
        },
      };
    },
  };
}
export type PluginScreenContexts = ReturnType<typeof pluginScreenContexts>;
export type PluginContextFrame = {
  registry: PluginScreenContexts;
  frameId: string;
  layout: Layout;
  locationId?: string;
  /** 07 PB-08: keeps a plugin screen's widget state in the frame's history entry. */
  saveWidgetState?: (
    entryIndex: number,
    locationId: string,
    state: WidgetState | null,
    owner?: string,
  ) => void;
};

function eligible(frame: PluginContextFrame, entry: Entry, threadId?: string) {
  const { layout, frameId } = frame;
  const source = entry.source;
  const candidate = layout.frames[source.frameId];
  if (!candidate || source.frameId === frameId || !entry.active()) return false;
  const location = current(candidate);
  if (
    location.kind !== "plugin" ||
    location.id !== source.locationId ||
    historyAccessOf(layout.historyAccess, location)
  )
    return false;

  if (
    source.entrypoint === "thread" &&
    source.threadId === threadId &&
    threadId
  )
    return true;

  const owner =
    Object.keys(layout.drawers).find((id) => layout.drawers[id] === frameId) ??
    frameId;
  const panes = layout.tabs.find((tab) => tab.panes.includes(owner))?.panes ?? [
    owner,
  ];
  return (
    panes.includes(source.frameId) ||
    panes.some((pane) => layout.drawers[pane] === source.frameId)
  );
}
const subscribeEmpty = () => () => {};
const emptySnapshot = () => empty;

export function useComposerPluginContexts(
  frame: PluginContextFrame | undefined,
  threadId?: string,
) {
  const entries = useSyncExternalStore(
    frame?.registry.subscribe ?? subscribeEmpty,
    frame?.registry.snapshot ?? emptySnapshot,
    emptySnapshot,
  ).filter((entry) => frame && eligible(frame, entry, threadId));
  const screenContexts: ScreenContext[] = entries.map(({ source, value }) => ({
    id: source.id,
    plugin: source.plugin,
    text:
      value.content
        ?.map((block) => block.text)
        .join("\n")
        .trim()
        .split(/\r?\n/, 1)[0] || undefined,
  }));
  return {
    screenContexts,
    removeScreenContext(id: string) {
      entries.find((entry) => entry.source.id === id)?.clear();
    },
    read(): PluginScreenContext[] | undefined {
      if (!frame) return;
      const contexts = frame.registry
        .snapshot()
        .filter((entry) => eligible(frame, entry, threadId));
      if (!contexts.length) return;
      return contexts.map(({ source, value }) => ({
        ...value,
        id: source.id,
        plugin: source.plugin.name,
        title: source.plugin.displayName,
        entrypoint: source.entrypoint,
        resource: source.resource,
        file: source.file,
      }));
    },
  };
}
