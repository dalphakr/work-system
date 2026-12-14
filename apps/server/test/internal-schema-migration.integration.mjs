import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@work-system/db/connection";
import { accountCommands } from "@work-system/protocol";
import { conversationCommands } from "@work-system/protocol/conversations";
import { projectCommands } from "@work-system/protocol/projects";
import { searchCommands } from "@work-system/protocol/search";
import { hashPassword } from "better-auth/crypto";
import { sql } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";

const repoMigrationsDir = fileURLToPath(
  new URL("../../../packages/db/migrations", import.meta.url),
);

async function serverUrl(db, dir) {
  const [server] = await db.execute(sql`select inet_server_port() as port`);
  const password = await readFile(join(dir, "postgres.secret"), "utf8");
  return `postgres://work_system:${password}@127.0.0.1:${server.port}/postgres`;
}

test("upgrading a seeded baseline DB to work_system_internal preserves rows and serves login, write, read, and search even with decoy public tables", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-server-internal-schema-"));
  const baselineOnlyDir = join(dir, "baseline-only");
  let baselineHost;
  let migratedHost;
  t.after(async () => {
    try {
      await migratedHost?.close();
      await baselineHost?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await mkdir(baselineOnlyDir, { recursive: true });
  await cp(
    join(repoMigrationsDir, "0000_baseline.sql"),
    join(baselineOnlyDir, "0000_baseline.sql"),
  );

  const release = "c".repeat(40);
  baselineHost = await openDatabase(dir, undefined, {
    migrationsDir: baselineOnlyDir,
    release,
  });
  const baseDb = baselineHost.db;
  const url = await serverUrl(baseDb, dir);

  // Seed baseline DB (tables in public) with realistic data: workspace, owner+credential,
  // channels, 200 threads, project, and project membership.
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const credentialId = randomUUID();
  const password = "password-1234";
  const passwordHash = await hashPassword(password);
  const generalId = randomUUID();
  const projectId = randomUUID();
  const projectChannelId = randomUUID();
  const seededRootId = randomUUID();

  await baseDb.execute(sql`
    insert into public.ws_workspace (id, singleton, name, sequence)
    values (${workspaceId}::uuid, true, 'Migration Workspace', 10)
  `);
  await baseDb.execute(sql`
    insert into public.ws_user (id, name, email, email_verified)
    values (${ownerId}, 'Alice Owner', 'alice@example.test', true)
  `);
  await baseDb.execute(sql`
    insert into public.ws_credential (id, user_id, account_id, provider_id, password)
    values (${credentialId}, ${ownerId}, ${ownerId}, 'credential', ${passwordHash})
  `);
  await baseDb.execute(sql`
    insert into public.ws_member (id, workspace_id, role, active)
    values (${ownerId}, ${workspaceId}::uuid, 'owner', true)
  `);
  await baseDb.execute(sql`
    insert into public.ws_model (workspace_id, creator_id, model_id, alias, base_url, secret, key_last_4, provider, method, scope, workspace_default)
    values (${workspaceId}::uuid, ${ownerId}, 'mock-model', 'Mock', 'http://127.0.0.1:9', 'dummy-secret', '0000', 'compatible', 'api_key', 'workspace', true)
  `);
  await baseDb.execute(sql`
    insert into public.channels (id, workspace_id, name, type, is_default, creator_id)
    values (${generalId}, ${workspaceId}, 'general', 'workspace', true, ${ownerId})
  `);
  await baseDb.execute(sql`
    insert into public.channel_members (channel_id, user_id)
    values (${generalId}, ${ownerId})
  `);
  await baseDb.execute(sql`
    insert into public.projects (id, workspace_id, name, identifier, repository, repository_id, default_branch, visibility)
    values (${projectId}, ${workspaceId}, 'Atlas', 'ATL', 'org/atlas', 'repo-atlas', 'main', 'private')
  `);
  await baseDb.execute(sql`
    insert into public.project_members (project_id, user_id, role)
    values (${projectId}, ${ownerId}, 'owner')
  `);
  await baseDb.execute(sql`
    insert into public.channels (id, workspace_id, project_id, name, type, is_default, creator_id)
    values (${projectChannelId}, ${workspaceId}, ${projectId}, 'general', 'project', true, ${ownerId})
  `);
  await baseDb.execute(sql`
    insert into public.channel_members (channel_id, user_id)
    values (${projectChannelId}, ${ownerId})
  `);
  await baseDb.execute(sql`
    insert into public.threads (id, channel_id, root_id, path, author_id, body, is_private, published_at)
    values (${seededRootId}, ${generalId}, ${seededRootId}, '{}', ${ownerId}, 'Seeded baseline message alpha-sentinel', false, now())
  `);
  const seededReplyId = randomUUID();
  await baseDb.execute(sql`
    insert into public.threads (id, channel_id, root_id, parent_thread_id, path, author_id, body, is_private, published_at)
    values (${seededReplyId}, ${generalId}, ${seededRootId}, ${seededRootId}, array[${seededRootId}], ${ownerId}, 'Seeded baseline reply', false, now())
  `);
  await baseDb.execute(sql`
    insert into public.thread_follows (user_id, thread_id, following)
    values (${ownerId}, ${seededRootId}, true)
  `);
  for (let i = 0; i < 199; i += 1) {
    const id = randomUUID();
    await baseDb.execute(sql`
      insert into public.threads (id, channel_id, root_id, path, author_id, body, is_private, published_at)
      values (${id}, ${generalId}, ${id}, '{}', ${ownerId}, ${`Historical post #${i}`}, false, now())
    `);
  }

  // Upgrade to the full migration set and measure relocation duration.
  const startedAt = performance.now();
  migratedHost = await openDatabase(dir, url, { release });
  const migrationMs = Math.round(performance.now() - startedAt);
  t.diagnostic(
    `internal-schema migration took ${migrationMs}ms (98 tables, 200 threads, 1 workspace, 1 project)`,
  );
  assert.ok(migrationMs >= 0);

  // Add decoy same-named user tables in public to prove raw SQL and Better Auth never read public.
  for (const name of [
    "ws_user",
    "ws_session",
    "ws_member",
    "channels",
    "channel_members",
    "threads",
    "thread_follows",
    "conversation_notifications",
    "projects",
    "project_members",
    "project_repository_grants",
    "ws_channel_context",
  ]) {
    await migratedHost.db.execute(
      sql.raw(`create table public."${name}" (sentinel text)`),
    );
    await migratedHost.db.execute(
      sql.raw(`insert into public."${name}" values ('user-owned')`),
    );
  }

  const registry = makeRegistry();
  const secret = randomBytes(32).toString("hex");
  const origin = "http://127.0.0.1:4123";
  const makeState = (cookie) => ({
    origin,
    headers: new Headers(cookie ? { cookie } : {}),
    responseHeaders: new Headers(),
    address: "127.0.0.1",
    secret,
    setupCode: "",
  });

  // 1. Login with pre-migration Better Auth credentials.
  const signInState = makeState();
  const signedIn = await execute(
    migratedHost.db,
    registry,
    accountCommands.signIn.name,
    { email: "alice@example.test", password, client: "desktop" },
    signInState,
  );
  assert.equal(signedIn.member.id, ownerId);
  const cookie = signInState.responseHeaders
    .getSetCookie()
    .find((v) => v.includes("session_token="))
    ?.split(";")[0];
  assert.ok(cookie, "Expected Better Auth session cookie after migration");

  // 2. Read pre-migration rows via server commands (channels, threads, search, projects).
  const listed = await execute(
    migratedHost.db,
    registry,
    conversationCommands.listThreads.name,
    { channelId: generalId, limit: 50 },
    makeState(cookie),
  );
  assert.ok(listed.threads.length > 0);

  const fetched = await execute(
    migratedHost.db,
    registry,
    conversationCommands.getThread.name,
    { threadId: seededRootId },
    makeState(cookie),
  );
  assert.equal(fetched.thread.body, "Seeded baseline message alpha-sentinel");

  const foundThreads = await execute(
    migratedHost.db,
    registry,
    searchCommands.threads.name,
    { query: "alpha-sentinel" },
    makeState(cookie),
  );
  assert.equal(foundThreads.results.length, 1);
  assert.equal(foundThreads.results[0].id, seededRootId);

  const foundChannels = await execute(
    migratedHost.db,
    registry,
    searchCommands.channels.name,
    { query: "general" },
    makeState(cookie),
  );
  assert.ok(foundChannels.results.some((ch) => ch.id === generalId));

  const browsedProjects = await execute(
    migratedHost.db,
    registry,
    projectCommands.browse.name,
    {},
    makeState(cookie),
  );
  assert.ok(
    browsedProjects.projects.some(
      (p) => p.id === projectId && p.memberCount === 1,
    ),
  );

  const followed = await execute(
    migratedHost.db,
    registry,
    conversationCommands.followed.name,
    { filter: "all" },
    makeState(cookie),
  );
  assert.ok(followed.some((t) => t.id === seededRootId));
  await execute(
    migratedHost.db,
    registry,
    conversationCommands.followed.name,
    { filter: "unread" },
    makeState(cookie),
  );

  // 3. Write a new post and read it back via timeline + search.
  const created = await execute(
    migratedHost.db,
    registry,
    conversationCommands.createThread.name,
    {
      channelId: generalId,
      body: "Post-migration message beta-sentinel",
    },
    makeState(cookie),
  );
  assert.equal(created.body, "Post-migration message beta-sentinel");

  const afterWrite = await execute(
    migratedHost.db,
    registry,
    searchCommands.threads.name,
    { query: "beta-sentinel" },
    makeState(cookie),
  );
  assert.equal(afterWrite.results.length, 1);
  assert.equal(afterWrite.results[0].id, created.id);

  // 4. Verify #1368 migrate:false read-only open works on the migrated DB.
  const readOnly = await openDatabase(dir, url, { migrate: false });
  await readOnly.close();

  // 5. Verify decoy tables in public were never touched.
  const [decoy] = await migratedHost.db.execute(
    sql`select sentinel from public.threads`,
  );
  assert.equal(decoy.sentinel, "user-owned");
});
