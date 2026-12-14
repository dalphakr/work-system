import type { FileTreeAction } from "@work-system/ui/patterns/files/files-types";
import { copyText } from "../../clipboard.ts";
import type { Navigate, OpenTarget, ScreenLocation } from "../../feature";
import type { MentionFile } from "../../file-mentions/context";
import type { FileResource } from "../plugins/entries.ts";

export type FilePosition = Pick<
  MentionFile,
  "line" | "endLine" | "ref" | "refOrigin" | "page"
> &
  Pick<FileResource, "heading" | "block">;

export function fileLoc(
  projectId: string,
  path: string,
  position: FilePosition = {},
): ScreenLocation {
  const { line, endLine, ref, refOrigin, page, heading, block } = position;
  return {
    kind: path ? "file" : "project-files",
    id: JSON.stringify({
      projectId,
      path,
      line,
      endLine,
      ref,
      ...(ref && refOrigin && { refOrigin }),
      page,
      heading,
      block,
    }),
    title: path.split("/").at(-1) || "Project files",
  };
}

export const fileTargets = new Map<
  FileTreeAction | "background",
  OpenTarget | undefined
>([
  ["open", undefined],
  ["background", "background"],
  ["open-in-new-tab", "new-tab"],
  ["open-in-floating-tab", "floating"],
  ["open-in-split-view", "split"],
  ["open-in-drawer", "drawer"],
]);

export async function handleFileAction(
  navigate: Navigate,
  identifier: string,
  file: MentionFile,
  action: FileTreeAction | "background",
  workingCopy?: boolean,
) {
  const { projectId, path } = file;
  if (fileTargets.has(action)) {
    navigate(fileLoc(projectId, path, file), {
      target: fileTargets.get(action),
      element: "file",
    });
  } else if (action === "open-comments") {
    navigate(
      {
        kind: "fileComments",
        id: JSON.stringify({
          projectId,
          path,
          workingCopy,
          ref: file.ref,
          refOrigin: file.refOrigin,
        }),
        title: "Comments",
      },
      { target: "drawer" },
    );
  } else if (action === "copy-path") {
    await copyText(path);
  } else if (action === "copy-link") {
    const { fileUrl } = await import("../../file-route.ts");
    const url = fileUrl(fileLoc(projectId, path, file), identifier);
    if (!url)
      throw Error(
        "Open the file from its verified location before copying its link.",
      );
    await copyText(url.href);
  } else return false;
  return true;
}
