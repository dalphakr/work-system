import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("DB-12: a posted Table and composite Issue row open for their reader and mask on revocation", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      author,
      origin,
      branch,
      rdb,
      invoke,
      revokeReader,
      setDatabasePrivate,
    }) => {
      const owner = await browser.newContext({
        baseURL: origin,
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const reader = await browser.newContext({ baseURL: origin });
      try {
        const source = await openSession(
          owner,
          origin,
          a.state.headers,
          author.discovery,
        );
        const view = await openSession(reader, origin, b.state.headers);
        const label = "Reader sees the compound row";
        await author.insert("compound_pk", {
          code: "100% off, now",
          ordinal: "25",
          note: label,
        });
        await source.goto(origin + "/data/workspace/local-changes/FLOW-001");
        await source
          .getByRole("button", { name: "Open issue", exact: true })
          .click();
        await source
          .getByRole("button", { name: "Open data PR composer", exact: true })
          .click();
        await source
          .getByRole("textbox", { name: "Reply..." })
          .fill("Publish compound row for DB-12");
        const upload = source.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.upload") &&
            r.request().method() === "POST",
        );
        await source.getByRole("button", { name: "Send", exact: true }).click();
        expect((await upload).ok()).toBe(true);

        const table =
          origin + "/data/workspace/schemas/public/tables/compound_pk";
        await source.goto(table + "?branch=FLOW-001");
        await source
          .locator('[data-slot="data-row"][data-branch-status="added"]')
          .filter({ hasText: label })
          .locator('[data-column="note"]')
          .click({ button: "right" });
        await source
          .getByRole("menuitem", { name: "Copy link to row", exact: true })
          .click();
        const href = await source.evaluate(() =>
          navigator.clipboard.readText(),
        );
        expect(href).toBe(
          table + "?row=25,100%25%20off%2C%20now&branch=FLOW-001",
        );

        const ch = await owner.request.post("/api/commands/channel.create", {
          data: { name: "posted-tables" },
        });
        expect(ch.ok()).toBe(true);
        const channel = c.createChannel.output.parse(await ch.json());
        await source.goto(origin + "/#/channel/" + channel.id);
        const editor = source.locator('[contenteditable="true"].tiptap').last();
        await editor.click();
        await source.evaluate(
          (text) => navigator.clipboard.writeText(text),
          `${table} and ${href}`,
        );
        await source.keyboard.press("ControlOrMeta+v");
        await expect(editor).toContainText("Table and Table");
        const sent = source.waitForResponse(
          (r) =>
            r.url().endsWith("/thread.create") &&
            r.request().method() === "POST",
        );
        await editor.press("Enter");
        const response = await sent;
        expect(response.ok()).toBe(true);
        const post = c.createThread.output.parse(await response.json());
        expect(post.body).toContain("100%25%20off%2C%20now");
        await view.goto(origin + "/#/thread/" + post.id);
        const root = view.locator(`[data-conversation-thread="${post.id}"]`);
        const plain = root
          .locator("a")
          .filter({ hasText: "compound_pk" })
          .first();
        const row = root.locator("a").filter({ hasText: "compound_pk" }).last();
        await expect(plain).toHaveAttribute("href", table);
        await expect(row).toHaveAttribute("href", href);
        await view.screenshot({
          path: info.outputPath("reader-posted-links.png"),
        });
        const rowReads: unknown[] = [];
        view.on("request", (req) => {
          if (req.url().endsWith("/table.rows"))
            rowReads.push(req.postDataJSON());
        });
        await row.click();
        const marked = view
          .locator('[data-slot="data-row"][data-highlighted="true"]')
          .filter({ hasText: label });
        await expect(marked).toBeVisible();
        await view.screenshot({
          path: info.outputPath("reader-highlighted.png"),
        });
        await revokeReader();
        await view.goto(origin + "/#/thread/" + post.id);
        await expect(root.getByText("Restricted", { exact: true })).toHaveCount(
          1,
        );
        await expect(plain).toHaveAttribute("href", table);
        await expect(
          root.locator("a").filter({ hasText: "compound_pk" }),
        ).toHaveCount(1);
        await setDatabasePrivate(true);
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await expect(root.getByText("Restricted", { exact: true })).toHaveCount(
          2,
        );
        await expect(
          root.getByText("compound_pk", { exact: true }),
        ).toHaveCount(0);
        await expect(root.locator('a[href*="/tables/"]')).toHaveCount(0);
        await view.screenshot({ path: info.outputPath("reader-revoked.png") });
        const persisted = await reader.request.post(
          "/api/commands/thread.get",
          { data: { threadId: post.id } },
        );
        expect(persisted.ok()).toBe(true);
        expect(
          c.getThread.output.parse(await persisted.json()).thread.body,
        ).toBe(post.body);
        await source.goto(origin + "/#/thread/" + post.id);
        await expect(
          source.getByRole("link", { name: "compound_pk", exact: true }),
        ).toHaveCount(2);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              postId: post.id,
              channelId: channel.id,
              branch,
              rdb,
              author: a.id,
              reader: b.id,
              href,
              table,
              body: post.body,
              rowReads,
              readerChipCounts: [2, 1, 0],
            },
            null,
            2,
          ),
        );
      } finally {
        try {
          await Promise.all([owner.close(), reader.close()]);
        } finally {
          await setDatabasePrivate(false);
        }
      }
    },
    { gitAccess: false, readerIsMember: true, liveEvents: true },
  );
});
