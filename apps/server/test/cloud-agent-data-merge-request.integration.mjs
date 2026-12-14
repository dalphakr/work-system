import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { prepareOriginalRowTracking } from "@work-system/db/original-row-edits";
import { cloudAgentRequests } from "@work-system/db/schema/cloud-agent-requests";
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  dataOnlyPulls,
  dataPullHistory,
} from "@work-system/db/schema/data-pulls";
import {
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { cliScript } from "../src/modules/cloud-agents/cli.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

const run = promisify(execFile);

// P-249 ②, P-269: a cloud Agent asks a member to merge a pull request with
// only data changes. Allow merges the approved data version as that member;
// the History names the Agent as the actor and keeps the member who allowed it.
test("P-269: a member allows a cloud Agent's merge request for a data-only pull request", async (t) => {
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
      transport,
      databaseDir,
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
      const cli = join(databaseDir, "work-system");
      await writeFile(cli, cliScript, { mode: 0o755 });
      const agentHome = join(databaseDir, "agent home");
      async function agent(args, stdin = "") {
        const child = run("python3", [cli, ...args], {
          env: { PATH: process.env.PATH, HOME: agentHome },
        });
        child.child.stdin.end(stdin);
        try {
          return JSON.parse((await child).stdout);
        } catch (error) {
          if (!error.stderr) throw error;
          throw Object.assign(new Error(error.stderr), {
            code: JSON.parse(error.stderr).error.code,
          });
        }
      }
      const created = await invoke(a, "cloudAgent.create", {
        service: "chatgpt_dot",
        alias: "Dot",
      });
      const dot = created.agent.id;
      await agent(["connect", transport.origin, created.connection.code]);

      // A's data-only pull request adds one row, and B approves version 1.
      async function dataPull(name) {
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
        const change = {
          id: randomUUID(),
          targetId: await uuid7(),
          seq: 1,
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
        await db.transaction((tx) =>
          prepareOriginalRowTracking(
            tx,
            { workspaceId: rdb, rdbId: rdb, memberId: a.id },
            {
              schema: "public",
              table: "people",
              relationOid: change.relationOid,
            },
          ),
        );
        const pullRequestId = await uuid7();
        await invoke(a, "thread.create", {
          id: pullRequestId,
          parentThreadId: branch,
          body: name,
          pull_request: { draft: false, title: name, data_changes: [change] },
        });
        await invoke(b, "thread.create", {
          id: await uuid7(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { verdict: "approve", data_version: 1 },
        });
        return pullRequestId;
      }
      // B mentions Dot; Dot answers with a merge request card.
      async function ask(pullId, text) {
        await invoke(b, "thread.create", {
          channelId,
          body: "[@Dot](agent://" + dot + ") " + text,
        });
        const { mentions } = await agent(["mentions"]);
        assert.equal(mentions.length, 1);
        const id = randomUUID();
        const args = [
          "request-merge",
          mentions[0].requestId,
          pullId,
          "--reason",
          "Approved.",
          "--id",
          id,
        ];
        return { id, args, result: await agent(args, "I'll ask a member.") };
      }
      const state = async (pullId) =>
        (
          await db
            .select({ state: dataOnlyPulls.state })
            .from(dataOnlyPulls)
            .where(eq(dataOnlyPulls.threadId, pullId))
        )[0].state;
      const people = async () =>
        (await pg`select name from public.people order by id`).map(
          (row) => row.name,
        );

      const pullId = await dataPull("Allowed");
      const asked = await ask(pullId, "please merge the data PR");
      assert.equal(asked.result.status, "pending");
      const request = (
        await invoke(b, "cloudAgent.getRequest", { threadId: asked.id })
      ).request;
      assert.equal(request.title, "Merge FLOW-001?");
      assert.equal(request.target.title, "Allowed");
      assert.equal(request.target.head, undefined);
      assert.equal(request.canDecide, true);

      // Deny leaves the pull request open and the original untouched.
      const denied = await invoke(b, "cloudAgent.respondToRequest", {
        id: asked.id,
        decision: "deny",
      });
      assert.equal(denied.status, "denied");
      assert.equal(await state(pullId), "open");
      assert.ok(!(await people()).includes("Allowed"));

      // A version the member didn't see fails after Allow and changes nothing.
      const staleAsk = await ask(pullId, "try again");
      const [stored] = await db
        .select()
        .from(cloudAgentRequests)
        .where(eq(cloudAgentRequests.id, staleAsk.id));
      await db
        .update(cloudAgentRequests)
        .set({ input: { ...stored.input, dataVersion: 2 } })
        .where(eq(cloudAgentRequests.id, staleAsk.id));
      const failed = await invoke(b, "cloudAgent.respondToRequest", {
        id: staleAsk.id,
        decision: "allow",
      });
      assert.equal(failed.status, "allowed");
      assert.match(failed.failure, /^Couldn't merge FLOW-001\. /);
      assert.equal(await state(pullId), "open");
      assert.ok(!(await people()).includes("Allowed"));
      assert.equal((await agent(staleAsk.args, "x")).failure, failed.failure);

      // Allow merges version 1 as B; the History's actor is Dot.
      const allowAsk = await ask(pullId, "merge it now");
      const allowed = await invoke(b, "cloudAgent.respondToRequest", {
        id: allowAsk.id,
        decision: "allow",
      });
      assert.equal(allowed.status, "allowed");
      assert.equal(allowed.failure, null);
      assert.equal(await state(pullId), "merged");
      assert.ok((await people()).includes("Allowed"));
      const histories = await db
        .select()
        .from(dataPullHistory)
        .where(eq(dataPullHistory.pullId, pullId));
      assert.equal(histories.length, 1);
      const [history] = histories;
      assert.equal(history.memberId, b.id);
      assert.equal(history.cloudAgentId, dot);
      assert.equal(history.agentAlias, "Dot");
      const { items } = await invoke(b, "dataHistory.list", {
        rdb,
        schema: "public",
        table: "people",
      });
      const entry = items.find((item) => item.id === history.id);
      assert.equal(entry.actor.name, "Dot");
      assert.deepEqual(entry.actor.cloudAgent, {
        id: dot,
        service: "chatgpt_dot",
        disconnected: false,
        connectedBy: "Author",
      });
      // The member who allowed it shows on the entry too.
      assert.equal(entry.actor.allowedBy.id, b.id);
      assert.equal(entry.actor.allowedBy.name, "Reader");
      // Answering again returns the recorded answer.
      assert.equal(
        (
          await invoke(b, "cloudAgent.respondToRequest", {
            id: allowAsk.id,
            decision: "deny",
          })
        ).status,
        "allowed",
      );

      // A merged pull request can't be asked for again.
      await invoke(b, "thread.create", {
        channelId,
        body: "[@Dot](agent://" + dot + ") merge it once more",
      });
      const { mentions } = await agent(["mentions"]);
      await assert.rejects(
        agent(
          ["request-merge", mentions[0].requestId, pullId, "--reason", "x"],
          "x",
        ),
        { code: "not_mergeable" },
      );

      // After disconnecting, the History keeps the alias.
      await invoke(a, "cloudAgent.disconnect", { id: dot });
      const after = (
        await invoke(b, "dataHistory.get", { rdb, id: history.id })
      ).actor;
      assert.equal(after.name, "Dot");
      assert.equal(after.cloudAgent.disconnected, true);
    },
    true,
  );
});
