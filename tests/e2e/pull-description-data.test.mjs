import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runQueuedDescription } from "../../apps/server/src/modules/projects/pull-description.ts";
import { pullDescriptionData } from "../../apps/web/src/features/projects/pull-description-data.ts";
import { builtinRdbSettings } from "../../packages/db/src/schema/builtin-rdb.ts";
import { externalRdbs } from "../../packages/db/src/schema/external-rdb.ts";
import {
  githubAccounts,
  pullDescriptionJobs,
} from "../../packages/db/src/schema/projects.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

const { eq } = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("drizzle-orm");

const generate = "pullRequest.generateDescription";
const receipt = "projects.pull.descriptionStatus";
const notFound = { code: "not_found", status: 404 };
const draft = "Draft supplied by the fixture model.";

test(
  "03 PR-16 and 08 DR-08 scope the selected changes at dispatch and draft reuse",
  { timeout: 90000 },
  (t) =>
    withMultiRdbDevicePull(
      t,
      async ({
        a,
        b,
        db,
        external,
        invoke,
        stageIssue,
        transport,
        warehouse,
        workspace,
      }) => {
        const modelPrompts = [];
        let holdReply;
        const model = createServer(async (req, res) => {
          res.setHeader("content-type", "application/json");
          if (req.url === "/v1/models")
            return res.end(
              JSON.stringify({ data: [{ id: "qa-description" }] }),
            );
          assert.equal(req.url, "/v1/chat/completions");
          let input = "";
          for await (const part of req) input += part;
          const payload = JSON.parse(input);
          assert.equal(payload.model, "qa-description");
          modelPrompts.push(payload.messages[0].content);
          if (holdReply) {
            const { started, finish } = holdReply;
            holdReply = undefined;
            started.resolve();
            await finish.promise;
          }
          res.end(
            JSON.stringify({ choices: [{ message: { content: draft } }] }),
          );
        });
        await new Promise((resolve) => model.listen(0, "127.0.0.1", resolve));
        try {
          const added = await invoke(a, "aiModel.create", {
            provider: "compatible",
            method: "api_key",
            scope: "workspace",
            baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
            apiKey: "qa-model",
            models: [
              { modelId: "qa-description", alias: "Description fixture" },
            ],
          });
          await invoke(a, "aiModel.setWorkspaceDefault", {
            aiModelId: added.id,
            modelId: "qa-description",
          });
          modelPrompts.length = 0;
          const { issueId, snapshot } = await stageIssue({
            title: "Review selected changes",
          });
          const internalChanges = (await snapshot(workspace)).changes;
          const externalChanges = (await snapshot(external)).changes;
          const selected = (rdbId, visibility, changes) =>
            pullDescriptionData({
              rdbId,
              visibility,
              changes,
              selectedTargetIds: [changes[0].targetId],
            });
          await db
            .insert(builtinRdbSettings)
            .values({
              workspaceId: workspace,
              private: true,
              displayName: "Private customers vault",
            })
            .onConflictDoUpdate({
              target: builtinRdbSettings.workspaceId,
              set: { private: true, displayName: "Private customers vault" },
            });
          // Change the fixture owner so a second login can revoke the author's DB membership.
          await db
            .update(externalRdbs)
            .set({ ownerId: b.id })
            .where(eq(externalRdbs.id, external));
          await invoke(a, "rdb.join", { rdbId: external });
          const local = selected(workspace, "private", internalChanges);
          const orders = selected(external, "public", externalChanges);
          const [order] = externalChanges;
          const capped = selected(external, "public", [
            ...Array.from({ length: 21 }, (_, i) => ({
              ...order,
              seq: 21 - i,
              after: {
                ...order.after,
                label: { type: "text", text: String(21 - i) },
              },
            })),
            { ...order, targetId: randomUUID(), tableName: "unselected" },
          ]);
          assert.deepEqual(capped.counts, { tableCount: 1, rowCount: 21 });
          assert.deepEqual(
            capped.targets[0].rows.map(({ after }) => after.label.text),
            Array.from({ length: 20 }, (_, i) => String(i + 1)),
          );
          assert.deepEqual(local, {
            rdbId: workspace,
            counts: { tableCount: 1, rowCount: 1 },
          });
          const forbidden = selected(workspace, "public", internalChanges);
          assert.match(JSON.stringify(forbidden), /reviewed update/);
          const hiddenExternal = {
            ...orders.targets[0],
            schema: "excluded_schema",
            name: "excluded_table",
            rows: [{ before: null, after: { label: "excluded order" } }],
          };
          const input = {
            issueId,
            diffs: [],
            commitMessages: [],
            dataSelections: [
              forbidden,
              { ...orders, targets: [...orders.targets, hiddenExternal] },
            ],
          };
          const send = (requestId = randomUUID(), extra = {}) =>
            invoke(a, generate, { ...input, requestId, ...extra });
          const read = (requestId, actor = a) =>
            invoke(actor, receipt, { issueId, requestId });
          const facts = () => {
            const prompt = modelPrompts.at(-1);
            assert.doesNotMatch(
              prompt,
              /Private customers vault|customers|reviewed update|excluded_schema|excluded_table|excluded order/i,
            );
            return JSON.parse(prompt.split("\n").at(-1));
          };

          // A data-only description works without a connected GitHub account.
          const first = randomUUID();
          assert.deepEqual(await send(first), { description: draft });
          assert.equal(modelPrompts.length, 1);
          assert.deepEqual(facts(), {
            publicData: [
              {
                database: "Warehouse",
                targets: JSON.parse(JSON.stringify(orders.targets)),
              },
            ],
            privateData: local.counts,
          });
          assert.deepEqual(await read(first), {
            state: "ready",
            description: draft,
          });
          await assert.rejects(read(first, b), notFound);
          assert.deepEqual(await send(first), { description: draft });
          assert.equal(modelPrompts.length, 1);
          const [legacyRead] =
            await db.$client`select prompt, description from work_system_internal.project_pull_description_jobs where id = ${first}`;
          assert.deepEqual(legacyRead, { prompt: null, description: null });

          // The real model-row lock holds dispatch after enqueue validation.
          const downgraded = randomUUID();
          let pending;
          await db.$client.begin(async (tx) => {
            await tx`select id from work_system_internal.ws_model where id = ${added.id} for update`;
            pending = send(downgraded);
            for (let i = 0; i < 100; i++) {
              const [{ waiting }] = await db.$client`select exists (
            select 1 from pg_stat_activity
            where pid <> pg_backend_pid() and wait_event_type = 'Lock'
              and query like '%ws_model%' and query like '%for update%'
          ) as waiting`;
              if (waiting) break;
              if (i === 99)
                assert.fail("Description did not wait for the model lock");
              await sleep(20);
            }
            assert.equal(modelPrompts.length, 1);
            // Visibility is currently set at external connection creation in the product.
            await db
              .update(externalRdbs)
              .set({ private: true })
              .where(eq(externalRdbs.id, external));
          });
          assert.deepEqual(await pending, { description: draft });
          assert.deepEqual(facts(), {
            privateData: { tableCount: 2, rowCount: 2 },
          });
          assert.doesNotMatch(
            modelPrompts.at(-1),
            /Warehouse|sales|orders|reviewed order/,
          );
          await assert.rejects(read(first), notFound);
          await assert.rejects(send(first), notFound);
          assert.deepEqual(await read(downgraded), {
            state: "ready",
            description: draft,
          });
          await warehouse.warehouse`create schema other_sales authorization qa_writer`;
          await invoke(b, "rdb.update", {
            rdbId: external,
            included_schemas: ["other_sales"],
          });
          await assert.rejects(read(downgraded), notFound);
          await invoke(b, "rdb.update", {
            rdbId: external,
            included_schemas: ["sales"],
          });

          await db
            .update(externalRdbs)
            .set({ private: false })
            .where(eq(externalRdbs.id, external));
          const during = {
            started: Promise.withResolvers(),
            finish: Promise.withResolvers(),
          };
          holdReply = during;
          const stale = randomUUID();
          const request = fetch(
            transport.origin + "/api/commands/" + generate,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/x-ndjson",
                Cookie: a.state.headers.get("cookie"),
              },
              body: JSON.stringify({ ...input, requestId: stale }),
              signal: AbortSignal.timeout(15000),
            },
          );
          try {
            await Promise.race([
              during.started.promise,
              request.then(() => {
                assert.fail(
                  "Description returned before the provider received it",
                );
              }),
            ]);
            assert.match(modelPrompts.at(-1), /reviewed order/);
            assert.deepEqual(
              await invoke(b, "rdb.removeMember", {
                rdbId: external,
                memberId: a.id,
              }),
              { changed: true, rdbId: external },
            );
          } finally {
            during.finish.resolve();
          }
          const response = await request;
          assert.equal(response.status, 404);
          const error = await response.json();
          assert.equal(error.error.code, "not_found");
          assert.doesNotMatch(
            JSON.stringify(error),
            /reviewed order|Draft supplied/,
          );
          await assert.rejects(read(stale), notFound);
          await assert.rejects(read(downgraded), notFound);
          assert.deepEqual(await send(), { description: draft });
          assert.deepEqual(facts(), { privateData: local.counts });
          await assert.rejects(
            send(randomUUID(), { dataSelections: [orders] }),
            notFound,
          );
          assert.equal(modelPrompts.length, 4);

          await invoke(a, "rdb.join", { rdbId: external });
          // Leave a new job pending long enough to inspect the pre-1615 projection,
          // then run the production worker on it with a current account and scope.
          const legacy = randomUUID();
          await db.insert(githubAccounts).values({
            workspaceId: workspace,
            memberId: a.id,
            githubId: "qa-author",
            login: "qa",
            token: "",
          });
          await db.insert(pullDescriptionJobs).values({
            id: legacy,
            workspaceId: workspace,
            issueId,
            memberId: a.id,
            state: "waiting",
            prompt: "Pre-1615 file-only prompt",
            attempt: randomUUID(),
          });
          const queued = randomUUID();
          const diffs = [
            { path: "docs/notes.md", diff: "+reviewed file change" },
          ];
          assert.deepEqual(await send(queued, { diffs }), {
            description: "",
            pendingId: queued,
          });
          const [oldColumns] =
            await db.$client`select prompt, description from work_system_internal.project_pull_description_jobs where id = ${queued}`;
          assert.doesNotMatch(
            oldColumns.prompt,
            /Warehouse|reviewed order|reviewed update|excluded_table/,
          );
          assert.equal(oldColumns.description, null);
          const [saved] = await db
            .select()
            .from(pullDescriptionJobs)
            .where(eq(pullDescriptionJobs.id, queued));
          assert.deepEqual(saved.dataSource.sources[0], local);
          assert.equal(saved.dataSource.sources[1].targets.length, 1);
          assert.doesNotMatch(
            JSON.stringify(saved.dataSource),
            /reviewed update|excluded_table/,
          );

          const [oldJob] = await db
            .select()
            .from(pullDescriptionJobs)
            .where(eq(pullDescriptionJobs.id, legacy));
          await runQueuedDescription(db, oldJob, new AbortController().signal);
          assert.equal(modelPrompts.at(-1), "Pre-1615 file-only prompt");
          assert.deepEqual(await read(legacy), {
            state: "ready",
            description: draft,
          });
          const [job] = await db
            .update(pullDescriptionJobs)
            .set({ attempt: randomUUID() })
            .where(eq(pullDescriptionJobs.id, queued))
            .returning();
          await runQueuedDescription(db, job, new AbortController().signal);
          assert.deepEqual(await read(queued), {
            state: "ready",
            description: draft,
          });
          assert.deepEqual(facts().privateData, local.counts);
          assert.match(modelPrompts.at(-1), /reviewed file change/);
          assert.equal(modelPrompts.length, 6);
        } finally {
          await new Promise((resolve) => model.close(resolve));
        }
      },
      { stoppable: false },
    ),
);
