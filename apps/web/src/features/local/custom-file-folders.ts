export function customFileFolders(
  paths: readonly string[] | undefined,
  currentFolder?: string,
) {
  const folders = new Set([""]);
  if (currentFolder) folders.add(currentFolder);
  for (const path of paths ?? []) {
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1))
      folders.add(path.slice(0, i));
  }
  return [...folders].sort();
}
