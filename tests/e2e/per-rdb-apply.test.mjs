import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { interruptInsertCommit } from "./external-commit-reply.fixture.mjs";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

test("DR-23 resumes the uncommitted warehouse after Workspace committed", async (t) =>
  withMultiRdbDevicePull(t, async (ctx) => {
    const {
      a,
      b,
      db,
      invoke,
      stageIssue,
      customers,
      warehouse,
      workspace,
      external,
    } = ctx;
    const issue = await stageIssue();
    const plan = await issue.plan();
    const upload = await issue.submit(plan);
    const { requestId: pullId, dataVersion } = upload;
    const input = { pullRequestId: pullId, expectedDataVersion: dataVersion };
    const merge = () => invoke(b, "pullRequest.merge", input);
    const summary = () =>
      invoke(a, "pullRequest.getDataChanges", {
        pullRequestId: pullId,
        includeReviewState: true,
      });
    // Prepare the independent delivery-loss sample before the first customer edit lands.
    const remoteOnly = await stageIssue({
      orderId: "5",
      title: "Confirm the warehouse commit",
    });
    const remoteUpload = await remoteOnly.submit(
      await remoteOnly.plan([external]),
    );
    const remoteId = remoteUpload.requestId;
    await remoteOnly.approve({
      pullId: remoteId,
      dataVersion: remoteUpload.dataVersion,
    });
    const replaceIssue = await stageIssue({
      orderId: "6",
      title: "A replacement is a different order",
    });
    const replacement = await replaceIssue.submit(
      await replaceIssue.plan([external]),
    );
    await replaceIssue.approve({
      pullId: replacement.requestId,
      dataVersion: replacement.dataVersion,
    });
    const pg = db.$client;
    const history = () =>
      pg`select id::text,rdb_id::text,version,created_at::text from work_system_internal.data_pull_history where pull_id=${pullId} order by rdb_id`;
    const issueStatus = async () =>
      (
        await pg`select status from work_system_internal.project_issues where thread_id=${issue.issueId}`
      )[0].status;
    await assert.rejects(merge(), { code: "not_mergeable" });
    await issue.approve({ pullId, dataVersion });
    await invoke(b, "rdb.leave", { rdbId: external });
    assert.deepEqual(
      (
        await invoke(b, "pullRequest.getDataChanges", {
          pullRequestId: pullId,
          includeReviewState: true,
        })
      ).mergeBlock,
      { code: "membership_required", rdbId: external },
    );
    await assert.rejects(merge(), { code: "forbidden" });
    await assert.rejects(invoke(a, "pullRequest.merge", input), {
      code: "not_mergeable",
    });
    assert.equal((await history()).length, 0);
    await invoke(b, "rdb.join", { rdbId: external });
    const inspectDevice = await issue.watchAcknowledgedUpload(plan, upload);
    const before = await customers.original();
    await warehouse.warehouse`insert into sales.orders values (4,'occupied')`;
    await assert.rejects(merge(), {
      code: "not_mergeable",
      message: "Conflicts with original data",
    });
    assert.equal((await history()).length, 0);
    assert.deepEqual(await customers.original(), before);
    await warehouse.warehouse`delete from sales.orders where id=4`;
    const gate = await pg.reserve();
    let result;
    try {
      await gate`select pg_advisory_lock(12051206)`;
      await pg`create function public.qa_hold_witness() returns trigger language plpgsql as $$begin perform pg_advisory_xact_lock(12051206); return new; end$$`;
      await pg`create trigger qa_hold_witness before update of witness on work_system_internal.data_pull_rdb_apply for each row when (new.witness is not null) execute function public.qa_hold_witness()`;
      result = merge().then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      const until = Date.now() + 15000;
      while (!(await history()).length) {
        const finished = await Promise.race([
          result,
          delay(40).then(() => null),
        ]);
        if (finished)
          throw (
            finished.error ?? Error("Both databases committed before outage")
          );
        assert.ok(Date.now() < until, "Workspace commit did not arrive");
      }
      await warehouse.stop();
    } finally {
      await gate`select pg_advisory_unlock(12051206)`;
      gate.release();
    }
    const failure = await result;
    assert.equal(failure.error?.code, "not_mergeable", String(failure.error));
    const first = await history();
    assert.equal(first.length, 1);
    assert.equal(first[0].rdb_id, workspace);
    const partial = await summary();
    assert.equal(partial.reviewState.state, "open");
    assert.notEqual(await issueStatus(), "completed");
    const state = (id) => partial.databases.find((d) => d.rdbId === id);
    assert.equal(state(workspace).applyId, first[0].id);
    assert.equal(state(workspace).state, "applied");
    assert.equal(state(external).state, "failed");
    assert.equal(
      (await customers.original())[1].values.status,
      "reviewed update",
    );
    await inspectDevice();
    await warehouse.start();
    assert.equal(
      (await warehouse.warehouse`select id from sales.orders where id=4`)
        .length,
      0,
    );
    const [one, two] = await Promise.all([merge(), merge()]);
    assert.deepEqual(one, two);
    assert.equal(one.applyId, first[0].id);
    assert.equal(await issueStatus(), "completed");
    const final = await history();
    assert.equal(final.length, 2);
    assert.deepEqual(
      final.find((r) => r.rdb_id === workspace),
      first[0],
    );
    assert.equal(
      final.find((r) => r.rdb_id === external).id,
      state(external).applyId,
    );
    assert.deepEqual(await merge(), one);
    assert.deepEqual(await history(), final);
    await inspectDevice();
    assert.deepEqual(
      Array.from(
        await warehouse.warehouse`select label from sales.orders where id=4`,
      ),
      [{ label: "reviewed order" }],
    );
    const relay = await interruptInsertCommit(warehouse.writer.port);
    try {
      await invoke(a, "rdb.update", {
        rdbId: external,
        connection: { ...warehouse.writer, port: relay.port },
      });
      relay.arm();
      const recover = (member = a) =>
        invoke(member, "pullRequest.merge", {
          pullRequestId: remoteId,
          expectedDataVersion: remoteUpload.dataVersion,
        });
      await assert.rejects(recover(), { code: "not_mergeable" });
      assert.equal(relay.dropped, 1);
      const row = () =>
        warehouse.warehouse`select xmin::text xid,ctid::text tid,label from sales.orders where id=5`;
      const [committed] = await row();
      assert.equal(committed.label, "reviewed order");
      const { databases } = await invoke(b, "pullRequest.getDataChanges", {
        pullRequestId: remoteId,
      });
      assert.equal(databases[0].state, "failed");
      await invoke(b, "rdb.leave", { rdbId: workspace });
      const resumed = await recover(b);
      assert.equal(resumed.applyId, databases[0].applyId);
      assert.deepEqual(await recover(), resumed);
      assert.deepEqual((await row())[0], committed);
      const entry = await invoke(b, "dataHistory.get", {
        rdb: external,
        id: resumed.applyId,
      });
      assert.equal(entry.actor.id, a.id);
      assert.equal(entry.changes.length, 1);
      assert.equal(entry.changes[0].rdbId, external);
      const applyReplaced = () =>
        invoke(a, "pullRequest.merge", {
          pullRequestId: replacement.requestId,
          expectedDataVersion: replacement.dataVersion,
        });
      relay.arm();
      await assert.rejects(applyReplaced(), { code: "not_mergeable" });
      assert.equal(relay.dropped, 2);
      const sameKey = () =>
        warehouse.warehouse`select label,xmin::text as xid from sales.orders where id=6`;
      const [oldRow] = await sameKey();
      await warehouse.warehouse.begin(async (tx) => {
        await tx`delete from sales.orders where id=6`;
        await tx`insert into sales.orders values(6,'reviewed order')`;
      });
      const [newRow] = await sameKey();
      assert.equal(oldRow.label, newRow.label);
      assert.notEqual(oldRow.xid, newRow.xid);
      for (let attempt = 0; attempt < 2; attempt++)
        await assert.rejects(applyReplaced(), {
          code: "not_mergeable",
          message: "The external commit could not be verified.",
        });
      assert.deepEqual((await sameKey())[0], newRow);
      assert.equal(
        (
          await pg`select id from work_system_internal.data_pull_history where pull_id=${replacement.requestId}`
        ).length,
        0,
      );
    } finally {
      await relay.close();
      await invoke(b,"rdb.join",{rdbId:workspace});
    }
  }));
