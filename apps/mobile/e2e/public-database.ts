import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import { rdbCommands as rdb } from "@work-system/protocol/rdb";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import type { Scenario } from "./samples";

// This member still belongs to Northwind but has not joined its public database.
export async function publicReader(s: Scenario) {
  const input = { rdbId: s.database };
  const address = { rdb: s.database, schema: "sales", table: "orders" };
  const scope = { excludePrivateThreads: true };
  const membership = async () =>
    rdb.list.output
      .parse(await s.guest(rdb.list.name, {}))
      .rdbs.find((v) => v.id === s.database);
  const discussion = async () =>
    dataChannelCommands.get.output.parse(
      await s.guest(dataChannelCommands.get.name, { ...address, ...scope }),
    );
  if ((await membership())?.visibility !== "public")
    await s.owner(rdb.update.name, { ...input, visibility: "public" });
  if ((await membership())?.my_role) await s.guest(rdb.leave.name, input);
  // can_write describes the database connection. The member's permissions
  // come from my_role, and the discussion confirms them using canPost.
  expect(await membership()).toMatchObject({
    my_role: null,
    visibility: "public",
    status: "available",
    can_write: true,
  });
  const view = tableCommands.rows.output.parse(
    await s.guest(tableCommands.rows.name, { ...address, ...scope }),
  );
  const row = view.rows.find((v) => v.values.id === "1001");
  expect(row?.values.customer).toBe("Anna Park");
  if (!row?.row_anchor) throw Error("Expected an addressable order.");
  const body = "Please check the delivery status.";
  const post = c.createThread.output.parse(
    await s.owner(c.createThread.name, {
      id: randomUUID(),
      data_channel: address,
      row_anchor: row.row_anchor,
      body,
    }),
  );
  expect(await discussion()).toMatchObject({
    canPost: false,
    channelId: post.channelId,
    threadCount: 1,
  });
  return { address, membership, post, discussion };
}
