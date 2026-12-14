import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { user } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import { projectIssues, projectMembers } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { indexThreadBody } from "../src/thread-body-parts.ts";

// Use the same guarded physical database, accounts and private project as the
// original row page. Membership was revoked immediately before this fixture.
export async function exerciseRowReferences({
  db,
  pg,
  rdb,
  a,
  b,
  rows,
  compareThreadCounts,
  privateId,
}) {
  const channelId = randomUUID(),
    root = randomUUID(),
    child = randomUUID(),
    secret = randomUUID();
  await db
    .update(user)
    .set({ image: "/avatars/alice.png" })
    .where(eq(user.id, a.id));
  await db.insert(channels).values({
    id: channelId,
    workspaceId: rdb,
    type: "project",
    name: "Protected",
    projectId: privateId,
    creatorId: a.id,
  });
  await db.insert(threads).values([
    {
      id: secret,
      rootId: secret,
      path: [],
      channelId,
      body: "Secret",
      isPrivate: true,
      authorId: a.id,
    },
    {
      id: root,
      isPrivate: false,
      rootId: root,
      path: [],
      channelId,
      body: `Public [secret title](thread://${secret})\n\nSecond paragraph`,
      authorId: a.id,
    },
    {
      id: child,
      isPrivate: false,
      rootId: root,
      parentThreadId: root,
      path: [root],
      channelId,
      body: "Still visible",
      authorId: a.id,
    },
  ]);
  await db.transaction((tx) =>
    indexThreadBody(
      tx,
      root,
      `Public [secret title](thread://${secret})\n\nSecond paragraph`,
    ),
  );
  await db.insert(projectIssues).values({
    threadId: root,
    projectId: privateId,
    number: 2,
    title: "Account issue",
  });
  await pg`create table public.ref_page(n int primary key,m text references work_system_ref.members(id) on delete set null,
   p text references work_system_ref.projects(id) on delete set null,c text references work_system_ref.channels(id) on delete set null,
   t text references work_system_ref.threads(id) on delete set null,i text references work_system_ref.issues(id) on delete set null)`;
  await pg`insert into public.ref_page select n,${a.id},${privateId},${channelId},${root},${root} from generate_series(1,2) n`;
  const read = async (who, n) =>
    (
      await rows(who, "ref_page", {
        filters: [{ column: "n", operator: "=", value: String(n) }],
      })
    ).rows;
  await compareThreadCounts();
  const issue = (who) =>
    rows(who, "issues", {
      schema: "work_system",
      filters: [{ column: "id", operator: "=", value: root }],
    });
  assert.equal((await issue(b)).row_count, 0);
  const [before] = await read(b, 1);
  assert.equal(before.references.m.avatarSrc, "/avatars/alice.png");
  assert.equal(before.references.m.label, "row-owner");
  for (const col of ["p", "c", "t", "i"])
    assert.deepEqual(before.references[col], { state: "restricted" });
  assert.equal(before.values.t, root);
  const [own] = await read(a, 1);
  assert.deepEqual(own.references.t, {
    state: "visible",
    id: root,
    kind: "thread",
    label: "Public secret title",
  });
  assert.equal(own.references.c.label, "Protected");
  assert.equal(own.references.p.label, "Alice only");
  assert.equal(own.references.i.label, "ROWPAGE-002 Account issue");
  const [
    {
      values: { key, title },
    },
  ] = (await issue(a)).rows;
  assert.equal(own.references.i.label, `${key} ${title}`);
  await db
    .insert(projectMembers)
    .values({ projectId: privateId, userId: b.id, role: "member" });
  await compareThreadCounts();
  const [shared] = await read(b, 2);
  assert.deepEqual(shared.references.t, {
    state: "visible",
    kind: "thread",
    id: root,
    label: "Public Private conversation",
  });
  assert.deepEqual(shared.references.i, own.references.i);
  assert.equal((await issue(b)).rows[0].values.id, shared.references.i.id);
  await db
    .update(threads)
    .set({ deletedAt: new Date().toISOString() })
    .where(eq(threads.id, root));
  assert.deepEqual((await read(b, 2))[0].references.t, { state: "deleted" });
  await db.delete(projectMembers).where(eq(projectMembers.userId, b.id));
  assert.deepEqual((await read(b, 1))[0].references.t, { state: "restricted" });
  await db.delete(projectIssues).where(eq(projectIssues.threadId, root));
  await compareThreadCounts();
  assert.equal((await issue(b)).row_count, 0);
  const [pending] = await read(a, 1);
  assert.equal(pending.values.i, root);
  assert.deepEqual(pending.references.i, { state: "restricted" });
  assert.ok(
    await pg`select work_system_internal.cleanup_next_reference_anchor()`,
  );
  const [cleaned] = await read(a, 1);
  assert.equal(cleaned.values.i, null);
  assert.equal(cleaned.references.i, undefined);
}
