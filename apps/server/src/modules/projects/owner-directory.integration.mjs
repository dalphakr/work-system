import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  githubApps,
  githubChallenges,
  projectAccessJobs,
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { settingsCommands } from "@work-system/protocol";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  fileCommands,
  githubCommands,
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { eq, sql } from "drizzle-orm";
import { agentCommands } from "../../agent-commands.ts";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerMembers } from "../account/members.ts";
import {
  ensureDefaultChannel,
  register as registerConversations,
} from "../conversations/index.ts";
import { register as registerProjects } from "./index.ts";
import { syncAccess } from "./membership.ts";

const profile = { id: 701, login: "workspace-owner" };
const missing = { code: "not_found", status: 404 };
const writeRequired = { code: "repository_write_required", status: 403 };
const identityError = { code: "github_identity_unverified", status: 502 };
const repositoryError = { code: "invalid_repository", status: 409 };
const exchange = "POST https://github.com/login/oauth/access_token";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "owner-directory-"));
  const { db, close } = await openDatabase(dir);
  const previousDir = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(async () => {
    if (previousDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previousDir;
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const registry = new Registry();
  registerMembers(registry);
  registerProjects(registry);
  registerConversations(registry);
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Project directory" })
    .returning();
  async function person(role, workspaceId = workspace.id) {
    const id = randomUUID();
    await db
      .insert(user)
      .values({ id, name: role, email: `${id}@example.test` });
    await db.insert(members).values({ id, workspaceId, role });
    return { memberId: id, workspaceId, role };
  }
  const owner = await person("owner");
  const creator = await person("member");
  async function link(actor, { id, login }) {
    await db.insert(githubAccounts).values({
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
      githubId: String(id),
      login,
      token: `fixture-${id}`,
    });
  }
  // Keep reconciliation possible so an accidental call to syncAccess is observable.
  await link(creator, { id: 702, login: "project-owner" });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await db.insert(githubApps).values({
    workspaceId: workspace.id,
    appId: "710",
    installationId: "711",
    organization: "fixture",
    clientId: "fixture",
    clientSecret: "fixture",
    callback: "https://example.test/github/callback",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  });

  let nextId = 800;
  async function project(
    identifier,
    visibility,
    archived = false,
    lead = creator,
  ) {
    const id = randomUUID();
    const repositoryId = ++nextId;
    const fields = {
      id,
      name: `Project ${identifier}`,
      identifier,
      repository: `fixture/${identifier.toLowerCase()}`,
      visibility,
      archived,
    };
    await db.insert(projects).values({
      ...fields,
      workspaceId: lead.workspaceId,
      repositoryId: String(repositoryId),
      defaultBranch: "main",
    });
    await db.insert(projectMembers).values({
      projectId: id,
      userId: lead.memberId,
      role: "owner",
    });
    const channel = await db.transaction((tx) =>
      ensureDefaultChannel(context(tx, lead), id),
    );
    const row = {
      ...fields,
      role: null,
      memberCount: 1,
      defaultChannelId:
        visibility === "public" && !archived ? channel.id : null,
    };
    return { row, ref: { projectId: id }, channelId: channel.id, repositoryId };
  }
  const run = (command, input = {}, actor = owner, extra = {}) =>
    db.transaction((tx) =>
      registry.commands.get(command.name).run(input, {
        ...context(tx, actor),
        ...extra,
      }),
    );
  const visible = (type, id) =>
    db.transaction((tx) => registry.visibility.get(type)(tx, owner, id));
  const directory = async (archived, actor, extra) =>
    (await run(projectCommands.directory, { archived }, actor, extra)).projects;

  const github = { user: profile, status: 200 };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const { origin, pathname } = new URL(url);
    const bearer = new Headers(init.headers).get("authorization");
    const route = `${init.method ?? "GET"} ${origin}${pathname}`;
    const asOwner =
      origin === "https://api.github.com" &&
      (init.method ?? "GET") === "GET" &&
      bearer === "Bearer fixture-701";
    calls.push(asOwner ? pathname : route);
    if (route === exchange)
      return Response.json({ access_token: "fixture-701" });
    if (pathname === "/user") return Response.json(github.user);
    if (pathname.startsWith("/repos/")) await github.beforeRepoResponse?.();
    return Response.json(github.repo ?? {}, { status: github.status });
  });
  function checkRequests(...paths) {
    // Check outside fetch because the server converts network exceptions to command errors.
    assert.deepEqual(calls.splice(0).sort(), paths.sort());
  }
  function upstream(p, permissions, overrides = {}) {
    github.repo = {
      id: p.repositoryId,
      full_name: p.row.repository,
      default_branch: "main",
      permissions,
      ...overrides,
    };
    return `/repos/${p.row.repository}`;
  }
  return {
    db,
    owner,
    creator,
    person,
    link,
    project,
    run,
    visible,
    directory,
    github,
    checkRequests,
    upstream,
  };
}

