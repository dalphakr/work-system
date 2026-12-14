import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runQueuedSummary } from "../../apps/server/src/modules/projects/pull-summary.ts";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "../../packages/db/src/schema/builtin-rdb.ts";
import {
  githubApps,
  projectPulls,
  pullSummaries,
  pullSummaryJobs,
} from "../../packages/db/src/schema/projects.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

const { and, eq, isNull } = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("drizzle-orm");

const head = "a".repeat(40);
const fileSection = {
  title: "Application change",
  description: "Updates the application entry point.",
  changes: [{ path: "src/app.ts", startLine: 1, endLine: 1 }],
};
const databaseSection = {
  title: "Customer status",
  description: "Marks one customer as reviewed.",
};

test(
  "03 PR-16.5 builds shared and per-database Summary sections and filters them by reader",
  { timeout: 90000 },
  (t) =>
    withMultiRdbDevicePull(
      t,
      async ({ a, b, db, invoke, projectId, stageIssue, workspace }) => {
        const prompts = [];
        const model = createServer(async (req, res) => {
          res.setHeader("content-type", "application/json");
          if (req.url === "/v1/models")
            return res.end(JSON.stringify({ data: [{ id: "qa-summary" }] }));
          let input = "";
          for await (const part of req) input += part;
          const prompt = JSON.parse(input).messages[0].content;
          prompts.push(prompt);
          const content = prompt.startsWith(
            "Summarize the changes to this database",
          )
            ? databaseSection
            : [fileSection];
          res.end(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify(content) } }],
            }),
          );
        });
        await new Promise((resolve) => model.listen(0, "127.0.0.1", resolve));
        t.after(() => new Promise((resolve) => model.close(resolve)));
        const added = await invoke(a, "aiModel.create", {
          provider: "compatible",
          method: "api_key",
          scope: "workspace",
          baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
          apiKey: "qa-model",
          models: [{ modelId: "qa-summary", alias: "Summary fixture" }],
        });
        await invoke(a, "aiModel.setWorkspaceDefault", {
          aiModelId: added.id,
          modelId: "qa-summary",
        });

        // The built-in database is private: the author reads it, the reviewer does not.
        await db
          .insert(builtinRdbSettings)
          .values({
            workspaceId: workspace,
            private: true,
            displayName: "Private vault",
          })
          .onConflictDoUpdate({
            target: builtinRdbSettings.workspaceId,
            set: { private: true, displayName: "Private vault" },
          });
        const { issueId, publish } = await stageIssue({
          title: "Review two databases",
        });
        const { pullId, dataVersion } = await publish();

        // Turn the data PR into a PR with file changes on GitHub.
        const { privateKey } = generateKeyPairSync("rsa", {
          modulusLength: 2048,
          privateKeyEncoding: { format: "pem", type: "pkcs8" },
          publicKeyEncoding: { format: "pem", type: "spki" },
        });
        await db
          .insert(githubApps)
          .values({
            workspaceId: workspace,
            appId: "901",
            clientId: "client",
            clientSecret: "secret",
            privateKey,
            organization: "test",
            installationId: "902",
            callback: "https://example.test/github/callback",
          })
          .onConflictDoNothing();
        await db.insert(projectPulls).values({
          threadId: pullId,
          projectId,
          issueId,
          number: 7,
          nodeId: "PR_7",
          title: "Review two databases",
          url: "https://github.com/test/flow/pull/7",
          state: "open",
          headSha: head,
          dataVersion,
          headBranch: issueId,
          baseBranch: "main",
          mergeability: "clean",
          additions: 1,
          deletions: 1,
          changedFiles: 1,
        });
        const remote = {
          number: 7,
          node_id: "PR_7",
          html_url: "https://github.com/test/flow/pull/7",
          title: "Review two databases",
          body: "Review two databases",
          state: "open",
          merged: false,
          draft: false,
          head: { sha: head, ref: issueId },
          base: { ref: "main", sha: "b".repeat(40) },
          mergeable_state: "clean",
          changed_files: 1,
          additions: 1,
          deletions: 1,
          updated_at: new Date().toISOString(),
        };
        const files = [
          {
            filename: "src/app.ts",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: "@@ -1 +1 @@\n-old\n+new",
          },
        ];
        const fetchOriginal = globalThis.fetch;
        t.mock.method(globalThis, "fetch", async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input);
          if (url.hostname !== "api.github.com")
            return fetchOriginal(input, init);
          const json = (value) =>
            new Response(JSON.stringify(value), {
              headers: { "content-type": "application/json" },
            });
          if (url.pathname === "/app/installations/902/access_tokens")
            return json({ token: "installation" });
          if (url.pathname === "/repos/test/flow/pulls/7") return json(remote);
          if (url.pathname === "/repos/test/flow/pulls/7/files")
            return json(files);
          return new Response("{}", { status: 404 });
        });

        const read = (who) => invoke(who, "projects.pull.summary", { pullId });
        async function generate() {
          const [job] = await db
            .update(pullSummaryJobs)
            .set({ attempt: "summary-test", nextAttempt: new Date() })
            .where(
              and(
                eq(pullSummaryJobs.pullId, pullId),
                isNull(pullSummaryJobs.attempt),
              ),
            )
            .returning();
          if (job)
            await runQueuedSummary(db, job, new AbortController().signal);
          for (let i = 0; i < 100; i++) {
            const [left] = await db
              .select()
              .from(pullSummaryJobs)
              .where(eq(pullSummaryJobs.pullId, pullId));
            if (!left) return;
            await sleep(50);
          }
          assert.fail("The summary job did not finish.");
        }

        assert.equal((await read(a)).state, "generating");
        await generate();

        // PR-16.4: the shared call carries the public database but not the private one.
        // Other model calls (thread titles) also reach the fixture model.
        const summaryCalls = prompts.filter((prompt) =>
          /^(Group the changes|Summarize the changes to this database)/.test(
            prompt,
          ),
        );
        assert.equal(
          summaryCalls.length,
          2,
          prompts.map((prompt) => prompt.slice(0, 300)).join("\n---\n"),
        );
        const [shared, privateCall] = summaryCalls;
        assert.match(shared, /Warehouse/);
        assert.doesNotMatch(shared, /Private vault|customers|reviewed update/i);
        assert.match(privateCall, /Private vault/);
        assert.doesNotMatch(privateCall, /Warehouse/);

        const [saved] = await db
          .select()
          .from(pullSummaries)
          .where(eq(pullSummaries.pullId, pullId));
        assert.equal(saved.dataVersion, dataVersion);

        // PR-16.5, 16.6: only a reader of the private database gets its section.
        const author = await read(a);
        assert.equal(author.state, "ready");
        assert.deepEqual(author.sections, [
          fileSection,
          { ...databaseSection, changes: [], rdbId: workspace },
        ]);
        // The fixture lets the reviewer work in the built-in database; remove that.
        await db
          .delete(builtinRdbMembers)
          .where(eq(builtinRdbMembers.memberId, b.id));
        const reviewer = await read(b);
        assert.equal(reviewer.state, "ready");
        assert.deepEqual(reviewer.sections, [fileSection]);

        // A new data version keeps the current sections while the summary updates.
        await db
          .update(projectPulls)
          .set({ dataVersion: dataVersion + 1 })
          .where(eq(projectPulls.threadId, pullId));
        const updating = await read(b);
        assert.equal(updating.state, "updating");
        assert.deepEqual(updating.sections, [fileSection]);
      },
    ),
);
