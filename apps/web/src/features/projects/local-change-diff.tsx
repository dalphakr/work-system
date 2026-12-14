import { FileDiff } from "@pierre/diffs/react";
import type { LocalChange } from "@work-system/ui/patterns/files/files-types";
import {
  DiffFile,
  diffOptions,
  diffThemeStyle,
} from "@work-system/ui/patterns/pr/diff";
import { LocalChangeDiff } from "@work-system/ui/screens/pr/local-change-diff";
import { Fragment, type ReactNode } from "react";
import { z } from "zod";
import { useDiffView } from "../account/diff-view";
import { localCommand, tree } from "../local/client";
import { readFileTypes } from "../local/dev-file-types";
import {
  customFileChange,
  groupWorkingChanges,
  selectedIssueGroup,
} from "./change-selection";
import type { Connection } from "./data";
import { readLocalPatch } from "./local-patch";

const fileDiff = z.object({
  diff: z.string(),
  isBinary: z.boolean().optional(),
  byteSize: z
    .object({
      before: z.number().optional(),
      after: z.number().optional(),
    })
    .optional(),
});

export async function readLocalChanges(
  projectId: string,
  selectedPath: string | undefined,
  scope?: {
    branch: string;
    expectedMemberId: string;
    expectedWorkspaceId: string;
    legacyPaths?: string[];
  },
  signal?: AbortSignal,
) {
  const binding = scope && {
    branch: scope.branch,
    expectedMemberId: scope.expectedMemberId,
    expectedWorkspaceId: scope.expectedWorkspaceId,
  };
  const listing = tree.parse(
    await localCommand("local.files.listTree", { projectId, ...binding }),
  );
  if (scope && scope.branch !== listing.branch)
    throw new Error("Switch to this issue branch first.");
  let path = selectedPath;
  let changes: z.infer<typeof tree>["changes"];
  if (scope) {
    const { types } = await readFileTypes(
      projectId,
      signal,
      scope.expectedMemberId,
    );
    const groups = groupWorkingChanges(listing.changes, types, listing.paths);
    const group = selectedIssueGroup(groups, path, scope.legacyPaths);
    if (!group) return null;
    path = group.path;
    changes = group.files;
  } else {
    if (!path) return null;
    changes = listing.changes.filter(
      (f) =>
        f.path === path ||
        f.path.startsWith(`${path}/`) ||
        f.originalPath?.startsWith(`${path}/`),
    );
  }
  if (!changes.length) return null;
  const change =
    changes.find((f) => f.path === path) ??
    customFileChange(path, changes, listing);
  const files = [];
  for (const file of changes) {
    signal?.throwIfAborted();
    const { diff, isBinary, byteSize } = fileDiff.parse(
      await localCommand("local.getFileDiff", {
        projectId,
        ...binding,
        path: file.path,
      }),
    );
    files.push({
      ...readLocalPatch({ path: file.path, diff }),
      isBinary,
      byteSize,
    });
  }
  // HEAD of the linked folder is Before of a Preview pair. Older runtimes omit it.
  return { change, files, headSha: listing.headSha ?? null };
}

export function LocalDiffContent({
  connection,
  data,
  header,
  preview,
  replacesDiff,
}: {
  connection: Connection;
  data: {
    change: LocalChange;
    files: Array<
      ReturnType<typeof readLocalPatch> & {
        isBinary?: boolean;
        byteSize?: { before?: number; after?: number };
      }
    >;
  };
  header: ReactNode;
  /** Before and After in the default File's Preview (07 CF-16, CF-22). */
  preview?: ReactNode;
  /** A plain file without a text diff shows only its Preview pair (CF-22). */
  replacesDiff?: boolean;
}) {
  const preference = useDiffView(connection);
  if (replacesDiff)
    return (
      <LocalChangeDiff
        header={header}
        change={data.change}
        view={preference.view}
        onViewChange={preference.setView}
        preview={preview}
      />
    );
  return (
    <LocalChangeDiff
      header={header}
      change={data.change}
      view={preference.view}
      onViewChange={preference.setView}
      preview={preview}
    >
      {(diffStyle) => (
        <>
          {preference.error && <p role="alert">{preference.error.message}</p>}
          {data.files.map((file) => {
            const body = file.patches.length ? (
              file.patches.map((patch) => (
                <FileDiff
                  key={patch.name}
                  fileDiff={patch}
                  style={diffThemeStyle}
                  options={{ ...diffOptions, diffStyle }}
                />
              ))
            ) : file.isBinary ? undefined : (
              <pre className="overflow-x-auto whitespace-pre-wrap p-3 font-mono text-sm">
                {file.description}
              </pre>
            );
            return data.change.path === file.path && !file.isBinary ? (
              <Fragment key={file.path}>{body}</Fragment>
            ) : (
              <DiffFile
                key={file.path}
                file={{
                  ...file,
                  lineCountsAvailable: !file.binary && file.isBinary !== true,
                }}
                isBinary={file.isBinary}
                byteSize={file.byteSize}
              >
                {body}
              </DiffFile>
            );
          })}
        </>
      )}
    </LocalChangeDiff>
  );
}