test("only a human workspace owner discovers unjoined private and archived projects without GitHub", async (t) => {
  const { db, owner, creator, person, project, run, directory, checkRequests } =
    await fixture(t);
  const admin = await person("admin");
  const member = await person("member");
  const privateProject = await project("PRIVATE", "private");
  const publicProject = await project("PUBLIC", "public");
  const archived = await project("ARCHIVE", "private", true);
  const oldPublic = await project("OLD", "public", true);
  const [other] = await db
    .insert(workspaces)
    .values({ name: "Other workspace", singleton: false })
    .returning();
  const foreignOwner = await person("owner", other.id);
  const foreign = await project("FOREIGN", "public", false, foreignOwner);
  await project("HIDDEN", "private", true, foreignOwner);

  assert.equal(projectCommands.directory.name, "projects.directory");
  assert.notEqual(projectCommands.directory.agentReadable, true);
  assert.equal(agentCommands.has(projectCommands.directory.name), false);
  assert.deepEqual(await directory(false), [
    privateProject.row,
    publicProject.row,
  ]);
  assert.deepEqual(await directory(true), [archived.row, oldPublic.row]);
  assert.deepEqual((await run(projectCommands.list)).projects, []);
  const { projects: browsable } = await run(projectCommands.browse, {
    archived: false,
  });
  assert.deepEqual(
    browsable.map((p) => p.id),
    [publicProject.row.id],
  );
  assert.equal(browsable[0].defaultBranch, "main");
  assert.equal(browsable[0].access, "unlinked");
  assert.deepEqual(
    (await run(projectCommands.browse, { archived: true })).projects,
    [],
  );

  for (const [actor, extra] of [
    [admin],
    [member],
    [{ ...owner, agentId: randomUUID() }],
    [{ ...owner, runId: randomUUID() }],
    [owner, { onBehalfOfCloudAgent: { id: randomUUID(), alias: "Agent" } }],
    [
      owner,
      {
        authenticatedMentionAgent: {
          ...owner,
          agentId: randomUUID(),
          name: "Agent",
        },
      },
    ],
    [
      owner,
      {
        approvedAction: {
          command: "projects.join",
          callId: randomUUID(),
          effect: {},
        },
      },
    ],
  ]) {
    assert.deepEqual(await directory(false, actor, extra), [publicProject.row]);
    assert.deepEqual(await directory(true, actor, extra), []);
    await assert.rejects(
      run(managementCommands.join, privateProject.ref, actor, extra),
      missing,
    );
  }
  for (const p of [privateProject, publicProject]) {
    await assert.rejects(run(managementCommands.join, p.ref), {
      code: "github_account_missing",
      status: 409,
    });
  }
  for (const p of [archived, oldPublic, foreign]) {
    await assert.rejects(run(projectCommands.get, p.ref), missing);
    await assert.rejects(
      run(managementCommands.join, p.ref),
      p === foreign ? missing : { status: 403 },
    );
  }
  assert.equal((await directory(false, creator))[0].role, "owner");
  assert.equal(
    await db.$count(projectMembers, eq(projectMembers.userId, owner.memberId)),
    0,
  );
  // An existing member can still repeat Join without a linked account or a role change.
  await db.insert(projectMembers).values({
    ...privateProject.ref,
    userId: owner.memberId,
    role: "admin",
  });
  assert.equal(
    (await run(managementCommands.join, privateProject.ref)).role,
    "admin",
  );
  assert.equal(await db.$count(events), 0);
  assert.equal(await db.$count(repositoryGrants), 0);
  assert.equal(await db.$count(projectAccessJobs), 0);
  checkRequests();
});

