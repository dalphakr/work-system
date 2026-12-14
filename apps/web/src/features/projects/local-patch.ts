import {
  type FileDiffMetadata,
  parseDiffFromFile,
  parsePatchFiles,
} from "@pierre/diffs";

export type LocalPatch = { path: string; diff: string };

export function readLocalPatch({ path, diff }: LocalPatch) {
  let patches: FileDiffMetadata[] = [];
  let description = diff || "No differences.";
  if (diff.startsWith("+")) {
    // local.getFileDiff prefixes every line of an untracked text file, including
    // the empty final line when the file ends with a newline.
    const contents = diff
      .split("\n")
      .map((line) => line.slice(1))
      .join("\n");
    if (contents) patches = [parseDiffFromFile(null, { name: path, contents })];
    else description = "Empty file added.";
  } else if (diff.startsWith("diff --git ")) {
    patches = parsePatchFiles(diff)
      .flatMap((p) => p.files)
      .filter((file) => file.hunks.length > 0);
  }
  let additions = 0,
    deletions = 0;
  for (const patch of patches) {
    for (const hunk of patch.hunks) {
      additions += hunk.additionLines;
      deletions += hunk.deletionLines;
    }
  }
  // A binary file has no text diff (07 CF-22). local.getFileDiff reports an
  // untracked one as "Binary file added" and Git a tracked one as "Binary files … differ".
  const binary =
    !patches.length &&
    (diff === "Binary file added" || /^Binary files .* differ$/m.test(diff));
  return { path, additions, deletions, patches, description, binary };
}
