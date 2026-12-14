import type { FileAddress } from "@work-system/protocol/file-comments";

export function originalCommentPath(
  tree: {
    commentRenames: readonly { path: string; originalPath: string }[];
    changes: readonly { path: string; status: string; originalPath?: string }[];
  },
  path: string,
) {
  return (
    tree.commentRenames.find((row) => row.path === path)?.originalPath ??
    tree.changes.find((row) => row.status === "renamed" && row.path === path)
      ?.originalPath
  );
}

// A tracking ref can lag a squash merge. The server's default-branch path set
// disambiguates a pre-existing destination channel and a first post after merge.
export async function resolveRenamedCommentPath(
  file: FileAddress,
  originalPath: string,
  readChannel: (address: FileAddress) => Promise<{ channelId: string | null }>,
  defaultPaths: () => Promise<readonly string[]>,
) {
  const original = { ...file, path: originalPath };
  const [old, current] = await Promise.all([
    readChannel(original),
    readChannel(file),
  ]);
  if (old.channelId && !current.channelId) return original;
  const paths = await defaultPaths();
  return paths.includes(file.path) && !paths.includes(originalPath)
    ? file
    : original;
}
