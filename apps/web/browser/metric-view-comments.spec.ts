import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "./rdb-fixture";

test("DC-01/02 and MT-04 Metric View first comment appears in its RDB parent", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  const evidence = info.outputPath("evidence");
  await mkdir(evidence, { recursive: true });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const { workspace, member } = await invoke(
      a.request,
      accountCommands.getSession,
      {},
    );
    const rdb = workspace.id;
    const name = "Order totals";
    const address = { rdb, metric_view: name };
    const path = "/data/workspace/metrics/Order%20totals/comments";
    const body = "Metric comment reaches the RDB parent";
    // Development browser fixtures omit the managed SQL runtime. The server
    // integration exercises saving the same definition through data.apply.
    await sql`
      insert into work_system_internal.metric_views
        (id, workspace_id, rdb_id, name, yaml, updated_by)
      values (${randomUUID()}::uuid, ${rdb}::uuid, ${rdb}::uuid, ${name},
        'base: public.orders
metrics:
  revenue:
    sql: sum(amount)
', ${member.id})
    `;

    const [owner, reader] = await Promise.all([a.newPage(), b.newPage()]);
    await reader.goto(path);
    await expect(reader.getByText("No comments yet")).toBeVisible();
    await expect(reader.getByText("Join Workspace to comment")).toBeVisible();
    const empty = await invoke(b.request, dataChannelCommands.get, address);
    expect(empty).toMatchObject({
      channelId: null,
      threadCount: 0,
      canPost: false,
    });
    expect(
      await sql`select id from work_system_internal.channels where type = 'metric_view'`,
    ).toHaveLength(0);
    await reader.screenshot({ path: join(evidence, "01-empty.png") });

    await owner.goto(path);
    await owner.getByRole("textbox", { name: `Comment on ${name}` }).fill(body);
    const response = owner.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/thread.create") &&
        r.request().method() === "POST",
    );
    await owner.getByRole("button", { name: "Send", exact: true }).click();
    const created = await response;
    expect(created.status()).toBe(200);
    expect(created.request().postDataJSON().data_channel).toEqual(address);
    const post = conversationCommands.createThread.output.parse(
      await created.json(),
    );
    await expect(reader.getByText(body, { exact: true })).toBeVisible();
    const withPost = await invoke(b.request, dataChannelCommands.get, address);
    expect(withPost).toMatchObject({
      channelId: post.channelId,
      threadCount: 1,
    });
    expect(withPost.parents.map((parent) => parent.kind)).toEqual(["rdb"]);

    await reader.goto("/data/workspace");
    await reader
      .locator('[data-frame-menu-header] [data-slot="tab-header"]')
      .getByRole("button", { name: "Comments", exact: true })
      .click();
    const parent = reader.getByRole("dialog", { name: "Workspace | Comments" });
    const event = parent.getByRole("link", {
      name: new RegExp(`${name}: ${body}`),
    });
    await expect(event).toBeVisible();
    await reader.screenshot({ path: join(evidence, "02-rdb-parent.png") });
    await event.click();
    await expect(
      reader
        .locator(`[data-conversation-thread="${post.id}"]`)
        .getByText(body, { exact: true }),
    ).toBeVisible();

    await invoke(b.request, rdbCommands.join, { rdbId: rdb });
    const [{ private: isPrivate }] = await sql`
      insert into work_system_internal.builtin_rdb_settings(workspace_id, private)
      values (${rdb}, true)
      on conflict (workspace_id) do update set private = true
      returning private
    `;
    expect(isPrivate).toBe(true);
    await invoke(b.request, rdbCommands.leave, { rdbId: rdb });
    const revoked = await b.request.post("/api/commands/dataChannel.get", {
      data: address,
    });
    expect(revoked.status()).toBe(404);
    expect(await invoke(a.request, dataChannelCommands.get, address)).toEqual(
      expect.objectContaining({ channelId: post.channelId, threadCount: 1 }),
    );
    await reader.goto(path);
    await expect(
      reader
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(reader.getByText(body, { exact: true })).toHaveCount(0);
    await expect(owner.getByText(body, { exact: true })).toBeVisible();
    await reader.screenshot({ path: join(evidence, "03-revoked.png") });
    await writeFile(
      join(evidence, "receipt.json"),
      JSON.stringify(
        {
          address,
          empty,
          withPost,
          threadId: post.id,
          readerRevokedStatus: revoked.status(),
        },
        null,
        2,
      ),
    );
  } finally {
    await Promise.all([a.close(), b.close(), sql.end()]);
  }
});
