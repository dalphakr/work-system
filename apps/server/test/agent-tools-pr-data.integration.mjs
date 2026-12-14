import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullHistory,
} from "@work-system/db/schema/data-pulls";
import {
  githubAccounts,
  projectMembers,
  projectPulls,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { execute } from "../src/commands.ts";
import { mcpResponse } from "../src/mcp.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 04 9-7, 9-8, 9-13~9-15, 9-17: data PR tools (getDataChanges, dataDiff.get,
// addDataChanges, checkData, resolveDataConflict, applyData, pullRequest.merge),
// pullRequest.update, projects.pull.change(close/reopen) on data PRs, two-member
// Allow/Deny + Full access + Never, cloud agent vs local agent policy, and 9-8 403.
test("04 9-7: delegated local Agent data PR tools, two-step approval, and cloud Agent parity", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async ({
      a,
      b,
      db,
      rdb,
      channelId,
      projectId,
      branch,
      invoke,
      registry,
    }) => {
      const pg = db.$client;
      const uuid7 = async () => (await pg`select uuidv7() as id`)[0].id;
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
        await db.insert(repositoryGrants).values({
          projectId,
          memberId: who.id,
          login: who.id,
          state: "granted",
        });
      }
      await invoke(b, "rdb.join", { rdbId: rdb });

      const secret = a.state.secret;
      const makeState = (headers) => ({
        headers: new Headers(headers),
        origin: "http://127.0.0.1",
        secret,
      });

      async function startRun(who, permissionMode, actionApprovals) {
        const rootId = randomUUID();
        const answerId = randomUUID();
        const runId = randomUUID();
        const deviceKey = randomBytes(32).toString("hex");
        await invoke(who, "thread.syncPrivate", {
          channelId,
          id: rootId,
          kind: "thread",
          revision: 1,
          body: `Data PR policy (${permissionMode})`,
        });
        await invoke(who, "agentRun.bind", {
          runId,
          answerId,
          threadId: rootId,
          deviceKey,
          startedAt: new Date().toISOString(),
          harness: "codex",
          deviceName: "Data PR device",
          settings: {
            harness: "codex",
            model: null,
            effort: null,
            permissionMode,
            planMode: false,
            ...(actionApprovals && { actionApprovals }),
          },
          settingsRevision: 0,
        });
        const { token } = await invoke(who, "auth.delegate", {
          agentId: "data-pr-agent",
          deviceKey,
          run: { id: runId, answerId, threadId: rootId, tools: [] },
        });
        const rpc = async (method, params) => {
          const req = new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          });
          const res = await mcpResponse(
            req,
            makeState({ authorization: `Bearer ${token}` }),
            db,
            registry,
          );
          assert.equal(res.status, 200);
          return res.json();
        };
        const tool = async (name, args) => {
          const body = await rpc("tools/call", { name, arguments: args });
          return JSON.parse(body.result.content[0].text);
        };
        const call = (command, input) => ({
          runId,
          callId: randomUUID(),
          command,
          input,
        });
        const preview = (s) =>
          tool("agent_run_preview_action", { ...s, includeApproval: true });
        const apply = (s) =>
          tool(s.command.replaceAll(".", "_"), {
            ...s.input,
            callId: s.callId,
          });
        const decide = (s, card, decision) =>
          invoke(who, "agentRun.approveAction", {
            runId,
            deviceKey,
            callId: s.callId,
            command: s.command,
            inputHash: card.inputHash,
            decision,
          });
        const delegated = (name, input) =>
          execute(
            db,
            registry,
            name,
            input,
            makeState({ authorization: `Bearer ${token}` }),
            false,
          );
        return { rpc, tool, call, preview, apply, decide, delegated };
      }

      const ask = await startRun(a, "ask");

      // 1. tools/list exposes all new PR & Data PR & DM tools with exact P-287 names.
      const { result: listResult } = await ask.rpc("tools/list", {});
      const byName = new Map(listResult.tools.map((t) => [t.name, t]));
      for (const expected of [
        "projects_pull_merge",
        "pullRequest_merge",
        "projects_pull_mergeOptions",
        "projects_pull_change",
        "pullRequest_update",
        "issue_update",
        "pullRequest_getDataChanges",
        "dataDiff_get",
        "pullRequest_addDataChanges",
        "pullRequest_checkData",
        "pullRequest_resolveDataConflict",
        "pullRequest_applyData",
        "dm_open",
      ]) {
        assert.ok(byName.has(expected), `Missing tool ${expected}`);
      }
      assert.equal(
        byName.get("pullRequest_getDataChanges").annotations.readOnlyHint,
        true,
      );
      assert.equal(byName.get("dataDiff_get").annotations.readOnlyHint, true);
      assert.equal(
        byName.get("projects_pull_mergeOptions").annotations.readOnlyHint,
        true,
      );
      assert.equal(
        byName.get("pullRequest_merge").annotations.destructiveHint,
        true,
      );
      assert.equal(
        byName.get("pullRequest_applyData").annotations.destructiveHint,
        true,
      );
      assert.equal(
        byName.get("projects_pull_merge").annotations.destructiveHint,
        true,
      );
      assert.equal(
        byName.get("projects_pull_change").annotations.destructiveHint,
        true,
      );

      // 2. 9-8 excluded commands return 403 forbidden over delegated execution.
      for (const [cmd, input] of [
        ["workspace.transferOwnership", { memberId: b.id }],
        ["agentRun.approveAction", { runId: randomUUID() }],
        ["auth.changePassword", { currentPassword: "x", newPassword: "y" }],
        ["rdb.connect", {}],
      ]) {
        await assert.rejects(
          () => ask.delegated(cmd, input),
          (e) => e.code === "forbidden" && e.status === 403,
          cmd,
        );
      }

      // Helper to build a recorded insert change on public.people.
      async function makeInsertChange(name, seq = 1) {
        const {
          changes: [preview],
        } = await invoke(a, "row.insert", {
          rdb,
          branch,
          schema: "public",
          table: "people",
          local_changes: [],
          values: { name },
        });
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: rdb, rdbId: rdb, memberId: a.id },
            {
              schema: "public",
              table: "people",
              relationOid: preview.relationOid,
            },
          ),
        );
        return {
          id: randomUUID(),
          targetId: await uuid7(),
          seq,
          version: 1,
          recordedAt: new Date().toISOString(),
          recordedBy: a.id,
          recordedAgent: null,
          targetKind: "table",
          op: "insert",
          rdbId: rdb,
          schemaName: "public",
          tableName: "people",
          relationOid: preview.relationOid,
          primaryKey: { id: preview.after.id },
          after: preview.after,
          rowKey: preview.rowKey,
        };
      }

      // Create a data-only PR by member A.
      const change1 = await makeInsertChange("Alice", 1);
      const pullRequestId = await uuid7();
      await invoke(a, "thread.create", {
        id: pullRequestId,
        parentThreadId: branch,
        body: "Add Alice",
        pull_request: {
          draft: false,
          title: "Add Alice",
          data_changes: [change1],
        },
      });

      // 3. pullRequest.getDataChanges and dataDiff.get are read-only (automatic, no approval).
      const summary = await ask.tool("pullRequest_getDataChanges", {
        pullRequestId,
        includeReviewState: true,
        includeConflicts: true,
      });
      assert.equal(summary.dataVersion, 1, JSON.stringify(summary));
      assert.equal(summary.reviewState.mergeBlockReason, "review_required");
      const diff = await ask.tool("dataDiff_get", {
        pullRequestId,
        rdb,
        schema: "public",
        table: "people",
        includeConflicts: true,
      });
      assert.equal(diff.changes.length, 1);

      // 4. pullRequest.addDataChanges: approval required on public PR; Deny leaves v1, Allow advances to v2!
      const change2 = await makeInsertChange("Bob", 2);
      const addDeny = ask.call("pullRequest.addDataChanges", {
        pullRequestId,
        requestId: await uuid7(),
        expectedDataVersion: 1,
        dataChanges: [change2],
      });
      const addDenyCard = await ask.preview(addDeny);
      assert.equal(addDenyCard.requiresApproval, true);
      assert.equal(addDenyCard.group, "issues_prs");
      assert.equal((await ask.apply(addDeny)).error?.code, "approval_required");
      await ask.decide(addDeny, addDenyCard, "deny");
      assert.equal((await ask.apply(addDeny)).error?.code, "approval_denied");
      assert.equal(
        (await invoke(b, "pullRequest.getDataChanges", { pullRequestId }))
          .dataVersion,
        1,
      );

      const addAllow = ask.call("pullRequest.addDataChanges", {
        pullRequestId,
        requestId: await uuid7(),
        expectedDataVersion: 1,
        dataChanges: [change2],
      });
      const addAllowCard = await ask.preview(addAllow);
      await ask.decide(addAllow, addAllowCard, "allow");
      const added = await ask.apply(addAllow);
      assert.equal(added.dataVersion, 2, JSON.stringify(added));
      // Member B immediately sees dataVersion 2!
      assert.equal(
        (await invoke(b, "pullRequest.getDataChanges", { pullRequestId }))
          .dataVersion,
        2,
      );

      // 5. pullRequest.checkData: approval required on public PR.
      const checkCall = ask.call("pullRequest.checkData", { pullRequestId });
      const checkCard = await ask.preview(checkCall);
      assert.equal(checkCard.requiresApproval, true);
      assert.equal(checkCard.group, "issues_prs");
      await ask.decide(checkCall, checkCard, "allow");
      const checked = await ask.apply(checkCall);
      assert.equal(checked.dataVersion, 2, JSON.stringify(checked));

      // 6. pullRequest.resolveDataConflict: create an insert collision on Bob by inserting 'Bob' into original with id=99 (so Alice's id=2 stays conflict-free).
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.people(id, name) values (99, 'Bob')`;
      });
      const conflictDiff = await ask.tool("dataDiff_get", {
        pullRequestId,
        rdb,
        schema: "public",
        table: "people",
        includeConflicts: true,
      });
      const conflict = conflictDiff.conflicts.find(
        (c) => c.changeId === change2.id,
      );
      assert.ok(conflict, JSON.stringify(conflictDiff));

      const resolveDeny = ask.call("pullRequest.resolveDataConflict", {
        pullRequestId,
        changeId: conflict.changeId,
        expectedDataVersion: 2,
        stamp: conflict.stamp,
        choice: "keep_original",
      });
      const resolveDenyCard = await ask.preview(resolveDeny);
      assert.equal(resolveDenyCard.requiresApproval, true);
      assert.equal(resolveDenyCard.group, "issues_prs");
      await ask.decide(resolveDeny, resolveDenyCard, "deny");
      assert.equal(
        (await ask.apply(resolveDeny)).error?.code,
        "approval_denied",
      );
      assert.equal(
        (await invoke(b, "pullRequest.getDataChanges", { pullRequestId }))
          .dataVersion,
        2,
      );

      const resolveAllow = ask.call("pullRequest.resolveDataConflict", {
        pullRequestId,
        changeId: conflict.changeId,
        expectedDataVersion: 2,
        stamp: conflict.stamp,
        choice: "keep_original",
      });
      const resolveAllowCard = await ask.preview(resolveAllow);
      await ask.decide(resolveAllow, resolveAllowCard, "allow");
      const resolved = await ask.apply(resolveAllow);
      assert.equal(resolved.dataVersion, 3, JSON.stringify(resolved));
      assert.equal(
        (await invoke(b, "pullRequest.getDataChanges", { pullRequestId }))
          .dataVersion,
        3,
      );

      // 7. pullRequest.update on data-only PR title (Allow/Deny) + projects.pull.change(close/reopen) on data-only PR.
      const titleCall = ask.call("pullRequest.update", {
        pullRequestId,
        title: "Add Alice (resolved)",
      });
      const titleCard = await ask.preview(titleCall);
      assert.equal(titleCard.requiresApproval, true);
      await ask.decide(titleCall, titleCard, "allow");
      const titled = await ask.apply(titleCall);
      assert.equal(titled.title, "Add Alice (resolved)");

      const closeData = ask.call("projects.pull.change", {
        pullId: pullRequestId,
        action: "close",
      });
      const closeStep1 = await ask.preview(closeData);
      assert.equal(closeStep1.error?.code, "confirmation_required");
      const closeStep2 = {
        ...closeData,
        input: {
          ...closeData.input,
          confirm_token: closeStep1.error.confirm_token,
          reason: "Owner asked to close the data PR.",
        },
      };
      const closeCard = await ask.preview(closeStep2);
      assert.equal(closeCard.requiresApproval, true);
      await ask.decide(closeStep2, closeCard, "allow");
      assert.equal((await ask.apply(closeStep2)).state, "closed");

      const reopenData = ask.call("projects.pull.change", {
        pullId: pullRequestId,
        action: "reopen",
      });
      const reopenCard = await ask.preview(reopenData);
      assert.equal(reopenCard.requiresApproval, true);
      await ask.decide(reopenData, reopenCard, "allow");
      assert.equal((await ask.apply(reopenData)).state, "open");

      // 8. Member B approves data version 3.
      await invoke(b, "thread.create", {
        id: await uuid7(),
        parentThreadId: pullRequestId,
        body: "Approved v3",
        review: { verdict: "approve", data_version: 3 },
      });

      // 9. Never setting blocks issues_prs before confirmation_required (04 9-14).
      const neverRun = await startRun(a, "full-access", {
        issues_prs: "never",
      });
      const blockedMerge = neverRun.call("pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 3,
      });
      const blockedRes = await neverRun.preview(blockedMerge);
      assert.equal(blockedRes.error?.code, "forbidden");
      assert.equal(blockedRes.error?.reason, "agent_action_off");

      // 10. Cloud Agent cannot directly call pullRequest.merge, addDataChanges, update, change, or dm.open (9-17).
      const created = await invoke(a, "cloudAgent.create", {
        service: "chatgpt_dot",
        alias: "Dot",
      });
      const connected = await execute(
        db,
        registry,
        "cloudAgent.connect",
        { code: created.connection.code },
        makeState({}),
        false,
      );
      const cloudState = makeState({
        authorization: `Bearer ${connected.credential}`,
      });
      for (const [cmd, input] of [
        ["pullRequest.merge", { pullRequestId, expectedDataVersion: 3 }],
        ["pullRequest.update", { pullRequestId, title: "Cloud hijack" }],
        ["projects.pull.change", { pullId: pullRequestId, action: "close" }],
        [
          "pullRequest.addDataChanges",
          { pullRequestId, requestId: await uuid7(), dataChanges: [] },
        ],
        ["dm.open", { memberId: b.id }],
      ]) {
        await assert.rejects(
          () => execute(db, registry, cmd, input, cloudState, false),
          (e) => e.code === "not_found" && e.status === 404,
          `Cloud agent should not reach ${cmd}`,
        );
      }

      // 11. pullRequest.merge: two-step + Deny leaves PR open; Full access still requires two-step then merges without card!
      const mergeDeny = ask.call("pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 3,
      });
      const mergeStep1 = await ask.preview(mergeDeny);
      assert.equal(mergeStep1.error?.code, "confirmation_required");
      assert.equal(mergeStep1.error?.effect?.after?.pullState, "merged");
      const mergeStep2 = {
        ...mergeDeny,
        input: {
          ...mergeDeny.input,
          confirm_token: mergeStep1.error.confirm_token,
          reason: "Owner asked to merge the data PR.",
        },
      };
      const mergeCard = await ask.preview(mergeStep2);
      assert.equal(mergeCard.requiresApproval, true);
      assert.equal(mergeCard.group, "issues_prs");
      await ask.decide(mergeStep2, mergeCard, "deny");
      assert.equal(
        (await ask.apply(mergeStep2)).error?.code,
        "approval_denied",
      );
      assert.equal(
        (
          await db
            .select({ state: dataOnlyPulls.state })
            .from(dataOnlyPulls)
            .where(eq(dataOnlyPulls.threadId, pullRequestId))
        )[0]?.state,
        "open",
      );

      // Full access: still requires two-step confirmation_required, then executes without approval card!
      const full = await startRun(a, "full-access");
      const fullMerge = full.call("pullRequest.merge", {
        pullRequestId,
        expectedDataVersion: 3,
      });
      const fullStep1 = await full.preview(fullMerge);
      assert.equal(fullStep1.error?.code, "confirmation_required");
      const fullStep2 = {
        ...fullMerge,
        input: {
          ...fullMerge.input,
          confirm_token: fullStep1.error.confirm_token,
          reason: "Owner asked to merge in Full access.",
        },
      };
      const fullPreview = await full.preview(fullStep2);
      assert.equal(fullPreview.requiresApproval, false);
      assert.equal(fullPreview.approval, "not-needed");
      const merged = await full.apply(fullStep2);
      assert.equal(merged.state, "merged", JSON.stringify(merged));

      // Member B sees Alice in the original database and history recorded!
      const peopleRows = await pg`select name from public.people order by name`;
      assert.deepEqual(
        peopleRows.map((r) => r.name),
        ["Alice", "Bob", "Existing"],
      );
      const history = await db
        .select()
        .from(dataPullHistory)
        .where(eq(dataPullHistory.pullId, pullRequestId));
      assert.equal(history.length, 1);

      // 12. pullRequest.applyData: two-step + Allow on a files_merged mixed PR applies remaining data changes!
      // Step 11's merge automatically marked the Issue completed (03 ST-01); reopen it to attach the mixed PR.
      assert.equal(
        (await invoke(b, "projects.issue.get", { threadId: branch })).status,
        "completed",
      );
      await invoke(a, "projects.issue.update", {
        threadId: branch,
        status: "in_progress",
      });
      const applyChange = await makeInsertChange("Charlie", 1);
      const mixedPullId = await uuid7();
      await invoke(a, "thread.create", {
        id: mixedPullId,
        parentThreadId: branch,
        body: "Mixed PR with Charlie",
        pull_request: {
          draft: false,
          title: "Mixed PR with Charlie",
          data_changes: [applyChange],
        },
      });
      const headSha = "a".repeat(40);
      await invoke(b, "thread.create", {
        id: await uuid7(),
        parentThreadId: mixedPullId,
        body: "Approved mixed v1",
        review: { verdict: "approve", data_version: 1 },
      });
      await db.insert(githubAccounts).values({
        workspaceId: rdb,
        memberId: a.id,
        githubId: "gh-apply-a",
        login: "apply-a",
        token: "gh-apply-token",
      });
      await db.insert(projectPulls).values({
        threadId: mixedPullId,
        issueId: branch,
        projectId,
        number: 22,
        authorId: a.id,
        nodeId: "node-mixed-22",
        title: "Mixed PR with Charlie",
        url: "https://example.test/test/flow/pull/22",
        state: "files_merged",
        headSha,
        dataVersion: 1,
        headBranch: "flow-1",
        baseBranch: "main",
        mergeability: "clean",
        additions: 1,
        deletions: 0,
        changedFiles: 1,
      });
      const link = ask.call("local.repo.link", {
        projectId,
        grantId: randomUUID(),
        method: "existing",
      });
      const linkCard = await ask.preview(link);
      assert.equal(linkCard.group, "local_git");
      assert.equal(linkCard.requiresApproval, true);
      assert.equal(linkCard.effect.input.repository, "test/flow");
      const cleanup = () =>
        ask.call("local.repo.cleanupMerged", { pullId: mixedPullId });
      assert.equal((await ask.preview(cleanup())).error?.code, "conflict");
      // Update data_pull_reviews.head_sha so mixed PR approval matches headSha.
      await pg`update work_system_internal.data_pull_review set head_sha = ${headSha} where pull_id = ${mixedPullId}`;
      const realFetch = globalThis.fetch;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const u = new URL(url instanceof Request ? url.url : url);
        if (u.origin !== "https://api.github.com") return realFetch(url, init);
        if (u.pathname === "/repos/test/flow/pulls/22") {
          return Response.json({
            number: 22,
            node_id: "node-mixed-22",
            html_url: "https://example.test/test/flow/pull/22",
            title: "Mixed PR with Charlie",
            body: null,
            state: "closed",
            merged: true,
            draft: false,
            head: { sha: headSha, ref: "flow-1" },
            base: { ref: "main" },
            mergeable_state: "clean",
            changed_files: 1,
            additions: 1,
            deletions: 0,
            updated_at: new Date().toISOString(),
          });
        }
        if (u.pathname === "/graphql") {
          return Response.json({
            data: {
              node: {
                headRefOid: headSha,
                mergeStateStatus: "CLEAN",
                reviewDecision: "APPROVED",
                repository: { viewerPermission: "WRITE" },
                statusCheckRollup: {
                  contexts: {
                    nodes: [],
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                },
              },
            },
          });
        }
        throw new Error(`Unexpected GitHub call: ${u.pathname}`);
      });

      const applyCall = ask.call("pullRequest.applyData", {
        pullRequestId: mixedPullId,
        requestId: await uuid7(),
        expectedDataVersion: 1,
        headSha,
      });
      const applyStep1 = await ask.preview(applyCall);
      assert.equal(applyStep1.error?.code, "confirmation_required");
      assert.equal(applyStep1.error?.effect?.after?.pullState, "merged");
      const applyStep2 = {
        ...applyCall,
        input: {
          ...applyCall.input,
          confirm_token: applyStep1.error.confirm_token,
          reason: "Owner asked to apply remaining data changes.",
        },
      };
      const applyCard = await ask.preview(applyStep2);
      assert.equal(applyCard.requiresApproval, true);
      assert.equal(applyCard.group, "issues_prs");
      await ask.decide(applyStep2, applyCard, "allow");
      const appliedMixed = await ask.apply(applyStep2);
      assert.equal(appliedMixed.state, "merged", JSON.stringify(appliedMixed));
      const cleanCard = await ask.preview(cleanup());
      assert.equal(cleanCard.group, "local_git");
      assert.equal(cleanCard.requiresApproval, true);
      assert.equal(cleanCard.effect.input.projectId, projectId);
      assert.equal(cleanCard.effect.input.headSha, headSha);
      assert.ok(cleanCard.effect.input.branch);
      assert.ok(cleanCard.effect.input.issueKey);
      const peopleAfterMixed =
        await pg`select name from public.people order by name`;
      assert.deepEqual(
        peopleAfterMixed.map((r) => r.name),
        ["Alice", "Bob", "Charlie", "Existing"],
      );
    },
  );
});
