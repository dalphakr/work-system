import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { channels, channelMembers } from "@work-system/db/schema/conversations";
import {
  projects,
  projectMembers,
  projectPulls,
  projectIssues,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";

export async function exerciseNavigation({ db, owner, member, get, fails }) {
  const me = await get(owner, "me.get"),
    other = await get(member, "me.get");
  const projectId = randomUUID(),
    channelId = randomUUID(),
    absent = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    identifier: "HIST",
    name: "Private history",
    workspaceId: me.workspace.id,
    visibility: "private",
    repository: "fixture/history",
    repositoryId: projectId,
    defaultBranch: "main",
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId: me.workspace.id,
    projectId,
    type: "project",
    name: "History",
    creatorId: me.member.id,
  });
  for (const u of [me.member.id, other.member.id]) {
    await db.insert(projectMembers).values({
      projectId,
      userId: u,
      role: u === me.member.id ? "owner" : "member",
    });
    await db
      .insert(repositoryGrants)
      .values({ projectId, memberId: u, login: u, state: "granted" });
    await db.insert(channelMembers).values({ channelId, userId: u });
  }
  const [file, unattached] = [randomUUID(), randomUUID()];
  for (const id of [file, unattached])
    await get(owner, "attachment.upload", {
      id,
      name: "secret.txt",
      offset: 0,
      size: 1,
      data: "eA==",
    });
  const shared = await get(owner, "thread.create", {
    channelId,
    body: "History fixture issue",
  });
  const secret = await get(owner, "thread.create", {
    channelId,
    body: "Private history title",
    visibility: "private",
  });
  const reply = await get(owner, "thread.create", {
    channelId,
    parentThreadId: secret.id,
    visibility: "private",
    body: "[Secret](attachment://" + file + ")",
  });
  await db.insert(projectIssues).values({
    threadId: shared.id,
    projectId,
    number: 1,
    title: "History fixture issue",
    assigneeId: me.member.id,
  });
  await db.insert(projectPulls).values({
    threadId: secret.id,
    issueId: shared.id,
    projectId,
    number: 1,
    authorId: me.member.id,
    nodeId: "private-pull",
    title: "Private review",
    url: "https://fixture.invalid/1",
    state: "open",
    headSha: "a".repeat(40),
    headBranch: "review",
    baseBranch: "main",
    mergeability: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
  });
  const locations = [
    { kind: "project", id: projectId },
    { kind: "channel", id: channelId },
    { kind: "thread", id: secret.id, replyId: reply.id },
    { kind: "issue", id: shared.id },
    { kind: "pull-request", id: secret.id },
    { kind: "attachment", id: file },
    { kind: "attachment", id: unattached },
    { kind: "thread", id: absent },
    { kind: "pull-request", id: shared.id },
    { kind: "project-files", projectId, path: "" },
    { kind: "thread", id: shared.id, replyId: reply.id },
  ];
  const check = (who, values = locations) =>
    get(who, "navigation.checkLocations", { locations: values });
  const self = await get(owner, "dm.open", { memberId: me.member.id });
  const selfHistory = [{ kind: "channel", id: self.id }];
  assert.deepEqual(await check(owner, selfHistory), { readable: [true] });
  assert.deepEqual(await check(member, selfHistory), { readable: [false] });
  assert.deepEqual(await check(owner), {
    readable: [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      true,
      false,
    ],
  });
  assert.deepEqual(await check(member), {
    readable: [
      true,
      true,
      false,
      true,
      false,
      false,
      false,
      false,
      false,
      true,
      false,
    ],
  });
  const history = Array.from(
    { length: 1000 },
    (_, i) => locations[i % locations.length],
  );
  const large = await check(member, history);
  assert.deepEqual(
    large.readable,
    history.map((_, i) => [0, 1, 3, 9].includes(i % locations.length)),
  );
  await fails(
    member,
    "navigation.checkLocations",
    { locations: [...history, locations[0]] },
    "invalid_input",
  );
  await fails(
    member,
    "navigation.checkLocations",
    { locations: [{ kind: "local-agent-cached", id: secret.id }] },
    "invalid_input",
  );
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, other.member.id),
      ),
    );
  assert.deepEqual(await check(member), {
    readable: locations.map(() => false),
  });
}
