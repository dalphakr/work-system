import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { events } from "@work-system/db/schema/account";
import { githubWebhookDeliveries } from "@work-system/db/schema/github-webhooks";
import {
  projectIssues,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { desc, eq } from "drizzle-orm";

export async function exerciseInstallationLifecycle({
  t,
  db,
  projectId,
  owner,
  member,
  installation,
  repositories,
  status,
  deliver,
}) {
  const ref = { projectId };
  const [issue] = await db
    .select({ threadId: projectIssues.threadId })
    .from(projectIssues)
    .where(eq(projectIssues.projectId, projectId));
  const grants = () =>
    db
      .select()
      .from(repositoryGrants)
      .orderBy(repositoryGrants.projectId, repositoryGrants.memberId);
  const originalGrants = await grants();
  const snapshots = () =>
    db
      .select({
        projectId: projects.id,
        name: projects.repository,
        installed: projects.repositoryInstalled,
      })
      .from(projects)
      .orderBy(projects.id);
  const original = await snapshots();
  assert.equal(original.length, 2);
  assert.ok(original.every((r) => r.installed === true));
  const count = () => db.$count(events, eq(events.type, "projects.updated"));
  const before = await count();
  const [latest] = await db
    .select({ cursor: events.sequence })
    .from(events)
    .orderBy(desc(events.sequence))
    .limit(1);
  const listeners = await Promise.all(
    [owner, member].map(async (screen) => {
      const socket = screen.openEvents(latest.cursor);
      t.after(() => socket.terminate());
      const received = [];
      socket.on("message", (raw) => received.push(JSON.parse(raw)));
      await once(socket, "open", { signal: AbortSignal.timeout(5000) });
      return async (sequence) => {
        const deadline = AbortSignal.timeout(5000);
        while (!received.some((event) => event.sequence === sequence))
          await once(socket, "message", { signal: deadline });
        return received.find((event) => event.sequence === sequence);
      };
    }),
  );
  const receipt = (id) =>
    db.$count(
      githubWebhookDeliveries,
      eq(githubWebhookDeliveries.deliveryId, id),
    );
  const send = (
    action,
    {
      id = randomUUID(),
      expected = 204,
      installationId = 702,
      appId = 701,
    } = {},
  ) =>
    deliver(expected, {
      id,
      event: "installation",
      payload: { action, installation: { id: installationId, app_id: appId } },
    });
  const stored = async (installed, eventCount) => {
    assert.deepEqual(
      await snapshots(),
      original.map((row) => ({ ...row, installed })),
    );
    assert.equal(await count(), before + eventCount);
    assert.deepEqual(await grants(), originalGrants);
  };
  const screens = async (accessible) => {
    for (const screen of [owner, member]) {
      assert.deepEqual(await screen("projects.github.checkRepository", ref), {
        accessible,
      });
      assert.equal((await screen("projects.get", ref)).access, "granted");
      assert.equal(
        (await screen("projects.issue.get", issue)).threadId,
        issue.threadId,
      );
      const { thread } = await screen("thread.get", issue);
      assert.equal(
        (await screen("channel.get", { channelId: thread.channelId }))
          .projectId,
        projectId,
      );
    }
  };
  const notifications = async () => {
    const rows = await db
      .select()
      .from(events)
      .where(eq(events.type, "projects.updated"))
      .orderBy(events.sequence);
    assert.deepEqual(
      rows
        .slice(-2)
        .map((row) => row.payload.projectId)
        .sort(),
      original.map((row) => row.projectId),
    );
    const event = rows
      .slice(-2)
      .find((row) => row.payload.projectId === projectId);
    for (const listen of listeners) {
      const update = await listen(event.sequence);
      assert.deepEqual(update, {
        sequence: event.sequence,
        type: "projects.updated",
        payload: ref,
      });
    }
  };

  installation.suspended = true;
  const suspended = randomUUID();
  await send("suspend", { id: suspended, installationId: 707 });
  await send("deleted", { id: suspended, appId: 707 });
  assert.equal(await receipt(suspended), 0);
  await Promise.all([
    send("suspend", { id: suspended }),
    send("suspend", { id: suspended }),
  ]);
  await screens(false);
  await stored(false, 2);
  await notifications();
  await status(false);
  assert.equal(await receipt(suspended), 1);
  await send("unsuspend"); // A late event arrives while GitHub still reports suspension.
  await stored(false, 2);
  await status(false);

  installation.suspended = false;
  repositories.unavailable = true;
  const restored = randomUUID();
  await send("unsuspend", { id: restored, expected: 502 });
  await stored(false, 2); // Page one contained the second project; its change also rolls back.
  assert.equal(await receipt(restored), 0);
  repositories.unavailable = false;
  await send("unsuspend", { id: restored });
  assert.equal(await receipt(restored), 1);
  await stored(true, 4);
  await notifications();
  await screens(true);
  await send("suspend");
  await send("deleted");
  await stored(true, 4);
  await status(true);

  const deletion = randomUUID();
  installation.status = 503;
  await send("deleted", { id: deletion, expected: 502 });
  await stored(true, 4);
  assert.equal(await receipt(deletion), 0);
  installation.status = 200;
  installation.id = 707;
  await send("deleted", { id: deletion, expected: 502 });
  installation.id = 702;
  installation.status = 404;
  installation.authenticatedAppId = 707;
  await send("deleted", { id: deletion, expected: 502 });
  await stored(true, 4);
  assert.equal(await receipt(deletion), 0);
  installation.authenticatedAppId = 701;
  await send("deleted", { id: deletion });
  await send("deleted", { id: deletion });
  await send("suspend");
  await stored(false, 6);
  await notifications();
  await screens(false);
  await status(false);
  assert.equal(await receipt(deletion), 1);
}
