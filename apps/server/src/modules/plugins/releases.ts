import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { installationSecret } from "@work-system/db/connection";
import {
  events,
  members,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import {
  pluginDataRemovals,
  pluginExtensionDefaults,
  pluginReleases,
  plugins,
} from "@work-system/db/schema/plugins";
import { agentToolName } from "@work-system/protocol/agent-runs";
import {
  observedGlobalStatus,
  pluginFileType,
} from "@work-system/protocol/plugins";
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { agentCommands } from "../../agent-commands.ts";
import { type CommandContext, CommandError } from "../../registry.ts";
import { memberPreferences } from "../account/members.ts";
import { requireProject } from "../projects/access.ts";
import type { ProjectPluginSource } from "../projects/plugin-source.ts";
import { isBuiltin } from "./included.ts";
import {
  type Bundle,
  type Catalog,
  catalog,
  invalid,
  prepare,
} from "./package.ts";
import {
  assertServerPluginRuntime,
  inError,
  inspectRuntime,
  stopPlugin,
} from "./runtime.ts";
import { dataRoot } from "./sandbox.ts";
export type Installation = typeof plugins.$inferSelect;
export const missing = () =>
  new CommandError("not_found", "Plugin or connected resource not found.", 404);
export const forbidden = () =>
  new CommandError("forbidden", "Permission denied.", 403);
export const builtInReadOnly = () =>
  new CommandError(
    "forbidden",
    "This plugin is managed by the server release.",
    403,
  );
export const manager = (ctx: CommandContext, p: Installation) =>
  ctx.actor.role !== "member" || p.addedBy === ctx.actor.memberId;
export async function installation(
  ctx: CommandContext,
  id: string,
  options: { manage?: boolean; lock?: boolean | "share" } = {},
) {
  const selector = z.uuid().safeParse(id).success
    ? eq(plugins.id, id)
    : eq(plugins.name, id);
  const q = ctx.db
    .select()
    .from(plugins)
    .where(and(eq(plugins.workspaceId, ctx.actor.workspaceId), selector));
  const [p] = await (options.lock
    ? q.for(options.lock === "share" ? "share" : "update")
    : q);
  if (!p || (!p.enabled && !manager(ctx, p))) throw missing();
  if (options.manage && !manager(ctx, p)) throw forbidden();
  return p;
}
const summaryColumns = {
  id: pluginReleases.id,
  pluginId: pluginReleases.pluginId,
  commitSha: pluginReleases.commitSha,
  treeSha: pluginReleases.treeSha,
  wasActive: pluginReleases.wasActive,
  catalog: pluginReleases.catalog,
  createdAt: pluginReleases.createdAt,
};
export async function releaseInfo(
  ctx: CommandContext,
  p: Installation,
  id = p.activeReleaseId,
) {
  const [row] = await ctx.db
    .select(summaryColumns)
    .from(pluginReleases)
    .where(and(eq(pluginReleases.pluginId, p.id), eq(pluginReleases.id, id)));
  if (!row) throw missing();
  return { ...row, catalog: catalog.parse(row.catalog) };
}
export const installationSource = (p: Installation) =>
  isBuiltin(p)
    ? ("included" as const)
    : p.sourceType === "remote"
      ? ("remote" as const)
      : p.projectId
        ? ("project" as const)
        : ("package" as const);
export async function lockPluginChanges(ctx: CommandContext) {
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`builtin-plugins:${ctx.actor.workspaceId}`},0))`,
  );
}
export function item(
  ctx: CommandContext,
  p: Installation,
  meta: Catalog["metadata"],
) {
  return {
    ...meta,
    globalStatus: globalStatus(p, meta),
    name: p.name,
    source: installationSource(p),
    runOn: meta.runOn === null ? null : p.executionLocation,
    id: p.id,
    activeReleaseId: p.activeReleaseId,
    latestReleaseId: p.latestReleaseId,
    status: !p.enabled
      ? ("disabled" as const)
      : inError(p.id)
        ? ("error" as const)
        : ("enabled" as const),
    addedBy: p.addedBy,
    builtIn: isBuiltin(p),
    canManage: !isBuiltin(p) && manager(ctx, p),
    // A candidate that failed its latest preparation is not offered as an update.
    updateAvailable:
      !isBuiltin(p) &&
      manager(ctx, p) &&
      p.latestReleaseId !== p.activeReleaseId &&
      !p.prepareError,
  };
}
export async function installed(ctx: CommandContext) {
  return ctx.db
    .select({ plugin: plugins, catalog: pluginReleases.catalog })
    .from(plugins)
    .innerJoin(pluginReleases, eq(pluginReleases.id, plugins.activeReleaseId))
    .where(eq(plugins.workspaceId, ctx.actor.workspaceId))
    .orderBy(asc(plugins.name));
}
// Whether an installation offers a Global app. A workspace release never
// establishes which entrypoints a particular device started, so a device
// installation stays unverified until a member's device reports its tools
// (PE-09). It is treated as offering a Global app until then.
export function globalStatus(
  p: Pick<Installation, "executionLocation">,
  metadata: Catalog["metadata"],
) {
  return p.executionLocation === "device"
    ? ("unverified" as const)
    : observedGlobalStatus(metadata.entrypoints);
}
// The File and Preview entrypoints an installation offers for one extension.
// A device installation lists its tools only on members' devices after Allow,
// so every declared file type counts as having both. The device checks them
// when it starts (PE-09) and when it opens a view.
export function fileTypeEntrypoints(
  p: Pick<Installation, "executionLocation">,
  metadata: Catalog["metadata"],
  extension: string,
) {
  if (p.executionLocation === "device")
    return { file: true, preview: { header: true } };
  const entries = metadata.entrypoints.filter((e) =>
    e.extensions.includes(extension),
  );
  const preview = entries.find((e) => e.type === "preview");
  return {
    file: entries.some((e) => e.type === "file"),
    preview: preview ? { header: preview.header ?? true } : null,
  };
}
export async function nextTypeOrder(
  ctx: CommandContext,
  p: Pick<Installation, "typeOrder">,
  before: Catalog["metadata"]["fileTypes"],
  after: Catalog["metadata"]["fileTypes"],
) {
  const key = (type: (typeof before)[number]) =>
    `${type.kind}:${type.extension}`;
  const retained = new Set(before.map(key));
  const [workspace] = await ctx.db
    .select({ sequence: workspaces.sequence })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.actor.workspaceId));
  if (!workspace) throw missing();
  const order: Record<string, number> = {};
  for (const type of after) {
    const k = key(type);
    const rank = retained.has(k) ? p.typeOrder[k] : workspace.sequence + 1;
    if (rank !== undefined) order[k] = rank;
  }
  return order;
}
type FileTypes = Catalog["metadata"]["fileTypes"];
type Requirements = Record<string, string[]>;

function intersectRequired(history: Requirements, types: FileTypes) {
  const result = { ...history };
  for (const type of types) {
    if (type.kind !== "folder") continue;
    const previous = Object.hasOwn(result, type.extension)
      ? result[type.extension]
      : undefined;
    result[type.extension] = previous
      ? previous.filter((p) => type.required.includes(p))
      : type.required;
  }
  return result;
}

function activationEvents(p: Installation) {
  return and(
    eq(events.workspaceId, p.workspaceId),
    eq(events.type, "plugin.changed"),
    sql`${events.payload}->>'pluginId'=${p.id}`,
  );
}

async function requireCompatibleTemplate(
  ctx: CommandContext,
  p: Installation,
  before: FileTypes,
  after: FileTypes,
  stored?: { id: string; wasActive: boolean },
) {
  if (stored?.wasActive || stored?.id === p.activeReleaseId) return;
  const expanded = after.some((type) => {
    const old = before.find(
      (t) => t.extension === type.extension && t.kind === type.kind,
    );
    return old && type.required.some((path) => !old.required.includes(path));
  });
  if (!expanded) return;
  // For older rows, an activation receipt also proves this is a restore.
  if (stored) {
    const [receipt] = await ctx.db
      .select({ sequence: events.sequence })
      .from(events)
      .where(
        and(
          activationEvents(p),
          sql`${events.payload}->>'releaseId'=${stored.id}`,
        ),
      )
      .limit(1);
    if (receipt) return;
  }
  invalid("An existing file type cannot gain new required paths.");
}

async function requiredHistory(
  ctx: CommandContext,
  p: Installation,
  current: FileTypes,
) {
  if (p.folderRequirements) return p.folderRequirements;
  const activeIds = ctx.db
    .select({ id: sql<string>`${events.payload}->>'releaseId'` })
    .from(events)
    .where(activationEvents(p));
  const history = await ctx.db
    .select({
      types: sql<unknown>`${pluginReleases.catalog}->'metadata'->'fileTypes'`,
    })
    .from(pluginReleases)
    .where(
      and(
        eq(pluginReleases.pluginId, p.id),
        or(
          eq(pluginReleases.wasActive, true),
          inArray(sql<string>`${pluginReleases.id}::text`, activeIds),
        ),
      ),
    );
  return history.reduce<Requirements>(
    (acc, row) =>
      intersectRequired(acc, pluginFileType.array().parse(row.types)),
    intersectRequired({}, current),
  );
}
export async function recognizedTypes(
  ctx: CommandContext,
  p: Installation,
  types: FileTypes,
) {
  if (!types.some((t) => t.kind === "folder")) return types;
  const history = await requiredHistory(ctx, p, types);
  return types.map((t) =>
    t.kind === "folder" && Object.hasOwn(history, t.extension)
      ? { ...t, required: history[t.extension] ?? t.required }
      : t,
  );
}

export async function listActiveFileTypes(
  ctx: CommandContext,
  { forProjectPreview = false }: { forProjectPreview?: boolean } = {},
) {
  const installations = await installed(ctx);
  const ranks = new Map(
    installations.map((r) => [r.plugin.id, r.plugin.typeOrder]),
  );
  const rows = (
    await Promise.all(
      installations
        .filter((r) => r.plugin.enabled)
        .map(async ({ plugin, catalog: raw }) => {
          const { metadata } = catalog.parse(raw);
          return (
            await recognizedTypes(ctx, plugin, metadata.fileTypes)
          ).flatMap((type) => {
            // The bundled editor also registers ordinary text and code (including
            // WebVTT). Its registration alone must not make these custom files.
            // Keep all custom handlers, even ones sharing a name or extension.
            if (
              forProjectPreview &&
              type.kind === "file" &&
              isBuiltin(plugin) &&
              plugin.path === "text-editor"
            )
              return [];
            const { file, preview } = fileTypeEntrypoints(
              plugin,
              metadata,
              type.extension,
            );
            if (!file) return [];
            return [
              {
                ...type,
                pluginId: plugin.id,
                pluginName: plugin.name,
                pluginDisplayName: metadata.displayName,
                releaseId: plugin.activeReleaseId,
                preview,
              },
            ];
          });
        }),
    )
  ).flat();
  const defaults = await ctx.db
    .select()
    .from(pluginExtensionDefaults)
    .where(eq(pluginExtensionDefaults.workspaceId, ctx.actor.workspaceId));
  const key = (kind: string, extension: string) => `${kind}:${extension}`;
  const configured = new Map(
    defaults.map((d) => [key(d.kind, d.extension), d.pluginId]),
  );
  const unranked = [
    ...new Set(
      rows
        .filter(
          (row) =>
            ranks.get(row.pluginId)?.[key(row.kind, row.extension)] ===
            undefined,
        )
        .map((row) => row.pluginId),
    ),
  ];
  const pluginId = sql<string>`${events.payload}->>'pluginId'`;
  const legacy = unranked.length
    ? await ctx.db
        .select({
          id: pluginId,
          first: sql<number>`min(${events.sequence})`.mapWith(Number),
        })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, ctx.actor.workspaceId),
            eq(events.type, "plugin.changed"),
            inArray(pluginId, unranked),
          ),
        )
        .groupBy(pluginId)
    : [];
  const installedAt = new Map(legacy.map((row) => [row.id, row.first]));
  const rank = (row: (typeof rows)[number]) =>
    ranks.get(row.pluginId)?.[key(row.kind, row.extension)] ??
    installedAt.get(row.pluginId) ??
    0;
  rows.sort((a, b) => rank(a) - rank(b));
  // The stable registration order breaks ties. A release preference never
  // writes to the workspace's explicit choices, including while disabled.
  const selected = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const group = key(row.kind, row.extension);
    const current = selected.get(group);
    const explicit = configured.get(group);
    if (
      !current ||
      explicit === row.pluginId ||
      (current.pluginId !== explicit && row.preferred && !current.preferred)
    )
      selected.set(group, row);
  }
  return rows.map((row) => {
    const group = key(row.kind, row.extension);
    return {
      ...row,
      isDefault: selected.get(group) === row,
      ...(configured.get(group) === row.pluginId && { explicitDefault: true }),
    };
  });
}
export async function notifyPluginManagers(
  ctx: CommandContext,
  p: Pick<Installation, "id" | "addedBy">,
) {
  await ctx.emit("plugin.changed", { pluginId: p.id }, { type: "admins" });
  if (p.addedBy) {
    const [subscriber] = await ctx.db
      .select({ role: members.role })
      .from(members)
      .where(
        and(
          eq(members.id, p.addedBy),
          eq(members.workspaceId, ctx.actor.workspaceId),
          eq(members.active, true),
        ),
      );
    if (subscriber?.role === "member")
      await ctx.emit(
        "plugin.changed",
        { pluginId: p.id },
        { type: "member", id: p.addedBy },
      );
  }
}

const builtinToolNames = new Set<string>(
  [...agentCommands.keys()].flatMap((cmd) => [
    agentToolName(cmd),
    cmd.replaceAll(".", "_"),
  ]),
);

function exposedPluginToolName(pluginName: string, toolName: string) {
  return `plugin_${pluginName.replaceAll("-", "_")}_${toolName}`;
}

export async function checkToolNameCollisions(
  ctx: CommandContext,
  pluginName: string,
  tools: Catalog["tools"],
  excludePluginId?: string,
) {
  if (!tools.length) return;
  const ownExposed = new Set<string>();
  for (const tool of tools) {
    const exposed = exposedPluginToolName(pluginName, tool.name);
    if (ownExposed.has(exposed))
      invalid(`Duplicate plugin tool name: ${tool.name}.`);
    if (builtinToolNames.has(exposed))
      invalid(`Plugin tool name ${exposed} conflicts with a built-in tool.`);
    ownExposed.add(exposed);
  }
  const existing = await installed(ctx);
  for (const row of existing) {
    if (excludePluginId && row.plugin.id === excludePluginId) continue;
    const otherCatalog = catalog.parse(row.catalog);
    for (const otherTool of otherCatalog.tools) {
      const exposed = exposedPluginToolName(row.plugin.name, otherTool.name);
      if (ownExposed.has(exposed))
        invalid(
          `Plugin tool name ${exposed} conflicts with installed plugin ${row.plugin.name}.`,
        );
    }
  }
}

export async function savePreparationResult(
  ctx: CommandContext,
  p: Installation,
  failure: Installation["prepareError"],
  announced: boolean,
) {
  if (
    failure?.commitSha === p.prepareError?.commitSha &&
    failure?.treeSha === p.prepareError?.treeSha &&
    failure?.message === p.prepareError?.message
  )
    return;
  await ctx.db
    .update(plugins)
    .set({ prepareError: failure })
    .where(eq(plugins.id, p.id));
  if (announced || failure?.message === p.prepareError?.message) return;
  await notifyPluginManagers(ctx, p);
}

export async function listProjectPluginSources(
  ctx: CommandContext,
  projectId: string,
) {
  await requireProject(ctx, projectId);
  return ctx.db
    .select({
      pluginId: plugins.id,
      projectId: plugins.projectId,
      path: plugins.path,
      addedBy: plugins.addedBy,
      hasPrepareError: isNotNull(plugins.prepareError),
      commitSha: pluginReleases.commitSha,
      treeSha: pluginReleases.treeSha,
    })
    .from(plugins)
    .innerJoin(pluginReleases, eq(plugins.latestReleaseId, pluginReleases.id))
    .where(
      and(
        eq(plugins.workspaceId, ctx.actor.workspaceId),
        eq(plugins.projectId, projectId),
      ),
    );
}
const environment = z.record(z.string(), z.string());
async function secretKey() {
  return Buffer.from(
    await installationSecret(dataRoot(), "plugins.secret"),
    "hex",
  );
}
export async function seal(env: Record<string, string>, pluginId: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", await secretKey(), iv);
  cipher.setAAD(Buffer.from(pluginId));
  const data = Buffer.concat([
    cipher.update(JSON.stringify(env), "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), data]
    .map((b) => b.toString("base64url"))
    .join(".");
}
async function unseal(p: Installation) {
  return unsealFields(p.encryptedEnv, p.id);
}
export async function unsealFields(encrypted: string, binding: string) {
  const [iv, tag, data] = encrypted.split(".");
  if (!iv || !tag || !data) throw new Error("Invalid plugin credentials.");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    await secretKey(),
    Buffer.from(iv, "base64url"),
  );
  cipher.setAAD(Buffer.from(binding));
  cipher.setAuthTag(Buffer.from(tag, "base64url"));
  return environment.parse(
    JSON.parse(
      Buffer.concat([
        cipher.update(Buffer.from(data, "base64url")),
        cipher.final(),
      ]).toString(),
    ),
  );
}
function checkEnv(keys: string[], values: Record<string, string>) {
  if (
    keys.some((key) => !values[key]) ||
    Object.keys(values).some((key) => !keys.includes(key))
  )
    throw new CommandError(
      "setup_required",
      "Supply the declared environment variables.",
      409,
    );
}
type ReleaseSource = Omit<ProjectPluginSource, "projectId"> & {
  projectId: string | null;
};
export function declaredSource(source: ReleaseSource) {
  try {
    return prepare(source.files);
  } catch (error) {
    if (error instanceof z.ZodError)
      invalid(
        error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(" "),
      );
    throw error;
  }
}

export async function checkName(ctx: CommandContext, name: string) {
  const [existing] = await ctx.db
    .select({ id: plugins.id })
    .from(plugins)
    .where(
      and(
        eq(plugins.workspaceId, ctx.actor.workspaceId),
        eq(plugins.name, name),
      ),
    );
  if (existing)
    throw new CommandError(
      "name_taken",
      "A plugin already uses this name.",
      409,
    );
}

export async function validateBundle(
  bundle: Bundle,
  env: Record<string, string> = {},
  requireEnv = false,
) {
  try {
    if (requireEnv) checkEnv(bundle.metadata.envKeys, env);
    const inspected = await inspectRuntime(bundle, env);
    return { bundle, inspected };
  } catch (error) {
    if (error instanceof CommandError) throw error;
    if (error instanceof z.ZodError)
      invalid(
        error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(" "),
      );
    throw new CommandError("invalid_plugin", "Plugin validation failed.", 422);
  }
}
async function inspectForLocation(
  bundle: Bundle,
  location: Installation["executionLocation"],
  env: Record<string, string>,
  requireEnv: boolean,
): Promise<Catalog> {
  if (location === "device") {
    if (!bundle.server)
      invalid("A device installation requires an MCP server.");
    if (Object.keys(env).length)
      invalid("Device settings belong to each member.");
    return {
      metadata: { ...bundle.metadata, runOn: location },
      tools: [],
      skills: bundle.skills,
    };
  }
  if (bundle.server) await assertServerPluginRuntime();
  const { inspected } = await validateBundle(bundle, env, requireEnv);
  return {
    ...inspected,
    metadata: { ...inspected.metadata, runOn: bundle.server ? location : null },
  };
}
function snapshot(bundle: Bundle) {
  return Object.fromEntries(
    [...bundle.content].map(([path, bytes]) => [
      path,
      Buffer.from(bytes).toString("base64"),
    ]),
  );
}
export async function addRelease(
  ctx: CommandContext,
  source: ReleaseSource,
  env: Record<string, string>,
  bundledAddress?: string,
  runOn?: "server" | "device",
) {
  await lockPluginChanges(ctx);
  if (source.projectId !== null) await requireProject(ctx, source.projectId);
  const bundle = declaredSource(source);
  const address = bundledAddress ?? bundle.metadata.name;
  await checkName(ctx, address);
  // Packages with server code declare "device" unless plugin.json says otherwise
  // (P-152). Only packages with screens alone reach the fallback.
  const location = runOn ?? bundle.metadata.runOn ?? "server";
  const inspected = await inspectForLocation(bundle, location, env, true);
  await checkToolNameCollisions(ctx, address, inspected.tools);
  return saveInstallation(
    ctx,
    source,
    address,
    bundledAddress ? "bundled" : source.projectId ? "project" : "package",
    env,
    inspected,
    snapshot(bundle),
    location,
  );
}
export async function saveInstallation(
  ctx: CommandContext,
  source: Omit<ReleaseSource, "files">,
  address: string,
  sourceType: "bundled" | "project" | "package" | "remote",
  env: Record<string, string>,
  inspected: Catalog,
  files: Record<string, string>,
  location: "server" | "device" = "server",
) {
  const id = randomUUID(),
    releaseId = randomUUID();
  const [p] = await ctx.db
    .insert(plugins)
    .values({
      id,
      workspaceId: ctx.actor.workspaceId,
      name: address,
      sourceType,
      projectId: source.projectId,
      path: source.path,
      folderRequirements: intersectRequired({}, inspected.metadata.fileTypes),
      typeOrder: await nextTypeOrder(
        ctx,
        { typeOrder: {} },
        [],
        inspected.metadata.fileTypes,
      ),
      addedBy: sourceType === "bundled" ? null : ctx.actor.memberId,
      activeReleaseId: releaseId,
      latestReleaseId: releaseId,
      executionLocation: location,
      encryptedEnv: await seal(env, id),
    })
    .onConflictDoNothing()
    .returning();
  if (!p)
    throw new CommandError(
      "name_taken",
      "A plugin already uses this name.",
      409,
    );
  await ctx.db.insert(pluginReleases).values({
    id: releaseId,
    wasActive: true,
    pluginId: id,
    commitSha: source.commitSha,
    treeSha: source.treeSha,
    createdBy: ctx.actor.memberId,
    files,
    catalog: inspected,
  });
  await ctx.emit(
    "plugin.changed",
    { pluginId: id, releaseId },
    { type: "workspace" },
  );
  return item(ctx, p, inspected.metadata);
}
export async function stageProjectRelease(
  ctx: CommandContext,
  pluginId: string,
  source: ReleaseSource,
) {
  const p = await installation(ctx, pluginId, { lock: true });
  if (p.projectId !== null) await requireProject(ctx, p.projectId);
  if (source.projectId !== p.projectId || source.path !== p.path)
    throw forbidden();
  const [stored] = await ctx.db
    .select(summaryColumns)
    .from(pluginReleases)
    .where(
      and(
        eq(pluginReleases.pluginId, p.id),
        eq(pluginReleases.treeSha, source.treeSha),
      ),
    );
  let id: string;
  if (stored) {
    id = stored.id;
    if (!isBuiltin(p) && id !== p.activeReleaseId) {
      const current = await releaseInfo(ctx, p);
      await requireCompatibleTemplate(
        ctx,
        p,
        current.catalog.metadata.fileTypes,
        catalog.parse(stored.catalog).metadata.fileTypes,
        stored,
      );
    }
    if (id === p.latestReleaseId) return { releaseId: id, changed: false };
  } else {
    const bundle = declaredSource(source);
    if (bundle.metadata.name !== (isBuiltin(p) ? p.path : p.name))
      invalid("The release cannot rename the installed plugin.");
    if (!isBuiltin(p)) {
      const current = await releaseInfo(ctx, p);
      await requireCompatibleTemplate(
        ctx,
        p,
        current.catalog.metadata.fileTypes,
        bundle.metadata.fileTypes,
      );
    }
    const needsServerEnv =
      p.executionLocation === "server" && Boolean(bundle.server);
    const inspected = await inspectForLocation(
      bundle,
      p.executionLocation,
      needsServerEnv ? await unseal(p) : {},
      needsServerEnv,
    );
    await checkToolNameCollisions(ctx, p.name, inspected.tools, p.id);
    id = randomUUID();
    await ctx.db.insert(pluginReleases).values({
      id,
      pluginId: p.id,
      commitSha: source.commitSha,
      treeSha: source.treeSha,
      createdBy: ctx.actor.memberId,
      files: snapshot(bundle),
      catalog: inspected,
    });
  }
  await ctx.db
    .update(plugins)
    .set({ latestReleaseId: id })
    .where(eq(plugins.id, p.id));
  await pruneReleaseHistory(ctx, p, id);
  await ctx.emit("plugin.changed", { pluginId: p.id }, { type: "admins" });
  if (p.addedBy)
    await ctx.emit(
      "plugin.changed",
      { pluginId: p.id },
      { type: "member", id: p.addedBy },
    );
  return { releaseId: id, changed: true };
}
export async function pruneReleaseHistory(
  ctx: CommandContext,
  p: Installation,
  id: string,
) {
  const history = await ctx.db
    .select({ id: pluginReleases.id })
    .from(pluginReleases)
    .where(eq(pluginReleases.pluginId, p.id))
    .orderBy(desc(pluginReleases.createdAt), desc(pluginReleases.id));
  const keep = new Set([p.activeReleaseId, id]);
  for (const r of history) if (keep.size < 20) keep.add(r.id);
  const prune = history.filter((r) => !keep.has(r.id)).map((r) => r.id);
  if (prune.length) {
    if (p.folderRequirements === null) {
      const active = await releaseInfo(ctx, p);
      await ctx.db
        .update(plugins)
        .set({
          folderRequirements: await requiredHistory(
            ctx,
            p,
            active.catalog.metadata.fileTypes,
          ),
        })
        .where(eq(plugins.id, p.id));
    }
    await ctx.db
      .delete(pluginReleases)
      .where(inArray(pluginReleases.id, prune));
  }
}
export async function activatePluginRelease(
  ctx: CommandContext,
  pluginId: string,
  releaseId: string,
) {
  await lockPluginChanges(ctx);
  const p = await installation(ctx, pluginId, { manage: true, lock: true });
  if (isBuiltin(p)) throw builtInReadOnly();
  if (p.sourceType === "remote")
    throw new CommandError(
      "forbidden",
      "This service manages its own releases.",
      403,
    );
  const next = await releaseInfo(ctx, p, releaseId);
  await checkToolNameCollisions(ctx, p.name, next.catalog.tools, p.id);
  const before = (await releaseInfo(ctx, p)).catalog.metadata.fileTypes;
  await requireCompatibleTemplate(
    ctx,
    p,
    before,
    next.catalog.metadata.fileTypes,
    next,
  );
  // Also retain proof for a legacy active release whose installation receipt omitted its ID.
  await ctx.db
    .update(pluginReleases)
    .set({ wasActive: true })
    .where(
      and(
        inArray(pluginReleases.id, [p.activeReleaseId, releaseId]),
        eq(pluginReleases.wasActive, false),
      ),
    );
  await ctx.db
    .update(plugins)
    .set({
      activeReleaseId: releaseId,
      folderRequirements: intersectRequired(
        await requiredHistory(ctx, p, before),
        next.catalog.metadata.fileTypes,
      ),
      typeOrder: await nextTypeOrder(
        ctx,
        p,
        before,
        next.catalog.metadata.fileTypes,
      ),
    })
    .where(eq(plugins.id, p.id));
  await ctx.emit(
    "plugin.changed",
    { pluginId: p.id, releaseId },
    { type: "workspace" },
  );
  return { pluginId: p.id, releaseId };
}
// Only package HTML, never a view, a tool result or a project file. The query
// still checks the exact release row after the caller authorizes the target.
// A repair can replace a bundled release in place, so check its PostgreSQL
// row version too. CASE avoids extracting and transferring the large JSON
// field again on a hit.
const screens = new Map<string, { revision: string; content: string }>();
const maxScreenBytes = 144 * 1024 * 1024;
let screenBytes = 0;

export async function readReleaseFile(
  ctx: CommandContext,
  pluginId: string,
  releaseId: string,
  path: string,
) {
  const key = /\.html?$/i.test(path)
    ? JSON.stringify([ctx.actor.workspaceId, pluginId, releaseId, path])
    : undefined;
  const cached = key && screens.get(key);
  const content = sql<string | null>`${pluginReleases.files} ->> ${path}::text`;
  const [row] = await ctx.db
    .select({
      revision: sql<string>`xmin::text`,
      content: cached
        ? sql<
            string | null
          >`case when xmin::text <> ${cached.revision} then ${content} end`
        : content,
    })
    .from(pluginReleases)
    .where(
      and(
        eq(pluginReleases.pluginId, pluginId),
        eq(pluginReleases.id, releaseId),
      ),
    );
  if (!row) throw missing();
  const bytes =
    cached && row.revision === cached.revision ? cached.content : row.content;
  if (bytes == null) throw missing();
  if (key && bytes.length <= maxScreenBytes) {
    // The release stores ASCII base64. A concurrent read may have filled
    // this slot while the query was running.
    screenBytes -= screens.get(key)?.content.length ?? 0;
    screens.delete(key);
    screens.set(key, { revision: row.revision, content: bytes });
    screenBytes += bytes.length;
    for (const [id, screen] of screens) {
      if (screenBytes <= maxScreenBytes && screens.size <= 32) break;
      screenBytes -= screen.content.length;
      screens.delete(id);
    }
  }
  return bytes;
}
export async function loadRuntime(
  ctx: CommandContext,
  p: Installation,
  id: string,
) {
  if (p.executionLocation === "device") throw forbidden();
  const [r] = await ctx.db
    .select({ files: pluginReleases.files })
    .from(pluginReleases)
    .where(and(eq(pluginReleases.pluginId, p.id), eq(pluginReleases.id, id)));
  if (!r) throw missing();
  const bundle = prepare(
    Object.entries(r.files).map(([path, data]) => ({
      path,
      bytes: Buffer.from(data, "base64"),
    })),
  );
  const values = await unseal(p);
  const env = Object.fromEntries(
    bundle.metadata.envKeys.map((k) => [k, values[k] ?? ""]),
  );
  checkEnv(bundle.metadata.envKeys, env);
  return { bundle, env };
}
export async function setPluginRunOn(
  ctx: CommandContext,
  pluginId: string,
  runOn: "server" | "device",
  env?: Record<string, string>,
) {
  await lockPluginChanges(ctx);
  const p = await installation(ctx, pluginId, { manage: true, lock: true });
  if (isBuiltin(p)) throw builtInReadOnly();
  if (p.sourceType === "remote")
    throw new CommandError(
      "invalid_input",
      "Remote services do not change execution location.",
    );
  const [activeRow] = await ctx.db
    .select({
      id: pluginReleases.id,
      files: pluginReleases.files,
      catalog: pluginReleases.catalog,
    })
    .from(pluginReleases)
    .where(
      and(
        eq(pluginReleases.pluginId, p.id),
        eq(pluginReleases.id, p.activeReleaseId),
      ),
    );
  if (!activeRow) throw missing();
  const currentCatalog = catalog.parse(activeRow.catalog);
  if (currentCatalog.metadata.runOn === null)
    throw new CommandError(
      "invalid_input",
      "This plugin has no server code to move.",
    );
  if (runOn === "device") {
    if (env && Object.keys(env).length)
      invalid("Device settings belong to each member.");
    await ctx.db
      .update(plugins)
      .set({ executionLocation: "device" })
      .where(eq(plugins.id, p.id));
    await stopPlugin(p.id);
    await ctx.emit(
      "plugin.changed",
      { pluginId: p.id, releaseId: p.activeReleaseId },
      { type: "workspace" },
    );
    return item(
      ctx,
      { ...p, executionLocation: "device" },
      currentCatalog.metadata,
    );
  }
  await assertServerPluginRuntime();
  const bundle = prepare(
    Object.entries(activeRow.files).map(([path, data]) => ({
      path,
      bytes: Buffer.from(data, "base64"),
    })),
  );
  const saved = await unseal(p);
  const merged = {
    ...Object.fromEntries(
      Object.entries(saved).filter(
        ([k, v]) => bundle.metadata.envKeys.includes(k) && v !== "",
      ),
    ),
    ...(env ?? {}),
  };
  const inspected = await inspectForLocation(bundle, "server", merged, true);
  await checkToolNameCollisions(ctx, p.name, inspected.tools, p.id);
  await ctx.db
    .update(plugins)
    .set({
      executionLocation: "server",
      encryptedEnv: await seal(merged, p.id),
    })
    .where(eq(plugins.id, p.id));
  await ctx.db
    .update(pluginReleases)
    .set({ catalog: inspected })
    .where(eq(pluginReleases.id, activeRow.id));
  await stopPlugin(p.id);
  await ctx.emit(
    "plugin.changed",
    { pluginId: p.id, releaseId: p.activeReleaseId },
    { type: "workspace" },
  );
  return item(ctx, { ...p, executionLocation: "server" }, inspected.metadata);
}

export async function updateEnv(
  ctx: CommandContext,
  p: Installation,
  values: Record<string, string>,
) {
  if (p.executionLocation === "device") throw forbidden();
  const r = await releaseInfo(ctx, p);
  const existing = await unseal(p);
  const merged = {
    ...Object.fromEntries(
      Object.entries(existing).filter(([key]) =>
        r.catalog.metadata.envKeys.includes(key),
      ),
    ),
    ...values,
  };
  checkEnv(r.catalog.metadata.envKeys, merged);
  await ctx.db
    .update(plugins)
    .set({ encryptedEnv: await seal(merged, p.id) })
    .where(eq(plugins.id, p.id));
  await stopPlugin(p.id);
}
export async function remove(ctx: CommandContext, p: Installation) {
  await ctx.db.insert(pluginDataRemovals).values({ pluginId: p.id });
  await ctx.db.delete(plugins).where(eq(plugins.id, p.id));
  const accounts = await ctx.db
    .update(members)
    .set({
      pinnedPlugins: sql`array_remove(${members.pinnedPlugins},${p.id}::uuid)`,
    })
    .where(
      and(
        eq(members.workspaceId, p.workspaceId),
        sql`${p.id}::uuid=any(${members.pinnedPlugins})`,
      ),
    )
    .returning();
  for (const m of accounts)
    await ctx.emit("preferences.updated", memberPreferences(m), {
      type: "member",
      id: m.id,
    });
  await stopPlugin(p.id);
  await ctx.emit("plugin.removed", { pluginId: p.id }, { type: "workspace" });
}
export async function history(ctx: CommandContext, p: Installation) {
  const rows = await ctx.db
    .select({
      ...summaryColumns,
      createdByName: user.name,
    })
    .from(pluginReleases)
    .leftJoin(user, eq(user.id, pluginReleases.createdBy))
    .where(eq(pluginReleases.pluginId, p.id))
    .orderBy(desc(pluginReleases.createdAt));
  return rows.map((r) => {
    const snapshot = catalog.parse(r.catalog);
    return {
      id: r.id,
      version: snapshot.metadata.version,
      source: installationSource(p),
      packageHash: r.treeSha,
      commitSha: r.commitSha,
      createdByName: r.createdByName ?? null,
      createdAt: r.createdAt.toISOString(),
      ...(p.sourceType === "remote" && { toolCount: snapshot.tools.length }),
    };
  });
}
