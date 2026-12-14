import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { IssueActions } from "../../apps/local/src/issue-actions.ts";
import { postId } from "../../apps/local/src/post-id.ts";
import { openRunMcp } from "../../apps/local/src/run-mcp.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { openExternalRdbFixture } from "../../apps/server/test/external-rdb.fixture.mjs";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";

const salesYamlV1 = [
  "base: sales.deals",
  "date: ordered_at",
  "default_date_grain: month",
  "dimensions:",
  "  category: category",
  "metrics:",
  "  warehouse_revenue:",
  "    sql: sum(amount)",
  "    label: Warehouse revenue",
  "    description: Total warehouse sales",
  "",
].join("\n");

const salesYamlV2 = salesYamlV1.replace(
  "label: Warehouse revenue",
  "label: Monthly warehouse revenue",
);

const privateYaml = [
  "base: sales.orders",
  "metrics:",
  "  secret_orders:",
  "    sql: count(*)",
  "    label: Secret orders",
  "",
].join("\n");

const draftPrMetricYaml = [
  "base: sales.deals",
  "metrics:",
  "  staged_deal_count:",
  "    sql: count(*)",
  "    label: Staged deal count",
  "",
].join("\n");

async function prepareWarehouseTables(pg) {
  await pg`
    create table sales.deals(
      id int primary key,
      ordered_at date not null,
      category text not null,
      amount int not null
    )
  `;
  await pg`
    insert into sales.deals values
      (1, '2026-01-10', 'A', 30),
      (2, '2026-01-20', 'B', 20),
      (3, '2026-02-05', 'A', 40)
  `;
  await pg`alter table sales.deals owner to qa_writer`;
  await pg`create schema hidden authorization qa_writer`;
  await pg`create table hidden.secret_deals(id int primary key, amount int not null)`;
  await pg`insert into hidden.secret_deals values (1, 999)`;
  await pg`alter table hidden.secret_deals owner to qa_writer`;
}

