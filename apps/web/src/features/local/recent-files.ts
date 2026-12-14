import { useSyncExternalStore } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { readStorage, writeStorage } from "../../storage.ts";

function recentKey(session: Session, projectId: string) {
  return JSON.stringify([
    "recent-files",
    session.workspace.id,
    session.member.id,
    projectId,
  ]);
}
function paths(raw: string): string[] {
  try {
    return z.array(z.string()).parse(JSON.parse(raw));
  } catch {
    return [];
  }
}
function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener("work-system:recent-files", update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener("work-system:recent-files", update);
  };
}
export function useRecentFiles(session: Session, projectId: string) {
  const key = recentKey(session, projectId);
  const raw = useSyncExternalStore(subscribe, () => readStorage(key) ?? "[]");
  return paths(raw).map((path) => ({ projectId, path }));
}
export function recordFileOpen(
  session: Session,
  projectId: string,
  path: string,
) {
  const key = recentKey(session, projectId);
  const previous = paths(readStorage(key) ?? "[]");
  if (previous[0] === path) return;
  if (
    writeStorage(
      key,
      JSON.stringify(
        [path, ...previous.filter((item) => item !== path)].slice(0, 20),
      ),
    )
  )
    window.dispatchEvent(new Event("work-system:recent-files"));
}
