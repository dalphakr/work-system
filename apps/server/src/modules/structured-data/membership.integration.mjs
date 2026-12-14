import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import { eq, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";

test("active builtin database members, events and concurrent account changes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rdb-members-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const { db } = host;
  const registry = makeRegistry(host.userSql.available);
  const [{ id: rdbId }, other] = await db
    .insert(workspaces)
    .values([{ name: "One" }, { name: "Two", singleton: false }])
    .returning();
  const input = { rdbId };
  async function actor(name, role, workspaceId = rdbId) {
    const memberId = randomUUID();
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${memberId}@example.test` });
    await db.insert(members).values({ id: memberId, workspaceId, role });
    return { workspaceId, memberId, role };
  }
  const owner = await actor("Zoe", "owner");
  const b = await actor("Anna", "member");
  const c = await actor("Anna", "member");
  const foreign = await actor("Sam", "owner", other.id);
  const run = (viewer, name, args = input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(args, context(tx, viewer)),
    );
  const changes = () =>
    db
      .select()
      .from(events)
      .where(eq(events.type, "rdb.memberChanged"))
      .orderBy(events.sequence);
  const roster = async (viewer) =>
    (await run(viewer, "rdb.listMembers")).members;
  const notFound = { code: "not_found", status: 404 };
  const ownerRow = {
    id: owner.memberId,
    name: "Zoe",
    avatar: null,
    role: "owner",
  };
  await t.test(
    "readers see only active participants and changes occur once",
    async () => {
      assert.deepEqual(await roster(b), [ownerRow]);
      for (const name of ["rdb.join", "rdb.leave", "rdb.listMembers"])
        await assert.rejects(run(foreign, name), notFound);
      assert.equal((await run(owner, "rdb.join")).changed, false);
      await assert.rejects(run(owner, "rdb.leave"), {
        code: "forbidden",
        status: 403,
      });
      for (const command of ["join", "leave", "join"]) {
        const results = await Promise.all(
          Array.from({ length: 3 }, () => run(b, `rdb.${command}`)),
        );
        const role = command === "join" ? "member" : null;
        assert.equal(results.filter((r) => r.changed).length, 1);
        for (const r of results)
          assert.deepEqual(r, { rdbId, my_role: role, changed: r.changed });
        for (const viewer of [owner, b]) {
          assert.equal(
            (await run(viewer, "rdb.get")).member_count,
            role ? 2 : 1,
          );
          assert.equal(
            (await run(viewer, "rdb.list", {})).rdbs[0].my_role,
            viewer === owner ? "owner" : role,
          );
          assert.equal((await roster(viewer)).length, role ? 2 : 1);
        }
      }
      const log = await changes();
      assert.deepEqual(
        log.map((e) => e.payload),
        ["member", null, "member"].map((role) => ({
          rdbId,
          memberId: b.memberId,
          role,
        })),
      );
      for (const e of log)
        assert.deepEqual(e.audience, { type: "rdb", id: rdbId });
      await db
        .insert(builtinRdbMembers)
        .values({ memberId: c.memberId, admin: true });
      assert.deepEqual(await run(c, "rdb.join"), {
        rdbId,
        changed: false,
        my_role: "admin",
      });
      const tied = [b, c].sort((a, b) => a.memberId.localeCompare(b.memberId));
      assert.deepEqual(await roster(b), [
        ...tied.map((a) => ({
          id: a.memberId,
          name: "Anna",
          avatar: null,
          role: a === b ? "member" : "admin",
        })),
        ownerRow,
      ]);
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: rdbId, private: true });
      await run(b, "rdb.leave");
      const canSee = (viewer) =>
        db.transaction((tx) =>
          registry.visibility.get("rdb")(tx, viewer, rdbId),
        );
      assert.equal(await canSee(b), false);
      assert.equal(await canSee(c), true);
      assert.equal(await canSee(foreign), false);
      for (const name of [
        "rdb.join",
        "rdb.leave",
        "rdb.listMembers",
        "rdb.get",
      ])
        await assert.rejects(run(b, name), notFound);
      assert.deepEqual(await run(b, "rdb.list", {}), { rdbs: [] });
      const [revoke] = await db
        .select()
        .from(events)
        .where(eq(events.type, "rdb.accessRevoked"));
      assert.deepEqual(revoke.audience, { type: "member", id: b.memberId });
      assert.deepEqual(revoke.payload, input);
      await db
        .delete(builtinRdbSettings)
        .where(eq(builtinRdbSettings.workspaceId, rdbId));
      const before = (await changes()).length;
      const [joined, left] = await Promise.all([
        run(b, "rdb.join"),
        run(b, "rdb.leave"),
      ]);
      assert.equal(joined.changed, true);
      assert.equal(
        (await run(b, "rdb.get")).my_role,
        left.changed ? null : "member",
      );
      assert.equal((await changes()).length - before, 1 + Number(left.changed));
    },
  );
  // Pause the real membership transaction after its workspace lock. The competing
  // account command holds its member row and is ready to allocate an event sequence.
  async function overlap(viewer, command, args) {
    await run(b, "rdb.leave");
    const locked = Promise.withResolvers();
    const emitting = Promise.withResolvers();
    const joining = db.transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout='10s'`);
      await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, rdbId))
        .for("no key update");
      locked.resolve();
      await emitting.promise;
      return registry.commands.get("rdb.join").run(input, context(tx, b));
    });
    joining.catch(locked.reject);
    const competing = db.transaction(async (tx) => {
      await locked.promise;
      await tx.execute(sql`set local statement_timeout='10s'`);
      const ctx = context(tx, viewer);
      return registry.commands.get(command).run(args, {
        ...ctx,
        emit: (...args) => {
          emitting.resolve();
          return ctx.emit(...args);
        },
      });
    });
    competing.catch(emitting.reject);
    const results = await Promise.allSettled([joining, competing]);
    for (const result of results)
      if (result.status === "rejected")
        throw result.reason.cause ?? result.reason;
    assert.deepEqual(results[0].value, {
      rdbId,
      my_role: "member",
      changed: true,
    });
    return results[1].value;
  }
  await t.test("join and member.setRole commit in a serial order", async () => {
    assert.equal(
      (
        await overlap(owner, "member.setRole", {
          memberId: b.memberId,
          role: "admin",
        })
      ).role,
      "admin",
    );
    const [row] = await db
      .select()
      .from(members)
      .where(eq(members.id, b.memberId));
    assert.equal(row.role, "admin");
    assert.equal((await run(b, "rdb.get")).my_role, "member");
  });
  await t.test("join and a nonempty preferences pin both commit", async () => {
    const releaseId = randomUUID();
    const [app] = await db
      .insert(plugins)
      .values({
        workspaceId: rdbId,
        name: "pin-test",
        path: "pin-test",
        executionLocation: "device",
        activeReleaseId: releaseId,
        latestReleaseId: releaseId,
        encryptedEnv: "",
      })
      .returning();
    const metadata = {
      name: "pin-test",
      displayName: "Pin test",
      description: "",
      version: "1",
      icon: null,
      fileTypes: [],
      menu: [],
      entrypoints: [],
      runOn: "device",
      envKeys: [],
      skillCount: 0,
      csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
    };
    await db.insert(pluginReleases).values({
      id: releaseId,
      pluginId: app.id,
      commitSha: "a".repeat(40),
      treeSha: "b".repeat(40),
      createdBy: owner.memberId,
      files: {},
      catalog: { metadata, tools: [], skills: [] },
    });
    assert.deepEqual(
      (await overlap(b, "me.updatePreferences", { pinnedPlugins: [app.id] }))
        .pinnedPlugins,
      [app.id],
    );
    const [row] = await db
      .select()
      .from(members)
      .where(eq(members.id, b.memberId));
    assert.deepEqual(row.pinnedPlugins, [app.id]);
    assert.equal((await run(b, "rdb.get")).my_role, "member");
  });
  await t.test(
    "join concurrent with deactivation becomes invisible until reactivation",
    async () => {
      assert.equal(
        (await overlap(owner, "member.deactivate", { memberId: b.memberId }))
          .active,
        false,
      );
      await assert.rejects(run(b, "rdb.join"), notFound);
      assert.ok(!(await roster(owner)).some((row) => row.id === b.memberId));
      await run(owner, "member.reactivate", { memberId: b.memberId });
      assert.equal((await run(b, "rdb.get")).my_role, "member");
    },
  );
  await t.test(
    "a second manager sees the first manager's new role under the row lock",
    async () => {
      const manager = await actor("Admin", "admin");
      const target = await actor("Target", "member");
      const updating = Promise.withResolvers();
      const checking = Promise.withResolvers();
      const promote = db.transaction(async (tx) => {
        const result = await registry.commands
          .get("member.setRole")
          .run(
            { memberId: target.memberId, role: "admin" },
            context(tx, owner),
          );
        updating.resolve();
        await checking.promise;
        return result;
      });
      promote.catch(updating.reject);
      const deactivate = db.transaction(async (tx) => {
        await updating.promise;
        checking.resolve();
        return registry.commands
          .get("member.deactivate")
          .run({ memberId: target.memberId }, context(tx, manager));
      });
      await assert.rejects(deactivate, { code: "forbidden" });
      assert.equal((await promote).role, "admin");
      const [row] = await db
        .select()
        .from(members)
        .where(eq(members.id, target.memberId));
      assert.deepEqual([row.active, row.role], [true, "admin"]);
    },
  );
});