// 08 MT-01–07, SD-14, DX-06, DX-08, DP-02, DV, DR, DA, EV:
// Full external PostgreSQL Metric View lifecycle, permissions, disconnect/reconnect,
// outage recovery, Markdown big_value, Original Apply, Revert, and Agent MCP tools.
test(
  "08 MT/DX external PostgreSQL Metric Views support full PR, Apply, Revert, Markdown, Agent, permissions, disconnect and outage flows",
  { timeout: 120000 },
  async (t) =>
    withMultiRdbDevicePull(
      t,
      async ({
        a,
        b,
        invoke,
        workspace,
        external,
        warehouse,
        channelId,
        projectId,
        stageIssue,
        command,
        transport,
      }) => {
        await prepareWarehouseTables(warehouse.warehouse);

        async function openExternalIssue(title) {
          const issue = await stageIssue({ title, stageOrder: false });
          const scope = issue.scopeFor(external);
          const base = async () => ({
            rdb: external,
            branch: issue.issueId,
            local_changes: (await issue.snapshot(external)).changes,
          });
          const record = async ({ changes }) => {
            assert.equal(changes.length, 1);
            await command("local.data.record", {
              ...scope,
              requestId: postId(),
              baseHash: (await issue.snapshot(external)).hash,
              changes,
            });
          };
          const upload = () => issue.submit(issue.plan([external]));
          const publishAndMerge = async (metricViewName) => {
            const uploaded = await issue.submit(await issue.plan([external]));
            const pullRequestId = uploaded.requestId;
            const diff = await invoke(b, "dataDiff.get", {
              pullRequestId,
              rdb: external,
              metric_view: metricViewName,
            });
            const check = await invoke(b, "pullRequest.checkData", {
              pullRequestId,
            });
            const extDb = check.databases.find(
              (d) => d.access === "visible" && d.rdbId === external,
            );
            assert.ok(extDb);
            assert.ok(extDb.targets.every((t) => t.conflictCount === 0));
            await issue.approve({
              pullId: pullRequestId,
              dataVersion: uploaded.dataVersion,
            });
            const merged = await invoke(b, "pullRequest.merge", {
              pullRequestId,
              expectedDataVersion: uploaded.dataVersion,
            });
            return { uploaded, diff, check, merged };
          };
          return { issue, scope, base, record, upload, publishAndMerge };
        }

        // ------------------------------------------------------------------
        // 1. Excluded schema rejection & Require review guard on Original
        // ------------------------------------------------------------------
        const first = await openExternalIssue("Define external sales metrics");
        const excludedYaml =
          "base: hidden.secret_deals\nmetrics:\n  leaked:\n    sql: sum(amount)\n";
        await assert.rejects(
          invoke(a, "metricView.save", {
            ...(await first.base()),
            name: "leaked_view",
            yaml: excludedYaml,
          }),
          { code: "invalid_input" },
        );
        await assert.rejects(
          invoke(a, "metricView.preview", {
            ...(await first.base()),
            query_id: postId(),
            name: "leaked_view",
            yaml: excludedYaml,
            metrics: ["leaked"],
            dimensions: [],
          }),
          { code: "invalid_input" },
        );
        // DE-13: Require review keeps Original protected.
        await assert.rejects(
          invoke(a, "metricView.save", {
            rdb: external,
            branch: "original",
            local_changes: [],
            name: "sales",
            yaml: salesYamlV1,
          }),
          { code: "review_required" },
        );

        // ------------------------------------------------------------------
        // 2. Issue branch create, preview, query, record, PR diff/check/merge
        // ------------------------------------------------------------------
        const preview = await invoke(a, "metricView.preview", {
          ...(await first.base()),
          query_id: postId(),
          name: "sales",
          yaml: salesYamlV1,
          metrics: ["warehouse_revenue"],
          dimensions: ["category"],
        });
        assert.deepEqual(
          preview.rows
            .slice()
            .sort(([x], [y]) => String(x).localeCompare(String(y))),
          [
            ["A", "70"],
            ["B", "20"],
          ],
        );

        const created = await invoke(a, "metricView.save", {
          ...(await first.base()),
          name: "sales",
          yaml: salesYamlV1,
        });
        assert.equal(created.changes[0].rdbId, external);
        assert.equal(created.changes[0].op, "metric_view");
        assert.equal(created.changes[0].name, "sales");
        await first.record(created);

        // Unmerged Issue branch view is visible on the Issue branch, not Original.
        const stagedGet = await invoke(a, "metricView.get", {
          ...(await first.base()),
          name: "sales",
        });
        assert.equal(stagedGet.validation, "valid");
        assert.equal(stagedGet.yaml, salesYamlV1);
        const stagedQuery = await invoke(a, "metric.query", {
          ...(await first.base()),
          query_id: postId(),
          metrics: ["warehouse_revenue"],
          dimensions: [],
          date_grain: "month",
          period: { from: "2026-01-01", to: "2026-03-01" },
        });
        assert.deepEqual(
          stagedQuery.rows.map(([date, value]) => [date.slice(0, 7), value]),
          [
            ["2026-01", "50"],
            ["2026-02", "40"],
          ],
        );
        assert.deepEqual(
          (await invoke(b, "metric.list", { rdb: external })).metrics,
          [],
        );

        const { diff: createDiff, merged: createMerged } =
          await first.publishAndMerge("sales");
        assert.equal(createDiff.changes.length, 1);
        assert.equal(createDiff.changes[0].op, "metric_view");
        assert.equal(createDiff.changes[0].after.yaml, salesYamlV1);

        // Visible in both single-RDB and workspace-wide metric.list (by ID and name)
        const byExternalId = await invoke(b, "metric.list", { rdb: external });
        const byExternalName = await invoke(b, "metric.list", {
          rdb: "warehouse",
        });
        const allMetrics = await invoke(b, "metric.list", {});
        assert.deepEqual(byExternalId.metrics, byExternalName.metrics);
        assert.equal(byExternalId.metrics.length, 1);
        assert.equal(byExternalId.metrics[0].name, "warehouse_revenue");
        assert.equal(byExternalId.metrics[0].rdbId, external);
        assert.equal(byExternalId.metrics[0].viewName, "sales");
        assert.ok(
          allMetrics.metrics.some(
            (m) => m.name === "warehouse_revenue" && m.rdbId === external,
          ),
        );

        // Query Original directly on external RDB
        const originalQuery = await invoke(b, "metric.query", {
          rdb: external,
          branch: "original",
          local_changes: [],
          query_id: postId(),
          metrics: ["warehouse_revenue"],
          dimensions: ["category"],
        });
        assert.deepEqual(
          originalQuery.rows
            .slice()
            .sort(([x], [y]) => String(x).localeCompare(String(y))),
          [
            ["A", "70"],
            ["B", "20"],
          ],
        );

        // History list & detail include the external Metric View change
        const historyList = await invoke(b, "dataHistory.list", {
          rdb: external,
        });
        assert.ok(historyList.items.some((h) => h.id === createMerged.applyId));
        const historyDetail = await invoke(b, "dataHistory.get", {
          rdb: external,
          id: createMerged.applyId,
        });
        assert.equal(historyDetail.changes.length, 1);
        assert.equal(historyDetail.changes[0].op, "metric_view");

        // ------------------------------------------------------------------
        // 3. Markdown big_value (EV): published thread & unpublished PR draft
        // ------------------------------------------------------------------
        const metricThread = await invoke(b, "thread.create", {
          channelId,
          body: 'Revenue summary\n\n{% big_value metric="warehouse_revenue" /%}',
        });
        const readCard = (fresh = false) =>
          invoke(b, "docQuery.runMetric", {
            fresh,
            query_id: postId(),
            source: { kind: "thread", threadId: metricThread.id },
            metric: "warehouse_revenue",
          });
        const docMetric = await readCard();
        assert.equal((await readCard()).resultAt, docMetric.resultAt);
        assert.notEqual((await readCard(true)).resultAt, docMetric.resultAt);
        assert.equal(docMetric.rdbId, external);
        assert.equal(docMetric.label, "Warehouse revenue");
        assert.equal(docMetric.value, "90");

        // Unpublished PR introducing a brand-new external Metric View
        const draftPrIssue = await openExternalIssue("Add staged deal count");
        await draftPrIssue.record(
          await invoke(a, "metricView.save", {
            ...(await draftPrIssue.base()),
            name: "deal_counts",
            yaml: draftPrMetricYaml,
          }),
        );
        const draftPrPlan = await draftPrIssue.issue.plan([external]);
        const draftPr = await draftPrIssue.issue.submit({
          ...draftPrPlan,
          draft: true,
          body: 'Count check\n\n{% big_value metric="staged_deal_count" /%}',
        });
        const draftDocMetric = await invoke(a, "docQuery.runMetric", {
          query_id: postId(),
          source: { kind: "thread", threadId: draftPr.requestId },
          metric: "staged_deal_count",
        });
        assert.equal(draftDocMetric.rdbId, external);
        assert.equal(draftDocMetric.value, "3");

        // ------------------------------------------------------------------
        // 4. Edit + Conflict check + Revert via History
        // ------------------------------------------------------------------
        const editIssue = await openExternalIssue(
          "Update warehouse revenue label",
        );
        const staleIssue = await openExternalIssue("Stale conflicting edit");
        await editIssue.record(
          await invoke(a, "metricView.save", {
            ...(await editIssue.base()),
            name: "sales",
            yaml: salesYamlV2,
          }),
        );
        await staleIssue.record(
          await invoke(a, "metricView.save", {
            ...(await staleIssue.base()),
            name: "sales",
            yaml: salesYamlV1.replace(
              "label: Warehouse revenue",
              "label: Conflicting label",
            ),
          }),
        );
        const staleUpload = await staleIssue.issue.submit(
          await staleIssue.issue.plan([external]),
        );
        const { merged: editMerged } = await editIssue.publishAndMerge("sales");
        // Now staleUpload conflicts with the updated Original!
        const conflictCheck = await invoke(b, "pullRequest.checkData", {
          pullRequestId: staleUpload.requestId,
        });
        assert.equal(conflictCheck.mergeBlock?.code, "conflicts");
        const conflictDb = conflictCheck.databases.find(
          (d) => d.access === "visible" && d.rdbId === external,
        );
        assert.ok(conflictDb?.targets.some((t) => t.conflictCount > 0));

        // Revert the edit via dataHistory.revert -> record -> PR -> merge
        const revertIssue = await openExternalIssue(
          "Revert warehouse revenue label",
        );
        const revertPlan = await invoke(a, "dataHistory.revert", {
          id: editMerged.applyId,
          branch: revertIssue.issue.issueId,
          local_changes: [],
        });
        assert.equal(revertPlan.conflicts.length, 0);
        assert.equal(revertPlan.changes.length, 1);
        assert.equal(revertPlan.changes[0].op, "metric_view");
        assert.equal(revertPlan.changes[0].after.yaml, salesYamlV1);
        await revertIssue.record({ changes: revertPlan.changes });
        await revertIssue.publishAndMerge("sales");
        const afterRevert = await invoke(b, "metricView.get", {
          rdb: external,
          branch: "original",
          local_changes: [],
          name: "sales",
        });
        assert.equal(afterRevert.yaml, salesYamlV1);

        // ------------------------------------------------------------------
        // 5. MT-02 workspace-wide uniqueness & Private RDB isolation (DP-02)
        // ------------------------------------------------------------------
        // Built-in RDB cannot reuse an external RDB's metric name.
        const builtinIssue = await stageIssue({
          title: "Try duplicate metric on builtin",
          stageOrder: false,
        });
        await assert.rejects(
          invoke(a, "metricView.save", {
            rdb: workspace,
            branch: builtinIssue.issueId,
            local_changes: [],
            name: "dup_sales",
            yaml: "base: public.people\nmetrics:\n  warehouse_revenue:\n    sql: count(*)\n",
          }),
          {
            code: "invalid_input",
            message: "A metric named warehouse_revenue already exists.",
          },
        );

        // Connect a second PRIVATE external RDB owned only by A (B is NOT a member).
        const privatePg = await openExternalRdbFixture();
        t.after(() => privatePg.close());
        const { rdbId: privateRdb } = await invoke(a, "rdb.connect", {
          name: "finance_private",
          display_name: "Finance Private",
          connection: privatePg.writer,
          visibility: "private",
          included_schemas: ["sales"],
        });
        await invoke(a, "rdb.update", {
          rdbId: privateRdb,
          require_review: false,
        });
        const privSave = await invoke(a, "metricView.save", {
          rdb: privateRdb,
          branch: "original",
          local_changes: [],
          name: "finance_kpis",
          yaml: privateYaml,
        });
        const privScope = {
          expectedWorkspaceId: workspace,
          expectedMemberId: a.id,
          rdb: privateRdb,
          branch: "original",
        };
        const privSnap0 = await command("local.data.getChanges", privScope);
        await command("local.data.record", {
          ...privScope,
          requestId: postId(),
          baseHash: privSnap0.hash,
          changes: privSave.changes,
        });
        const privSnap1 = await command("local.data.getChanges", privScope);
        const privApply = await command("local.data.apply", {
          ...privScope,
          requestId: postId(),
          baseHash: privSnap1.hash,
          targetIds: [privSnap1.changes[0].targetId],
        });
        assert.equal(privApply.state, "applied");
        assert.ok(privApply.history.id);

        // A sees secret_orders; non-member B gets 404 everywhere & does not see it in metric.list({})
        assert.ok(
          (await invoke(a, "metric.list", {})).metrics.some(
            (m) => m.name === "secret_orders" && m.rdbId === privateRdb,
          ),
        );
        assert.equal(
          (await invoke(b, "metric.list", {})).metrics.some(
            (m) => m.name === "secret_orders",
          ),
          false,
        );
        for (const [cmd, args] of [
          ["metric.list", { rdb: privateRdb }],
          [
            "metricView.get",
            {
              rdb: privateRdb,
              branch: "original",
              local_changes: [],
              name: "finance_kpis",
            },
          ],
          [
            "metric.query",
            {
              rdb: privateRdb,
              branch: "original",
              local_changes: [],
              query_id: postId(),
              metrics: ["secret_orders"],
              dimensions: [],
            },
          ],
          ["dataHistory.list", { rdb: privateRdb }],
          ["dataHistory.get", { rdb: privateRdb, id: privApply.history.id }],
          [
            "dataHistory.revert",
            {
              id: privApply.history.id,
              branch: "original",
              local_changes: [],
            },
          ],
        ]) {
          await assert.rejects(invoke(b, cmd, args), { code: "not_found" });
        }
        const privThread = await invoke(a, "thread.create", {
          channelId,
          body: 'Secret\n\n{% big_value metric="secret_orders" /%}',
        });
        const aDocPriv = await invoke(a, "docQuery.runMetric", {
          query_id: postId(),
          source: { kind: "thread", threadId: privThread.id },
          metric: "secret_orders",
        });
        assert.equal(aDocPriv.rdbId, privateRdb);
        assert.equal(aDocPriv.value, "3");
        await assert.rejects(
          invoke(b, "docQuery.runMetric", {
            query_id: postId(),
            source: { kind: "thread", threadId: privThread.id },
            metric: "secret_orders",
          }),
          {
            code: "not_found",
            message: "Database not found or you don't have access.",
          },
        );
        // MT-02: B trying to create "secret_orders" on public external RDB gets generic message with no RDB name leak.
        await assert.rejects(
          invoke(b, "metricView.save", {
            rdb: external,
            branch: first.issue.issueId,
            local_changes: [],
            name: "clash",
            yaml: "base: sales.deals\nmetrics:\n  secret_orders:\n    sql: count(*)\n",
          }),
          (err) => {
            assert.equal(err.code, "invalid_input");
            assert.equal(
              err.message,
              "A metric named secret_orders already exists.",
            );
            assert.equal(err.message.includes("finance_private"), false);
            assert.equal(err.message.includes("Finance Private"), false);
            return true;
          },
        );

        // ------------------------------------------------------------------
        // 6. Membership revocation on public external RDB
        // ------------------------------------------------------------------
        await invoke(b, "rdb.leave", { rdbId: external });
        // Still readable on public external RDB
        assert.equal(
          (await invoke(b, "metric.list", { rdb: external })).metrics.length,
          1,
        );
        assert.equal(
          (
            await invoke(b, "metric.query", {
              rdb: external,
              branch: "original",
              local_changes: [],
              query_id: postId(),
              metrics: ["warehouse_revenue"],
              dimensions: [],
            })
          ).rows[0][0],
          "90",
        );
        // Write / save / delete / revert rejected with 403
        await assert.rejects(
          invoke(b, "metricView.save", {
            rdb: external,
            branch: first.issue.issueId,
            local_changes: [],
            name: "sales",
            yaml: salesYamlV2,
          }),
          { code: "forbidden" },
        );
        await assert.rejects(
          invoke(b, "dataHistory.revert", {
            id: createMerged.applyId,
            branch: first.issue.issueId,
            local_changes: [],
          }),
          { code: "forbidden" },
        );
        await invoke(b, "rdb.join", { rdbId: external });

        // ------------------------------------------------------------------
        // 7. Original Apply (require_review = false) + idempotent receipt + delete
        // ------------------------------------------------------------------
        await invoke(a, "rdb.update", {
          rdbId: external,
          require_review: false,
        });
        const origScope = {
          expectedWorkspaceId: workspace,
          expectedMemberId: a.id,
          rdb: external,
          branch: "original",
        };
        const origEdit = await invoke(a, "metricView.save", {
          rdb: external,
          branch: "original",
          local_changes: [],
          name: "sales",
          yaml: salesYamlV2,
        });
        const snapBefore = await command("local.data.getChanges", origScope);
        await command("local.data.record", {
          ...origScope,
          requestId: postId(),
          baseHash: snapBefore.hash,
          changes: origEdit.changes,
        });
        const snapAfter = await command("local.data.getChanges", origScope);
        const applyRequestId = postId();
        const applied = await command("local.data.apply", {
          ...origScope,
          requestId: applyRequestId,
          baseHash: snapAfter.hash,
          targetIds: [snapAfter.changes[0].targetId],
        });
        assert.equal(applied.state, "applied");
        assert.ok(applied.history.id);
        // Idempotent receipt check
        const receipt = await invoke(a, "data.getApplyReceipt", {
          rdb: external,
          requestId: applyRequestId,
          dataChanges: snapAfter.changes,
        });
        assert.equal(receipt.receipt?.state, "applied");
        assert.equal(receipt.receipt?.history.id, applied.history.id);
        const applyHist = await invoke(b, "dataHistory.get", {
          rdb: external,
          id: applied.history.id,
        });
        assert.equal(applyHist.source, "apply");
        assert.equal(applyHist.changes[0].after.yaml, salesYamlV2);

        // ------------------------------------------------------------------
        // 8. Agent MCP tools (metric_view_save, metric_query, data_list_local_changes,
        //    data_apply, metric_view_delete) on external RDB
        // ------------------------------------------------------------------
        const agentRecordIssue = await openExternalIssue(
          "Agent external metrics",
        );
        const agentDir = await mkdtemp(
          join(tmpdir(), "external-metric-agent-"),
        );
        const prevLocalDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
        process.env.WORK_SYSTEM_LOCAL_DATA_DIR = agentDir;
        const agentRuntime = new Runtime();
        t.after(async () => {
          await agentRuntime.shutdown();
          if (prevLocalDir === undefined)
            delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
          else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prevLocalDir;
          await rm(agentDir, { recursive: true, force: true });
        });
        await agentRuntime.parent({
          type: "bind",
          accountId: a.id,
          workspaceId: workspace,
          serverOrigin: transport.origin,
          sessionCookie: a.state.headers.get("cookie"),
        });
        const agentId = agentRuntime.agents.connection("codex");
        const deviceKey = randomBytes(32).toString("hex");
        const runId = randomUUID();
        const answerId = randomUUID();
        const agentRoot = await invoke(a, "thread.create", {
          channelId,
          body: "Agent external metric view run.",
        });
        await invoke(a, "agentRun.bind", {
          runId,
          answerId,
          threadId: agentRoot.id,
          deviceKey,
          agentName: "External Metric Agent",
          deviceName: "QA",
          harness: "codex",
          startedAt: new Date().toISOString(),
        });
        agentRuntime.agents.store.db
          .prepare(
            "INSERT INTO run_delivery(run_id,answer_id,device_key,device_name,harness,bound) VALUES(?,?,?,?,?,1)",
          )
          .run(runId, answerId, deviceKey, "QA", "codex");
        const approvalQueue = [];
        const approvedIds = new Set();
        const access = agentRuntime.agents.actionAccess;
        const agentThread = {
          id: agentRoot.id,
          connectionId: agentId,
          projectId,
          channelDisplay: { type: "project", name: "General", folderPath: "" },
        };
        const delegateToken = async () =>
          (
            await invoke(a, "auth.delegate", {
              deviceKey,
              agentId,
              run: {
                id: runId,
                threadId: agentRoot.id,
                answerId,
                tools: [],
              },
            })
          ).token;
        const upstreamToken = await delegateToken();
        const actions = new IssueActions(
          agentRuntime.agents.store,
          agentThread,
          { id: runId, answerId },
          {
            ...access,
            delegate: delegateToken,
          },
          () => {
            for (const card of actions.cards()) {
              if (approvedIds.has(card.requestId)) continue;
              approvedIds.add(card.requestId);
              approvalQueue.push(card);
              void actions.respond({
                threadId: agentRoot.id,
                runId,
                requestId: card.requestId,
                responseId: randomUUID(),
                result: { decision: "allow" },
                expectedMemberId: a.id,
              });
            }
          },
        );
        const mcp = await openRunMcp(
          { url: `${transport.origin}/mcp`, token: upstreamToken },
          actions,
        );
        t.after(() => mcp.close());
        let rpcSeq = 1;
        const mcpRpc = async (method, params) => {
          const res = await fetch(mcp.mcp.url, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${mcp.mcp.token}`,
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: rpcSeq++,
              method,
              params,
            }),
          });
          const text = await res.text();
          const dataLine = text
            .split("\n")
            .find((line) => line.startsWith("data: "));
          const payload = JSON.parse(dataLine ? dataLine.slice(6) : text);
          assert.equal(payload.error, undefined, JSON.stringify(payload));
          return payload.result;
        };
        await mcpRpc("initialize", {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "qa", version: "1.0" },
        });
        await mcpRpc("tools/list", {});
        const mcpCall = (toolName, args) =>
          mcpRpc("tools/call", { name: toolName, arguments: args });

        const agentYaml = [
          "base: sales.deals",
          "metrics:",
          "  agent_deal_avg:",
          "    sql: avg(amount)::int",
          "    label: Agent average deal",
          "",
        ].join("\n");
        // Save via RDB name ("warehouse") on Original branch
        const agentSaved = await mcpCall("metric_view_save", {
          rdb: "warehouse",
          branch: "original",
          name: "agent_deals",
          yaml: agentYaml,
        });
        assert.equal(agentSaved.isError, undefined, agentSaved.content[0].text);
        // Read via data_list_local_changes (by RDB name)
        const agentListed = await mcpCall("data_list_local_changes", {
          rdb: "warehouse",
          branch: "original",
        });
        assert.equal(
          agentListed.isError,
          undefined,
          agentListed.content[0].text,
        );
        const listedBody = JSON.parse(agentListed.content[0].text);
        assert.equal(listedBody.changes.length, 1);
        assert.equal(listedBody.changes[0].rdbId, external);
        assert.equal(listedBody.changes[0].name, "agent_deals");
        // Query staged metric via metric_query (by RDB name)
        const agentQueried = await mcpCall("metric_query", {
          rdb: "warehouse",
          branch: "original",
          query_id: postId(),
          metrics: ["agent_deal_avg"],
          dimensions: [],
        });
        assert.equal(
          agentQueried.isError,
          undefined,
          agentQueried.content[0].text,
        );
        assert.deepEqual(JSON.parse(agentQueried.content[0].text).rows, [
          ["30"],
        ]);
        // Apply via Agent data_apply (2-step confirm_token + approval)
        const agentApplyReqId = postId();
        const firstApply = JSON.parse(
          (
            await mcpCall("data_apply", {
              requestId: agentApplyReqId,
              rdb: external,
              dataChanges: listedBody.changes,
            })
          ).content[0].text,
        );
        assert.equal(firstApply.error?.code, "confirmation_required");
        const secondApply = JSON.parse(
          (
            await mcpCall("data_apply", {
              requestId: agentApplyReqId,
              rdb: external,
              dataChanges: listedBody.changes,
              confirm_token: firstApply.error.confirm_token,
              reason: "Publish agent_deals metric view to Warehouse",
            })
          ).content[0].text,
        );
        assert.equal(secondApply.state, "applied", JSON.stringify(secondApply));
        assert.ok(secondApply.history?.id, JSON.stringify(secondApply));
        assert.equal(approvalQueue.length, 1);
        assert.ok(
          (await invoke(b, "metric.list", { rdb: external })).metrics.some(
            (m) => m.name === "agent_deal_avg",
          ),
        );
        // Delete via Agent metric_view_delete on Issue branch
        const agentDeleted = await mcpCall("metric_view_delete", {
          rdb: external,
          branch: agentRecordIssue.issue.issueId,
          name: "agent_deals",
        });
        assert.equal(
          agentDeleted.isError,
          undefined,
          agentDeleted.content[0].text,
        );
        const delChanges = (
          await agentRuntime.command("local.data.getChanges", {
            expectedWorkspaceId: workspace,
            expectedMemberId: a.id,
            rdb: external,
            branch: agentRecordIssue.issue.issueId,
          })
        ).changes.filter((c) => c.name === "agent_deals");
        assert.equal(delChanges.length, 1);
        assert.equal(delChanges[0].after, null);
        // Restore WORK_SYSTEM_LOCAL_DATA_DIR for subsequent outer runtime operations
        if (prevLocalDir === undefined)
          delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
        else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prevLocalDir;

        // ------------------------------------------------------------------
        // 9. DX-08 Disconnect & Reconnect preserves Metric Views
        // ------------------------------------------------------------------
        await invoke(a, "rdb.disconnect", { rdbId: external });
        assert.equal(
          (await invoke(a, "metric.list", {})).metrics.some(
            (m) => m.rdbId === external,
          ),
          false,
        );
        await assert.rejects(invoke(a, "metric.list", { rdb: external }), {
          code: "not_found",
        });
        await assert.rejects(
          invoke(a, "docQuery.runMetric", {
            query_id: postId(),
            source: { kind: "thread", threadId: metricThread.id },
            metric: "warehouse_revenue",
          }),
          {
            code: "rdb_disconnected",
            message: "This database is disconnected.",
          },
        );
        // Archived external Metric name stays reserved workspace-wide (MT-02)
        await assert.rejects(
          invoke(a, "metricView.save", {
            rdb: workspace,
            branch: builtinIssue.issueId,
            local_changes: [],
            name: "reclaim_archived",
            yaml: "base: public.people\nmetrics:\n  warehouse_revenue:\n    sql: count(*)\n",
          }),
          {
            code: "invalid_input",
            message: "A metric named warehouse_revenue already exists.",
          },
        );
        await invoke(a, "rdb.reconnect", { rdbId: external });
        assert.ok(
          (await invoke(b, "metric.list", { rdb: external })).metrics.some(
            (m) => m.name === "warehouse_revenue",
          ),
        );
        const reconnectedDoc = await invoke(b, "docQuery.runMetric", {
          query_id: postId(),
          source: { kind: "thread", threadId: metricThread.id },
          metric: "warehouse_revenue",
        });
        assert.equal(reconnectedDoc.value, "90");

        // ------------------------------------------------------------------
        // 10. DX-06 External PG outage & recovery
        // ------------------------------------------------------------------
        await warehouse.stop();
        await assert.rejects(
          invoke(b, "metric.query", {
            rdb: external,
            branch: "original",
            local_changes: [],
            query_id: postId(),
            metrics: ["warehouse_revenue"],
            dimensions: [],
          }),
          {
            code: "rdb_unavailable",
            message: "Could not connect to PostgreSQL.",
          },
        );
        await assert.rejects(
          invoke(b, "docQuery.runMetric", {
            query_id: postId(),
            source: { kind: "thread", threadId: metricThread.id },
            metric: "warehouse_revenue",
            fresh: true,
          }),
          {
            code: "rdb_unavailable",
            message: "Could not connect to PostgreSQL.",
          },
        );
        const outageGet = await invoke(b, "metricView.get", {
          rdb: external,
          branch: "original",
          local_changes: [],
          name: "sales",
        });
        assert.equal(outageGet.validation, "unavailable");

        await warehouse.start();
        const recoveredQuery = await invoke(b, "metric.query", {
          rdb: external,
          branch: "original",
          local_changes: [],
          query_id: postId(),
          metrics: ["warehouse_revenue"],
          dimensions: [],
        });
        assert.deepEqual(recoveredQuery.rows, [["90"]]);
        const recoveredGet = await invoke(b, "metricView.get", {
          rdb: external,
          branch: "original",
          local_changes: [],
          name: "sales",
        });
        assert.equal(recoveredGet.validation, "valid");

        // ------------------------------------------------------------------
        // 11. Delete Metric View via Issue PR (with require_review = true)
        // ------------------------------------------------------------------
        await invoke(a, "rdb.update", {
          rdbId: external,
          require_review: true,
        });
        const deleteIssue = await openExternalIssue("Remove sales metric view");
        await deleteIssue.record(
          await invoke(a, "metricView.delete", {
            ...(await deleteIssue.base()),
            name: "sales",
          }),
        );
        await deleteIssue.publishAndMerge("sales");
        assert.equal(
          (await invoke(b, "metric.list", { rdb: external })).metrics.some(
            (m) => m.name === "warehouse_revenue",
          ),
          false,
        );
      },
      { stoppable: true },
    ),
);
