import { z } from "zod";
import type { ScreenLocation, Session } from "./feature.ts";
import { historyAccessOf } from "./history-access.ts";
import type { Frame, Layout, WidgetState } from "./layout.ts";

function fileAddress(location: ScreenLocation | undefined) {
  if (!location?.id || !["file", "plugin"].includes(location.kind)) return;
  try {
    const value: unknown = JSON.parse(location.id);
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    if (
      location.kind === "plugin" &&
      (!("entrypoint" in value) || value.entrypoint !== "file")
    )
      return;
    if ("attachmentId" in value && typeof value.attachmentId === "string")
      return value;
    if (
      "projectId" in value &&
      typeof value.projectId === "string" &&
      (location.kind === "file"
        ? "path" in value && typeof value.path === "string"
        : "filePath" in value && typeof value.filePath === "string")
    )
      return value;
  } catch {
    /* Not a file location. */
  }
}

export function isProjectFileLocation(location: ScreenLocation) {
  const address = fileAddress(location);
  return !!address && "projectId" in address && !("attachmentId" in address);
}

const commentFrame = z.looseObject({
  pluginOrigin: z.looseObject({ frameId: z.string() }),
  quoteKey: z.string().optional(),
});

export function drawerQuoteKey(layout: Layout, owner: string) {
  const drawerId = layout.drawers[owner];
  const drawer = drawerId && layout.frames[drawerId];
  const place = drawer && drawer.entries[drawer.index];
  if (!place || place.kind !== "fileComments" || !place.id) return;
  try {
    const draft = commentFrame.safeParse(JSON.parse(place.id)).data;
    return draft?.pluginOrigin.frameId === owner ? draft.quoteKey : undefined;
  } catch {
    return;
  }
}

/** When expansion reuses a split pane, quotes must return to the file in that pane. */
export function expandedFileComments(
  location: ScreenLocation,
  previous: string,
  expanded: string,
): ScreenLocation {
  if (previous === expanded || location.kind !== "fileComments" || !location.id)
    return location;
  try {
    const data = commentFrame.safeParse(JSON.parse(location.id)).data;
    if (data?.pluginOrigin.frameId === previous) {
      data.pluginOrigin.frameId = expanded;
      return { ...location, id: JSON.stringify(data) };
    }
  } catch {
    /* Non-plugin comment locations carry no frame binding. */
  }
  return location;
}

const attachment = z.object({
  attachmentId: z.uuid(),
  attachmentSource: z.literal("local").optional(),
  page: z.number().int().positive().optional().catch(undefined),
});

export function attachmentFileLocation(location: ScreenLocation) {
  if (location.kind !== "file") return;
  return attachment.safeParse(fileAddress(location)).data;
}

/** During a visit, scrolling changes the saved position without replacing the current viewer. */
export function fileVisitKey(location: ScreenLocation | undefined) {
  const address = fileAddress(location);
  if (!address || !location) return;
  return JSON.stringify([
    location.kind,
    Object.fromEntries(
      Object.entries(address).filter(([key]) => key !== "page"),
    ),
  ]);
}

/** A PDF position is mutable state of the same plugin history entry. */
export function pluginWidgetLocation(location: ScreenLocation | undefined) {
  if (location?.kind === "plugin") return fileVisitKey(location) ?? location.id;
  if (location?.kind === "file") return fileVisitKey(location);
}

// A plain File address can be resolved by a different installed viewer later.
// Keep its saved position private to the viewer and release that wrote it.
export function readFrameWidget(
  entry: Frame["entries"][number] | undefined,
  key: string,
  owner?: string,
): WidgetState | null {
  if (!entry || pluginWidgetLocation(entry) !== key) return null;
  const saved = entry.widgetState;
  if (entry.kind !== "file") return saved ?? null;
  if (
    !owner ||
    !saved ||
    typeof saved !== "object" ||
    Array.isArray(saved) ||
    saved.owner !== owner
  )
    return null;
  return saved.position ?? null;
}

export function saveFrameWidget(
  layout: Layout,
  frameId: string,
  index: number,
  key: string,
  position: WidgetState | null,
  owner?: string,
) {
  const frame = layout.frames[frameId];
  const entry = frame?.entries[index];
  if (
    !entry ||
    pluginWidgetLocation(entry) !== key ||
    historyAccessOf(layout.historyAccess, entry)
  )
    return;
  if (entry.kind === "file") {
    if (!owner || frame.index !== index) return;
    entry.widgetState = position === null ? undefined : { owner, position };
  } else {
    entry.widgetState = position ?? undefined;
  }
}

/** An unanchored file link returns to the reader's current PDF page. */
export function reuseFilePosition(
  current: ScreenLocation,
  requested: ScreenLocation,
) {
  const address = fileAddress(requested);
  return address && !("page" in address)
    ? { ...requested, id: current.id }
    : requested;
}

export function setFrameFilePage(
  layout: Layout,
  frameId: string,
  index: number,
  expected: string,
  page: number,
) {
  const frame = layout.frames[frameId];
  if (
    !frame ||
    frame.index !== index ||
    !Number.isSafeInteger(page) ||
    page < 1
  )
    return;
  const entry = frame.entries[index];
  if (
    !entry ||
    fileVisitKey(entry) !== expected ||
    historyAccessOf(layout.historyAccess, entry)
  )
    return;
  const address = fileAddress(entry);
  if (!address || ("page" in address && address.page === page)) return;
  // Visit records can refer to the old entry. Replace just this slot.
  frame.entries[index] = { ...entry, id: JSON.stringify({ ...address, page }) };
}

/** Tab art is ephemeral and can only be shown for the visit that published it. */
export function fileTabKey(session: Session, frame: Frame | undefined) {
  if (!frame) return;
  const key = fileVisitKey(frame.entries[frame.index]);
  if (key)
    return JSON.stringify([
      session.workspace.id,
      session.member.id,
      frame.id,
      frame.index,
      key,
    ]);
}
