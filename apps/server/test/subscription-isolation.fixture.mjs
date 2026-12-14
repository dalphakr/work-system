import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { events, models, modelUsage } from "@work-system/db/schema/account";
import { and, eq } from "drizzle-orm";
import { context } from "../src/context.ts";
import { callWorkspaceModel } from "../src/modules/account/model.ts";

export async function exerciseSubscriptions({
  db,
  dir,
  owner,
  admin,
  otherSession,
  get,
  fails,
  actor,
}) {
  const home = (id) =>
    join(dir, "server-codex", "subscriptions", id, "credentials");
  const wait = async (check) => {
    const end = Date.now() + 10000;
    while (!(await check())) {
      assert.ok(Date.now() < end, "subscription fixture did not settle");
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const profile = async (id, email, models = ["server-fixture"]) =>
    writeFile(
      join(home(id), "fixture-login"),
      JSON.stringify({ email, models }),
    );
  const row = async (who, id) =>
    (await get(who, "aiModel.list")).models.find((m) => m.id === id);
  const initiate = (who, id) =>
    get(who, "aiModel.startServerLogin", {
      aiModelId: id,
      acceptedRisk: true,
    });
  const refuseUnconfirmed = async (name, input) => {
    const reply = await owner.call(name, input);
    assert.equal(reply.status, 400);
    assert.equal(reply.value.error?.code, "invalid_input");
    assert.equal(
      reply.value.error?.message,
      "Accept the subscription responsibility notice before connecting.",
    );
  };
  const status = (who, id, loginId) =>
    get(who, "serverCodex.status", { aiModelId: id, loginId });
  const done = async (who, id, login, mail, choices) => {
    await profile(id ?? login.loginId, mail, choices);
    await wait(
      async () => (await status(who, id, login.loginId)).state === "signed_in",
    );
    return status(who, id, login.loginId);
  };
  const adminId = (await get(admin, "me.get")).member.id;
  await get(owner, "member.setRole", { memberId: adminId, role: "admin" });
  const spec = (alias, loginId) => ({
    scope: "workspace",
    method: "subscription",
    provider: "chatgpt",
    loginId,
    acceptedRisk: true,
    models: [{ modelId: "server-fixture", alias }],
  });
  let a, b;
  const invoke = (id, prompt = "Subscription probe") =>
    db.transaction((tx) =>
      callWorkspaceModel(context(tx, actor), {
        id,
        prompt,
        purpose: "channel_context",
      }),
    );
  try {
    await refuseUnconfirmed("aiModel.startServerLogin", {});
    await refuseUnconfirmed("aiModel.startServerLogin", {
      acceptedRisk: false,
    });
    assert.equal((await status(owner)).loginId, null);
    const newA = await initiate(owner),
      newB = await initiate(admin);
    assert.notEqual(newA.loginId, newB.loginId);
    await fails(
      admin,
      "serverCodex.status",
      { loginId: newA.loginId },
      "not_found",
    );
    await done(owner, undefined, newA, "a@example.test");
    await done(admin, undefined, newB, "b@example.test");
    const newList = await get(otherSession, "aiModel.list");
    assert.deepEqual(
      newList.serverLogins.map((l) => l.loginId),
      [newA.loginId],
    );
    assert.equal(newList.serverLogins[0].accountEmail, "a@example.test");
    await fails(
      admin,
      "aiModel.create",
      spec("Wrong owner", newA.loginId),
      "not_found",
    );
    const { acceptedRisk: _, ...unconfirmed } = spec(
      "Subscription Alpha",
      newA.loginId,
    );
    const modelIds = newList.models.map(({ id }) => id).sort();
    await refuseUnconfirmed("aiModel.create", unconfirmed);
    await refuseUnconfirmed("aiModel.create", {
      ...unconfirmed,
      acceptedRisk: false,
    });
    assert.deepEqual(
      (await get(owner, "aiModel.list")).models.map(({ id }) => id).sort(),
      modelIds,
    );
    assert.equal(
      (await status(owner, undefined, newA.loginId)).state,
      "signed_in",
    );
    a = await get(
      owner,
      "aiModel.create",
      spec("Subscription Alpha", newA.loginId),
    );
    assert.equal(
      (
        await get(
          otherSession,
          "aiModel.create",
          spec("Subscription Alpha", newA.loginId),
        )
      ).id,
      a.id,
    );
    b = await get(
      admin,
      "aiModel.create",
      spec("Subscription Beta", newB.loginId),
    );
    assert.deepEqual((await get(owner, "aiModel.list")).serverLogins, []);
    await refuseUnconfirmed("aiModel.startServerLogin", { aiModelId: a.id });
    await refuseUnconfirmed("aiModel.startServerLogin", {
      aiModelId: a.id,
      acceptedRisk: false,
    });
    const untouched = await status(owner, a.id);
    assert.equal(untouched.state, "signed_in");
    assert.equal(untouched.accountEmail, "a@example.test");
    assert.equal(await invoke(a.id), "a@example.test");
    assert.equal(await invoke(b.id), "b@example.test");
    const observed = await row(admin, a.id);
    assert.deepEqual(
      observed.accountWindows.map((w) => [w.window, w.usedPercent]).sort(),
      [
        ["primary", 83],
        ["secondary", 64],
      ],
    );
    assert.equal(
      observed.accountWindows.find((w) => w.window === "primary").resetsAt,
      1893456000,
    );
    const started = (n) =>
      access(join(home(a.id), "started-" + n)).then(
        () => true,
        () => false,
      );
    const release = (n) => writeFile(join(home(a.id), "release-" + n), "yes");
    const calls = [];
    try {
      calls.push(invoke(a.id, "Queue probe 1"));
      await wait(() => started(1));
      await wait(async () =>
        (await row(admin, a.id)).accountWindows.some(
          (w) => w.window === "secondary" && w.usedPercent === 91,
        ),
      );
      calls.push(invoke(a.id, "Queue probe 2"));
      await wait(() => started(2));
      calls.push(invoke(a.id, "Queue probe 3"));
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(await started(3), false);
      await release(1);
      await wait(() => started(3));
    } finally {
      await Promise.all([1, 2, 3].map(release));
      await Promise.all(calls);
    }
    const beforeUsage = await db
      .select()
      .from(modelUsage)
      .where(eq(modelUsage.aiModelId, a.id));
    const pendingB = invoke(b.id, "Concurrent subscription probe");
    try {
      await wait(() =>
        access(join(home(b.id), "probe-started")).then(
          () => true,
          () => false,
        ),
      );
      await fails(owner, "serverCodex.logout", {}, "not_found");
      await get(owner, "serverCodex.logout", { aiModelId: a.id });
      const signedOut = await row(owner, a.id);
      assert.equal(signedOut.reason, "signed_out");
      assert.equal(signedOut.accountWindows, undefined);
      assert.equal((await row(admin, b.id)).status, "ready");
      const canceled = await initiate(owner, a.id);
      await fails(
        admin,
        "aiModel.cancelServerLogin",
        { loginId: canceled.loginId },
        "not_found",
      );
      await get(owner, "aiModel.cancelServerLogin", {
        loginId: canceled.loginId,
      });
      await fails(
        owner,
        "serverCodex.status",
        { aiModelId: a.id, loginId: canceled.loginId },
        "not_found",
      );
      await access(home(a.id));
      const broken = await initiate(owner, a.id);
      await writeFile(join(home(a.id), "fixture-fail"), "yes");
      await wait(
        async () =>
          (
            await owner.call("serverCodex.status", {
              aiModelId: a.id,
              loginId: broken.loginId,
            })
          ).value.error?.code === "not_found",
      );
      const finish = await initiate(admin, a.id);
      await fails(
        owner,
        "aiModel.startServerLogin",
        { aiModelId: a.id, acceptedRisk: true },
        "login_in_progress",
      );
      const receipt = await done(admin, a.id, finish, "new-a@example.test");
      assert.equal(receipt.applied, true);
      assert.equal(receipt.aiModelId, a.id);
      assert.equal(receipt.previousAccountEmail, "a@example.test");
      assert.equal(receipt.accountEmail, "new-a@example.test");
      await fails(
        owner,
        "serverCodex.status",
        { aiModelId: a.id, loginId: broken.loginId },
        "not_found",
      );
      await fails(
        owner,
        "serverCodex.status",
        { aiModelId: a.id, loginId: finish.loginId },
        "not_found",
      );
      await fails(
        admin,
        "serverCodex.status",
        { aiModelId: b.id, loginId: finish.loginId },
        "not_found",
      );
      const eventsFor = await db
        .select()
        .from(events)
        .where(
          and(
            eq(events.workspaceId, actor.workspaceId),
            eq(events.type, "aiModel.serverLoginFinished"),
          ),
        );
      const evt = eventsFor.find((e) => e.payload.loginId === finish.loginId);
      assert.equal(evt.audience.type, "adminSession");
      assert.equal(evt.payload.success, true);
      assert.equal(evt.payload.userCode, undefined);
      const signedIn = await row(owner, a.id);
      assert.deepEqual(signedIn.models, a.models);
      assert.deepEqual(signedIn.accountWindows, []);
      assert.deepEqual(
        await db
          .select()
          .from(modelUsage)
          .where(eq(modelUsage.aiModelId, a.id)),
        beforeUsage,
      );
    } finally {
      await writeFile(join(home(b.id), "probe-release"), "yes");
    }
    assert.equal(await pendingB, "b@example.test");
    assert.equal(await invoke(a.id), "new-a@example.test");
    // A legacy row cannot identify the account that last used the shared home.
    const legacy = join(dir, "server-codex", "credentials");
    await mkdir(legacy, { recursive: true });
    const marker = join(legacy, "fixture-login");
    await writeFile(marker, "unassigned-fixture");
    await db
      .update(models)
      .set({
        subscriptionBound: false,
        subscriptionEmail: null,
        registrationLoginId: null,
      })
      .where(eq(models.id, a.id));
    assert.equal((await status(owner, a.id)).accountEmail, null);
    assert.equal((await row(owner, a.id)).reason, "signed_out");
    await assert.rejects(invoke(a.id), { code: "server_codex_signed_out" });
    // Simulate the old schema's lack of any model-specific authentication.
    await import("node:fs/promises").then((fs) =>
      fs.unlink(join(home(a.id), "fixture-login")),
    );
    const recover = await initiate(owner, a.id);
    const applied = await done(
      owner,
      a.id,
      recover,
      "legacy-recovered@example.test",
    );
    assert.equal(applied.previousAccountEmail, null);
    assert.equal(
      (await status(otherSession, a.id, recover.loginId)).applied,
      true,
    );
    assert.equal(await readFile(marker, "utf8"), "unassigned-fixture");
    assert.equal(await invoke(b.id), "b@example.test");
    assert.equal(await invoke(a.id), "legacy-recovered@example.test");
  } finally {
    for (const r of [a, b])
      if (r) {
        await get(owner, "aiModel.remove", { aiModelId: r.id });
        await assert.rejects(access(home(r.id)), { code: "ENOENT" });
      }
    await get(owner, "member.setRole", { memberId: adminId, role: "member" });
  }
}
