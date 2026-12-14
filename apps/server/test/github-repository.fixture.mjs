import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { events } from "@work-system/db/schema/account";
import { githubWebhookDeliveries } from "@work-system/db/schema/github-webhooks";
import { projectIssues, projects } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";

const original = "fixture-org/repo";
const renamed = "fixture-org/renamed";
const transferred = "other-org/renamed";

export function repositoryFixture() {
  // A different repository has taken the old name. The linked ID is on page two.
  const firstPage = [
    { id: 704, full_name: original },
    ...Array.from({ length: 99 }, (_, i) => ({
      id: 1000 + i,
      full_name: "fixture-org/other-" + i,
    })),
  ];
  const upstream = {
    active: false,
    name: renamed,
    unavailable: false,
    pages: [],
    response(method, url) {
      if (
        !upstream.active ||
        method !== "GET" ||
        url.pathname !== "/installation/repositories"
      )
        return;
      const page = Number(url.searchParams.get("page") ?? 1);
      upstream.pages.push(page);
      if (page === 2 && upstream.unavailable)
        return { status: 503, value: { message: "Temporarily unavailable" } };
      const repos = [...firstPage];
      if (upstream.name) repos.push({ id: 703, full_name: upstream.name });
      // A successful absence must also be established beyond page one.
      repos.push({ id: 9999, full_name: "other-org/unrelated" });
      return {
        value: {
          total_count: repos.length,
          repositories: repos.slice((page - 1) * 100, page * 100),
        },
      };
    },
  };
  return upstream;
}

export async function exerciseRepositoryUpdates({
  db,
  projectId,
  owner,
  member,
  upstream,
  deliver,
}) {
  const ref = { projectId };
  const [issue] = await db
    .select({ threadId: projectIssues.threadId })
    .from(projectIssues)
    .where(eq(projectIssues.projectId, projectId))
    .limit(1);
  assert.ok(issue);
  const checkProject = async (expectedName, accessible) => {
    const [row] = await db
      .select({ repositoryId: projects.repositoryId })
      .from(projects)
      .where(eq(projects.id, projectId));
    assert.equal(row.repositoryId, "703");
    for (const command of [owner, member]) {
      const project = await command("projects.get", ref);
      assert.equal(project.id, projectId);
      assert.equal(project.repository, expectedName);
      assert.equal(project.access, "granted");
      assert.equal(project.archived, false);
      if (accessible !== undefined)
        assert.equal(
          (await command("projects.github.checkRepository", ref)).accessible,
          accessible,
        );
    }
  };
  const send = (
    action,
    {
      expected = 204,
      installationId = 702,
      repositoryId = 703,
      id = randomUUID(),
    } = {},
  ) =>
    deliver(expected, {
      event: "repository",
      id,
      payload: {
        action,
        installation: { id: installationId },
        repository: { id: repositoryId, full_name: original },
        changes: { repository: { name: { from: "stale-name" } } },
      },
    });
  const receipts = (id) =>
    db.$count(
      githubWebhookDeliveries,
      eq(githubWebhookDeliveries.deliveryId, id),
    );
  const updates = () => db.$count(events, eq(events.type, "projects.updated"));
  const initial = await updates();
  upstream.active = true;
  const ignored = randomUUID();
  await send("renamed", { installationId: 709, id: ignored, expected: 401 });
  await send("renamed", { repositoryId: 704, id: ignored });
  assert.equal(await receipts(ignored), 0);
  assert.deepEqual(upstream.pages, []);
  await checkProject(original);

  const rename = randomUUID();
  await Promise.all([
    send("renamed", { id: rename }),
    send("renamed", { id: rename }),
  ]);
  assert.equal(await receipts(rename), 1);
  assert.deepEqual(upstream.pages, [1, 2]);
  await checkProject(renamed, true);
  assert.equal(await updates(), initial + 1);

  upstream.name = transferred;
  await send("renamed", { id: rename });
  await checkProject(renamed);
  const retry = randomUUID();
  upstream.unavailable = true;
  await send("transferred", { expected: 502, id: retry });
  assert.equal(await receipts(retry), 0);
  assert.equal(await updates(), initial + 1);
  await checkProject(renamed);
  upstream.unavailable = false;
  await send("transferred", { id: retry });
  await send("deleted"); // Late delivery. GitHub still includes the transferred repository.
  assert.equal(await receipts(retry), 1);
  assert.equal(await updates(), initial + 2);
  await checkProject(transferred, true);

  upstream.name = null;
  const deletion = randomUUID();
  await send("deleted", { id: deletion });
  await send("deleted", { id: deletion });
  await send("transferred"); // New delivery ID, same confirmed absence.
  assert.equal(await receipts(deletion), 1);
  assert.equal(await updates(), initial + 3);
  await checkProject(transferred, false);
  for (const command of [owner, member]) {
    const visible = await command("projects.issue.get", issue);
    assert.equal(visible.threadId, issue.threadId);
    assert.equal(visible.projectId, projectId);
    const { thread } = await command("thread.get", issue);
    assert.equal(thread.id, visible.threadId);
    const channel = await command("channel.get", {
      channelId: thread.channelId,
    });
    assert.equal(channel.projectId, projectId);
  }
  upstream.name = transferred;
  await send("deleted"); // Access was restored before this old event arrived.
  await checkProject(transferred, true);
  assert.equal(await updates(), initial + 4);
}
