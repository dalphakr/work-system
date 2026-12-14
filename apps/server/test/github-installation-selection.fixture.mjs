import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { events, workspaces } from "@work-system/db/schema/account";
import { githubWebhookDeliveries } from "@work-system/db/schema/github-webhooks";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";

export async function exerciseInstallationSelection({
  db,
  projectId,
  workspaceId,
  ownerId,
  owner,
  member,
  upstream,
  status,
  deliver,
}) {
  const original = upstream.name;
  const ref = { projectId };
  const secondId = "00000000-0000-4000-8000-000000000001";
  await db.insert(projects).values({
    id: secondId,
    workspaceId,
    name: "Second",
    identifier: "SCND",
    repositoryId: "704",
    repository: "old-org/second",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId: secondId, userId: ownerId, role: "owner" });
  const send = (
    action,
    {
      added = [],
      removed = [],
      selection = "selected",
      id = randomUUID(),
      expected = 204,
      appId = 701,
      installationId = 702,
    } = {},
  ) =>
    deliver(expected, {
      event: "installation_repositories",
      id,
      payload: {
        action,
        installation: { id: installationId, app_id: appId },
        repository_selection: selection,
        repositories_added: added.map((id) => ({ id })),
        repositories_removed: removed.map((id) => ({ id })),
      },
    });
  const receipt = (id) =>
    db.$count(
      githubWebhookDeliveries,
      eq(githubWebhookDeliveries.deliveryId, id),
    );
  const updated = () => db.$count(events, eq(events.type, "projects.updated"));
  const observation = async (id) => {
    const [observed] = await db
      .select({
        name: projects.repository,
        installed: projects.repositoryInstalled,
      })
      .from(projects)
      .where(eq(projects.id, id));
    return observed;
  };
  const views = async (accessible) => {
    for (const command of [owner, member]) {
      assert.deepEqual(await command("projects.github.checkRepository", ref), {
        accessible,
      });
      assert.equal((await command("projects.get", ref)).access, "granted");
    }
  };
  const before = await updated();
  upstream.name = null;
  const removal = randomUUID();
  const [workspace] = await db
    .select({ cursor: workspaces.sequence })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const remove = () =>
    send("removed", { removed: [703, 703, 9876], id: removal });
  const [ownerEvent, memberEvent] = await Promise.all([
    owner.nextEvent(workspace.cursor),
    member.nextEvent(workspace.cursor),
    remove(),
    remove(),
  ]);
  assert.deepEqual(ownerEvent, memberEvent);
  assert.equal(ownerEvent.type, "projects.updated");
  assert.deepEqual(ownerEvent.payload, ref);
  await views(false);
  assert.deepEqual(await observation(projectId), {
    name: original,
    installed: false,
  });
  assert.equal(await updated(), before + 1);
  assert.equal(await receipt(removal), 1);
  await status(true);

  const pages = upstream.pages.length;
  const unrelated = randomUUID();
  await send("added", { added: [9876], id: unrelated });
  await send("added", {
    added: [703],
    id: unrelated,
    appId: 707,
    expected: 401,
  });
  await send("added", {
    added: [703],
    id: unrelated,
    installationId: 707,
    expected: 401,
  });
  assert.equal(await receipt(unrelated), 0);
  assert.equal(upstream.pages.length, pages);
  const secondBefore = { name: "old-org/second", installed: null };
  assert.deepEqual(await observation(secondId), secondBefore);

  upstream.name = original;
  upstream.unavailable = true;
  const batch = randomUUID();
  await send("added", { added: [704, 703], id: batch, expected: 502 });
  assert.equal(await receipt(batch), 0);
  assert.equal(await updated(), before + 1);
  assert.deepEqual(await observation(secondId), secondBefore);
  assert.deepEqual(await observation(projectId), {
    name: original,
    installed: false,
  });
  await status(false);
  upstream.unavailable = false;
  await send("added", { added: [704, 703], id: batch });
  assert.equal(await receipt(batch), 1);
  await views(true);
  assert.deepEqual(await observation(secondId), {
    name: "fixture-org/repo",
    installed: true,
  });
  await send("removed", { removed: [703] }); // Late hint after access returned.
  assert.equal(await updated(), before + 3);
  await status(true);

  // GitHub can omit the removed IDs when changing from all to selected.
  upstream.name = null;
  await send("removed");
  await views(false);
  assert.equal(await updated(), before + 4);
  upstream.name = original;
  await send("added", { selection: "all" });
  await views(true);
  assert.equal(await updated(), before + 5);
}
