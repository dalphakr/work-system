// An isolated GitHub App transport backed by a real bare repository. Both
// browser sessions and the registered device use the product command service.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubCommands, grantCommands } from "@work-system/protocol/projects";
import { startGithub } from "../../../tests/e2e/project-flow/github.ts";
import {
  createRepository,
  excludedContent,
  excludedPath,
  repositoryName,
  selectedContent,
  selectedPath,
} from "../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../local/src/projects.ts";
import { externalLinkOrigin } from "../../server/src/public-origin.ts";
import { withInsertFixture } from "./table-insert.fixture.mjs";

export async function withMixedFixture(
  exercise,
  { liveEvents = false, seedDeviceRows = true } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "mixed-pull-"));
  const savedFetch = globalThis.fetch;
  const previous = new Map();
  function env(name, value) {
    previous.set(name, process.env[name]);
    process.env[name] = value;
  }
  let github;
  try {
    env("GIT_CONFIG_GLOBAL", "/dev/null");
    env("GIT_CONFIG_NOSYSTEM", "1");
    env("WORK_SYSTEM_DATA_DIR", dir);
    const repo = await createRepository(dir);
    const initialHead = await repo.ref("main");
    github = await startGithub(repo);
    env("WORK_SYSTEM_E2E_GITHUB_URL", github.url);
    env("WORK_SYSTEM_E2E_BARE_REPO", repo.bare);
    env("GIT_SSH_VARIANT", "ssh");
    env("GIT_SSH_COMMAND", "'" + repo.transport.replaceAll("'", "'\\''") + "'");
    // Each serial fixture installs and restores its own loopback transport.
    const githubFetch = new URL(
      "../../../tests/e2e/project-flow/github-fetch.mjs",
      import.meta.url,
    );
    githubFetch.searchParams.set("fixture", dir);
    await import(githubFetch.href);
    await withInsertFixture(
      async (f) => {
        const { db, invoke, a, b, branch, projectId, author, origin } = f;
        await db.$client`update work_system_internal.projects set repository=${repositoryName},repository_id='703' where id=${projectId}`;
        await db.$client`update work_system_internal.project_issues set branch='flow-001',assignee_id=${a.id},status='in_progress' where thread_id=${branch}`;
        await invoke(a, githubCommands.setup.name, {
          ...github.config,
          callback: new URL("/github/callback", externalLinkOrigin(origin))
            .href,
        });
        async function connectGitHub(who, actor) {
          const url = new URL(
            (await invoke(who, githubCommands.authorize.name, {})).url,
          );
          await invoke(who, githubCommands.connect.name, {
            state: url.searchParams.get("state"),
            code: github.code(actor, url.searchParams.get("code_challenge")),
          });
          await invoke(a, grantCommands.retry.name, {
            projectId,
            userId: who.id,
          });
          await invoke(who, grantCommands.accept.name, { projectId });
        }
        await connectGitHub(a, "author");
        await connectGitHub(b, "reviewer");
        await git(repo.bare, "branch", "flow-001", initialHead);
        await author.connectRepository(
          repo.worktree,
          repositoryName,
          "flow-001",
        );
        await writeFile(join(repo.worktree, selectedPath), selectedContent);
        await writeFile(join(repo.worktree, excludedPath), excludedContent);
        if (seedDeviceRows) {
          await author.insert("web_input", {
            label: "Selected device row",
            note: null,
          });
          await author.insert("people", { name: "Unselected device row" });
        }
        await exercise({
          ...f,
          connectGitHub,
          worktree: repo.worktree,
          fileConflictRepository: { repo, github },
          selectedPath,
          excludedPath,
          projectId,
          originalFile: (path) => git(repo.bare, "show", "main:" + path),
          mergedFiles: () => repo.changedPaths(initialHead, "main"),
          mergeExternally: github.mergeExternally,
          setPullReadUnavailable: github.setPullReadUnavailable,
          providerActions: github.changes,
          providerReviews: github.reviews,
          loseNextReviewReply: () => {
            github.discussions.loseReviewResponse = true;
          },
        });
      },
      { readerIsMember: true, liveEvents },
    );
  } finally {
    globalThis.fetch = savedFetch;
    await github?.close();
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
}
