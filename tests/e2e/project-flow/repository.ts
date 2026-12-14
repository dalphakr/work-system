import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git, Projects } from "../../../apps/local/src/projects.ts";

export const repositoryName = "project-flow/fixture";
export const baseBranch = "main";
export const selectedPath = "release notes.md";
export const excludedPath = "draft.md";
export const selectedContent = "Ready for review.\n";
export const excludedContent = "Keep this local.\n";
export const baseSelectedContent = "Release notes.\n";
export const baseExcludedContent = "Draft.\n";

export async function createRepository(directory: string) {
  const bare = join(directory, "remote repository.git");
  const worktree = join(directory, "working tree");
  let mergeSequence = 0;
  await git(directory, "init", "--bare", "--initial-branch", baseBranch, bare);
  await git(directory, "init", "--initial-branch", baseBranch, worktree);
  await configureAuthor(worktree);
  await writeFile(join(worktree, selectedPath), baseSelectedContent);
  await writeFile(join(worktree, excludedPath), baseExcludedContent);
  await git(worktree, "add", "--", selectedPath, excludedPath);
  await git(worktree, "commit", "-m", "Initial files");
  await git(worktree, "push", bare, baseBranch);
  await git(
    worktree,
    "remote",
    "add",
    "origin",
    `git@github.com:${repositoryName}.git`,
  );

  const transport = join(directory, "fixture-ssh");
  await writeFile(
    transport,
    [
      "#!/bin/sh",
      "for argument do",
      '  case "$argument" in',
      '    "git-upload-pack "*) exec git upload-pack "$WORK_SYSTEM_E2E_BARE_REPO" ;;',
      '    "git-receive-pack "*) exec git receive-pack "$WORK_SYSTEM_E2E_BARE_REPO" ;;',
      "  esac",
      "done",
      "exit 1",
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  const localData = join(directory, "local data");
  await mkdir(localData);

  return {
    bare,
    worktree,
    transport,
    projects: new Projects(localData),
    async ref(branch: string) {
      return (
        await git(bare, "rev-parse", "--verify", `refs/heads/${branch}`)
      ).trim();
    },
    async changedPaths(from: string, to: string) {
      return (await git(bare, "diff", "--name-only", "-z", from, to, "--"))
        .split("\0")
        .filter(Boolean);
    },
    async changedFiles(from: string, to: string) {
      const rawStatus = await git(
        bare,
        "diff",
        "--name-status",
        "-M",
        "-z",
        from,
        to,
        "--",
      );
      const columns = rawStatus.split("\0");
      const entries: {
        filename: string;
        previous_filename?: string;
        status: "added" | "removed" | "modified" | "renamed";
      }[] = [];
      for (let i = 0; columns[i]; ) {
        const code = columns[i++];
        const first = columns[i++];
        if (!first) break;
        if (code?.startsWith("R")) {
          const next = columns[i++];
          if (!next) break;
          entries.push({
            status: "renamed",
            previous_filename: first,
            filename: next,
          });
        } else {
          entries.push({
            status:
              code === "A" ? "added" : code === "D" ? "removed" : "modified",
            filename: first,
          });
        }
      }
      return Promise.all(
        entries.map(async (entry) => {
          const pathArgs = entry.previous_filename
            ? [entry.previous_filename, entry.filename]
            : [entry.filename];
          const counts = await git(
            bare,
            "diff",
            "-M",
            "--numstat",
            from,
            to,
            "--",
            ...pathArgs,
          );
          const [added, deleted] = counts.split("\t");
          // GitHub counts a binary file, which git marks "-", as 0 lines.
          const lines = (value: string | undefined) =>
            value === "-" ? 0 : Number(value);
          return {
            filename: entry.filename,
            ...(entry.previous_filename
              ? { previous_filename: entry.previous_filename }
              : {}),
            status: entry.status,
            additions: lines(added),
            deletions: lines(deleted),
            patch: await git(bare, "diff", "-M", from, to, "--", ...pathArgs),
          };
        }),
      );
    },
    async merge(
      head: string,
      method: "squash" | "merge" | "rebase",
      title?: string,
      base = baseBranch,
    ) {
      const tree = join(directory, `merge tree ${++mergeSequence}`);
      try {
        await git(
          directory,
          "clone",
          "--no-hardlinks",
          "--branch",
          base,
          "--",
          bare,
          tree,
        );
        await configureAuthor(tree);
        const hasHead = await git(tree, "cat-file", "-e", `${head}^{commit}`)
          .then(() => true)
          .catch(() => false);
        if (!hasHead) {
          await git(tree, "fetch", "--no-tags", "origin", head);
        }
        if (method === "squash" && title) {
          await git(tree, "merge", "--squash", head);
          await git(tree, "commit", "-m", title);
        } else if (method === "merge") {
          await git(tree, "merge", "--no-ff", "--no-edit", head);
        } else {
          await git(tree, "checkout", "--detach", head);
          await git(tree, "rebase", base);
        }
        await git(tree, "push", "origin", `HEAD:refs/heads/${base}`);
        return (await git(tree, "rev-parse", "HEAD")).trim();
      } finally {
        await rm(tree, { recursive: true, force: true });
      }
    },
  };
}

async function configureAuthor(path: string) {
  await git(path, "config", "--local", "user.name", "Project Flow Fixture");
  await git(
    path,
    "config",
    "--local",
    "user.email",
    "project-flow@example.test",
  );
  await git(path, "config", "--local", "commit.gpgsign", "false");
}
