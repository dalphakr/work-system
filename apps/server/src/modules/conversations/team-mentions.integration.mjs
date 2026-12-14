import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { notifications } from "@work-system/db/schema/conversations";
import { githubAccounts, githubApps } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

test("team mentions notify linked team members once and stay literal otherwise", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-team-mentions-"));
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Teams" })
    .returning();
  const registry = makeRegistry();
  async function member(name, githubId) {
    const id = randomUUID();
    await db.insert(user).values({ id, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id, workspaceId: workspace.id, role: "member" });
    if (githubId)
      await db.insert(githubAccounts).values({
        workspaceId: workspace.id,
        memberId: id,
        githubId,
        login: name,
        token: name,
      });
    const run = (command, input = {}) =>
      db.transaction((tx) =>
        registry.commands.get(command).run(
          input,
          context(tx, {
            workspaceId: workspace.id,
            memberId: id,
            role: "member",
          }),
        ),
      );
    return {
      id,
      run,
      notices: () => run("notification.list", {}),
    };
  }
  const author = await member("author", "200");
  const linked = await member("linked", "201");
  await member("unlinked");
  const direct = await member("direct", "203");
  const other = await member("other", "205");

  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  await db.insert(githubApps).values({
    workspaceId: workspace.id,
    appId: "1",
    clientId: "fixture",
    clientSecret: "fixture",
    privateKey,
    organization: "acme",
    installationId: "1",
    callback: "https://example.test/github/callback",
  });
  const teams = {
    design: { name: "Design", members: [200, 201, 203, 999] },
    ops: { name: "Ops", members: [201, 205] },
  };
  let teamListStatus = 200;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname } = new URL(url);
    const route = `${init.method} ${pathname}`;
    calls.push(route);
    if (route === "POST /app/installations/1/access_tokens")
      return Response.json({ token: "installation" });
    if (route === "GET /orgs/acme/teams")
      return Response.json(
        teamListStatus === 200
          ? Object.entries(teams).map(([slug, team]) => ({
              slug,
              name: team.name,
            }))
          : { message: "Resource not accessible by integration" },
        { status: teamListStatus },
      );
    const [, slug, list] =
      /^GET \/orgs\/acme\/teams\/([^/]+)(\/members)?$/.exec(route) ?? [];
    const team = teams[slug];
    if (!team) return Response.json({ message: "Not Found" }, { status: 404 });
    return Response.json(
      list
        ? team.members.map((id) => ({ id, login: `user${id}` }))
        : { slug, name: team.name },
    );
  });

  assert.deepEqual(
    await author.run("projects.github.teams", { query: "des" }),
    {
      teams: [{ organization: "acme", slug: "design", name: "Design" }],
      unavailable: [],
    },
  );

  const channel = await author.run("channel.create", { name: "Discussion" });
  const body = [
    "Hello @acme/design and @Acme/design again.",
    `[@direct](member://${direct.id}) also @types/node, @acme/missing,`,
    "`@acme/ops` and [@acme/ops](https://example.test).",
  ].join(" ");
  const post = await author.run("thread.create", {
    channelId: channel.id,
    body,
  });
  assert.deepEqual(post.teamMentions, [
    { organization: "acme", slug: "design" },
  ]);
  assert.equal(
    calls.filter((call) => call === "GET /orgs/acme/teams/ops").length,
    0,
    "Code and link text are not team mentions",
  );

  const [linkedNotice, ...linkedRest] = await linked.notices();
  assert.equal(linkedRest.length, 0);
  assert.deepEqual(linkedNotice.event, {
    type: "mention",
    location: "# Discussion",
    team: { organization: "acme", slug: "design" },
  });
  const directNotices = await direct.notices();
  assert.equal(directNotices.length, 1);
  assert.deepEqual(directNotices[0].event, {
    type: "mention",
    location: "# Discussion",
  });
  assert.equal((await other.notices()).length, 0);
  assert.equal((await author.notices()).length, 0);

  const designReads = calls.filter(
    (call) => call === "GET /orgs/acme/teams/design",
  ).length;
  await author.run("thread.update", {
    threadId: post.id,
    body: `${body} Looping in @acme/ops.`,
  });
  assert.equal(
    calls.filter((call) => call === "GET /orgs/acme/teams/design").length,
    designReads,
    "Recorded teams are not looked up again",
  );
  const otherNotices = await other.notices();
  assert.equal(otherNotices.length, 1);
  assert.deepEqual(otherNotices[0].event.team, {
    organization: "acme",
    slug: "ops",
  });
  assert.equal((await direct.notices()).length, 1);
  const { thread } = await linked.run("thread.get", { threadId: post.id });
  assert.deepEqual(thread.teamMentions.map((team) => team.slug).sort(), [
    "design",
    "ops",
  ]);

  const draft = await author.run("thread.create", {
    channelId: channel.id,
    body: "Draft for @acme/ops",
    visibility: "private",
  });
  assert.deepEqual(draft.teamMentions, [{ organization: "acme", slug: "ops" }]);
  assert.equal((await other.notices()).length, 1);
  await author.run("thread.publish", { threadId: draft.id });
  assert.equal((await other.notices()).length, 2);

  // B (linked) and C (other) both belong to ops. Only B joins the DMs.
  const pair = await author.run("dm.open", { memberId: linked.id });
  const group = await author.run("dm.createGroup", {
    memberIds: [linked.id, direct.id],
  });
  const self = await author.run("dm.open", { memberId: author.id });
  for (const [room, recipients] of [
    [channel, [linked.id, other.id]],
    [pair, [linked.id]],
    [group, [linked.id]],
    [self, []],
  ]) {
    const posted = await author.run("thread.create", {
      channelId: room.id,
      body: "For @acme/ops",
    });
    assert.deepEqual(posted.teamMentions, [
      { organization: "acme", slug: "ops" },
    ]);
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.threadId, posted.id));
    assert.deepEqual(
      rows
        .filter((row) => row.type === "mention")
        .map((row) => row.userId)
        .sort(),
      [...recipients].sort(),
    );
    if (room !== channel)
      assert.ok(rows.every((row) => row.userId !== other.id));
    if (room === self) assert.equal(rows.length, 0);
    for (const reader of [linked, other]) {
      const notices = (await reader.notices()).filter(
        (notice) => notice.thread.id === posted.id,
      );
      assert.deepEqual(
        notices.map((notice) => notice.event.team),
        recipients.includes(reader.id)
          ? [{ organization: "acme", slug: "ops" }]
          : [],
      );
    }
  }

  teamListStatus = 403;
  assert.deepEqual(await author.run("projects.github.teams", { query: "" }), {
    teams: [],
    unavailable: ["acme"],
  });
});
