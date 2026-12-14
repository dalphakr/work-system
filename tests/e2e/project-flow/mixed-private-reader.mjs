import assert from "node:assert/strict";
import { postId } from "../../../apps/local/src/post-id.ts";
import { signup } from "../../../apps/server/test/directory-session.fixture.mjs";
import { channelMembers } from "../../../packages/db/src/schema/conversations.ts";
import {
  projectMembers,
  pullSummaries,
  repositoryGrants,
} from "../../../packages/db/src/schema/projects.ts";

// The review is created in a fresh workspace. Conversation tests can open the
// comment returned by the B timeline against precisely this review and version.
export const privateReaderReview = {
  id: "019bf000-0000-7000-8000-000000001103",
  expectedDataVersion: 1,
};
export async function checkMixedPrivateReader(
  ctx,
  { id, headSha },
  checkAddress,
) {
  const { a, b, db, invoke, base, projectId, channelId, secret } = ctx;
  const d = await signup({ db }, "ReaderD", base.rdb, secret);
  await db.$client`update work_system_internal.ws_member set role='member' where id=${d.id}`;
  await db
    .insert(projectMembers)
    .values({ projectId, userId: d.id, role: "member" });
  await db
    .insert(repositoryGrants)
    .values({ projectId, memberId: d.id, state: "granted", login: "third" });
  await db.insert(channelMembers).values({ channelId, userId: d.id });
  const snapshot = await ctx.snapshot();
  const [first] = snapshot.changes;
  const review = await invoke(b, "projects.review.submit", {
    ...privateReaderReview,
    pullId: id,
    headSha,
    body: "Please check this change",
    verdict: "request_changes",
    dataComments: [
      {
        body: "Private cell remark",
        data_anchor: { changeId: first.id, column: "name" },
      },
    ],
  });
  const timeline = (who) =>
    invoke(who, "projects.pull.timeline", {
      pullId: id,
      includeDataComments: true,
    });
  const initial = (await timeline(b)).dataComments;
  assert.equal(initial.length, 1);
  assert.equal(initial[0].reviewId, review.threadId);
  assert.equal(initial[0].outdated, false);
  await ctx.command("local.data.discard", {
    ...ctx.scope,
    requestId: postId(),
    baseHash: snapshot.hash,
    changes: [{ id: first.id, version: first.version }],
  });
  await db.$client`insert into public.people(name) values ('Second original')`;
  await ctx.edit("2", { name: "Second proposed" });
  const add = await invoke(a, "pullRequest.addDataChanges", {
    pullRequestId: id,
    requestId: postId(),
    expectedDataVersion: 1,
    dataChanges: (await ctx.snapshot()).changes,
  });
  assert.equal(add.dataVersion, 2);
  await db.$client`update public.people set name='External change ' || id`;
  const target = {
    pullRequestId: id,
    rdb: base.rdb,
    schema: base.schema,
    table: base.table,
  };
  for (const version of [2, 3]) {
    const diff = await invoke(a, "dataDiff.get", {
      ...target,
      includeConflicts: true,
    });
    assert.equal(diff.conflicts.length, 4 - version);
    const [c] = diff.conflicts;
    const next = await invoke(a, "pullRequest.resolveDataConflict", {
      pullRequestId: id,
      changeId: c.changeId,
      expectedDataVersion: version,
      stamp: c.stamp,
      choice: "keep_pull_request",
    });
    assert.equal(next.dataVersion, version + 1);
  }
  const activity = (who) =>
    invoke(who, "pullRequest.getDataChanges", {
      pullRequestId: id,
      updateActivity: {},
      resolutionActivity: {},
    });
  assert.deepEqual(
    (await activity(b)).resolutionActivity.entries.map((e) => e.message),
    ["Resolved 2 conflicts in public.people"],
  );
  const fileDiff = (who) => invoke(who, "projects.pull.files", { pullId: id });
  const bFiles = await fileDiff(b);
  assert.ok(
    bFiles.files.some(
      (f) => f.filename === "mixed.md" && f.patch?.includes("+approved file"),
    ),
  );
  assert.equal((await timeline(d)).dataComments[0].body, "Private cell remark");
  await db.$client`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values(${base.rdb},true) on conflict(workspace_id) do update set private=true`;
  const data = await activity(d);
  assert.deepEqual(data.databases, [{ access: "restricted" }]);
  assert.deepEqual(
    data.updateActivity.entries.map((e) => e.message),
    ["Updated data in a database you can't access"],
  );
  assert.deepEqual(
    data.resolutionActivity.entries.map((e) => e.message),
    ["Resolved 2 conflicts in a database you can't access"],
  );
  assert.equal(data.resolutionActivity.nextBeforeVersion, null);
  const page = await invoke(d, "pullRequest.getDataChanges", {
    pullRequestId: id,
    resolutionActivity: { beforeVersion: 4 },
  });
  assert.deepEqual(page.resolutionActivity.entries, []);
  assert.deepEqual(await fileDiff(d), bFiles);
  await assert.rejects(invoke(d, "dataDiff.get", target), {
    code: "not_found",
  });
  const hidden = await timeline(d);
  assert.deepEqual(hidden.dataComments, []);
  assert.deepEqual(hidden.hiddenDataComments, [
    { reviewId: review.threadId, count: 1 },
  ]);
  assert.equal((await timeline(b)).dataComments[0].body, "Private cell remark");
  const fileSummary = (who) =>
    invoke(who, "projects.pull.summary", { pullId: id });
  const sections = [
    {
      title: "Mixed file",
      description: "Updates mixed.md",
      changes: [{ path: "mixed.md", startLine: 1, endLine: 1 }],
    },
  ];
  // The file model cache is independent of the RDB audience. Use a populated
  // cache for this Git head without submitting any model or GitHub request.
  await db
    .insert(pullSummaries)
    .values({ pullId: id, headSha, sections })
    .onConflictDoUpdate({
      target: pullSummaries.pullId,
      set: { headSha, sections },
    });
  const dSummary = await fileSummary(d);
  assert.deepEqual((await fileSummary(b)).sections, sections);
  assert.deepEqual(dSummary.sections, sections);
  if (checkAddress)
    await checkAddress({
      invoke,
      b,
      d,
      reviewId: review.threadId,
      comment: initial[0],
      displayedVersion: 1,
    });
  for (const value of [
    "Private cell remark",
    "Approved data",
    "Second proposed",
    "public.people",
  ])
    assert.ok(!JSON.stringify([data, hidden, dSummary]).includes(value));
}
