import type { ReactNode } from "react";

/** Where the Project Files app reads a project (06 FS-03). */
export type FilesSource = "local" | "remote";

/** The app that shows the files. Only the desktop app can change local files (06 FL-10). */
export type FilesClient = "desktop" | "runtime-disconnected";

/** Kind of a local change (06 FL-01), from `local.repo.getStatus`. */
export type LocalChangeStatus = "added" | "modified" | "deleted" | "renamed";

export interface LocalChange {
  /** Path from the project root, such as `docs/spec.md`. */
  path: string;
  status: LocalChangeStatus;
  /** For `renamed`, the path before the rename. */
  originalPath?: string;
}

/**
 * A file type a plugin registered (07 CF-01). A custom file is one path, such
 * as `거래처/한빛.company`, listed as a file without the files inside it.
 */
export interface CustomFileType {
  /** Extension without the dot, such as `company`. */
  extension: string;
  /** Name in New from template, such as `Company`. */
  name: string;
  /** The type's 16px icon, or the plugin icon (07 CF-03). */
  icon: ReactNode;
}

/** A row of the file tree, or the empty area of the tree. Paths have no trailing slash. */
export type FileTreeTarget =
  | { kind: "file"; path: string }
  | { kind: "folder"; path: string }
  | { kind: "root" };

/**
 * A command chosen in the tree, its right-click menus, or the source row.
 * The first six are the common menu items of 02 S-91.
 */
export type FileTreeAction =
  | "open"
  | "open-in-new-tab"
  | "open-in-split-view"
  | "open-in-drawer"
  | "open-in-floating-tab"
  | "copy-link"
  | "open-comments"
  | "copy-path"
  | "view-changes"
  | "discard-changes"
  | "restore-file"
  | "rename"
  | "reveal-in-finder"
  | "open-in-default-app"
  | "open-on-github"
  | "delete"
  | "new-file"
  | "new-folder"
  | "refresh";
