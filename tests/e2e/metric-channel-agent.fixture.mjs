import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { postId } from "../../apps/local/src/post-id.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import {
  openDataAgentComposer,
  useDataAgentHarness,
} from "./data-agent-composer.fixture.mjs";

async function separateRegistration(t, ctx, member) {
  const name = "WORK_SYSTEM_LOCAL_DATA_DIR";
  const previous = process.env[name];
  const dir = await mkdtemp(join(tmpdir(), "metric-device-"));
  process.env[name] = dir;
  const runtime = new Runtime();
  t.after(async () => {
    runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  try {
    await runtime.parent({
      type: "bind",
      accountId: member.id,
      workspaceId: ctx.base.rdb,
      serverOrigin: ctx.transport.origin,
      sessionCookie: member.state.headers.get("cookie"),
    });
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
  return { ...ctx, a: member, command: runtime.command.bind(runtime) };
}

function metricSql(read, amount) {
  assert.equal(
    read.answer,
    `Last month's revenue: ${amount}`,
    read.log.find((entry) => entry.name === "metric_query")?.resultSummary,
  );
  assert.deepEqual(
    read.log.map(({ name, status }) => [name, status]),
    [
      ["metric_list", "completed"],
      ["metric_query", "completed"],
    ],
  );
  const { content } = JSON.parse(read.log[1].resultSummary);
  const { sql, rows } = JSON.parse(content[0].text);
  assert.deepEqual(rows, [[String(amount)]]);
  assert.match(sql, /sum\(amount\)/);
  assert.match(sql, /2026-11-01/);
  assert.match(sql, /2026-12-01/);
  return sql;
}

export function checkMetricChannelAgent(t, runBranch) {
  useDataAgentHarness(t, "WS_FIXTURE_METRIC_CHANNEL");
  return runBranch(async (ctx) => {
    const { a, b, base, db, scope, projectId, invoke, command, snapshot } = ctx;
    const { rdb, branch } = base;
    await db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      // A day offset keeps the editable base table on the existing replay types.
      await tx`create table public.sales(id bigint primary key, day_offset integer not null, amount bigint not null)`;
      await tx`insert into public.sales values (1,318,90),(2,333,10),(3,334,500),(4,303,900)`;
    });
    const source =
      "base_sql: SELECT id, DATE '2026-01-01' + day_offset AS sold_on, amount FROM public.sales\ndate: sold_on\nmetrics:\n  revenue:\n    sql: sum(amount)\n    label: Revenue\n    description: Sales revenue";
    await db.$client`insert into work_system_internal.metric_views(id,workspace_id,rdb_id,name,yaml) values (${randomUUID()},${rdb},${rdb},'sales',${source})`;
    const post = await invoke(a, "thread.create", {
      data_channel: { rdb, metric_view: "sales" },
      body: "Sales metric QA",
    });
    const { location } = await invoke(a, "context.getChannel", {
      channelId: post.channelId,
    });
    assert.equal(location.metricView, "sales");
    const metricDestination = {
      channelId: post.channelId,
      channelDisplay: { type: "metric_view", name: "sales", folderPath: "" },
      projectId: null,
      parentThreadId: null,
    };
    const projectDestination = {
      channelId: ctx.channelId,
      channelDisplay: { type: "project", name: "General", folderPath: "" },
      projectId,
      parentThreadId: null,
    };
    const turn = await openDataAgentComposer(t, ctx, metricDestination);
    const prompt = "What was last month's revenue?";
    const expected = await invoke(a, "metric.query", {
      rdb,
      branch: "original",
      local_changes: [],
      query_id: postId(),
      metrics: ["revenue"],
      period: { from: "2026-11-01", to: "2026-12-01" },
    });
    assert.deepEqual(expected.rows, [["100"]]);
    const original = await turn(prompt);
    const sql = metricSql(original, 100);
    assert.equal(sql, expected.sql);

    const root = await mkdtemp(join(tmpdir(), "metric-checkout-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) =>
      execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
    git("init", "-b", "main");
    git("remote", "add", "origin", "https://github.com/test/flow.git");
    git(
      "-c",
      "user.email=qa@example.test",
      "-c",
      "user.name=QA",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    );
    await command("local.connectFolder", {
      projectId,
      repository: "test/flow",
      method: "existing",
      defaultBranch: "main",
      ...(await ctx.device().projects.grant(root)),
    });
    git("switch", "-c", "flow-1");
    const change = await invoke(a, "row.insert", {
      rdb,
      branch,
      schema: "public",
      table: "sales",
      local_changes: [],
      values: { id: "5", day_offset: "323", amount: "25" },
    });
    await command("local.data.record", {
      ...scope,
      requestId: postId(),
      baseHash: (await snapshot()).hash,
      changes: change.changes,
    });
    const recorded = await snapshot();
    assert.equal(recorded.changes.length, 1);
    const issue = await turn(prompt, projectDestination);
    assert.equal(metricSql(issue, 125), sql);
    // 04 9-12: data_query and table_rows read the Issue with this device's
    // row, and Original without it.
    const rowsPrompt = "How many sales rows are there?";
    const issueRows = await turn(rowsPrompt, projectDestination);
    assert.equal(issueRows.answer, "5 sales rows, 5 listed.");
    assert.deepEqual(
      issueRows.log.map(({ name, status }) => [name, status]),
      [
        ["metric_list", "completed"],
        ["data_query", "completed"],
        ["table_rows", "completed"],
      ],
    );
    assert.equal(
      (
        await turn(
          rowsPrompt + " explicit branch: original",
          projectDestination,
        )
      ).answer,
      "4 sales rows, 4 listed.",
    );
    assert.equal(
      (await turn(rowsPrompt, metricDestination)).answer,
      "4 sales rows, 4 listed.",
    );
    metricSql(
      await turn(
        prompt + " explicit branch: original legacy input",
        projectDestination,
      ),
      100,
    );
    assert.equal(
      (await turn(prompt + " invented data", projectDestination)).answer,
      "invalid_input",
    );

    await invoke(b, "rdb.join", { rdbId: rdb });
    for (const member of [a, b]) {
      await t.test(
        member === a
          ? "same member on another device"
          : "another member and permission revocation",
        async (child) => {
          const isolated = await separateRegistration(child, ctx, member);
          const read = await openDataAgentComposer(
            child,
            isolated,
            metricDestination,
          );
          const explicit = prompt + " explicit branch: " + branch;
          metricSql(await read(explicit), 100);
          const otherScope = { ...scope, expectedMemberId: member.id };
          assert.deepEqual(
            (await isolated.command("local.data.getChanges", otherScope))
              .changes,
            [],
          );
          if (member === b) {
            await db.$client`update work_system_internal.projects set visibility='private' where id=${projectId}`;
            await db.$client`delete from work_system_internal.project_members where project_id=${projectId} and user_id=${b.id}`;
            assert.equal((await read(explicit)).answer, "not_found");
            metricSql(await read(prompt), 100);
            await invoke(b, "rdb.leave", { rdbId: rdb });
            try {
              metricSql(await read(prompt), 100);
            } finally {
              await invoke(b, "rdb.join", { rdbId: rdb });
            }
          }
        },
      );
    }
    assert.deepEqual(await snapshot(), recorded);
    const [{ count }] =
      await db.$client`select count(*)::int as count from public.sales`;
    assert.equal(count, 4);
    console.log(
      "sales.revenue: Original=%d run=%s, Issue=%d run=%s; same member/other device=100, second member=100 before Issue access revoked; SQL=%s",
      100,
      original.runId,
      125,
      issue.runId,
      sql,
    );
  });
}
