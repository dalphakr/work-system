import assert from "node:assert/strict";
import {
  openDataAgentComposer,
  useDataAgentHarness,
} from "./data-agent-composer.fixture.mjs";
import { createReviewedCustomers } from "./reviewed-customers.fixture.mjs";

export async function checkCustomerChannelAgent(t, runBranch) {
  useDataAgentHarness(t, "WS_FIXTURE_CUSTOMER_CHANNEL");
  await runBranch(async (ctx) => {
    const { a, b, scope, base, invoke, command } = ctx;
    const { addr, original } = await createReviewedCustomers(ctx);
    // Keep the five reviewed rows, and distinguish active count from total count.
    await ctx.db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`insert into public.customers(name,status) values ('Dormant QA customer','inactive')`;
    });
    await invoke(a, "rdb.update", { rdbId: base.rdb, require_review: true });
    const post = await invoke(a, "thread.create", {
      data_channel: addr,
      body: "Customer data QA",
    });
    const channel = await invoke(a, "context.getChannel", {
      channelId: post.channelId,
    });
    assert.equal(channel.location.table, "customers");
    const turn = await openDataAgentComposer(t, ctx, {
      channelId: post.channelId,
      channelDisplay: { type: "table", name: "customers", folderPath: "" },
      projectId: null,
      parentThreadId: null,
    });
    const before = await original();
    const count = before.filter((r) => r.values.status === "active").length;
    assert.equal(count, 5);
    assert.equal(before.length, 6);
    const localState = () =>
      command("local.data.getChanges", { ...scope, branch: "original" });
    const old = await localState();
    const history = () => invoke(b, "dataHistory.list", { rdb: base.rdb });
    const firstHistory = await history();
    const read = await turn("How many active customers are there?");
    assert.equal(read.answer, count + " active customers.");
    assert.deepEqual(
      read.log.map(({ name, status }) => [name, status]),
      [["data_query", "completed"]],
    );
    const edit = await turn("Correct the name of customer 2");
    assert.match(edit.answer, /^review_required:.*Issue branch/i);
    assert.ok(
      edit.log.some(
        (i) => i.name.endsWith("data_execute") && i.status === "failed",
      ),
    );
    assert.deepEqual(await original(), before);
    assert.deepEqual(await localState(), old);
    assert.deepEqual(await history(), firstHistory);
    console.log(
      "customers: active=%d of %d (data_query run %s); write=review_required (data_execute run %s); original, local changes and History unchanged",
      count,
      before.length,
      read.runId,
      edit.runId,
    );
  });
}