test("a directory-only count does not disclose the projects of a deactivated account", async (t) => {
  const { db, creator, project, directory } = await fixture(t);
  const hidden = await project("HIDDEN", "private");
  const visible = await project("VISIBLE", "public");
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, creator.memberId));
  const counts = new Map(
    (await directory(false)).map((row) => [row.id, row.memberCount]),
  );
  assert.equal(counts.get(hidden.row.id), 1);
  assert.equal(counts.get(visible.row.id), 0);
});

test("a verified public join repairs only a legacy project with no active participants", async (t) => {
  const {
    db,
    creator,
    owner,
    person,
    project,
    run,
    link,
    upstream,
    checkRequests,
  } = await fixture(t);
  const p = await project("LEGACY", "public");
  const empty = await project("EMPTY", "public");
  const other = await person("member");
  await db.insert(projectMembers).values({
    ...p.ref,
    userId: other.memberId,
    role: "member",
  });
  await link(owner, profile);
  await db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, creator.memberId));
  const path = upstream(p, { push: true });
  const joined = await run(managementCommands.join, p.ref);
  assert.equal(joined.role, "member");
  assert.equal(joined.access, "granted");
  assert.equal(
    await db.$count(events, eq(events.type, "projects.ownerChanged")),
    0,
  );
  checkRequests("/user", path);
  const emptyPath = upstream(empty, { push: true });
  assert.equal((await run(managementCommands.join, empty.ref)).role, "owner");
  assert.equal(
    await db.$count(events, eq(events.type, "projects.ownerChanged")),
    1,
  );
  checkRequests("/user", emptyPath);
  const target = { memberId: creator.memberId };
  const result = await run(settingsCommands.deactivationPlan, target);
  assert.deepEqual(
    result.projects[0].candidates.map((m) => m.id).sort(),
    [other.memberId, owner.memberId].sort(),
  );
  const repaired = await run(settingsCommands.deactivate, {
    ...target,
    expectedActive: false,
    projectOwners: [{ ...p.ref, memberId: owner.memberId }],
  });
  assert.equal(repaired.active, false);
  assert.equal((await run(projectCommands.get, p.ref)).role, "owner");
  checkRequests();
});

test("PJ-10 owner join fails closed on missing push, stale grants and unverified identities", async (t) => {
  const {
    db,
    owner,
    creator,
    project,
    run,
    link,
    github,
    upstream,
    directory,
    checkRequests,
  } = await fixture(t);
  await link(owner, profile);
  const privateProject = await project("PRIVATE", "private");
  const publicProject = await project("PUBLIC", "public");
  await db.insert(repositoryGrants).values({
    projectId: publicProject.row.id,
    memberId: owner.memberId,
    login: profile.login,
    state: "granted",
  });
  const original = await db.select().from(repositoryGrants);
  async function denied(p, error, ...paths) {
    await assert.rejects(run(managementCommands.join, p.ref), error);
    checkRequests("/user", ...paths);
    assert.equal(
      await db.$count(
        projectMembers,
        eq(projectMembers.userId, owner.memberId),
      ),
      0,
    );
    assert.deepEqual(await db.select().from(repositoryGrants), original);
    assert.equal(await db.$count(projectAccessJobs), 0);
    assert.equal(await db.$count(events), 0);
  }
  for (const p of [privateProject, publicProject]) {
    await t.test(
      `${p.row.visibility} requires an explicit push permission`,
      async () => {
        for (const permissions of [
          { pull: true, push: false },
          { push: false, upload: true, admin: true, maintain: true },
          { pull: false },
          undefined,
        ]) {
          const path = upstream(p, permissions, { role_name: "admin" });
          await denied(p, writeRequired, path);
        }
      },
    );
  }
  await t.test(
    "repository errors leave the directory readable and the stale grant unchanged",
    async () => {
      const path = upstream(publicProject, { push: true });
      for (const [status, error] of [
        [403, { code: "github_error", status: 403 }],
        [404, writeRequired],
        [503, { code: "github_unreachable", status: 502 }],
      ]) {
        github.status = status;
        await denied(publicProject, error, path);
        assert.deepEqual(await directory(false), [
          privateProject.row,
          publicProject.row,
        ]);
        checkRequests();
      }
      github.status = 200;
    },
  );
  await t.test(
    "a different repository at the same path or a different full name cannot authorize joining",
    async () => {
      for (const replacement of [{ id: 999 }, { full_name: "other/renamed" }]) {
        const path = upstream(privateProject, { push: true }, replacement);
        await denied(privateProject, repositoryError, path);
      }
    },
  );
  await t.test(
    "a reused login or an incomplete profile cannot authorize joining",
    async () => {
      const path = upstream(privateProject, { push: true });
      github.user = { ...profile, id: 999 };
      await denied(privateProject, identityError, path);
      github.user = { id: profile.id };
      await denied(privateProject, identityError);
      github.user = profile;
    },
  );
  await t.test(
    "a public project becoming private during verification invalidates the result",
    async () => {
      const path = upstream(publicProject, { push: true });
      github.beforeRepoResponse = () =>
        db
          .update(projects)
          .set({ visibility: "private" })
          .where(eq(projects.id, publicProject.row.id));
      await denied(publicProject, { code: "conflict", status: 409 }, path);
      github.beforeRepoResponse = undefined;
    },
  );
  await t.test(
    "a transfer during the permission check rolls back membership, grants and events",
    async () => {
      const path = upstream(privateProject, { push: true });
      // Commit on another connection before returning the successful GitHub response.
      github.beforeRepoResponse = () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`set local lock_timeout = '3s'`);
          await tx
            .select()
            .from(workspaces)
            .where(eq(workspaces.id, owner.workspaceId))
            .for("update");
          await tx
            .update(members)
            .set({ role: "admin" })
            .where(eq(members.id, owner.memberId));
          await tx
            .update(members)
            .set({ role: "owner" })
            .where(eq(members.id, creator.memberId));
        });
      await denied(privateProject, { code: "forbidden", status: 403 }, path);
      const [former] = await db
        .select()
        .from(members)
        .where(eq(members.id, owner.memberId));
      assert.equal(former.role, "admin");
      assert.deepEqual(await directory(false, owner), []);
      const next = await project("LATER", "public", false, owner);
      await assert.rejects(
        run(managementCommands.join, next.ref, { ...creator, role: "member" }),
        { code: "forbidden", status: 403 },
      );
      checkRequests();
    },
  );
});

