import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Database } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import { and, eq } from "drizzle-orm";
import { context } from "../../context.ts";
import type { CommandContext } from "../../registry.ts";
import { builtinIndex, readIncluded } from "./included.ts";
import { invalid } from "./package.ts";
import {
  addRelease,
  declaredSource,
  lockPluginChanges,
  nextTypeOrder,
  releaseInfo,
  stageProjectRelease,
} from "./releases.ts";

function vacantAddress(used: Set<string>, key: string) {
  if (!used.has(key)) return key;
  const prefix = `work-system-${key}`;
  if (!used.has(prefix)) return prefix;
  let n = 2;
  while (used.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}
function snapshotHash(files: Record<string, string>) {
  return createHash("sha256")
    .update(
      JSON.stringify(
        Object.keys(files)
          .sort()
          .map((path) => [path, files[path]]),
      ),
    )
    .digest("hex");
}
async function loadRelease(directory?: string) {
  const index = await builtinIndex(directory);
  if (!index) return;
  const packages = [];
  for (const entry of index.packages) {
    const source = await readIncluded(entry.name, directory, entry.treeSha);
    if (source.commitSha !== index.commit)
      invalid("The release catalog changed during deployment.");
    packages.push({ entry, source });
  }
  return { index, packages };
}
type Release = NonNullable<Awaited<ReturnType<typeof loadRelease>>>;
async function confirmRelease(release: Release, directory?: string) {
  if (!isDeepStrictEqual(release.index, await builtinIndex(directory)))
    invalid("The release catalog changed during deployment.");
}
async function installRelease(
  ctx: CommandContext,
  { index, packages }: Release,
) {
  await lockPluginChanges(ctx);
  const workspaceId = ctx.actor.workspaceId;
  const existing = await ctx.db
    .select()
    .from(plugins)
    .where(eq(plugins.workspaceId, workspaceId));
  const used = new Set(existing.map((p) => p.name));
  for (const { entry, source } of packages) {
    const bundle = declaredSource(source);
    const meta = bundle.metadata;
    let installed = existing.find(
      (p) => p.sourceType === "bundled" && p.path === entry.name,
    );
    if (!installed) {
      // Adopt a historical server-marked Included source only when its retained bytes prove the release.
      const legacy = existing.find(
        (p) =>
          p.sourceType === "included" &&
          p.projectId === null &&
          p.path === entry.name,
      );
      if (legacy) {
        const releases = await ctx.db
          .select()
          .from(pluginReleases)
          .where(eq(pluginReleases.pluginId, legacy.id));
        const bytes = Object.fromEntries(
          source.files.map((f) => [
            f.path,
            Buffer.from(f.bytes).toString("base64"),
          ]),
        );
        const proven = releases.some(
          (r) =>
            (r.commitSha === index.commit &&
              r.treeSha === entry.treeSha &&
              isDeepStrictEqual(r.files, bytes)) ||
            index.history?.some(
              (old) =>
                old.name === entry.name &&
                old.commit === r.commitSha &&
                old.treeSha === r.treeSha &&
                old.snapshotSha256 === snapshotHash(r.files),
            ),
        );
        if (proven) {
          [installed] = await ctx.db
            .update(plugins)
            .set({ sourceType: "bundled" })
            .where(eq(plugins.id, legacy.id))
            .returning();
        }
      }
    }
    if (!installed) {
      const address = vacantAddress(used, entry.name);
      await addRelease(ctx, source, {}, address);
      used.add(address);
      continue;
    }
    const before = installed.enabled
      ? (await releaseInfo(ctx, installed)).catalog.metadata.fileTypes
      : [];
    const { releaseId } = await stageProjectRelease(ctx, installed.id, source);
    const files = Object.fromEntries(
      source.files.map((f) => [
        f.path,
        Buffer.from(f.bytes).toString("base64"),
      ]),
    );
    const checkedCatalog = { metadata: meta, skills: bundle.skills, tools: [] };
    const [copy] = await ctx.db
      .select({ files: pluginReleases.files, catalog: pluginReleases.catalog })
      .from(pluginReleases)
      .where(eq(pluginReleases.id, releaseId));
    if (!copy) invalid("Bundled release disappeared.");
    const repaired =
      !isDeepStrictEqual(files, copy.files) ||
      !isDeepStrictEqual(checkedCatalog, copy.catalog);
    if (repaired)
      await ctx.db
        .update(pluginReleases)
        .set({ files, catalog: checkedCatalog })
        .where(eq(pluginReleases.id, releaseId));
    if (
      !repaired &&
      installed.enabled &&
      installed.activeReleaseId === releaseId
    )
      continue;
    await ctx.db
      .update(pluginReleases)
      .set({ wasActive: true })
      .where(eq(pluginReleases.id, releaseId));
    await ctx.db
      .update(plugins)
      .set({
        enabled: true,
        activeReleaseId: releaseId,
        latestReleaseId: releaseId,
        typeOrder: await nextTypeOrder(ctx, installed, before, meta.fileTypes),
      })
      .where(eq(plugins.id, installed.id));
    await ctx.emit(
      "plugin.changed",
      { pluginId: installed.id, releaseId },
      { type: "workspace" },
    );
  }
}

export async function provisionWorkspaceBuiltins(
  ctx: CommandContext,
  directory?: string,
) {
  const release = await loadRelease(directory);
  if (!release) return;
  await installRelease(ctx, release);
  await confirmRelease(release, directory);
}
export async function provisionExistingWorkspaces(
  db: Database,
  directory?: string,
) {
  const release = await loadRelease(directory);
  if (!release) return;
  await db.transaction(async (tx) => {
    const owners = await tx
      .select({ memberId: members.id, workspaceId: members.workspaceId })
      .from(members)
      .where(and(eq(members.active, true), eq(members.role, "owner")))
      .orderBy(members.workspaceId);
    for (const owner of owners)
      await installRelease(context(tx, { ...owner, role: "owner" }), release);
    await confirmRelease(release, directory);
  });
}
