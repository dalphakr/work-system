import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { pullCommands, reviewDetails } from "@work-system/protocol/projects";
import { modelCommands } from "@work-system/protocol/workspace-model";
import { git } from "../../local/src/projects.ts";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { clickClock, expectVisibleAt, gate } from "./loading-feedback";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

test("PR-17 resumes, cancels and retries a file conflict from the Drawer", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  const proposal = "Keep both Issue and default branch changes.\n";
  let suggestions = 0;
  const provider = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/models")
      return res.end(JSON.stringify({ data: [{ id: "conflict-fixture" }] }));
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk);
    if (!JSON.parse(Buffer.concat(body).toString()).stream)
      return res.end(
        JSON.stringify({ choices: [{ message: { content: "Ready" } }] }),
      );
    suggestions++;
    res.setHeader("Content-Type", "text/event-stream");
    res.write(
      `data: ${JSON.stringify({ choices: [{ delta: { content: proposal } }] })}\n\n`,
    );
    res.end("data: [DONE]\n\n");
  });
  const listening = once(provider, "listening");
  provider.listen(0, "127.0.0.1");
  await listening;
  try {
    const addr = provider.address();
    if (!addr || typeof addr === "string") throw Error("No fixture provider");
    await withMixedFixture(
      async ({
        a,
        b,
        invoke,
        db,
        origin,
        author,
        branch,
        worktree,
        selectedPath,
        excludedPath,
        fileConflictRepository: { repo, github },
      }) => {
        const issueBranch = "flow-001";
        await git(worktree, "restore", "--", excludedPath);
        await git(worktree, "add", "--", selectedPath);
        await git(
          worktree,
          "commit",
          "-m",
          "Edit release notes from the Issue",
        );
        await git(worktree, "push", "origin", issueBranch);
        const issueHead = await repo.ref(issueBranch);
        const issueText = await readFile(join(worktree, selectedPath), "utf8");
        const id = randomUUID();
        const created = await invoke(a, pullCommands.create.name, {
          id,
          issueId: branch,
          body: "Review the Issue release notes",
          draft: false,
        });
        expect(created.headSha).toBe(issueHead);
        await git(worktree, "switch", "main");
        await writeFile(
          join(worktree, selectedPath),
          "Update release notes on main.\n",
        );
        await git(worktree, "add", "--", selectedPath);
        await git(worktree, "commit", "-m", "Update release notes on main");
        await git(worktree, "push", "origin", "main");
        await git(worktree, "switch", issueBranch);
        const baseHead = await repo.ref("main");
        github.protection.mergeStateStatus = "DIRTY";
        await invoke(a, pullCommands.refresh.name, { pullId: id });
        // The row-preview fixture seeds a placeholder without model credentials.
        await db.$client`delete from work_system_internal.ws_model where model_id='fixture'`;
        await invoke(a, modelCommands.set.name, {
          modelId: "conflict-fixture",
          alias: "Fixture model",
          baseUrl: `http://127.0.0.1:${addr.port}/v1`,
          apiKey: randomUUID(),
        });

        const writer = await browser.newContext();
        const reader = await browser.newContext();
        const prepare = gate();
        try {
          const A = await openSession(
            writer,
            origin,
            a.state.headers,
            author.discovery,
          );
          const B = await openSession(reader, origin, b.state.headers);
          const address = `${origin}/#/pull-request/${id}`;
          const drawerAddress = `${origin}/threads/${id}/conflicts`;
          const start = A.getByRole("button", {
            name: "Resolve conflicts",
            exact: true,
          });
          const done = A.getByRole("button", {
            name: "Complete merge",
            exact: true,
          });
          const accept = A.getByRole("button", { name: "Accept", exact: true });
          const cancel = A.getByRole("button", { name: "Cancel", exact: true });
          let starts = 0;
          const attempts: string[] = [];
          A.on("request", (request) => {
            if (request.method() !== "POST") return;
            if (request.url().endsWith("/local.startBaseMerge")) starts++;
            if (request.url().endsWith("/local.completeBaseMerge"))
              attempts.push(request.postDataJSON().mergeId);
          });
          await B.goto(drawerAddress);
          await expect(
            B.getByRole("button", { name: "Resolve conflicts", exact: true }),
          ).toBeDisabled();
          await expect(
            B.locator('[data-slot="drawer-tab"]:visible'),
          ).toHaveCount(0);
          expect(await repo.ref(issueBranch)).toBe(issueHead);

          await A.goto(drawerAddress);
          await expect(start).toBeEnabled();
          await expect(
            A.locator('[data-slot="drawer-tab"]:visible'),
          ).toHaveCount(0);
          expect(starts).toBe(0);
          await A.goto(address);
          await expect(start).toBeEnabled();
          await A.route(
            `**/api/commands/${pullCommands.prepareBaseMerge.name}`,
            async (route) => {
              await prepare.wait;
              await route.continue();
            },
          );
          await clickClock(start);
          const progress = A.getByRole("button", {
            name: "Preparing conflicts…",
          });
          const first = await expectVisibleAt(progress);
          await expect(progress).toBeDisabled();
          await expect(
            A.locator('[data-slot="drawer-tab"]:visible'),
          ).toHaveCount(0);
          expect(starts).toBe(0);
          prepare.release();
          await expect(accept).toBeEnabled();
          const complete = await expectVisibleAt(accept);
          console.log(
            JSON.stringify({ flow: "pull-conflict-start", first, complete }),
          );
          await expect(done).toBeDisabled();
          expect(await git(worktree, "rev-parse", "MERGE_HEAD")).toBe(
            `${baseHead}\n`,
          );
          expect(
            await readFile(join(worktree, selectedPath), "utf8"),
          ).toContain("<<<<<<<");

          await A.goto(drawerAddress);
          await expect(accept).toBeEnabled();
          await expect(done).toBeDisabled();
          expect(starts).toBe(1);
          for (const width of [1424, 1014, 784]) {
            await A.setViewportSize({ width, height: 900 });
            for (const dark of [false, true]) {
              await previewDarkTokens(A, dark);
              await expect(accept).toBeVisible();
              await A.screenshot({
                path: info.outputPath(
                  `drawer-${width}-${dark ? "dark" : "light"}.png`,
                ),
              });
            }
          }
          await accept.click();
          await expect(done).toBeEnabled();
          expect(await git(worktree, "show", `:${selectedPath}`)).toBe(
            proposal,
          );
          await cancel.click();
          await expect(done).toHaveCount(0);
          expect(await readFile(join(worktree, selectedPath), "utf8")).toBe(
            issueText,
          );
          expect(await repo.ref(issueBranch)).toBe(issueHead);

          await expect(start).toBeEnabled();
          await start.click();
          await expect(accept).toBeEnabled();
          await accept.click();
          await expect(done).toBeEnabled();
          const receiveHook = join(repo.bare, "hooks", "pre-receive");
          await writeFile(receiveHook, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
          await done.click();
          await expect(
            A.getByRole("alert").filter({
              hasText: "Couldn't complete the merge.",
            }),
          ).toBeVisible();
          const retry = A.getByRole("button", {
            name: "Try again",
            exact: true,
          });
          await expect(retry).toBeEnabled();
          await expect(cancel).toHaveCount(0);
          await A.screenshot({
            path: info.outputPath("drawer-push-refused.png"),
          });
          const localHead = (await git(worktree, "rev-parse", "HEAD")).trim();
          expect(await repo.ref(issueBranch)).toBe(issueHead);
          expect(
            (
              await git(worktree, "rev-list", "-1", "--parents", localHead)
            ).trim(),
          ).toBe(`${localHead} ${issueHead} ${baseHead}`);
          await rm(receiveHook);

          // Finish Git first, then model the GitHub service observing the new ref.
          // The app still makes the genuine refresh request and records PT-06.
          await A.route(
            "**/api/commands/projects.pull.refresh",
            async (route) => {
              const pushed = await repo.ref(issueBranch);
              github.head(pushed);
              github.protection.mergeStateStatus = "CLEAN";
              await route.continue();
            },
          );
          // Let the real Runtime push and save its receipt, then lose the HTTP
          // response. Reopening the Drawer must only finish the PR refresh.
          let lost = false;
          await A.route(
            "**/api/commands/local.completeBaseMerge",
            async (route) => {
              if (lost || route.request().method() !== "POST")
                return route.continue();
              const sent = await route.fetch();
              expect(sent.ok()).toBe(true);
              lost = true;
              await route.abort("failed");
            },
          );
          await retry.click();
          await expect(A.getByText("Merge commit pushed.")).toBeVisible();
          await expect(retry).toBeEnabled();
          expect(await repo.ref(issueBranch)).toBe(localHead);
          await retry.click();
          await expect(
            A.locator('[data-slot="drawer-tab"]:visible'),
          ).toHaveCount(0);
          expect(await repo.ref(issueBranch)).toBe(localHead);
          expect(await repo.ref("main")).toBe(baseHead);
          expect(
            await git(repo.bare, "show", `${localHead}:${selectedPath}`),
          ).toBe(proposal);
          expect(attempts).toHaveLength(2);
          expect(attempts[0]).toBe(attempts[1]);
          const { activities } = await invoke(b, reviewDetails.timeline.name, {
            pullId: id,
          });
          expect(
            activities.filter(
              (item) => item.kind === "commit" && item.headSha === localHead,
            ),
          ).toHaveLength(1);
          expect(suggestions).toBeGreaterThanOrEqual(2);
          await writeFile(
            info.outputPath("receipt.json"),
            JSON.stringify({
              id,
              issueHead,
              baseHead,
              localHead,
              starts,
              attempts,
              suggestions,
            }),
          );
        } finally {
          prepare.release();
          await Promise.all([writer.close(), reader.close()]);
        }
      },
      { liveEvents: true, seedDeviceRows: false },
    );
  } finally {
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});
