import { localRepoEvents } from "@work-system/protocol/local-repo-events";

type Batch = ReturnType<typeof localRepoEvents.output.parse>;
const pending = new Set<() => void>();
const changes: Batch["events"] = [];
let cursor = 0;
export function repositoryChanged(projectId: string, folder = false) {
  changes.push({
    projectId,
    type: folder ? "local.repo.folderChanged" : "local.repo.statusChanged",
  });
  cursor++;
  if (changes.length > 128) changes.shift();
  for (const wake of [...pending]) wake();
}

export function repositoryEvents(
  input: unknown,
  signal?: AbortSignal,
): Promise<Batch> {
  const { after } = localRepoEvents.input.parse(input);
  return new Promise((resolve, reject) => {
    const done = () => {
      pending.delete(done);
      signal?.removeEventListener("abort", done);
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const reset =
        after !== null && (after > cursor || after < cursor - changes.length);
      resolve({
        cursor,
        reset,
        events:
          reset || after === null
            ? []
            : changes.slice(after - cursor + changes.length),
      });
    };
    if (signal?.aborted || after !== cursor) done();
    else {
      pending.add(done);
      signal?.addEventListener("abort", done, { once: true });
    }
  });
}
