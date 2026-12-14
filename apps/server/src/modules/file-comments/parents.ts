import type { FileAddress } from "@work-system/protocol/file-comments";
import type { CommandContext } from "../../registry.ts";
import { projectFolderMains } from "../conversations/folder-main.ts";

export async function fileParents(ctx: CommandContext, file: FileAddress) {
  const parts = file.path.split("/").slice(0, -1);
  const paths = ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
  const candidates = await projectFolderMains(ctx, file.projectId, paths);
  return paths
    .reverse()
    .flatMap((path) => candidates.find((c) => c.folderPath === path) ?? []);
}
