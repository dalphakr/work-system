import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { git } from "../../local/src/projects.ts";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

for (const surface of [
  "issue",
  "pull-request",
  "github",
  "reviewer",
  "active",
  "unpushed",
]) {
  test(`03 ST-07 and MG-08: post-merge checkout on the ${surface} path`, async ({
    browser,
  }) => {
    await withMixedFixture(
      async ({
        a,
        b,
        author,
        branch,
        projectId,
        channelId,
        origin,
        invoke,
        worktree,
        mergeExternally,
        fileConflictRepository,
        selectedPath,
        excludedPath,
      }) => {
        await git(worktree, "add", "--", selectedPath, excludedPath);
        await git(worktree, "commit", "-m", "Update both notes");
        await git(worktree, "push", "origin", "flow-001");
        const pullId = randomUUID();
        const pull = await invoke(a, "projects.pull.create", {
          id: pullId,
          issueId: branch,
          title: "Release notes without a prefix",
          body: "Review the changes",
          draft: false,
        });
        expect(pull.title).toBe("Release notes without a prefix");
        await invoke(b, "projects.review.submit", {
          id: randomUUID(),
          pullId,
          headSha: pull.headSha,
          verdict: "approve",
          body: "Approved",
        });
        const context = await browser.newContext();
        try {
          const page = await openSession(
            context,
            origin,
            a.state.headers,
            author.discovery,
          );
          const calls: unknown[] = [];
          page.on("request", (request) => {
            if (
              request.method() === "POST" &&
              request.url().endsWith("/local.cleanupMerged")
            )
              calls.push(request.postDataJSON());
          });
          const id = surface === "issue" ? branch : pullId;
          const route = surface === "issue" ? surface : "pull-request";
          await page.goto(`${origin}/#/${route}/${id}`);
          if (surface === "issue") {
            const complete = async () => {
              await page
                .getByRole("group", { name: "Issue actions" })
                .locator('[data-slot="issue-link"]')
                .first()
                .press("Shift+s");
              await page.getByRole("menuitem", { name: /^Completed/ }).click();
              await expect(page.getByRole("alertdialog")).toContainText(
                "Complete FLOW-001?",
              );
            };
            await complete();
            await page
              .getByRole("button", { name: "Cancel", exact: true })
              .click();
            await expect(page.getByRole("alertdialog")).toHaveCount(0);
            expect(calls).toHaveLength(0);
            expect(
              (await git(worktree, "branch", "--show-current")).trim(),
            ).toBe("flow-001");
            await complete();
          }
          const outcomes: string[] = [];
          page.on("response", async (r) => {
            if (
              r.request().method() === "POST" &&
              r.url().endsWith("/local.cleanupMerged")
            )
              outcomes.push((await r.json()).outcome);
          });
          const local = async (name: string, input: unknown) => {
            const res = await fetch(
              `${author.discovery.baseUrl}/api/commands/${name}`,
              {
                method: "POST",
                headers: {
                  Origin: origin,
                  Authorization: `Bearer ${author.discovery.token}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify(input),
              },
            );
            expect(res.ok).toBe(true);
            return res.json();
          };
          if (surface !== "pull-request" && surface !== "issue") {
            await expect(
              page.getByRole("button", {
                name: "Squash and merge",
                exact: true,
              }),
            ).toBeEnabled();
            await invoke(a, "thread.update", {
              threadId: pullId,
              body: "Release description edited",
            });
            await expect(
              page
                .getByText("Release description edited", { exact: true })
                .first(),
            ).toBeVisible();
            expect(calls).toHaveLength(0);
            if (surface === "active") {
              const values = {
                WORK_SYSTEM_CODEX_PATH: fileURLToPath(
                  new URL(
                    "../../local/test/fixtures/side-harness.mjs",
                    import.meta.url,
                  ),
                ),
                WS_SIDE_TRACE: join(dirname(worktree), "harness.jsonl"),
                WS_SIDE_PROJECTS: join(dirname(worktree), "projects.json"),
              };
              const saved = Object.keys(values).map(
                (k) => [k, process.env[k]] as const,
              );
              Object.assign(process.env, values);
              try {
                const harness = await local("local.agent.inspect", {
                  harness: "codex",
                });
                const { threadId } = await local("local.agent.start", {
                  channelId,
                  projectId,
                  harness: "codex",
                  connectionId: harness.connectionId,
                  model: "fixture-model",
                  prompt: "hold parent",
                });
                await expect
                  .poll(
                    async () =>
                      (await local("local.agent.read", { threadId })).approvals
                        .length,
                  )
                  .toBe(1);
              } finally {
                for (const [key, old] of saved) {
                  if (old === undefined) delete process.env[key];
                  else process.env[key] = old;
                }
              }
            }
            if (surface === "unpushed")
              await git(
                worktree,
                "commit",
                "--allow-empty",
                "-m",
                "Only on this device",
              );
            if (surface !== "reviewer") {
              await mergeExternally(pull.number);
              expect(
                await invoke(b, "projects.pull.refresh", { pullId }),
              ).toMatchObject({ state: "merged", headSha: pull.headSha });
            } else {
              fileConflictRepository.github.failNextMerge(pull.number);
              await expect(
                invoke(b, "projects.pull.merge", {
                  pullId,
                  headSha: pull.headSha,
                  method: "squash",
                }),
              ).rejects.toMatchObject({ status: 502 });
              expect(
                await invoke(a, "projects.pull.get", { pullId }),
              ).toMatchObject({ state: "open" });
              expect(
                (await git(worktree, "branch", "--show-current")).trim(),
              ).toBe("flow-001");
              expect(calls).toHaveLength(0);
              expect(
                await invoke(b, "projects.pull.merge", {
                  pullId,
                  headSha: pull.headSha,
                  method: "squash",
                }),
              ).toMatchObject({ state: "merged", headSha: pull.headSha });
            }
            await expect(
              page.locator('[data-slot="pr-status"]').first(),
            ).toHaveText("Merged");
          } else {
            const command =
              surface === "issue"
                ? "projects.issue.update"
                : "projects.pull.merge";
            const merged = page.waitForResponse(
              (r) =>
                r.url().endsWith(`/${command}`) &&
                r.request().method() === "POST",
            );
            await page
              .getByRole("button", { name: "Squash and merge", exact: true })
              .click();
            expect((await merged).ok()).toBe(true);
          }
          if (surface === "active" || surface === "unpushed") {
            await expect
              .poll(() => outcomes)
              .toEqual([
                surface === "active" ? "deferred" : "has_unmerged_commits",
              ]);
            expect(
              (await git(worktree, "branch", "--show-current")).trim(),
            ).toBe("flow-001");
            if (surface === "unpushed") {
              expect(
                (await git(worktree, "log", "-1", "--format=%s")).trim(),
              ).toBe("Only on this device");
              return;
            }
            await local("local.agent.stopProject", { projectId });
          }
          await expect
            .poll(async () =>
              (await git(worktree, "branch", "--show-current")).trim(),
            )
            .toBe("main");
          await expect
            .poll(async () =>
              (await git(worktree, "branch", "--list", "flow-001")).trim(),
            )
            .toBe("");
          expect((await git(worktree, "rev-parse", "HEAD")).trim()).toEqual(
            (await git(worktree, "rev-parse", "origin/main")).trim(),
          );
          expect(calls).toEqual([
            expect.objectContaining({
              projectId,
              headSha: pull.headSha,
              branch: "flow-001",
              issueKey: "FLOW-001",
            }),
          ]);
        } finally {
          await context.close();
        }
      },
      { seedDeviceRows: false, liveEvents: true },
    );
  });
}
