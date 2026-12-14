import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { events } from "@work-system/db/schema/account";
import {
  githubAccounts,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";

const ownerId = 8501,
  readerId = 8502;
const repo = "fixture-org/repo";
const ownerLogin = "fixture-owner",
  readerLogin = "fixture-reader";

export function collaboratorFixture() {
  const fixture = {
    included: true,
    permission: "write",
    reads: [],
    invitations: 0,
    response(method, path) {
      if (method === "GET" && path === "/installation/repositories") {
        const repositories = fixture.included
          ? [{ id: 703, full_name: repo }]
          : [];
        return { value: { repositories, total_count: repositories.length } };
      }
      if (method === "GET" && path === `/repos/${repo}/invitations`)
        return { value: [] };
      if (
        method === "PUT" &&
        path === `/repos/${repo}/collaborators/${readerLogin}`
      ) {
        fixture.invitations++;
        return { status: 201, value: { id: 42 } };
      }
      for (const [id, login] of [
        [readerId, readerLogin],
        [ownerId, ownerLogin],
      ]) {
        if (method === "GET" && path === `/user/${id}`)
          return { value: { id, login } };
        if (
          method === "GET" &&
          path === `/repos/${repo}/collaborators/${login}/permission`
        ) {
          fixture.reads.push(login);
          if (
            !fixture.included ||
            (login === readerLogin && fixture.permission === "none")
          )
            return { status: 404, value: {} };
          if (login === readerLogin && fixture.permission === "denied")
            return { status: 403, value: {} };
          return {
            value: {
              permission: login === ownerLogin ? "admin" : fixture.permission,
              user: { id, login },
            },
          };
        }
      }
    },
  };
  return fixture;
}

export async function exerciseMemberUpdates({
  db,
  workspaceId,
  projectId,
  owner,
  reader,
  ownerCommand,
  readerCommand,
  deliver,
  upstream,
}) {
  await db
    .insert(projectMembers)
    .values({ projectId, userId: reader, role: "member" });
  for (const [memberId, githubId, login] of [
    [owner, ownerId, ownerLogin],
    [reader, readerId, readerLogin],
  ]) {
    await db.insert(githubAccounts).values({
      workspaceId,
      memberId,
      githubId: String(githubId),
      login,
      token: "fixture",
    });
    await db
      .insert(repositoryGrants)
      .values({ projectId, memberId, login, state: "granted" });
  }
  const ref = { projectId };
  const send = (
    action,
    { target = readerId, repository = 703, id = randomUUID() } = {},
  ) =>
    deliver(204, {
      event: "member",
      id,
      payload: {
        action,
        installation: { id: 702 },
        repository: { id: repository },
        member: { id: target, login: ownerLogin },
        sender: { id: ownerId, login: ownerLogin },
        changes: { permission: { from: "admin", to: "none" } },
      },
    });
  const observed = async (state, total) => {
    assert.equal((await readerCommand("projects.get", ref)).access, state);
    assert.equal((await ownerCommand("projects.get", ref)).access, "granted");
    const rows = await db
      .select({ payload: events.payload, audience: events.audience })
      .from(events)
      .where(eq(events.type, "projects.repositoryAccessChanged"));
    assert.equal(rows.length, total);
    for (const row of rows) {
      assert.deepEqual(row.payload, ref);
      assert.deepEqual(row.audience, { type: "project", id: projectId });
    }
  };
  await deliver(400, {
    event: "member",
    payload: {
      action: "removed",
      installation: { id: 702 },
      repository: { id: 703 },
      member: { login: readerLogin },
      sender: { id: readerId },
    },
  });
  upstream.permission = "none";
  await send("removed", { target: 99999 });
  await send("removed", { repository: 704 });
  await observed("granted", 0);
  assert.deepEqual(upstream.reads, []);
  const id = randomUUID();
  await Promise.all([send("removed", { id }), send("removed", { id })]);
  await observed("pending", 1);
  assert.equal(upstream.invitations, 1);
  assert.deepEqual(upstream.reads, [readerLogin]);
  upstream.permission = "write";
  await send("added", { id });
  await observed("pending", 1);
  await send("removed"); // Delayed removal arrives after GitHub restored the grant.
  await observed("granted", 2);
  await send("edited");
  await observed("granted", 2);
  upstream.included = false;
  upstream.permission = "denied";
  await send("removed");
  await observed("granted", 2);
  assert.equal(
    (await readerCommand("projects.github.checkRepository", ref)).accessible,
    false,
  );
  upstream.included = true;
  assert.equal(
    (await readerCommand("projects.github.checkRepository", ref)).accessible,
    true,
  );
  await send("added"); // The current personal permission lookup is forbidden.
  await observed("failed", 3);
  upstream.permission = "write";
  await send("edited");
  await observed("granted", 4);
  assert.ok(upstream.reads.every((login) => login === readerLogin));
  assert.equal(upstream.invitations, 1);
}
