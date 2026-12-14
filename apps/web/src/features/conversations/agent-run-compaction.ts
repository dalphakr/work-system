import type { LocalCompaction } from "./agent-run-data.ts";

/** The work log row for a Compact context request (04 4-16). */
export function compactionNotice(c: LocalCompaction): {
  category: "compaction" | "error";
  streaming: boolean;
  message: string;
} {
  return {
    category: c.state === "failed" ? "error" : "compaction",
    streaming: c.state === "running",
    message:
      c.state === "running"
        ? "Compacting context…"
        : c.state === "completed"
          ? "Context compacted"
          : (c.error ?? "Context compaction failed."),
  };
}

/** The latest compaction failed and no turn has started since, so Try again applies (04 4-16). */
export function compactionFailure(
  compactions: readonly LocalCompaction[],
  runs: readonly { createdAt?: string }[],
): LocalCompaction | undefined {
  const last = compactions.at(-1);
  if (last?.state !== "failed") return undefined;
  const turnSince = runs.some(
    (run) => run.createdAt && run.createdAt > last.startedAt,
  );
  return turnSince ? undefined : last;
}
