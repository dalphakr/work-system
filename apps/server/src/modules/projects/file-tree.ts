import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError } from "../../registry.ts";

const entry = z.object({
  path: z.string(),
  type: z.string(),
  mode: z.string(),
  size: z.number().int().nonnegative().optional(),
  sha: z.string(),
});
const tree = z.object({
  sha: z.string(),
  truncated: z.boolean(),
  tree: z.array(entry),
});
export type Entry = z.infer<typeof entry>;
export const regular = (item: Entry) =>
  item.type === "blob" && ["100644", "100755"].includes(item.mode);

export function treeReader(get: (suffix: string) => Promise<unknown>) {
  return async (sha: string, recursive = false) =>
    tree.parse(
      await get(
        `trees/${encodeURIComponent(sha)}${recursive ? "?recursive=1" : ""}`,
      ),
    );
}

export async function listRepositoryTree(
  read: ReturnType<typeof treeReader>,
  root: string,
) {
  const result = await read(root, true);
  if (!result.truncated)
    return {
      sha: result.sha,
      entries: result.tree.filter(
        (item) =>
          item.type !== "tree" && relativeFilePath.safeParse(item.path).success,
      ),
    };
  const entries: Entry[] = [];
  const folders = [{ sha: result.sha, prefix: "" }];
  for (const folder of folders) {
    const current = await read(folder.sha);
    if (current.truncated)
      throw new CommandError(
        "tree_too_large",
        "GitHub could not return the complete directory.",
        422,
      );
    for (const item of current.tree) {
      const path = folder.prefix + item.path;
      if (!relativeFilePath.safeParse(path).success) continue;
      if (item.type === "tree")
        folders.push({ sha: item.sha, prefix: path + "/" });
      else entries.push({ ...item, path });
    }
  }
  return { sha: result.sha, entries };
}
