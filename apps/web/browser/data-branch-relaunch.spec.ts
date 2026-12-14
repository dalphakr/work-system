import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import {
  desktop,
  prepareHost,
} from "../../../tests/e2e/builtin-document.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("DV-10 keeps the selected Issue across desktop gateways and resets a missing or inaccessible Issue", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      author,
      channelId,
      origin,
      invoke,
      revokeReader,
      restoreReader,
    }) => {
      await author.insert("people", { name: "Only in the Issue" });
      await author.uploadNewPull("Add one person");
      const dir = await mkdtemp(join(tmpdir(), "data-branch-relaunch-"));
      const cleanups: Array<() => Promise<unknown>> = [];
      const lifecycle = {
        after: (cleanup: () => Promise<unknown>) => cleanups.push(cleanup),
      };
      const previous = process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
      process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = join(dir, "shell");
      const context = await browser.newContext();
      try {
        await prepareHost(
          dir,
          process.env.WORK_SYSTEM_QA_WEB_DIST ??
            fileURLToPath(new URL("../dist/", import.meta.url)),
        );
        const home = join(dir, "device");
        const slot = "reader";
        const first = await desktop(lifecycle, dir, origin, slot, home);
        const cookie = await b.signInDesktop(first);
        const headers = new Headers({ cookie });
        const table = "/data/workspace/schemas/public/tables/people";
        const selector = '[data-slot="data-branch-selector"] button';
        const page = await openSession(context, first.origin, headers);
        await page.goto(first.origin + table);
        if (!(await page.locator(selector).first().isVisible()))
          await page
            .getByRole("button", { name: "Structured Data", exact: true })
            .click();
        await page.locator(selector).first().click();
        await page.getByRole("option", { name: /FLOW-001.*Preview/ }).click();
        await expect(page.locator(selector).first()).toContainText("FLOW-001");
        await expect(page.getByText("Only in the Issue")).toBeVisible();

        // The native exit path sends only the identity-scoped shell snapshot.
        const shellKey =
          "work-system:shell:v1:" +
          JSON.stringify([(await invoke(b, "me.get", {})).workspace.id, b.id]);
        await expect
          .poll(() =>
            page.evaluate(
              (key) => !!JSON.parse(localStorage.getItem(key) ?? "null")?.tabs,
              shellKey,
            ),
          )
          .toBe(true);
        const shells = await page.evaluate(
          (key) => ({ [key]: localStorage.getItem(key) }),
          shellKey,
        );
        await first.ipc("saveShell", { cookie, shells, required: true });
        await page.close();

        const second = await desktop(lifecycle, dir, origin, slot, home);
        expect(second.origin).not.toBe(first.origin);
        const reopened = await openSession(context, second.origin, headers);
        await reopened.goto(second.origin + table);
        const selected = reopened.locator(selector).first();
        if (process.env.WORK_SYSTEM_QA_WEB_DIST) {
          await expect(selected).toHaveText("Original");
          await expect(reopened.getByText("Only in the Issue")).toHaveCount(0);
          await reopened.screenshot({
            path: info.outputPath("1563-reset.png"),
          });
          return;
        }
        await expect(selected).toContainText("FLOW-001");
        await expect(reopened.getByText("Only in the Issue")).toBeVisible();
        await reopened.screenshot({
          path: info.outputPath("restored-issue.png"),
        });

        await revokeReader();
        await reopened.reload();
        await expect(selected).toHaveText("Original");
        await expect(reopened.getByText("Only in the Issue")).toHaveCount(0);
        await expect
          .poll(() =>
            reopened.evaluate(
              (key) =>
                JSON.parse(localStorage.getItem(key) ?? "null")?.dataBranch,
              shellKey,
            ),
          )
          .toBe("original");

        await restoreReader();
        await reopened.reload();
        await expect(selected).toHaveText("Original");
        const spare = await invoke(a, "projects.issue.create", {
          channelId,
          body: "Issue without a pull request",
        });
        await reopened.evaluate(
          ({ key, branch }) => {
            const snapshot = JSON.parse(localStorage.getItem(key) ?? "{}");
            localStorage.setItem(
              key,
              JSON.stringify({ ...snapshot, dataBranch: branch }),
            );
          },
          { key: shellKey, branch: spare.threadId },
        );
        await reopened.reload();
        await expect(selected).toContainText(spare.identifier);
        await invoke(a, "projects.issue.remove", { threadId: spare.threadId });
        await reopened.reload();
        await expect(selected).toHaveText("Original");
        await expect(reopened.getByText("Only in the Issue")).toHaveCount(0);
        await expect
          .poll(() =>
            reopened.evaluate(
              (key) =>
                JSON.parse(localStorage.getItem(key) ?? "null")?.dataBranch,
              shellKey,
            ),
          )
          .toBe("original");
      } finally {
        await context.close();
        for (const cleanup of cleanups.reverse()) await cleanup();
        if (previous === undefined)
          delete process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
        else process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = previous;
        await rm(dir, { recursive: true, force: true });
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
