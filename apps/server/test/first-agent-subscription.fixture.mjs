import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  models,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { eq, sql } from "drizzle-orm";
import { context } from "../src/context.ts";
import { registerModels } from "../src/modules/account/model.ts";
import { Registry } from "../src/registry.ts";

export async function exerciseFirstAgentSubscription({
  get,
  fails,
  owner,
  member,
  anotherDevice,
  serverModel,
  db,
  dbUrl,
  dir,
}) {
  const command = "aiModel.ensureAgentSubscription";
  const first = {
    provider: "claude",
    accountEmail: "Confirmed.Agent@example.test",
    model: { modelId: "same-model", alias: "Agent confirmed" },
  };
  const ensure = async (client, input) =>
    (await get(client, command, input)).model;
  const createPersonal = (client, alias) =>
    get(client, "aiModel.create", {
      provider: first.provider,
      method: "subscription",
      scope: "personal",
      models: [{ modelId: first.model.modelId, alias }],
    });
  const legacy = await createPersonal(owner, "Manual subscription");
  const [a, b] = await Promise.all([
    ensure(owner, first),
    ensure(anotherDevice, {
      ...first,
      accountEmail: " confirmed.agent@EXAMPLE.test ",
    }),
  ]);
  assert.equal(a.id, b.id);
  assert.equal(a.scope, "personal");
  assert.notEqual(a.id, legacy.id);
  assert.equal(
    (
      await ensure(anotherDevice, {
        ...first,
        model: { ...first.model, alias: "Retry label" },
      })
    ).id,
    a.id,
  );
  const aliases = await get(owner, "aiModel.update", {
    aiModelId: a.id,
    models: [{ modelId: first.model.modelId, alias: "Edited alias" }],
  });
  const replay = await ensure(owner, first);
  assert.deepEqual(replay.models, aliases.models);
  await fails(
    owner,
    command,
    {
      ...first,
      accountEmail: "another@example.test",
      model: { ...first.model, alias: "Edited alias" },
    },
    "alias_taken",
  );
  const distinct = await ensure(owner, {
    ...first,
    accountEmail: "another@example.test",
    model: { ...first.model, alias: "Other confirmed account" },
  });
  const provider = await ensure(owner, {
    ...first,
    provider: "chatgpt",
    model: { ...first.model, alias: "Other provider" },
  });
  const second = await ensure(member, first);
  assert.equal(
    new Set([legacy.id, a.id, distinct.id, provider.id, second.id]).size,
    5,
  );
  await fails(member, "aiModel.listUsage", { aiModelId: a.id }, "not_found");
  await fails(
    owner,
    command,
    { ...first, workspaceId: "another-workspace" },
    "invalid_input",
  );
  await fails(
    owner,
    command,
    { ...first, grant: { token: "fixture" } },
    "invalid_input",
  );
  await fails(
    owner,
    command,
    { ...first, model: { ...first.model, apiKey: "fixture" } },
    "invalid_input",
  );

  const sharedInput = {
    provider: "chatgpt",
    accountEmail: "fixture@example.test",
    model: { modelId: serverModel.defaultModelId, alias: "Agent shared login" },
  };
  assert.equal((await ensure(owner, sharedInput)).id, serverModel.id);
  assert.equal((await ensure(anotherDevice, sharedInput)).scope, "workspace");
  const memberModel = await ensure(member, sharedInput);
  assert.notEqual(memberModel.id, serverModel.id);
  assert.equal(memberModel.scope, "personal");
  const profilePath = join(
    dir,
    "server-codex",
    "subscriptions",
    serverModel.id,
    "credentials",
    "fixture-login",
  );
  const previous = await readFile(profilePath);
  try {
    await writeFile(
      profilePath,
      JSON.stringify({
        email: "switched@example.test",
        models: [serverModel.defaultModelId],
      }),
    );
    await fails(owner, command, sharedInput, "model_unavailable");
  } finally {
    await writeFile(profilePath, previous);
  }

  await get(owner, "aiModel.update", {
    aiModelId: a.id,
    models: [{ ...first.model, alias: "Edited alias", enabled: false }],
  });
  await fails(owner, command, first, "model_unavailable");
  const stored = await db
    .select()
    .from(models)
    .where(eq(models.scope, "personal"));
  assert.equal(
    stored.find((row) => row.id === legacy.id).personalAccountKey,
    null,
  );
  assert.match(
    stored.find((row) => row.id === a.id).personalAccountKey,
    /^[0-9a-f]{64}$/,
  );
  assert.ok(
    !JSON.stringify(stored)
      .toLowerCase()
      .includes(first.accountEmail.toLowerCase()),
  );
  // Each installation has one workspace. Use a second database on the test
  // cluster with the same member ID and provider identity.
  await db.execute(sql`create database first_subscription_fixture`);
  let otherDb;
  try {
    const url = new URL(dbUrl);
    url.pathname = "/first_subscription_fixture";
    otherDb = await openDatabase(dir, url.href);
    await otherDb.db.transaction(async (tx) => {
      const [workspace] = await tx
        .insert(workspaces)
        .values({ name: "Another workspace" })
        .returning();
      await tx
        .insert(user)
        .values({
          id: a.ownerId,
          name: "Owner",
          email: "other-owner@example.test",
        });
      await tx
        .insert(members)
        .values({ id: a.ownerId, workspaceId: workspace.id, role: "owner" });
      await tx
        .insert(models)
        .values({
          workspaceId: workspace.id,
          creatorId: a.ownerId,
          scope: "workspace",
          provider: "compatible",
          method: "api_key",
          modelId: "fixture",
          alias: "Fixture",
          baseUrl: "",
          secret: "",
          keyLast4: "",
        });
      const registry = new Registry();
      registerModels(registry);
      const otherCtx = context(tx, {
        workspaceId: workspace.id,
        memberId: a.ownerId,
        role: "owner",
      });
      const run = () => registry.commands.get(command).run(first, otherCtx);
      const other = (await run()).model;
      assert.notEqual(other.id, a.id);
      assert.equal((await run()).model.id, other.id);
      const [otherRow] = await tx
        .select()
        .from(models)
        .where(eq(models.id, other.id));
      assert.notEqual(
        otherRow.personalAccountKey,
        stored.find((row) => row.id === a.id).personalAccountKey,
      );
    });
  } finally {
    await otherDb?.close();
    await db.execute(sql`drop database first_subscription_fixture`);
  }
  const personalList = (await get(owner, "aiModel.list")).models;
  assert.ok(!personalList.some((row) => row.id === second.id));
  assert.ok(!JSON.stringify(personalList).includes("personalAccountKey"));
  for (const [client, row] of [
    [owner, a],
    [owner, distinct],
    [owner, provider],
    [member, second],
    [member, memberModel],
    [owner, legacy],
  ])
    await get(client, "aiModel.remove", { aiModelId: row.id });
}
