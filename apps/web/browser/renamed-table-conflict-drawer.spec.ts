import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { pullCommands } from "@work-system/protocol/projects";
import { renameTable } from "@work-system/protocol/table-rename";
import { modelCommands } from "@work-system/protocol/workspace-model";
import { postId } from "../../local/src/post-id.ts";
import { git } from "../../local/src/projects.ts";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

test("the renamed PR table and file conflict Drawer retain their targets across tab switches and reloads", async ({
  browser,
}, info) => {
  test.setTimeout(120_000);
  const provider = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/models") {
      response.end(JSON.stringify({ data: [{ id: "conflict-fixture" }] }));
      return;
    }
    const body: Buffer[] = [];
    for await (const chunk of request) body.push(chunk);
    if (!JSON.parse(Buffer.concat(body).toString()).stream) {
      response.end(
        JSON.stringify({ choices: [{ message: { content: "Ready" } }] }),
      );
      return;
    }
    response.setHeader("Content-Type", "text/event-stream");
    response.end(
      'data: {"choices":[{"delta":{"content":"Keep both changes.\\n"}}]}\n\ndata: [DONE]\n\n',
    );
  });
  const listening = once(provider, "listening");
  provider.listen(0, "127.0.0.1");
  await listening;
  try {
    const address = provider.address();
    if (!address || typeof address === "string")
      throw Error("Missing fixture model");
    await withMixedFixture(
      async ({
        a,
        author,
        branch,
        db,
        excludedPath,
        fileConflictRepository: { github, repo },
        invoke,
        origin,
        rdb,
        selectedPath,
        worktree,
      }) => {
        const table = "reviewed_input";
        const { changes } = await invoke(a, renameTable.name, {
          branch,
          rdb,
          schema: "public",
          table: "web_input",
          newName: table,
          local_changes: [],
          includeTargetId: true,
        });
        await author.recordCalculated(changes);
        const uploaded = await author.uploadNewPull(
          "Review the renamed table and release note",
        );
        const pullId = uploaded.requestId;
        expect(uploaded.dataVersion).toBe(1);

        const issueBranch = "flow-001";
        await git(worktree, "restore", "--", excludedPath);
        await git(worktree, "add", "--", selectedPath);
        await git(worktree, "commit", "-m", "Edit the Issue release note");
        await git(worktree, "push", "origin", issueBranch);
        const headSha = await repo.ref(issueBranch);
        const attached = await invoke(a, "projects.pull.attachFiles", {
          pullId,
          issueId: branch,
          requestId: postId(),
          headSha,
          expectedDataVersion: 1,
        });
        expect(attached).toMatchObject({ pullId, headSha, dataVersion: 1 });
        await git(worktree, "switch", "main");
        await writeFile(
          join(worktree, selectedPath),
          "Edit the default branch release note.\n",
        );
        await git(worktree, "add", "--", selectedPath);
        await git(worktree, "commit", "-m", "Edit the default release note");
        await git(worktree, "push", "origin", "main");
        await git(worktree, "switch", issueBranch);
        const baseHead = await repo.ref("main");
        github.protection.mergeStateStatus = "DIRTY";
        await invoke(a, pullCommands.refresh.name, { pullId });
        await db.$client`delete from work_system_internal.ws_model where model_id='fixture'`;
        await invoke(a, modelCommands.set.name, {
          modelId: "conflict-fixture",
          alias: "Fixture model",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: randomUUID(),
        });

        const context = await browser.newContext();
        try {
          const page = await openSession(
            context,
            origin,
            a.state.headers,
            author.discovery,
          );
          const rows: { table: string; status: number }[] = [];
          let mergeStarts = 0;
          page.on("response", (response) => {
            const request = response.request();
            if (request.method() !== "POST") return;
            if (response.url().endsWith("/local.startBaseMerge")) mergeStarts++;
            if (response.url().endsWith("/table.rows")) {
              const input = request.postDataJSON();
              if (input.branch === branch)
                rows.push({ table: input.table, status: response.status() });
            }
          });
          const tableAddress = `${origin}/data/workspace/schemas/public/tables/${table}?branch=FLOW-001`;
          const drawerAddress = `${origin}/threads/${pullId}/conflicts`;
          const drawer = page.locator('[data-slot="drawer-tab"]:visible');
          const tableTab = page
            .locator('[data-slot="tab"]')
            .getByRole("button", { name: table, exact: true })
            .first();
          const accept = drawer.getByRole("button", {
            name: "Accept",
            exact: true,
          });
          const expectTable = async () => {
            await expect(page).toHaveURL(tableAddress);
            await expect(
              page.getByText("Existing", { exact: true }),
            ).toBeVisible();
            await expect(drawer).toHaveCount(0);
            await expect(tableTab).toHaveAttribute("aria-current", "page");
          };

          await page.goto(tableAddress);
          await expectTable();
          await page.goto(`${origin}/#/pull-request/${pullId}`);
          await page
            .getByRole("button", { name: "Resolve conflicts", exact: true })
            .click();
          await expect(accept).toBeEnabled();
          await expect(
            drawer.getByText(selectedPath, { exact: true }).first(),
          ).toBeVisible();
          expect((await git(worktree, "rev-parse", "MERGE_HEAD")).trim()).toBe(
            baseHead,
          );
          await tableTab.click();
          await expectTable();

          await page.goto(drawerAddress);
          await expect(accept).toBeEnabled();
          await page.reload();
          await expect(accept).toBeEnabled();
          await expect(
            drawer.getByText(selectedPath, { exact: true }).first(),
          ).toBeVisible();
          await page.screenshot({
            path: info.outputPath("restored-conflict-drawer.png"),
          });
          await tableTab.click();
          await expectTable();
          await page.reload();
          await expectTable();
          await page.screenshot({
            path: info.outputPath("restored-renamed-table.png"),
          });

          expect(rows.length).toBeGreaterThan(0);
          expect(
            rows.every((row) => row.table === table && row.status === 200),
          ).toBe(true);
          expect(mergeStarts).toBe(1);
          expect(await repo.ref(issueBranch)).toBe(headSha);
          await writeFile(
            info.outputPath("receipt.json"),
            JSON.stringify(
              {
                pullId,
                branch,
                tableAddress,
                drawerAddress,
                dataVersion: uploaded.dataVersion,
                headSha,
                baseHead,
                rows,
                mergeStarts,
              },
              null,
              2,
            ),
          );
        } finally {
          await context.close();
        }
      },
      { seedDeviceRows: false },
    );
  } finally {
    provider.closeAllConnections();
    await new Promise<void>((done) => provider.close(() => done()));
  }
});
