import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { gateway } from "../../desktop/native/gateway.mjs";
import { restoreShell, saveShell } from "../../desktop/native/shell-state.mjs";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("restart a desktop gateway with an unsent PR and private review draft", async ({
  browser,
}) => {
  test.setTimeout(210_000);
  await withInsertFixture(
    async ({ a, b, author, origin, databaseDir, branch }) => {
      await author.insert("web_input", {
        label: "Pending gateway review row",
        note: null,
      });
      const { requestId } = await author.uploadNewPull("Gateway draft target");
      const slot = "project-draft-restart";
      const upstream = new URL(origin);
      const assets =
        process.env.WORK_SYSTEM_INSERT_WEB_DIST ??
        fileURLToPath(new URL("../dist", import.meta.url));
      const oldStateDir = process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
      const stateDir = await mkdtemp(
        join(dirname(databaseDir), "shell-drafts-"),
      );
      process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = stateDir;
      const gateways: Awaited<ReturnType<typeof gateway>>[] = [];
      const start = async () => {
        const host = await gateway(
          upstream,
          assets,
          async () => false,
          () => {},
          slot,
          undefined,
          undefined,
          (cookie: string) => restoreShell(origin, slot, cookie),
        );
        gateways.push(host);
        return host;
      };
      const setSession = async (
        context: BrowserContext,
        host: Awaited<ReturnType<typeof gateway>>,
        headers: Headers,
      ) => {
        const cookie = headers.get("cookie");
        if (!cookie) throw Error("Missing fixture session");
        const eq = cookie.indexOf("=");
        await context.addCookies([
          {
            url: host.origin,
            name: host.prefix + cookie.slice(0, eq),
            value: cookie.slice(eq + 1),
          },
        ]);
        return cookie;
      };
      const issuePath = `/#/thread/${branch}`;
      const pullPath = `/#/pull-request/${requestId}`;
      const prText = "Unsent PR body across the gateway restart";
      const reviewText = "Do not show this unsent review to the author";
      const note = "Unsent row comment already added to review";
      const unfinished = "Still typing this cell comment";
      const enterPR = async (page: Page) => {
        await page.getByRole("textbox", { name: "Reply..." }).click();
        await page.getByRole("tab", { name: "PR", exact: true }).click();
        return page.getByRole("textbox", {
          name: "Commit message",
          exact: true,
        });
      };
      const reviewBox = (page: Page) =>
        page.getByRole("textbox", { name: "Review", exact: true });
      const shellKeys = (page: Page) =>
        page.evaluate(() =>
          Object.fromEntries(
            Object.entries(localStorage).filter(([key]) =>
              key.startsWith("work-system:shell:v1:"),
            ),
          ),
        );
      const reviewer = await browser.newContext();
      try {
        const first = await start();
        // Signing out in the browser must leave the fixture's reader session
        // available for its final membership check.
        const reviewerSession = await b.signInAgain(origin);
        const reviewerCookie = await setSession(
          reviewer,
          first,
          reviewerSession.state.headers,
        );
        const page = await reviewer.newPage();
        await page.goto(first.origin + issuePath);
        await (await enterPR(page)).fill(prText);

        await page.goto(first.origin + pullPath);
        await page
          .locator('[data-slot="data-changes"]')
          .getByRole("button", { name: "web_input", exact: true })
          .click();
        await page
          .locator('[data-slot="data-diff"]')
          .getByRole("row")
          .filter({ hasText: "Pending gateway review row" })
          .getByRole("button", { name: "Comment on row", exact: true })
          .click();
        await page
          .getByRole("textbox", { name: "Row review comment", exact: true })
          .fill(note);
        await page
          .getByRole("button", { name: "Add to review", exact: true })
          .click();
        await reviewBox(page).fill(reviewText);
        await page
          .getByRole("checkbox", { name: "Private", exact: true })
          .check();
        await page
          .locator('[data-slot="data-diff"]')
          .getByRole("row")
          .filter({ hasText: "Pending gateway review row" })
          .getByRole("button", { name: "Comment on label", exact: true })
          .click();
        const cellInput = page.getByRole("textbox", {
          name: "Cell review comment on label",
          exact: true,
        });
        await cellInput.fill(unfinished);
        const savePath = "**/api/commands/projects.review.savePrivate";
        const intercepted = Promise.withResolvers<string>();
        const release = Promise.withResolvers<void>();
        await page.route(savePath, async (route) => {
          intercepted.resolve(route.request().postDataJSON().id);
          await release.promise;
          await route.abort("connectionreset");
        });
        const send = page.getByRole("button", { name: "Send", exact: true });
        await send.click();
        const firstId = await intercepted.promise;
        expect(firstId).toMatch(/^[a-f0-9-]+$/i);
        const snapshot = await shellKeys(page).finally(() => release.resolve());
        await page.unroute(savePath);
        await saveShell(
          origin,
          slot,
          reviewerCookie,
          snapshot,
          undefined,
          true,
        );

        const second = await start();
        expect(second.origin).not.toBe(first.origin);
        first.close();
        await page.goto(second.origin + pullPath);
        await expect(reviewBox(page)).toHaveText(reviewText);
        await expect(
          page.getByRole("checkbox", { name: "Private", exact: true }),
        ).toBeChecked();
        await expect(
          page.getByRole("region", { name: "Inline comments" }),
        ).toContainText("1 inline comment");
        await expect(cellInput).toHaveValue(unfinished);
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(cellInput).toHaveCount(0);
        await page.goto(second.origin + issuePath);
        await expect(await enterPR(page)).toHaveText(prText);
        await page.goto(second.origin + pullPath);
        const retry = page.waitForResponse((response) =>
          response.url().endsWith("/projects.review.savePrivate"),
        );
        await send.click();
        const saved = await retry;
        expect(saved.ok(), await saved.text()).toBe(true);
        expect(saved.request().postDataJSON()).toMatchObject({
          id: firstId,
          body: reviewText,
          dataComments: [{ body: note }],
        });

        await page
          .getByRole("button", { name: "Account menu", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Sign out", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Sign in", exact: true }),
        ).toBeVisible();
        const authorCookie = await setSession(
          reviewer,
          second,
          a.state.headers,
        );
        expect(await restoreShell(origin, slot, authorCookie)).toBeNull();
        const other = await reviewer.newPage();
        await other.goto(second.origin + pullPath);
        await expect(
          other.getByText("Gateway draft target", { exact: true }).first(),
        ).toBeVisible();
        await expect(other.getByText(reviewText, { exact: true })).toHaveCount(
          0,
        );
        await expect(other.getByText(note, { exact: true })).toHaveCount(0);
        await other.goto(second.origin + issuePath);
        await expect(await enterPR(other)).not.toHaveText(prText);
      } finally {
        await reviewer.close();
        for (const host of gateways) host.close();
        if (oldStateDir === undefined)
          delete process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
        else process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = oldStateDir;
        await rm(stateDir, { recursive: true, force: true });
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