test("an outstanding revocation cannot be reassigned to a different GitHub login", async (t) => {
  const { db, owner, link, project, run, upstream, checkRequests } =
    await fixture(t);
  const p = await project("MOVED", "private");
  await link(owner, profile);
  const oldGrant = {
    ...p.ref,
    memberId: owner.memberId,
    login: "previous-account",
    managed: true,
    state: "revoke",
    previous: "pull",
  };
  await db.insert(repositoryGrants).values(oldGrant);
  const path = upstream(p, { push: true });
  await assert.rejects(run(managementCommands.join, p.ref), {
    code: "conflict",
    status: 409,
  });
  checkRequests("/user", path);
  const [grant] = await db.select().from(repositoryGrants);
  assert.equal(grant.state, "revoke");
  assert.equal(grant.login, "previous-account");
  assert.equal(
    await db.$count(projectMembers, eq(projectMembers.userId, owner.memberId)),
    0,
  );
});

test("PJ-10 connecting and reconciling skip an unjoined owner of public projects without changing existing grants", async (t) => {
  const { db, owner, creator, project, run, checkRequests } = await fixture(t);
  const existing = await project("PRIOR", "public");
  await project("NEW", "public");
  // Leave only the workspace owner linked, so even a bulk poll has no other accounts to check.
  await db
    .delete(githubAccounts)
    .where(eq(githubAccounts.memberId, creator.memberId));
  await db.insert(repositoryGrants).values({
    ...existing.ref,
    memberId: owner.memberId,
    login: profile.login,
    state: "granted",
    managed: true,
    verifiedPrior: true,
    previous: "pull",
  });
  const original = await db.select().from(repositoryGrants);
  const state = randomUUID();
  await db.insert(githubChallenges).values({
    state,
    workspaceId: owner.workspaceId,
    memberId: owner.memberId,
    callback: "https://example.test/github/callback",
    verifier: "fixture",
    expiresAt: new Date(Date.now() + 60_000),
  });
  assert.deepEqual(
    await run(githubCommands.connect, { state, code: "fixture" }),
    {
      login: profile.login,
    },
  );
  checkRequests(exchange, "/user");
  assert.equal(
    await db.$count(
      githubAccounts,
      eq(githubAccounts.memberId, owner.memberId),
    ),
    1,
  );
  const poller = { ...owner, role: "member" };
  for (const p of await db.select().from(projects)) {
    for (const target of [
      owner.memberId,
      { githubMemberId: String(profile.id) },
      undefined,
    ]) {
      await db.transaction((tx) =>
        syncAccess(context(tx, poller), p, undefined, false, target),
      );
      checkRequests();
      assert.deepEqual(await db.select().from(repositoryGrants), original);
    }
  }
  assert.equal(
    await db.$count(projectMembers, eq(projectMembers.userId, owner.memberId)),
    0,
  );
  assert.equal(await db.$count(projectAccessJobs), 0);
  assert.equal(
    await db.$count(
      events,
      eq(events.type, "projects.repositoryAccessChanged"),
    ),
    0,
  );
});

