import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installationSecret, openDatabase } from "@work-system/db/connection";
import {
  models,
  modelUsage,
  serverLogins,
} from "@work-system/db/schema/account";
import { channels, channelMembers } from "@work-system/db/schema/conversations";
import {
  projects,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { encrypt } from "../src/modules/account/model-provider.ts";

export async function exerciseSubscriptionMigration({ launch, client }) {
  const dir = await mkdtemp(join(tmpdir(), "ws subscription migration "));
  const cluster = await openDatabase(dir);
  let server;
  try {
    const pid = await readFile(join(dir, "postgres", "postmaster.pid"), "utf8");
    const url =
      "postgres://work_system:" +
      (await readFile(join(dir, "postgres.secret"), "utf8")) +
      "@127.0.0.1:" +
      Number(pid.split("\n")[3]) +
      "/postgres";
    server = await launch(dir, url);
    const owner = client(() => server);
    const command = async (name, input = {}) => {
      const r = await owner.call(name, input);
      assert.equal(r.status, 200, name + " " + r.value?.error?.code);
      return r.value;
    };
    const auth = {
      email: "legacy@example.test",
      password: "migration-fixture-1234",
    };
    const identity = await command("setup.createOwner", {
      workspaceName: "Migration workspace",
      name: "QA",
      ...auth,
    });
    const memberId = identity.member.id,
      workspaceId = identity.workspace.id;
    await server.stop();
    server = undefined;
    const modelId = randomUUID();
    const seed = {
      workspaceId,
      creatorId: memberId,
      scope: "workspace",
      method: "subscription",
      provider: "chatgpt",
      serverCodex: true,
      modelId: "server-fixture",
      alias: "Preserved alias",
      baseUrl: "",
      keyLast4: "",
      secret: encrypt(
        JSON.stringify({ apiKey: "", baseUrl: "" }),
        await installationSecret(dir, "auth.secret"),
      ),
    };
    await cluster.db
      .insert(models)
      .values({ ...seed, id: modelId, workspaceDefault: true });
    const projectId = randomUUID(),
      channelId = randomUUID();
    await cluster.db.insert(projects).values({
      id: projectId,
      workspaceId,
      name: "Migration",
      identifier: "MIG",
      repository: "fixture/migration",
      repositoryId: projectId,
      visibility: "private",
      defaultBranch: "main",
    });
    await cluster.db
      .insert(projectMembers)
      .values({ projectId, userId: memberId, role: "owner" });
    await cluster.db
      .insert(repositoryGrants)
      .values({ projectId, memberId, login: "fixture", state: "granted" });
    await cluster.db.insert(channels).values({
      id: channelId,
      workspaceId,
      projectId,
      type: "project",
      name: "Migration",
      creatorId: memberId,
    });
    await cluster.db
      .insert(channelMembers)
      .values({ channelId, userId: memberId });
    const shared = join(dir, "server-codex", "credentials");
    await mkdir(shared, { recursive: true });
    const original = JSON.stringify({
      email: "legacy@example.test",
      models: ["server-fixture", "new-model"],
    });
    await writeFile(join(shared, "fixture-login"), original);
    server = await launch(dir, url);
    await command("auth.signIn", auth);
    const listing = await command("aiModel.list");
    assert.equal(listing.models.length, 1);
    assert.equal(listing.models[0].status, "ready");
    assert.deepEqual(listing.default, {
      aiModelId: modelId,
      modelId: "server-fixture",
    });
    assert.deepEqual(
      listing.models[0].models.map((o) => [o.modelId, o.alias, o.enabled]),
      [
        ["server-fixture", "Preserved alias", true],
        ["new-model", "new-model", false],
      ],
    );
    const [row] = await cluster.db.select().from(models);
    assert.equal(row.codexHome, "server-codex/credentials");
    assert.equal(row.subscriptionEmail, "legacy@example.test");
    assert.equal(row.subscriptionPlan, "plus");
    const { id: threadId } = await command("thread.create", {
      channelId,
      body: "P120 acceptance source",
    });
    await command("projects.issue.createFromThread", {
      threadId,
      priority: "low",
      status: "todo",
      dueDate: null,
    });
    const deadline = Date.now() + 35000;
    for (;;) {
      const issue = await command("projects.issue.get", { threadId });
      if (issue.title === "Verified migrated subscription") break;
      assert.ok(
        Date.now() < deadline,
        "Migrated subscription did not generate the Issue title",
      );
      await new Promise((r) => setTimeout(r, 250));
    }
    const usage = await cluster.db
      .select()
      .from(modelUsage)
      .where(eq(modelUsage.aiModelId, modelId));
    assert.equal(
      usage.filter(
        (r) => r.targetId === threadId && r.purpose === "issue_title",
      ).length,
      1,
    );
    assert.equal((await cluster.db.select().from(serverLogins)).length, 0);
    await server.stop();
    server = await launch(dir, url);
    assert.equal((await command("aiModel.list")).models[0].status, "ready");
    // A changed account catalog preserves the selected default and disables the missing model.
    await server.stop();
    server = undefined;
    await cluster.db
      .update(models)
      .set({ codexHome: null, subscriptionBound: false });
    await writeFile(
      join(shared, "fixture-login"),
      JSON.stringify({
        email: "changed@example.test",
        models: ["other-model"],
      }),
    );
    server = await launch(dir, url);
    const missingDefault = (await command("aiModel.list")).models[0];
    assert.equal(missingDefault.reason, "default_model_unavailable");
    assert.equal(missingDefault.defaultModelId, "server-fixture");
    assert.equal(
      missingDefault.models.find((v) => v.modelId === "server-fixture").enabled,
      false,
    );
    await server.stop();
    server = undefined;
    await cluster.db
      .update(models)
      .set({ codexHome: null, subscriptionBound: false, choices: [] });
    await rm(join(shared, "fixture-login"));
    server = await launch(dir, url);
    assert.equal(
      (await command("aiModel.list")).models[0].reason,
      "signed_out",
    );
    await writeFile(join(shared, "fixture-login"), original);
    // Rehearse an older database with two unbound rows using the very same shared fixture.
    await server.stop();
    server = undefined;
    await cluster.db
      .update(models)
      .set({ codexHome: null, subscriptionBound: false });
    const second = randomUUID();
    await cluster.db
      .insert(models)
      .values({ ...seed, id: second, alias: "Other alias" });
    server = await launch(dir, url);
    const old = (await command("aiModel.list")).models;
    assert.equal(old.length, 2);
    assert.ok(old.every((m) => m.reason === "signed_out"));
    const multiple = await cluster.db.select().from(models);
    assert.ok(
      multiple.every(
        (m) =>
          m.codexHome ===
            "server-codex/subscriptions/" + m.id + "/credentials" &&
          !m.subscriptionBound,
      ),
    );
    assert.equal(
      await readFile(join(shared, "fixture-login"), "utf8"),
      original,
    );
  } finally {
    await server?.stop();
    await cluster.close();
    await rm(dir, { recursive: true, force: true });
  }
}
