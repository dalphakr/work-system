import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { json } from "node:stream/consumers";
import { events } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectPulls,
  pullActivities,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";

export async function completionChecksResponse(request, remotes, checks) {
  if (
    request.method !== "POST" ||
    request.headers.authorization !== "Bearer test-installation"
  )
    return { status: 403, value: {} };
  const input = await json(request).catch(() => null);
  if (
    typeof input?.query !== "string" ||
    !input.query.includes("query CompletionChecks(") ||
    input.variables?.after !== null
  )
    return { status: 400, value: {} };
  const pull = [...remotes.values()].find(
    (p) => p.node_id === input.variables.pull,
  );
  const node = pull
    ? {
        headRefOid: pull.head.sha,
        mergeStateStatus: pull.mergeable_state.toUpperCase(),
        reviewDecision: null,
        repository: { viewerPermission: null },
        statusCheckRollup: {
          contexts: {
            nodes: checks.get(pull.node_id) ?? [],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      }
    : null;
  return { status: 200, value: { data: { node } } };
}

export async function exerciseCheckUpdates({
  db,
  workspaceId,
  projectId,
  memberId,
  remotes,
  checks,
  deliver,
  command,
}) {
  const repo = "fixture-org/repo";
  const head = "a".repeat(40),
    other = "b".repeat(40);
  const channelId = randomUUID(),
    issueId = randomUUID();
  const stamp = "2025-01-01T00:00:00.000Z";
  await db
    .insert(channels)
    .values({
      id: channelId,
      workspaceId,
      projectId,
      type: "project",
      creatorId: memberId,
      name: "Checks",
    });
  const parent = {
    channelId,
    authorId: memberId,
    rootId: issueId,
    isPrivate: false,
    publishedAt: stamp,
  };
  await db
    .insert(threads)
    .values({ ...parent, id: issueId, path: [], body: "Check updates" });
  await db
    .insert(projectIssues)
    .values({
      threadId: issueId,
      projectId,
      number: 1,
      title: "Check updates",
    });

  async function addPull(number, storedHead, remoteHead) {
    const id = randomUUID(),
      title = "PR " + number,
      url = `https://github.com/${repo}/pull/${number}`,
      nodeId = "fixture-" + number,
      branch = "topic-" + number;
    await db
      .insert(threads)
      .values({
        ...parent,
        id,
        parentThreadId: issueId,
        path: [issueId],
        type: "pr",
        body: title,
      });
    await db
      .insert(projectPulls)
      .values({
        threadId: id,
        issueId,
        projectId,
        number,
        nodeId,
        title,
        url,
        state: "open",
        headSha: storedHead,
        headBranch: branch,
        baseBranch: "main",
        mergeability: "clean",
        changedFiles: 1,
        additions: 1,
        deletions: 0,
        updatedAt: stamp,
      });
    const remote = {
      number,
      node_id: nodeId,
      title,
      html_url: url,
      body: title,
      state: "open",
      draft: false,
      merged: false,
      head: { sha: remoteHead, ref: branch, repo: { id: 703 } },
      base: { ref: "main", repo: { id: 703 } },
      mergeable_state: "unstable",
      changed_files: 1,
      additions: 1,
      deletions: 0,
      updated_at: stamp,
    };
    remotes.set(`/repos/${repo}/pulls/${number}`, remote);
    return { id, remote };
  }
  const first = await addPull(11, head, head),
    second = await addPull(12, head, head);
  const moved = await addPull(13, head, other),
    unrelated = await addPull(14, other, other);
  const updates = async () =>
    (
      await db
        .select({ payload: events.payload })
        .from(events)
        .where(eq(events.type, "projects.pull.updated"))
    )
      .map((row) => row.payload.threadId)
      .sort();
  const state = async (pull) => {
    const current = await command("projects.pull.get", { pullId: pull.id });
    return [current.headSha, current.mergeability];
  };
  const send = (event, fields, options = {}) =>
    deliver(options.expected ?? 204, {
      event,
      id: options.id,
      payload: {
        installation: { id: 702 },
        repository: { id: options.repoId ?? 703 },
        ...fields,
      },
    });
  const suite = {
    action: "completed",
    check_suite: {
      head_sha: head,
      conclusion: "success",
      pull_requests: [{ number: 14 }],
    },
  };
  const passing = { sha: head, state: "failure", branches: [] };
  await send("check_suite", suite, { repoId: 704 });
  await send("status", { sha: "c".repeat(40), state: "pending" });
  assert.deepEqual(await updates(), []);
  const id = randomUUID();
  await Promise.all([
    send("check_suite", suite, { id }),
    send("check_suite", suite, { id }),
  ]);
  const linked = [first.id, second.id].sort();
  assert.deepEqual(await updates(), linked);
  for (const pull of [first, second])
    assert.deepEqual(await state(pull), [head, "unstable"]);
  assert.deepEqual(await state(moved), [head, "clean"]);
  assert.deepEqual(await state(unrelated), [other, "clean"]);
  await send(
    "status",
    { sha: head.slice(0, 10), state: "pending" },
    { expected: 400 },
  );
  first.remote.mergeable_state = "clean";
  second.remote.mergeable_state = "clean";
  await send("check_suite", suite, { id });
  assert.deepEqual(await state(first), [head, "unstable"]);
  await send("status", passing);
  await send("status", passing);
  for (const pull of [first, second])
    assert.deepEqual(await state(pull), [head, "clean"]);
  assert.deepEqual(await state(moved), [head, "clean"]);
  assert.deepEqual(await state(unrelated), [other, "clean"]);
  assert.deepEqual(await updates(), [...linked, ...linked].sort());
  // Both PRs point at the same commit. Only the first PR's rollup changes.
  const run = {
    __typename: "CheckRun",
    isRequired: true,
    status: "IN_PROGRESS",
    conclusion: null,
  };
  first.remote.mergeable_state = "blocked";
  second.remote.mergeable_state = "blocked";
  checks.set(first.remote.node_id, [run]);
  checks.set(second.remote.node_id, [
    { ...run, status: "COMPLETED", conclusion: "SUCCESS" },
  ]);
  const checkState = async (pull) => {
    const current = await command("projects.pull.get", { pullId: pull.id });
    return [current.headSha, current.mergeability, current.checksState];
  };
  await send("check_suite", suite);
  assert.deepEqual(await checkState(first), [head, "blocked", "pending"]);
  assert.deepEqual(await checkState(second), [head, "blocked", "passing"]);
  checks.set(first.remote.node_id, [
    { ...run, status: "COMPLETED", conclusion: "FAILURE" },
  ]);
  await send("status", { sha: head, state: "success" });
  await send("check_suite", suite);
  assert.deepEqual(await checkState(first), [head, "blocked", "failing"]);
  assert.deepEqual(await checkState(second), [head, "blocked", "passing"]);
  assert.deepEqual(
    await updates(),
    [...linked, ...linked, ...linked, first.id].sort(),
  );
  assert.equal(
    (await db.select({ id: pullActivities.id }).from(pullActivities)).length,
    0,
  );
}
