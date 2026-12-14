import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { postId } from "../../../apps/local/src/post-id.ts";
import { principal } from "../../../apps/server/src/modules/account/auth.ts";
import { signup } from "../../../apps/server/test/directory-session.fixture.mjs";
import { bindFixedRowViewer } from "../../../packages/db/src/user-sql.ts";

const { sql } = createRequire(
  new URL("../../../apps/server/package.json", import.meta.url),
)("drizzle-orm");

export async function checkReviewDataComments(ctx, { id, headSha, gh }) {
  const { a, b, db, host, invoke, base, secret, projectId, channelId } = ctx;
  const d = await signup(host, "Dora", base.rdb, secret);
  await db.$client`update work_system_internal.ws_member set role='member' where id=${d.id}`;
  await db.$client`insert into work_system_internal.project_members(project_id,user_id,role) values(${projectId},${d.id},'member')`;
  await db.$client`insert into work_system_internal.project_repository_grants(project_id,member_id,state,login) values(${projectId},${d.id},'granted','third')`;
  await db.$client`insert into work_system_internal.channel_members(channel_id,user_id) values(${channelId},${d.id})`;
  await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values(${base.rdb},true) on conflict(workspace_id) do update set private=true`;
  await assert.rejects(invoke(d, "rdb.get", { rdbId: base.rdb }), {
    code: "not_found",
  });
  const snapshot = await ctx.snapshot();
  const change = snapshot.changes[0];
  const cell = {
    body: "Private cell remark",
    data_anchor: { changeId: change.id, column: "name" },
  };
  const row = {
    body: "Private row remark",
    data_anchor: { changeId: change.id },
  };
  const file = {
    body: "File review remains visible",
    path: "mixed.md",
    line: 1,
    side: "RIGHT",
  };
  const request = {
    pullId: id,
    id: postId(),
    headSha,
    expectedDataVersion: 1,
    verdict: "request_changes",
    body: "Please revise",
    comments: [file],
    dataComments: [row, cell],
  };
  const submit = (input = request) =>
    invoke(b, "projects.review.submit", input);
  const timeline = (who) =>
    invoke(who, "projects.pull.timeline", {
      pullId: id,
      includeDataComments: true,
    });
  await assert.rejects(
    submit({
      ...request,
      dataComments: [
        { ...cell, data_anchor: { changeId: change.id, column: "absent" } },
      ],
    }),
    { code: "invalid_input" },
  );
  assert.equal(gh.reviews.length, 0);
  gh.discussions.loseReviewResponse = true;
  await assert.rejects(submit());
  assert.equal(gh.reviews.length, 1);
  assert.equal(
    (
      await db.$client`select thread_id from work_system_internal.data_pull_review where thread_id=${request.id}`
    ).length,
    0,
  );
  const remote = gh.reviews[0].body;
  assert.ok(remote.includes("Please revise"));
  assert.ok(remote.includes("2 comments on data changes: "));
  assert.ok(remote.includes("/#/thread/" + id));
  for (const privateText of [
    cell.body,
    row.body,
    base.table,
    "Approved data",
    change.id,
  ])
    assert.ok(!remote.includes(privateText));
  assert.equal(gh.inline.length, 1);
  assert.ok(gh.inline[0].body.includes(file.body));
  await assert.rejects(
    submit({
      ...request,
      dataComments: [row, { ...cell, body: "Changed private text" }],
    }),
    { code: "review_already_submitted" },
  );
  assert.equal(gh.reviews.length, 1);
  assert.equal(gh.inline.length, 1);
  await invoke(b, "projects.pull.refresh", { pullId: id });
  assert.equal(
    (
      await db.$client`select thread_id from work_system_internal.project_reviews where thread_id=${request.id}`
    ).length,
    1,
  );
  const [posted] = gh.reviews.splice(0, 1);
  try {
    await assert.rejects(submit(), { code: "review_receipt_unavailable" });
    assert.equal(gh.reviews.length, 0);
  } finally {
    gh.reviews.push(posted);
  }
  const ack = await submit();
  assert.deepEqual(await submit(), ack);
  assert.equal(gh.reviews.length, 1);
  const original = (await timeline(b)).dataComments;
  assert.deepEqual(
    (await timeline(b)).dataComments.map((note) => note.threadId),
    original.map((note) => note.threadId),
  );
  assert.deepEqual((await timeline(a)).dataComments, original);
  assert.deepEqual(
    original.map((c) => [c.body, c.outdated]),
    [
      [row.body, false],
      [cell.body, false],
    ],
  );
  assert.deepEqual(original[1].data_anchor.primaryKey, change.primaryKey);
  assert.deepEqual(original[1].data_anchor.newValue, change.after.name);
  const [rowId, cellId] = original.map((c) => c.threadId);
  assert.notEqual(rowId, cellId);
  const direct = (who, threadId) => invoke(who, "thread.get", { threadId });
  const search = (who, query) =>
    invoke(who, "search.threads", { query, type: "all" });
  const checkLocations = async (who) =>
    (
      await invoke(who, "navigation.checkLocations", {
        locations: [rowId, cellId].map((threadId) => ({
          kind: "thread",
          id: threadId,
        })),
      })
    ).readable;
  const replyId = postId();
  const replyText = "ReviewReplyWitness";
  const mention = (name, who) => `[@${name}](member://${who.id})`;
  const reply = {
    id: replyId,
    parentThreadId: rowId,
    body: `${replyText} ${mention("Dora", d)} ${mention("Author", a)} ${mention("Reader", b)}`,
  };
  assert.equal((await direct(b, rowId)).thread.body, row.body);
  assert.equal((await direct(b, cellId)).thread.body, cell.body);
  assert.equal((await direct(b, rowId)).thread.dataReviewDiscussion, true);
  assert.deepEqual(await checkLocations(b), [true, true]);
  assert.deepEqual(await checkLocations(d), [false, false]);
  await assert.rejects(direct(d, rowId), { code: "not_found", status: 404 });
  await assert.rejects(invoke(d, "thread.create", { ...reply, id: postId() }), {
    code: "not_found",
    status: 404,
  });
  await invoke(a, "thread.create", reply);
  await invoke(a, "thread.create", reply);
  const [followUp] =
    await db.$client`select data_review_rdb_id from work_system_internal.threads where id=${replyId}`;
  assert.equal(followUp.data_review_rdb_id, base.rdb);
  assert.equal((await direct(a, replyId)).thread.body, reply.body);
  assert.equal((await direct(b, rowId)).thread.replyCount, 1);
  assert.equal((await search(a, replyText)).results.length, 1);
  assert.equal((await search(d, replyText)).results.length, 0);
  assert.equal((await search(d, row.body)).results.length, 0);
  await assert.rejects(direct(d, replyId), { code: "not_found", status: 404 });
  const notices = (who) => invoke(who, "notification.list", {});
  const received = (await notices(b)).filter(
    (n) => n.thread.id === replyId && n.type === "mention",
  );
  assert.equal(received.length, 1);
  assert.equal(
    (await notices(d)).filter((n) => n.thread.id === replyId).length,
    0,
  );
  assert.equal(gh.inline.length, 1);
  assert.equal(gh.reviews.length, 1);
  const [fileReply] =
    await db.$client`select id from work_system_internal.threads where body=${file.body}`;
  const ordinaryReview = async (who) => {
    const review = (await direct(who, ack.threadId)).thread.body;
    assert.equal(review.split("\n\n")[0], request.body);
    assert.ok(review.includes("2 comments on data changes: "));
    assert.ok(review.includes(`/#/thread/${id}`));
    assert.equal((await direct(who, fileReply.id)).thread.body, file.body);
  };
  await ordinaryReview(d);
  const signedDirectory = (who, ids) =>
    db.transaction(async (tx) => {
      const identity = await principal(tx, who.state);
      await bindFixedRowViewer({ db: tx, ...identity });
      const rows =
        await tx.execute(sql`select id,deleted from work_system_internal.readable_threads
      where id in (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}) order by id`);
      return Array.from(rows);
    });
  const matching = [rowId, cellId, replyId]
    .sort()
    .map((id) => ({ id, deleted: false }));
  assert.deepEqual(
    await signedDirectory(b, [rowId, cellId, replyId]),
    matching,
  );
  assert.deepEqual(await signedDirectory(d, [rowId, cellId, replyId]), []);
  const sqlDirectory = (who) =>
    invoke(who, "data.query", {
      rdb: base.rdb,
      query_id: postId(),
      sql: `select id from work_system.threads where id='${rowId}'`,
    });
  assert.deepEqual((await sqlDirectory(a)).rows, [[rowId]]);
  assert.deepEqual((await sqlDirectory(b)).rows, [[rowId]]);
  await assert.rejects(sqlDirectory(d), { code: "not_found", status: 404 });
  const legacy = await invoke(b, "projects.pull.timeline", { pullId: id });
  assert.ok(!Object.hasOwn(legacy, "dataComments"));
  // createMixed in this fixture submitted the first snapshot directly.
  if (snapshot.changes.length)
    await ctx.command("local.data.discard", {
      ...ctx.scope,
      requestId: postId(),
      baseHash: snapshot.hash,
      changes: snapshot.changes.map(({ id, version }) => ({ id, version })),
    });
  await ctx.edit("1", { name: "Second private value" });
  const pending = await ctx.snapshot();
  const added = await invoke(a, "pullRequest.addDataChanges", {
    pullRequestId: id,
    expectedDataVersion: 1,
    requestId: postId(),
    dataChanges: pending.changes,
  });
  assert.equal(added.dataVersion, 2);
  const updated = (await timeline(b)).dataComments;
  const [published] =
    await db.$client`select changes from work_system_internal.data_only_pull where thread_id=${id}`;
  assert.equal(published.changes.length, 1);
  assert.equal(published.changes[0].originalRowId, change.originalRowId);
  assert.ok(updated.every((c) => c.outdated));
  assert.deepEqual(updated[1].data_anchor.newValue, change.after.name);
  // The actual ID values still happen to be unique. Removing their primary
  // constraint must invalidate even a recorded change that claimed a PK.
  await db.$client`alter table public.people drop constraint people_pkey, add unique (id)`;
  try {
    await assert.rejects(
      submit({ ...request, id: postId(), expectedDataVersion: 2 }),
      { code: "invalid_input" },
    );
  } finally {
    await db.$client`alter table public.people add primary key(id)`;
  }
  await invoke(b, "rdb.leave", { rdbId: base.rdb });
  const hidden = await timeline(b);
  assert.deepEqual(hidden.dataComments, []);
  assert.deepEqual(hidden.hiddenDataComments, [
    { reviewId: ack.threadId, count: 2 },
  ]);
  for (const value of [
    row.body,
    cell.body,
    "Second private value",
    "Approved data",
  ])
    assert.ok(!JSON.stringify(hidden).includes(value));
  assert.deepEqual((await timeline(a)).dataComments, updated);
  await assert.rejects(direct(b, rowId), { code: "not_found", status: 404 });
  await assert.rejects(direct(b, replyId), { code: "not_found", status: 404 });
  assert.deepEqual(await checkLocations(b), [false, false]);
  assert.equal((await search(b, replyText)).results.length, 0);
  assert.equal(
    (await notices(b)).filter((n) => n.thread.id === replyId).length,
    0,
  );
  await assert.rejects(invoke(b, "notification.get", { id: received[0].id }), {
    code: "not_found",
    status: 404,
  });
  await ordinaryReview(b);
  await assert.rejects(sqlDirectory(b), { code: "not_found", status: 404 });
  assert.deepEqual(await signedDirectory(b, [rowId, cellId, replyId]), []);
  // A deleted ordinary parent survives only for a reader of its live data reply.
  const deletedParentId = postId(),
    dataChildId = postId();
  await db.$client`insert into work_system_internal.threads
    (id, channel_id, root_id, path, author_id, body, is_private, deleted_at)
    values (${deletedParentId},${channelId},${deletedParentId},'{}',${a.id},'',false,now())`;
  await db.$client`insert into work_system_internal.threads
    (id,channel_id,parent_thread_id,root_id,path,author_id,body,is_private,data_review_rdb_id)
    values (${dataChildId},${channelId},${deletedParentId},${deletedParentId},ARRAY[${deletedParentId}],${a.id},'Only living descendant',false,${base.rdb})`;
  assert.deepEqual(await signedDirectory(a, [deletedParentId]), [
    { id: deletedParentId, deleted: true },
  ]);
  assert.deepEqual(
    await signedDirectory(d, [deletedParentId, dataChildId]),
    [],
  );
  assert.equal((await direct(a, deletedParentId)).thread.id, deletedParentId);
  await assert.rejects(direct(d, deletedParentId), {
    code: "not_found",
    status: 404,
  });
  await assert.rejects(
    submit({ ...request, id: postId(), expectedDataVersion: 2 }),
    { code: "not_found" },
  );
}
