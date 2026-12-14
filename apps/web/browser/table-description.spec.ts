import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import {
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("DE-07 table description is recorded from either tab and merged from the reviewed version", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, origin, rdb, author, reader, invoke, revokeReader } =
        fixture;
      const contexts = await Promise.all([
        browser.newContext(),
        browser.newContext(),
      ]);
      try {
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers, author.discovery),
          openSession(contexts[1], origin, b.state.headers, reader.discovery),
        ]);
        const table = "/data/workspace/schemas/public/tables/web_input";
        const description = "Reviewed device description";
        const original = async () =>
          (
            await invoke(b, "table.describe", {
              rdb,
              schema: "public",
              table: "web_input",
            })
          ).description;
        const initial = await original();
        await A.goto(`${origin}${table}?branch=FLOW-001`);
        await expect(
          A.getByRole("tab", { name: "Structure", exact: true }),
        ).toBeVisible();
        const menuLabels = [
          "Rename table…",
          "Edit description…",
          "Delete table…",
        ];
        const openEditor = async () => {
          await A.locator('[data-frame-menu-header] [data-slot="tab-header"]')
            .getByRole("button", { name: "More", exact: true })
            .click();
          const menu = A.getByRole("menu");
          const items = menu.getByRole("menuitem").filter({
            hasText: /^(Rename table|Edit description|Delete table)…$/,
          });
          await expect(items).toHaveText(menuLabels);
          await expect(items.nth(0)).toBeEnabled();
          await expect(items.nth(2)).toBeEnabled();
          await items.nth(1).click();
          const dialog = A.getByRole("dialog", {
            name: "Edit description",
            exact: true,
          });
          await expect(
            dialog.getByRole("textbox", { name: "Description", exact: true }),
          ).toBeEnabled();
          return dialog;
        };
        const cancel = async () => {
          const dialog = await openEditor();
          await dialog.getByRole("textbox").fill("Discard this draft");
          await dialog
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          await expect(dialog).toHaveCount(0);
          expect((await author.list()).changes).toEqual([]);
        };
        await cancel();
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await cancel();
        const save = async (before: string | null, after: string) => {
          const dialog = await openEditor();
          await expect(dialog.getByRole("textbox")).toHaveValue(before ?? "");
          await dialog.getByRole("textbox").fill(after);
          const recording = A.waitForResponse(
            (response) =>
              response.url().endsWith("/local.data.record") &&
              response.request().method() === "POST",
          );
          await dialog
            .getByRole("button", { name: "Save changes", exact: true })
            .click();
          const recorded = await recording;
          expect(recorded.status()).toBe(200);
          expect(recorded.request().postDataJSON()).toMatchObject({
            changes: [
              {
                op: "structure",
                before: { description: before },
                after: { description: after },
              },
            ],
          });
          await expect(dialog).toHaveCount(0);
        };
        const firstDraft = "Description saved from Data";
        await A.getByRole("tab", { name: "Data", exact: true }).click();
        await save(initial, firstDraft);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await save(firstDraft, description);
        await author.restart();
        const [{ targetId }] = (await author.list()).changes;
        expect(await original()).toBe(initial);

        await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        const local = A.locator('[data-slot="local-changes-screen"]');
        await expect(
          local.getByText(description, { exact: true }),
        ).toBeVisible();
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByRole("checkbox", { name: "Include web_input" }),
        ).toBeChecked();
        await reply.fill("Review the description only.");
        const ready = A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        });
        await ready.click();
        await expect(ready).toHaveAttribute("aria-selected", "true");
        const uploading = A.waitForResponse(
          (response) =>
            response.url().endsWith("/local.data.upload") &&
            response.request().method() === "POST",
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await uploading;
        expect(uploaded.status()).toBe(200);
        expect(uploaded.request().postDataJSON()).toMatchObject({
          draft: false,
          targetIds: [targetId],
        });
        const { requestId: pullId, dataVersion } = dataUploadReceipt.parse(
          await uploaded.json(),
        );
        expect((await author.list()).changes).toEqual([]);

        await B.goto(`${origin}/#/pull-request/${pullId}`);
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        const structure = B.locator('[data-slot="data-structure-diff"]');
        await expect(
          structure.getByText(initial ?? "No description", { exact: true }),
        ).toBeVisible();
        await expect(
          structure.getByText(description, { exact: true }),
        ).toBeVisible();
        await structure
          .getByRole("button", { name: "Show SQL", exact: true })
          .click();
        await expect(structure.locator("pre")).toHaveText(
          [firstDraft, description]
            .map((value) => `COMMENT ON TABLE public.web_input IS '${value}';`)
            .join("\n"),
        );
        const merge = B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        });
        await expect(merge).toBeDisabled();
        const approving = B.waitForResponse(
          (response) =>
            response.url().endsWith("/thread.create") &&
            response.request().method() === "POST",
        );
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        const approval = await approving;
        expect(approval.status()).toBe(200);
        expect(approval.request().postDataJSON()).toMatchObject({
          review: { verdict: "approve", data_version: dataVersion },
        });
        expect(await original()).toBe(initial);
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await expect(
            structure.getByText(description, { exact: true }),
          ).toBeVisible();
          await B.screenshot({
            path: info.outputPath(`approved-description-${width}.png`),
          });
        }
        await expect(merge).toBeEnabled();
        const merging = B.waitForResponse(
          (response) =>
            response.url().endsWith("/pullRequest.merge") &&
            response.request().method() === "POST",
        );
        await merge.click();
        const merged = await merging;
        expect(merged.status()).toBe(200);
        expect(merged.request().postDataJSON()).toMatchObject({
          expectedDataVersion: dataVersion,
        });
        expect(await original()).toBe(description);
        const { applyId } = dataPullCommands.merge.output.parse(
          await merged.json(),
        );
        const historyAddress = `${origin}${table}/history`;
        const historyEntry = B.locator('[data-slot="data-history-item"]');
        const openHistory = async () => {
          const listed = B.waitForResponse(
            (response) =>
              response.url().endsWith("/dataHistory.list") && response.ok(),
          );
          await B.goto(historyAddress);
          const { items } = dataHistoryCommands.list.output.parse(
            await (await listed).json(),
          );
          expect(items).toHaveLength(1);
          await expect(historyEntry).toHaveCount(1);
          return items[0];
        };
        const showHistoryDiff = async () => {
          await historyEntry
            .getByRole("button", { name: "Toggle diff", exact: true })
            .first()
            .click();
          const diff = historyEntry.locator(
            '[data-slot="data-structure-diff"]',
          );
          await expect(
            diff.getByText(initial ?? "No description", { exact: true }),
          ).toBeVisible();
          await expect(
            diff.getByText(description, { exact: true }),
          ).toBeVisible();
        };
        await B.setViewportSize({ width: 1424, height: 860 });
        const historyBefore = await openHistory();
        expect(historyBefore).toMatchObject({
          id: applyId,
          actor: { id: b.id },
          pullRequest: { id: pullId, title: expect.any(String) },
        });
        const pullTitle = historyBefore.pullRequest?.title;
        if (!pullTitle)
          throw new Error("Expected the merged PR in Table History.");
        await expect(
          historyEntry.getByRole("button", { name: pullTitle, exact: true }),
        ).toBeVisible();
        await showHistoryDiff();
        await B.screenshot({
          path: info.outputPath("description-history.png"),
        });
        await revokeReader();
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        await B.reload();
        await expect(
          B.getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          }).first(),
        ).toBeVisible();
        await expect(
          B.locator('[data-slot="data-structure-diff"]'),
        ).toHaveCount(0);
        await expect(B.getByText(description, { exact: true })).toHaveCount(0);
        const historyAfter = await openHistory();
        expect(historyAfter).toEqual({ ...historyBefore, pullRequest: null });
        await expect(
          historyEntry.getByText(pullTitle, { exact: true }),
        ).toHaveCount(0);
        await expect(historyEntry.getByRole("link")).toHaveCount(0);
        await showHistoryDiff();
        expect(await original()).toBe(description);
        await B.screenshot({
          path: info.outputPath("description-history-restricted.png"),
        });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ dataVersion, historyBefore, historyAfter }, null, 2),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
      }
    },
    { readerIsMember: true },
  );
});
