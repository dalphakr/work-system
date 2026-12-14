import { lstat } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { branch, relativePath, safePath } from "./projects.ts";

async function pathKind(root: string, path: string) {
  let current = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    current = safePath(current, part);
    const info = await lstat(current).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });
    if (!info) return "missing";
    if (info.isSymbolicLink()) return "unknown";
    if (!info.isDirectory())
      return index + 1 === parts.length && info.isFile() ? "file" : "unknown";
  }
  return "folder";
}

export async function inspectCommentPath(
  root: string,
  path: string,
  input: unknown,
) {
  const { required } = z
    .object({
      required: z.array(z.array(relativePath)).optional(),
    })
    .parse(input);
  const before = await branch(root);
  let kind = await pathKind(root, path);
  if (kind === "folder" && required?.length) {
    const { customFileTree } = await import("./plugins/custom-file-tree.ts");
    const extension = extname(path).slice(1).toLowerCase();
    const matches = await customFileTree(
      root,
      extension,
      "folder",
      required,
      path,
    );
    if (
      required.some((r) => !r.length) ||
      matches.some((entry) => entry.path === path)
    )
      kind = "file";
  }
  if (before !== (await branch(root)))
    throw new LocalError("file_changed", "The project branch changed.", 409);
  return { branch: before, kind };
}