test("PJ-10 existing write, maintain and admin access join as an ordinary member exactly once", async (t) => {
  const {
    db,
    owner,
    creator,
    project,
    run,
    link,
    github,
    upstream,
    visible,
    directory,
    checkRequests,
  } = await fixture(t);
  await link(owner, profile);
  for (const [role, visibility] of [
    ["write", "private"],
    ["maintain", "private"],
    ["admin", "public"],
  ]) {
    await t.test(`${role} on a ${visibility} project`, async () => {
      const p = await project(role.toUpperCase(), visibility);
      const { ref, channelId } = p;
      const threadId = randomUUID();
      await db.insert(threads).values({
        id: threadId,
        rootId: threadId,
        path: [],
        channelId,
        authorId: creator.memberId,
        body: "Budget approved",
        isPrivate: false,
      });
      const details = () => run(projectCommands.get, ref);
      const files = () => run(fileCommands.verifyAccess, ref);
      const channel = () => run(conversationCommands.getChannel, { channelId });
      const post = () => run(conversationCommands.getThread, { threadId });
      if (visibility === "private") {
        for (const read of [details, files, channel, post])
          await assert.rejects(read(), missing);
        assert.equal(await visible("project", ref.projectId), false);
        assert.equal(await visible("thread", threadId), false);
      }
      checkRequests();
      const path = upstream(p, {
        pull: true,
        push: true,
        maintain: role !== "write",
        admin: role === "admin",
      });
      github.user =
        role === "write" ? { ...profile, login: "renamed-owner" } : profile;
      const joined = await run(managementCommands.join, ref);
      checkRequests("/user", path);
      assert.equal(joined.role, "member");
      assert.equal(joined.access, "granted");
      const result = await details();
      assert.equal(result.members.length, 2);
      assert.equal(
        result.members.find((m) => m.userId === creator.memberId).role,
        "owner",
      );
      assert.equal(
        result.members.find((m) => m.userId === owner.memberId).role,
        "member",
      );
      assert.equal((await files()).id, ref.projectId);
      assert.equal((await channel()).projectId, ref.projectId);
      assert.equal((await post()).thread.body, "Budget approved");
      assert.equal(await visible("project", ref.projectId), true);
      assert.equal(await visible("thread", threadId), true);
      assert.deepEqual(
        (await directory(false)).find((r) => r.id === ref.projectId),
        {
          ...p.row,
          role: "member",
          memberCount: 2,
          defaultChannelId: channelId,
        },
      );
      assert.ok(
        (await run(projectCommands.list)).projects.some(
          (r) => r.id === ref.projectId,
        ),
      );
      assert.deepEqual(await run(managementCommands.join, ref), joined);
      checkRequests();
      const grants = await db
        .select()
        .from(repositoryGrants)
        .where(eq(repositoryGrants.projectId, ref.projectId));
      assert.equal(grants.length, 1);
      assert.equal(grants[0].memberId, owner.memberId);
      assert.equal(grants[0].login, github.user.login);
      assert.equal(grants[0].managed, false);
      assert.equal(grants[0].invitation, null);
      assert.equal(grants[0].invitationUrl, null);
      assert.equal(await db.$count(projectAccessJobs), 0);
      const additions = await db
        .select()
        .from(events)
        .where(eq(events.type, "projects.memberAdded"));
      assert.deepEqual(
        additions
          .filter((e) => e.payload.projectId === ref.projectId)
          .map((e) => e.audience),
        [{ type: "project", id: ref.projectId }],
      );
    });
  }
});
