import type { Catalog, PluginClient } from "@work-system/plugin-runtime";
import { type CommandContext, CommandError } from "../../registry.ts";
import { isBuiltinName } from "./included.ts";
import {
  checkName,
  checkToolNameCollisions,
  type Installation,
  loadRuntime,
  lockPluginChanges,
  saveInstallation,
} from "./releases.ts";
import {
  observeRemoteChange,
  remoteCatalogHash,
  sameRemoteTools,
} from "./remote-catalog.ts";
import {
  connectionRequired,
  identity,
  inspect,
  type Source,
  session,
} from "./remote-client.ts";
import { checkedRemoteUrl } from "./remote-fetch.ts";
import {
  adoptConnection,
  connectionStatus,
  linkFor,
  memberToken,
} from "./remote-oauth.ts";
import { withRuntime } from "./runtime.ts";

function checkReserved(name: string) {
  if (isBuiltinName(name))
    throw new CommandError(
      "name_taken",
      "This name is reserved for a built-in plugin.",
      409,
    );
}
export async function inspectRemote(ctx: CommandContext, source: Source) {
  const link = await linkFor(ctx, { url: source.url });
  let token: string | undefined;
  let requiresOAuth = false;
  let data: Catalog;
  try {
    token = await memberToken(ctx, link);
    requiresOAuth = Boolean(token);
    data = await inspect(source, token);
  } catch (error) {
    if (
      !(error instanceof CommandError) ||
      error.code !== "connection_required"
    )
      throw error;
    data = { metadata: identity(source), tools: [], skills: [] };
    token = undefined;
    requiresOAuth = true;
  }
  checkReserved(data.metadata.name);
  await checkName(ctx, data.metadata.name);
  await checkToolNameCollisions(ctx, data.metadata.name, data.tools);
  const digest = remoteCatalogHash(data);
  return {
    ...data.metadata,
    globalStatus: data.metadata.globalStatus ?? ("unverified" as const),
    source: "remote" as const,
    packageHash: digest,
    commitSha: digest,
    projectId: null,
    path: checkedRemoteUrl(source.url).href,
    requiresOAuth,
    ...(requiresOAuth && {
      connection: token
        ? await connectionStatus(ctx, link)
        : { connected: false, accountLabel: null },
    }),
  };
}
export async function addRemote(ctx: CommandContext, source: Source) {
  const link = await linkFor(ctx, { url: source.url });
  const token = await memberToken(ctx, link);
  const data = await inspect(source, token);
  if (token) data.metadata.requiresOAuth = true;
  checkReserved(data.metadata.name);
  await lockPluginChanges(ctx);
  await checkName(ctx, data.metadata.name);
  await checkToolNameCollisions(ctx, data.metadata.name, data.tools);
  const digest = remoteCatalogHash(data);
  const installation = await saveInstallation(
    ctx,
    {
      projectId: null,
      path: checkedRemoteUrl(source.url).href,
      treeSha: digest,
      commitSha: digest,
    },
    data.metadata.name,
    "remote",
    {},
    data,
    {},
  );
  if (token) await adoptConnection(ctx, link.endpoint, installation.id);
  return installation;
}

export async function withInstalledClient<T>(
  ctx: CommandContext,
  p: Installation,
  release: { id: string; catalog: Catalog },
  fn: (client: PluginClient) => Promise<T>,
) {
  if (p.executionLocation === "device")
    throw new CommandError(
      "device_required",
      "Open this plugin on its authorized device.",
      409,
    );
  if (p.sourceType !== "remote")
    return withRuntime(
      p.id,
      `${release.id}:${p.encryptedEnv}`,
      () => loadRuntime(ctx, p, release.id),
      fn,
    );
  const token = await memberToken(ctx, {
    key: p.id,
    pluginId: p.id,
    endpoint: p.path,
  });
  if (release.catalog.metadata.requiresOAuth && !token)
    throw connectionRequired();
  let needsRefresh = false;
  try {
    return await session(
      p.path,
      token,
      async (plugin) => {
        const live = await plugin.catalog({
          metadata: release.catalog.metadata,
          skills: [],
        });
        if (!sameRemoteTools(release.catalog.tools, live.tools)) {
          needsRefresh = true;
          throw new CommandError(
            "release_changed",
            "The service changed its tools. Reload this plugin.",
            409,
          );
        }
        return fn(plugin);
      },
      () => {
        needsRefresh = true;
      },
    );
  } finally {
    if (needsRefresh) observeRemoteChange(ctx, p.id);
  }
}
