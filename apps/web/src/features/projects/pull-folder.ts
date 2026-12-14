import type { pullCommands } from "@work-system/protocol/projects";
import type { z } from "zod";
import type { Navigate } from "../../feature";
import { pluginLocation } from "../plugins/location.ts";

type Folder = z.output<typeof pullCommands.files.output>["folders"][number];

export function pullFolderAction(
  navigate: Navigate,
  projectId: string,
  pullId: string,
  headSha: string,
  folder: Folder,
  source: "dev" | "installed" = "installed",
) {
  if (!folder.presentAtHead) return;
  return {
    label: `Open in ${folder.type.pluginDisplayName ?? folder.type.pluginName}`,
    onSelect: () =>
      navigate(
        pluginLocation(
          {
            source,
            pluginId: folder.type.pluginId,
            entrypoint: "file",
            fileSource: "remote",
            projectId,
            filePath: folder.path,
            ref: headSha,
            refOrigin: { kind: "pull", pullId },
          },
          folder.path.split("/").at(-1),
        ),
        { element: "file" },
      ),
  };
}
