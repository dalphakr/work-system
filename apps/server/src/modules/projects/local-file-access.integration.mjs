import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { fileCommands } from "@work-system/protocol/projects";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerFiles } from "./files.ts";

test("local file access uses the current actor and rechecks project visibility on every call", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "local-file-access-"));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const registry = new Registry();
  registerFiles(registry);
  const command = registry.commands.get(fileCommands.verifyAccess.name);
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Files" })
    .returning();
  const workspaceId = workspace.id;
  async function member(name) {
    const memberId = randomUUID();
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId, role: "member" });
    return { memberId, workspaceId, role: "member" };
  }
  const author = await member("Author");
  const reader = await member("Reader");
  const projectId = randomUUID();
  const repository = "fixture/files";
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Files",
    identifier: "FILES",
    defaultBranch: "main",
    visibility: "private",
    repository,
    repositoryId: "fixture",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: author.memberId, role: "member" });
  const check = (actor) =>
    db.transaction(async (tx) =>
      command.definition.output.parse(
        await command.run(
          command.definition.input.parse({ projectId }),
          context(tx, actor),
        ),
      ),
    );
  assert.throws(() =>
    command.definition.input.parse({ projectId, memberId: author.memberId }),
  );
  assert.deepEqual(await check(author), {
    workspaceId,
    memberId: author.memberId,
    id: projectId,
    repository,
  });
  await assert.rejects(check(reader), { code: "not_found" });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: reader.memberId, role: "member" });
  assert.equal((await check(reader)).memberId, reader.memberId);
  await db
    .delete(projectMembers)
    .where(eq(projectMembers.userId, reader.memberId));
  await assert.rejects(check(reader), { code: "not_found" });
  await db
    .update(projects)
    .set({ visibility: "public" })
    .where(eq(projects.id, projectId));
  assert.equal((await check(reader)).memberId, reader.memberId);
});
