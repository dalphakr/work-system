import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "./rdb-fixture";

function testComments(kind: "rdb" | "schema", name: string) {
  return test(`DC-01/02/03/06 ${name} Comments: zero-write read, concurrent first post, restore and revocation`, async ({
    browser,
    workspaceURL,
    workspaceDataDir,
    modelProvider,
  }, info) => {
    const owner = await browser.newContext({ baseURL: workspaceURL });
    const reader = await browser.newContext({ baseURL: workspaceURL });
    const sql = await fixtureDatabase(workspaceDataDir);
    const evidence =
      (kind === "schema"
        ? process.env.SCHEMA_COMMENTS_EVIDENCE_DIR
        : process.env.RDB_COMMENTS_EVIDENCE_DIR) ?? info.outputPath("evidence");
    await mkdir(evidence, { recursive: true });
    const shot = (page: Page, name: string) =>
      page.screenshot({ path: join(evidence, name), animations: "disabled" });

    try {
      await setupAccounts(owner.request, reader.request, modelProvider);
      const { workspace } = await invoke(
        owner.request,
        accountCommands.getSession,
        {},
      );
      const schema = "sales analytics";
      if (kind === "schema") {
        await sql`create schema "sales analytics"`;
        await sql`create table "sales analytics".orders (id integer primary key)`;
        await invoke(owner.request, rdbCommands.refreshStructure, {
          rdbId: workspace.id,
        });
      }
      const targetName = kind === "schema" ? schema : "Workspace";
      const address =
        kind === "schema"
          ? { rdb: workspace.id, schema }
          : { rdb: workspace.id };
      const targetPath =
        kind === "schema"
          ? "/data/workspace/schemas/sales%20analytics"
          : "/data/workspace";
      const eventChannelPattern = kind === "schema" ? "ds-%" : "dr-%";
      const commentsPath = `${targetPath}/comments`;
      const title = `${targetName} | Comments`;
      const label = `Comment on ${targetName}`;
      const ownerText = "Owner published while reader was typing";
      const readerText = "Reader draft survives the first channel thread";
      const privateText = "Owner private data note";

      const counts = async () => {
        const [row] = await sql`
        select
          (select count(*)::int from work_system_internal.channels where type = ${kind}) as channels,
          (select count(*)::int from work_system_internal.ws_event where type = 'dataChannel.created' and payload->>'channelId' like ${eventChannelPattern}) as events
      `;
        return row;
      };
      const [ownerPage, readerPage] = await Promise.all([
        owner.newPage(),
        reader.newPage(),
      ]);
      const requests: {
        actor: string;
        name: string;
        body: Record<string, unknown>;
      }[] = [];
      for (const [actor, page] of [
        ["owner", ownerPage],
        ["reader", readerPage],
      ] as const) {
        page.on("request", (request) => {
          const path = new URL(request.url()).pathname;
          if (
            request.method() === "POST" &&
            /^\/api\/commands\/(dataChannel\.(get|ensure)|thread\.create|rdb\.join|channel\.join)$/.test(
              path,
            )
          ) {
            requests.push({
              actor,
              name: path.split("/").at(-1) ?? "",
              body: request.postDataJSON(),
            });
          }
        });
        await page.goto(targetPath);
      }

      const button = (page: Page) =>
        page
          .locator('[data-frame-menu-header] [data-slot="tab-header"]')
          .filter({ hasText: targetName })
          .getByRole("button", { name: "Comments", exact: true });
      const drawer = (page: Page) => page.getByRole("dialog", { name: title });
      await expect(button(readerPage)).toHaveText("0");
      await button(readerPage).click();
      const readerDrawer = drawer(readerPage);
      await expect(readerDrawer.getByText("No comments yet")).toBeVisible();
      await expect(
        readerDrawer.getByText("Join Workspace to comment"),
      ).toBeVisible();
      await expect(
        readerDrawer.getByRole("textbox", { name: label }),
      ).toHaveCount(0);
      const emptyCount = await counts();
      expect(emptyCount).toMatchObject({ channels: 0, events: 0 });
      await shot(readerPage, "01-empty-reader.png");

      await readerDrawer.getByRole("button", { name: "Join database" }).click();
      const readerInput = readerDrawer.getByRole("textbox", { name: label });
      await readerInput.fill(readerText);
      await expect(button(ownerPage)).toHaveText("0");
      await button(ownerPage).click();
      const ownerDrawer = drawer(ownerPage);
      const ownerInput = ownerDrawer.getByRole("textbox", { name: label });
      await ownerInput.fill(ownerText);
      await ownerDrawer
        .getByRole("button", { name: "Send", exact: true })
        .click();

      await expect(
        readerDrawer.getByText(ownerText, { exact: true }),
      ).toBeVisible();
      await expect(readerInput).toHaveText(readerText);
      const afterFirst = await invoke(
        reader.request,
        dataChannelCommands.get,
        address,
      );
      expect(afterFirst).toMatchObject({ canPost: true, threadCount: 1 });
      expect(afterFirst.channelId).toBeTruthy();
      expect(afterFirst.parents.map((parent) => parent.kind)).toEqual(
        kind === "schema" ? ["rdb"] : [],
      );
      await shot(readerPage, "02-draft-survives-other-writer.png");

      await readerDrawer
        .getByRole("button", { name: "Send", exact: true })
        .click();
      await expect(
        readerDrawer.getByText(readerText, { exact: true }),
      ).toBeVisible();
      await expect(
        ownerDrawer.getByText(readerText, { exact: true }),
      ).toBeVisible();
      const afterRace = await invoke(
        reader.request,
        dataChannelCommands.get,
        address,
      );
      expect(afterRace).toMatchObject({
        channelId: afterFirst.channelId,
        threadCount: 2,
      });
      const finalCount = await counts();
      expect(finalCount).toMatchObject({ channels: 1, events: 1 });
      const sends = requests.filter(
        (request) => request.name === "thread.create",
      );
      expect(
        sends.map(({ actor, body }) => [
          actor,
          body.data_channel,
          body.channelId,
        ]),
      ).toEqual([
        ["owner", address, undefined],
        ["reader", address, undefined],
      ]);

      await ownerInput.click();
      await ownerDrawer.getByRole("checkbox", { name: "Private" }).click();
      await ownerInput.fill(privateText);
      await ownerDrawer
        .getByRole("button", { name: "Send", exact: true })
        .click();
      await expect(
        ownerDrawer.getByText(privateText, { exact: true }),
      ).toBeVisible();
      await expect(button(ownerPage)).toHaveText("3");
      await expect(button(readerPage)).toHaveText("2");
      await expect(readerDrawer.getByText(privateText)).toHaveCount(0);

      let publishedId: string | undefined;
      if (kind === "rdb") {
        const { threads } = await invoke(
          owner.request,
          conversationCommands.listThreads,
          {
            channelId: afterRace.channelId ?? "",
          },
        );
        const privateThread = threads.find(
          (thread) => thread.body === privateText,
        );
        if (!privateThread) throw new Error("Missing the private RDB post");
        const published = await invoke(
          owner.request,
          conversationCommands.publishThread,
          {
            threadId: privateThread.id,
            includeWorkLogs: false,
            scope: "thread_only",
          },
        );
        expect(published.id).toBe(privateThread.id);
        publishedId = published.id;
        await expect(button(readerPage)).toHaveText("3");
        await expect(
          readerDrawer.getByText(privateText, { exact: true }),
        ).toBeVisible();
      }

      for (const width of [1424, 710, 480]) {
        await readerPage.setViewportSize({ width, height: 900 });
        await expect(
          readerDrawer.getByText(readerText, { exact: true }),
        ).toBeVisible();
        await shot(readerPage, `03-drawer-${width}.png`);
      }
      await readerPage.setViewportSize({ width: 1728, height: 1084 });
      await readerPage.goto(commentsPath);
      const directThread = readerPage.getByText(readerText, { exact: true });
      await expect(directThread).toBeVisible();
      await readerPage.reload();
      await expect(directThread).toBeVisible();

      const history = readerPage.getByRole("dialog", { name: "History" });
      await readerPage.keyboard.press("Meta+y");
      const historyEntry = history.getByRole("button", {
        name: title,
        exact: true,
      });
      await expect(historyEntry).toBeVisible();
      await historyEntry.click();
      await expect(directThread).toBeVisible();

      await readerPage.goto(targetPath);
      await button(readerPage).click();
      await expect(
        readerDrawer.getByText(readerText, { exact: true }),
      ).toBeVisible();
      // The isolated server has no user-facing privacy control for this fixture.
      await sql`
      insert into work_system_internal.builtin_rdb_settings(workspace_id, private)
      values (${workspace.id}, true)
      on conflict (workspace_id) do update set private = true
    `;
      await invoke(reader.request, rdbCommands.leave, { rdbId: workspace.id });
      const denied = readerPage.getByText(
        "This page doesn't exist or you don't have access.",
        { exact: true },
      );
      await expect(denied.first()).toBeVisible();
      await expect(readerDrawer).toHaveCount(0);
      await expect(directThread).toHaveCount(0);
      await shot(readerPage, "04-revoked-open-drawer.png");
      await readerPage.goto(commentsPath);
      await expect(denied.first()).toBeVisible();
      await expect(directThread).toHaveCount(0);
      await readerPage.keyboard.press("Meta+y");
      await expect(history).toBeVisible();
      await expect(
        history.getByRole("button", { name: title, exact: true }),
      ).toHaveCount(0);
      await shot(readerPage, "05-revoked-history.png");
      await expect(
        ownerDrawer.getByText(privateText, { exact: true }),
      ).toBeVisible();

      const gets = requests.filter(
        (request) => request.name === "dataChannel.get",
      );
      expect(gets.length).toBeGreaterThan(0);
      for (const request of gets) expect(request.body).toEqual(address);
      expect(
        requests.filter((request) => request.name === "dataChannel.ensure"),
      ).toHaveLength(0);
      expect(
        requests.filter((request) => request.name === "channel.join"),
      ).toHaveLength(0);
      await writeFile(
        join(evidence, "receipt.json"),
        JSON.stringify(
          {
            emptyCount,
            finalCount,
            afterFirst,
            afterRace,
            publishedId,
            requests,
          },
          null,
          2,
        ),
      );
    } finally {
      await Promise.all([owner.close(), reader.close(), sql.end()]);
    }
  });
}

testComments("schema", "Schema");
testComments("rdb", "RDB");
