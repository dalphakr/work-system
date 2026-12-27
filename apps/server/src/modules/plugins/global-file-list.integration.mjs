import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { projects } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { requests } from "../account/request.ts";
import { register } from "./index.ts";

test("Global lists declared regular files once per visible project and rechecks grants", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-global-list-"));
  const previous = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Test" })
    .returning();
  const memberId = randomUUID(),
    sessionId = randomUUID(),
    workspaceId = workspace.id;
  const actor = { role: "member", memberId, workspaceId };
  await db
    .insert(user)
    .values({ id: memberId, name: "Reader", email: "reader@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, role: actor.role, workspaceId });
  await db.insert(session).values({
    id: sessionId,
    userId: memberId,
    token: randomUUID(),
    expiresAt: new Date(Date.now() + 600000),
  });
  const [visible, hidden] = await db
    .insert(projects)
    .values(
      ["public", "private"].map((visibility) => ({
        id: randomUUID(),
        workspaceId,
        visibility,
        name: visibility,
        identifier: visibility.toUpperCase(),
        repositoryId: visibility,
        repository: "test/" + visibility,
        defaultBranch: "main",
      })),
    )
    .returning();
  const registry = new Registry();
  const indexed = [],
    history = [];
  let revoke = false;
  register(registry, {
    async fileIndex(ctx, projectId) {
      indexed.push(projectId);
      if (revoke)
        await ctx.db
          .update(projects)
          .set({ visibility: "private" })
          .where(eq(projects.id, projectId));
      return {
        paths: [
          "a.TS",
          "src/b.test.js",
          "ts",
          "notes.md",
          "a.pkg",
          "folder.ts/other.png",
        ],
        async modifiedAt(path) {
          history.push(path);
          return "2026-12-27T00:00:00.000Z";
        },
      };
    },
  });
  const call = (name, input) =>
    requests.run({ sessionId }, () =>
      db.transaction((tx) =>
        registry.commands.get(name).run(input, context(tx, actor)),
      ),
    );
  const fileTypes = [
    { name: "TS", extension: "ts", kind: "file" },
    { name: "JS", extension: "js", kind: "file" },
    {
      name: "Package",
      extension: "pkg",
      kind: "folder",
      required: ["manifest.json"],
    },
  ];
  const open = (entrypoint) =>
    call("plugin.bindDevView", {
      pluginId: "viewer",
      deviceId: "device",
      releaseId: "one",
      entrypoint,
      fileTypes,
      ...(entrypoint !== "global" && {
        fileSource: "local",
        projectId: visible.id,
        filePath: "a.TS",
      }),
    });
  const query = { kind: "file", extensions: "declared" };
  const list = (viewId, input = query) =>
    call("plugin.hostCommand", { viewId, name: "customFile.list", input });
  const local = (viewId) =>
    call("plugin.localFileScope", {
      viewId,
      ...query,
      projectIds: [visible.id, hidden.id],
    });
  const { viewId } = await open("global");
  assert.deepEqual(
    (await list(viewId)).items.map((item) => item.path),
    ["a.TS", "src/b.test.js"],
  );
  assert.deepEqual(indexed, [visible.id]);
  assert.deepEqual(history, ["a.TS", "src/b.test.js"]);
  const scope = await local(viewId);
  assert.deepEqual(
    scope.projects.map((p) => p.id),
    [visible.id],
  );
  assert.deepEqual(
    scope.types.map((type) => type.extension),
    ["ts", "js"],
  );
  await assert.rejects(call("customFile.list", query), {
    code: "invalid_input",
  });
  for (const entrypoint of ["file", "preview"]) {
    const linked = await open(entrypoint);
    await assert.rejects(list(linked.viewId), { code: "forbidden" });
    await assert.rejects(local(linked.viewId), { code: "forbidden" });
  }
  assert.deepEqual(indexed, [visible.id]);
  assert.deepEqual(
    (await list(viewId, { extension: "js" })).items.map((item) => item.path),
    ["src/b.test.js"],
  );
  revoke = true;
  assert.deepEqual(await list(viewId), { items: [] });
  assert.deepEqual((await local(viewId)).projects, []);
  await call("plugin.closeView", { viewId });
  await assert.rejects(list(viewId), { code: "forbidden" });
});
