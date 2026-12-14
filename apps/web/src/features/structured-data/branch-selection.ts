import type { Session } from "../../feature.ts";
import { readStorage, writeStorage } from "../../storage.ts";
import {
  layoutKey,
  readShellState,
  savedDataBranch,
} from "../account/shell-storage.ts";

function selectedBranchKey(s: Session) {
  return JSON.stringify(["data-branch", s.workspace.id, s.member.id]);
}

/** Dispatched on window after the stored selection changes in this window. */
export const branchSelected = "work-system:data-branch-selected";

/** The data branch chosen in the selector, or "original" when none is stored. */
export function readSelectedBranch(s: Session) {
  const key = layoutKey(s.workspace.id, s.member.id);
  return (
    savedDataBranch(readShellState(key)) ??
    (readStorage(selectedBranchKey(s)) || "original")
  );
}

export function writeSelectedBranch(s: Session, dataBranch: string) {
  const key = layoutKey(s.workspace.id, s.member.id);
  return writeStorage(
    key,
    JSON.stringify({ ...readShellState(key), dataBranch }),
  );
}

/** Stores the selection and tells every open Structured Data screen (DV-10). */
export function selectBranch(s: Session, dataBranch: string) {
  if (!writeSelectedBranch(s, dataBranch)) return;
  window.dispatchEvent(new Event(branchSelected));
}
