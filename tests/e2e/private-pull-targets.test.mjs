import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { startReadHarness } from "../../apps/local/test/fixtures/run-data-reader.mjs";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

test("03 PR-07 / 08 DR-17: publish the current private device selection and its private Issue once", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({
      a,
      b,
      invoke,
      command,
      projectId,
      stageIssue,
      device,
      restart,
      workspace,
      external,
      customers,
      transport,
      db,
    }) => {
      const issue = await stageIssue({ privateIssue: true });
      const { issueId } = issue;
      const pullId = postId();
      const before = await customers.original();
      const order = await issue.snapshot(external);
      const customer = await issue.snapshot(workspace);
      const customerId = customer.changes[0].targetId;
      const draftInput = {
        expectedMemberId: a.id,
        expectedWorkspaceId: workspace,
        id: pullId,
        issueId,
        branch: "",
        paths: [],
        draft: false,
        body: "Review on publication",
        data_targets: [order.changes[0].targetId, customerId],
      };
      await command("local.data.createPrivatePull", draftInput);
      const originInput = {
        expectedMemberId: a.id,
        expectedWorkspaceId: workspace,
        issueId,
        threadId: pullId,
      };
      assert.deepEqual(
        await command("local.data.privatePullOrigin", originInput),
        { local: true },
      );
      const otherDirectory = await mkdtemp(
        join(tmpdir(), "private-pull-other-device-"),
      );
      const previousDirectory = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      const other = new Runtime();
      try {
        process.env.WORK_SYSTEM_LOCAL_DATA_DIR = otherDirectory;
        await other.parent({
          type: "bind",
          accountId: a.id,
          workspaceId: workspace,
          serverOrigin: transport.origin,
          sessionCookie: a.state.headers.get("cookie"),
        });
        assert.deepEqual(
          await other.command("local.data.privatePullOrigin", originInput),
          { local: false },
        );
        await assert.rejects(
          other.command("local.data.createPrivatePull", draftInput),
          /Choose changes recorded on this device/,
        );
      } finally {
        process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previousDirectory;
        await other.shutdown();
        await rm(otherDirectory, { recursive: true, force: true });
      }
      const draft = () =>
        invoke(a, "projects.pull.privateDraft", { threadId: pullId });
      assert.deepEqual((await draft()).data_targets, [
        order.changes[0].targetId,
        customerId,
      ]);
      assert.equal(
        (
          await db.$client`select * from work_system_internal.data_only_pull where thread_id=${pullId}`
        ).length,
        0,
      );
      await assert.rejects(
        invoke(b, "projects.pull.privateDraft", { threadId: pullId }),
        { code: "not_found" },
      );
      await restart();
      const harnessDir = await mkdtemp(join(tmpdir(), "private-pull-agent-"));
      t.after(() => rm(harnessDir, { recursive: true, force: true }));
      const start = await startReadHarness(t, harnessDir);
      const { id: dmId } = await invoke(a, "dm.open", { memberId: b.id });
      const { token } = await invoke(a, "auth.delegate", {
        agentId: device().agents.connection("codex"),
      });
      const agent = await start(device(), dmId, null, "dm", token);
      try {
        const updated = await agent.rpc("tools/call", {
          name: "pullRequest_update",
          arguments: { pullRequestId: pullId, data_targets: [customerId] },
        });
        assert.ok(!updated.isError, updated.content[0].text);
        assert.deepEqual((await draft()).data_targets, [customerId]);
      } finally {
        agent.finish();
      }
      await issue.updateCustomer("Updated before publication");
      const { body, ...base } = await issue.plan([workspace]);
      const upload = {
        ...base,
        destination: "publish_private_pull_request",
        pullRequestId: pullId,
        projectId,
        expectedPaths: [],
        scope: "thread_only",
        includeWorkLogs: false,
      };
      const changed = await issue.snapshot(workspace);
      const wrong = {
        ...upload,
        selections: (await issue.plan([external])).selections,
      };
      await assert.rejects(issue.submit(wrong), {
        code: "pull_request_changed",
      });
      assert.equal(
        (await invoke(a, "thread.get", { threadId: issueId })).thread.isPrivate,
        true,
      );
      assert.equal(
        (await invoke(a, "thread.get", { threadId: pullId })).thread.isPrivate,
        true,
      );
      assert.deepEqual(await customers.original(), before);
      transport.loseNextPostReply();
      await assert.rejects(issue.submit(upload), /Reply lost after commit/);
      assert.deepEqual(
        (await issue.snapshot(workspace)).changes,
        changed.changes,
      );
      await restart();
      const ack = await issue.submit(upload);
      assert.equal(ack.dataVersion, 1);
      assert.deepEqual(
        ack.accepted,
        changed.changes.map(({ id, version }) => ({ id, version })),
      );
      await restart();
      assert.deepEqual(await issue.submit(upload), ack);
      assert.deepEqual((await issue.snapshot(workspace)).changes, []);
      assert.deepEqual(await issue.snapshot(external), order);
      for (const threadId of [issueId, pullId])
        assert.equal(
          (await invoke(b, "thread.get", { threadId })).thread.isPrivate,
          false,
        );
      assert.deepEqual(await customers.original(), before);
      await issue.approve({ pullId, dataVersion: 1 });
      const input = { pullRequestId: pullId, expectedDataVersion: 1 };
      const merged = await invoke(b, "pullRequest.merge", input);
      assert.equal(
        (await invoke(b, "pullRequest.merge", input)).applyId,
        merged.applyId,
      );
      assert.match(
        JSON.stringify(await customers.original()),
        /Updated before publication/,
      );
    },
    { stoppable: false },
  ));
