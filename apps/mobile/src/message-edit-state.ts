import type { SelectedFileMention } from "@work-system/protocol/conversations";
import type { Thread } from "./api";
import { canEdit } from "./message-menu";

type Revision = Pick<Thread, "body" | "editedAt" | "file_mentions">;
type Target = Pick<Thread, "id" | "channelId" | "parentThreadId">;

export function editableTarget(
  original: Target & Pick<Thread, "isPrivate">,
  latest: Target & Parameters<typeof canEdit>[0],
  member: string,
) {
  return (
    latest.id === original.id &&
    latest.isPrivate === original.isPrivate &&
    latest.channelId === original.channelId &&
    latest.parentThreadId === original.parentThreadId &&
    canEdit(latest, member)
  );
}

function sameFiles(
  a: SelectedFileMention[] = [],
  b: SelectedFileMention[] = [],
) {
  if (a.length !== b.length) return false;
  if (!a.length) return true;
  const entries = new Map(a.map((file) => [file.ordinal, file]));
  return b.every(({ ordinal, projectId, path, line }) => {
    const file = entries.get(ordinal);
    return (
      file?.projectId === projectId && file.path === path && file.line === line
    );
  });
}

// An acknowledgement may have been lost. Compare the occurrence bindings
// too: two references can have identical labels and different destinations.
export function editDecision(
  initial: Revision,
  latest: Revision,
  proposed: Pick<Revision, "body" | "file_mentions">,
) {
  if (
    latest.body === proposed.body &&
    sameFiles(latest.file_mentions, proposed.file_mentions)
  )
    return "saved";
  if (
    latest.body !== initial.body ||
    latest.editedAt !== initial.editedAt ||
    !sameFiles(latest.file_mentions, initial.file_mentions)
  )
    return "conflict";
  return "update";
}

export type EditState<T extends Target> = {
  drafts: T[];
  active?: string;
  saved?: string;
};

// The first revision is the base until this edit ends, even after another
// post is edited or a live update changes the message under the menu.
export function beginEdit<T extends Target>(state: EditState<T>, post: T) {
  const drafts = state.drafts.some((v) => v.id === post.id)
    ? state.drafts
    : [...state.drafts, post];
  return { drafts, active: post.id };
}

export function endEdit<T extends Target>(
  state: EditState<T>,
  post: T,
  saved: boolean,
): EditState<T> {
  if (!state.drafts.includes(post)) return state;
  const drafts = state.drafts.filter((v) => v !== post);
  return state.active === post.id
    ? { drafts, saved: saved ? post.id : undefined }
    : { ...state, drafts };
}

export function editScrollOffset(
  row: Pick<DOMRect, "top" | "bottom">,
  top: number,
  bottom: number,
) {
  if (bottom <= top) return 0;
  if (row.top < top || row.bottom - row.top >= bottom - top)
    return row.top - top;
  return Math.max(0, row.bottom - bottom);
}
