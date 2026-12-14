import type { RunFileChange, RunRecord } from "./agent-run-data.ts";

type RunFile = RunFileChange["detail"]["files"][number];

export function runSummaryFiles(items: readonly RunRecord[]): RunFile[] {
  const changes = items
    .flatMap(({ entry, cursor }) =>
      // A declined or failed change left its files as they were.
      entry.kind === "file_change" &&
      entry.status !== "declined" &&
      entry.status !== "failed"
        ? [{ entry, cursor }]
        : [],
    )
    .sort((a, b) => a.cursor - b.cursor);
  const snapshot = changes.findLast(
    ({ entry }) => entry.method === "turn/diff/updated",
  );
  if (snapshot) {
    const files = snapshot.entry.detail.files;
    const named = files.filter((file) => file.path.length > 0);
    if (named.length || !files.length) return named;
  }

  const files = new Map<string, RunFile>();
  for (const { entry } of changes) {
    if (entry.method === "turn/diff/updated") continue;
    for (const file of entry.detail.files) {
      if (file.path) files.set(file.path, file);
    }
  }
  return [...files.values()];
}
