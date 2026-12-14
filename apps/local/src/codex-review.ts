import { z } from "zod";
import { git } from "./lifetime.ts";

// The Codex review/start targets the Review command offers (v0.1 04 4-15).
export const codexReviewTarget = z.discriminatedUnion("type", [
  z.object({ type: z.literal("uncommittedChanges") }),
  z.object({
    type: z.literal("baseBranch"),
    branch: z.string().min(1).max(255),
  }),
  z.object({
    type: z.literal("commit"),
    sha: z.string().regex(/^[0-9a-f]{7,64}$/u),
    title: z.string().max(500).optional(),
  }),
]);
export type CodexReviewTarget = z.infer<typeof codexReviewTarget>;

/**
 * The Review command for a git working tree. Each target ID is the
 * review/start target itself, so the composer sends back what it picked.
 * The Work System harness reviews the same targets with Codex's reviewer prompt.
 */
export async function codexReviewActions(
  cwd: string,
  harness: "codex" | "work-system" = "codex",
) {
  const read = (...args: string[]) =>
    git(cwd, ...args).then(
      (out) => out.trim(),
      () => "",
    );
  if ((await read("rev-parse", "--is-inside-work-tree")) !== "true") return [];
  const target = (value: CodexReviewTarget) => JSON.stringify(value);
  const targets = [
    {
      id: target({ type: "uncommittedChanges" }),
      label: "Uncommitted changes",
      description: "Staged, unstaged, and untracked files",
    },
  ];
  const base = await read(
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  );
  if (base)
    targets.push({
      id: target({ type: "baseBranch", branch: base }),
      label: `Changes against ${base}`,
      description: "Commits and changes on this branch",
    });
  const [sha, title] = (await read("log", "-1", "--format=%H%x00%s")).split(
    "\0",
  );
  if (sha)
    targets.push({
      id: target({ type: "commit", sha, title: title?.slice(0, 500) }),
      label: "Last commit",
      description: title || sha.slice(0, 7),
    });
  return [
    {
      id: `command://${harness}/review`,
      kind: "command",
      command: "review",
      name: "Review",
      description: `Review code changes with ${harness === "codex" ? "Codex" : "Work System"}.`,
      source: harness === "codex" ? "Codex" : "Work System",
      available: true,
      targets,
    },
  ];
}
