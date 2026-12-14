import { createHmac, timingSafeEqual } from "node:crypto";
import { installationSecret } from "@work-system/db/connection";
import { user } from "@work-system/db/schema/account";
import {
  devicePluginCatalogs,
  pluginMemberSettings,
  pluginReleases,
} from "@work-system/db/schema/plugins";
import { checkEntrypoints, entrypoints } from "@work-system/plugin-runtime";
import {
  catalogDevice,
  devicePluginTool,
  observedGlobalStatus,
  type pluginCommands,
} from "@work-system/protocol/plugins";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { requests } from "../account/request.ts";
import { matchesDevice } from "../agent-runs/device.ts";
import { type Catalog, invalid, pluginError } from "./package.ts";
import {
  forbidden,
  type Installation,
  installation,
  missing,
  releaseInfo,
  seal,
  unsealFields,
} from "./releases.ts";
import { dataRoot } from "./sandbox.ts";

type Proof = z.output<typeof catalogDevice>;
export function assertRuntimeCaller(ctx: CommandContext, proof: Proof) {
  const state = requests.getStore();
  const sessionId = state?.sessionId;
  if (
    !sessionId ||
    state.headers.has("origin") ||
    state.headers.has("sec-fetch-site") ||
    ctx.actor.agentId ||
    !matchesDevice(proof.deviceId, proof.deviceKey)
  )
    throw forbidden();
  return sessionId;
}
async function activeDevice(
  ctx: CommandContext,
  pluginId: string,
  releaseId?: string,
) {
  const p = await installation(ctx, pluginId, { lock: true });
  if (
    !p.enabled ||
    p.executionLocation !== "device" ||
    (releaseId && p.activeReleaseId !== releaseId)
  )
    throw missing();
  return p;
}
function binding(p: Installation, memberId: string) {
  return JSON.stringify([p.workspaceId, p.id, memberId]);
}
async function fields(ctx: CommandContext, p: Installation, keys: string[]) {
  const [row] = await ctx.db
    .select()
    .from(pluginMemberSettings)
    .where(
      and(
        eq(pluginMemberSettings.pluginId, p.id),
        eq(pluginMemberSettings.memberId, ctx.actor.memberId),
      ),
    );
  const values = row
    ? await unsealFields(row.sealed, binding(p, ctx.actor.memberId))
    : {};
  const env = Object.fromEntries(
    Object.entries(values).filter(
      ([key, value]) => keys.includes(key) && value !== "",
    ),
  );
  return { env, missingEnv: keys.filter((k) => !Object.hasOwn(env, k)) };
}
export async function setMemberSecrets(
  ctx: CommandContext,
  i: z.output<typeof pluginCommands.memberSecrets.input>,
) {
  if (ctx.actor.agentId) throw forbidden();
  const p = await activeDevice(ctx, i.pluginId);
  const keys = (await releaseInfo(ctx, p)).catalog.metadata.envKeys;
  if (Object.keys(i.env).some((k) => !keys.includes(k)))
    invalid("Undeclared environment variable.");
  const current = (await fields(ctx, p, keys)).env;
  const nextEnv = Object.fromEntries(
    Object.entries({ ...current, ...i.env }).filter(([, v]) => v !== ""),
  );
  const sealed = await seal(nextEnv, binding(p, ctx.actor.memberId));
  await ctx.db
    .insert(pluginMemberSettings)
    .values({ pluginId: p.id, memberId: ctx.actor.memberId, sealed })
    .onConflictDoUpdate({
      target: [pluginMemberSettings.pluginId, pluginMemberSettings.memberId],
      set: { sealed },
    });
  const memberReleases = ctx.db
    .select({ id: pluginReleases.id })
    .from(pluginReleases)
    .where(eq(pluginReleases.pluginId, p.id));
  await ctx.db
    .delete(devicePluginCatalogs)
    .where(
      and(
        eq(devicePluginCatalogs.memberId, ctx.actor.memberId),
        inArray(devicePluginCatalogs.releaseId, memberReleases),
      ),
    );
  await ctx.emit(
    "plugin.changed",
    { pluginId: p.id },
    { type: "member", id: ctx.actor.memberId },
  );
  return { ok: true as const };
}
async function grant(
  p: Installation,
  memberId: string,
  sessionId: string,
  deviceId: string,
  expires: number,
) {
  const key = await installationSecret(dataRoot(), "plugin-download.secret");
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        p.workspaceId,
        p.id,
        p.activeReleaseId,
        memberId,
        sessionId,
        deviceId,
        expires,
      ]),
    )
    .digest("hex");
}
export async function deviceRuntime(
  ctx: CommandContext,
  i: Proof & { pluginId: string },
) {
  const sessionId = assertRuntimeCaller(ctx, i);
  const p = await activeDevice(ctx, i.pluginId);
  const { catalog } = await releaseInfo(ctx, p);
  const [adder] = p.addedBy
    ? await ctx.db
        .select({ name: user.name })
        .from(user)
        .where(eq(user.id, p.addedBy))
    : [];
  const expires = Date.now() + 600000;
  const signature = await grant(
    p,
    ctx.actor.memberId,
    sessionId,
    i.deviceId,
    expires,
  );
  return {
    pluginId: p.id,
    releaseId: p.activeReleaseId,
    pluginName: catalog.metadata.displayName,
    globalStatus: (
      await observedCatalog(ctx, p.activeReleaseId, i.deviceId, catalog)
    ).metadata.globalStatus,
    source: p.path,
    addedBy: adder?.name ?? "",
    downloadUrl: `/api/plugin-packages/${p.id}/${p.activeReleaseId}?expires=${expires}&grant=${signature}`,
    ...(await fields(ctx, p, catalog.metadata.envKeys)),
  };
}
export async function packageResponse(
  ctx: CommandContext,
  pluginId: string,
  releaseId: string,
  request: Request,
) {
  const proof = catalogDevice.safeParse({
    deviceId: request.headers.get("X-Work-System-Device-Id"),
    deviceKey: request.headers.get("X-Work-System-Device-Key"),
  });
  if (!proof.success) throw forbidden();
  const sessionId = assertRuntimeCaller(ctx, proof.data);
  const args = new URL(request.url).searchParams,
    expires = Number(args.get("expires")),
    supplied = args.get("grant");
  if (
    !Number.isSafeInteger(expires) ||
    expires <= Date.now() ||
    !supplied ||
    !z.hash("sha256").safeParse(supplied).success
  )
    throw forbidden();
  const p = await activeDevice(ctx, pluginId, releaseId);
  const expected = await grant(
    p,
    ctx.actor.memberId,
    sessionId,
    proof.data.deviceId,
    expires,
  );
  if (
    !timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(expected, "hex"))
  )
    throw forbidden();
  const [r] = await ctx.db
    .select({ files: pluginReleases.files })
    .from(pluginReleases)
    .where(
      and(eq(pluginReleases.pluginId, p.id), eq(pluginReleases.id, releaseId)),
    );
  if (!r) throw missing();
  return Response.json(
    { files: Object.entries(r.files).map(([path, data]) => ({ path, data })) },
    { headers: { "cache-control": "no-store" } },
  );
}
export async function observedCatalog(
  ctx: CommandContext,
  releaseId: string,
  deviceId: string,
  base: Catalog,
): Promise<Catalog> {
  const [row] = await ctx.db
    .select({ tools: devicePluginCatalogs.tools })
    .from(devicePluginCatalogs)
    .where(
      and(
        eq(devicePluginCatalogs.releaseId, releaseId),
        eq(devicePluginCatalogs.memberId, ctx.actor.memberId),
        eq(devicePluginCatalogs.deviceId, deviceId),
      ),
    );
  if (!row)
    return {
      ...base,
      tools: [],
      metadata: {
        ...base.metadata,
        entrypoints: [],
        globalStatus: "unverified",
      },
    };
  const tools = z.array(devicePluginTool).parse(row.tools);
  const entries = entrypoints(tools);
  return {
    ...base,
    tools,
    metadata: {
      ...base.metadata,
      entrypoints: entries,
      globalStatus: observedGlobalStatus(entries),
    },
  };
}
export async function reportDeviceCatalog(
  ctx: CommandContext,
  i: z.output<typeof pluginCommands.deviceCatalog.input>,
) {
  assertRuntimeCaller(ctx, i);
  const p = await activeDevice(ctx, i.pluginId, i.releaseId),
    r = await releaseInfo(ctx, p);
  if ((await fields(ctx, p, r.catalog.metadata.envKeys)).missingEnv.length)
    throw forbidden();
  if (new Set(i.tools.map((t) => t.name)).size !== i.tools.length)
    invalid("Duplicate tool name.");
  let globalStatus: ReturnType<typeof observedGlobalStatus>;
  try {
    const entries = entrypoints(i.tools);
    const types = r.catalog.metadata.fileTypes;
    const extensions = new Set(types.map((t) => t.extension));
    if (
      entries.some(
        (e) =>
          (e.type === "file" || e.type === "preview") &&
          e.extensions.some((x) => !extensions.has(x)),
      )
    )
      invalid("Entrypoint file type is not declared by this package.");
    globalStatus = checkEntrypoints(r.catalog.metadata, entries);
  } catch (e) {
    throw pluginError(e);
  }
  await ctx.db
    .insert(devicePluginCatalogs)
    .values({
      releaseId: r.id,
      memberId: ctx.actor.memberId,
      deviceId: i.deviceId,
      tools: i.tools,
    })
    .onConflictDoUpdate({
      target: [
        devicePluginCatalogs.releaseId,
        devicePluginCatalogs.memberId,
        devicePluginCatalogs.deviceId,
      ],
      set: { tools: i.tools },
    });
  return { ok: true as const, globalStatus };
}
