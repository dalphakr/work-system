import type { FileAddress } from "@work-system/protocol/file-comments";
import { useSyncExternalStore } from "react";
import type { Session } from "../../feature";
import type { PluginCommentOrigin } from "../plugins/comment-origin";
import { pluginLocation } from "../plugins/location";

type ThreadIds = ReadonlySet<string>;
type Observe = (update: (ids: ThreadIds) => void) => () => void;
const observers = new Set<() => void>();
const frames = new Map<string, { key: string; ids: ThreadIds }>();

function sourceKey(origin: PluginCommentOrigin) {
  return JSON.stringify([
    origin.workspaceId,
    origin.memberId,
    pluginLocation(origin.target).id,
    origin.checkout,
  ]);
}

function changed() {
  for (const listener of observers) listener();
}
function subscribe(listener: () => void) {
  observers.add(listener);
  return () => observers.delete(listener);
}

/** The File bridge publishes its current set on subscription and on replacement. */
export function registerPluginCommentStatus(
  origin: PluginCommentOrigin,
  observe: Observe,
) {
  const frame = { key: sourceKey(origin), ids: new Set<string>() };
  frames.set(origin.frameId, frame);
  changed();
  const stop = observe((ids) => {
    if (frames.get(origin.frameId) !== frame) return;
    frame.ids = new Set(ids);
    changed();
  });
  return () => {
    if (frames.get(origin.frameId) === frame) {
      frames.delete(origin.frameId);
      changed();
    }
    stop();
  };
}

export function usePluginCommentStatus(
  origin: PluginCommentOrigin | undefined,
  session: Session,
  file: FileAddress,
) {
  function snapshot() {
    if (
      !origin ||
      origin.workspaceId !== session.workspace.id ||
      origin.memberId !== session.member.id ||
      origin.target.projectId !== file.projectId ||
      origin.target.filePath !== file.path
    )
      return undefined;
    const frame = frames.get(origin.frameId);
    return frame?.key === sourceKey(origin) ? frame.ids : undefined;
  }
  return useSyncExternalStore(subscribe, snapshot, () => undefined);
}
