import { extractWWWAuthenticateParams } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { type Catalog, PluginClient } from "@work-system/plugin-runtime";
import { pluginName } from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError } from "../../registry.ts";
import { pluginError } from "./package.ts";
import { checkedRemoteUrl, remoteFetch } from "./remote-fetch.ts";

export type Source = { url: string; name?: string; displayName?: string };
export const connectionRequired = () =>
  new CommandError(
    "connection_required",
    "Connect your account to this MCP server.",
    403,
  );
class HttpPlugin extends PluginClient {
  readonly client = new Client({ name: "work-system", version: "0.1" });
  readonly transport: StreamableHTTPClientTransport;
  challenge?: ReturnType<typeof extractWWWAuthenticateParams>;
  constructor(url: URL, token?: string) {
    super();
    this.transport = new StreamableHTTPClientTransport(url, {
      fetch: async (input, init) => {
        const response = await remoteFetch(input, init);
        if (response.status === 401) {
          this.challenge = extractWWWAuthenticateParams(response);
          await response.body?.cancel();
          throw connectionRequired();
        }
        return response;
      },
      requestInit: token
        ? { headers: { Authorization: `Bearer ${token}` } }
        : undefined,
      reconnectionOptions: {
        maxRetries: 0,
        maxReconnectionDelay: 0,
        initialReconnectionDelay: 0,
        reconnectionDelayGrowFactor: 1,
      },
    });
  }
  rpc(method: string, params: Record<string, unknown>, ms = 60000) {
    // A call ends only after `ms` without a response or progress (07 PX-05).
    return this.client.request({ method, params }, z.looseObject({}), {
      timeout: ms,
      resetTimeoutOnProgress: true,
      // Registering a handler makes the SDK attach the call's progressToken.
      onprogress: () => {},
    });
  }
}
export async function session<T>(
  url: string,
  token: string | undefined,
  fn: (client: HttpPlugin) => Promise<T>,
  onToolsChanged?: () => void,
) {
  const plugin = new HttpPlugin(checkedRemoteUrl(url), token);
  if (onToolsChanged) {
    plugin.client.setNotificationHandler(
      ToolListChangedNotificationSchema,
      () => {
        if (plugin.client.getServerCapabilities()?.tools?.listChanged)
          onToolsChanged();
      },
    );
  }
  try {
    await plugin.client.connect(plugin.transport, { timeout: 30000 });
    plugin.readServerCapabilities(plugin.client.getServerCapabilities());
    return await fn(plugin);
  } catch (error) {
    if (plugin.challenge) throw new ChallengeError(plugin.challenge);
    const mapped = pluginError(error);
    if (mapped instanceof CommandError) throw mapped;
    throw new CommandError(
      "plugin_unavailable",
      "The remote MCP server could not complete this request.",
      502,
    );
  } finally {
    if (plugin.transport.sessionId)
      await plugin.transport.terminateSession().catch(() => {});
    await plugin.client.close();
  }
}
export function identity(
  source: Source,
  info?: ReturnType<Client["getServerVersion"]>,
): Catalog["metadata"] {
  const hostname = new URL(source.url).hostname;
  const suggestion = (info?.name ?? hostname.split(".")[0] ?? "remote")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .slice(0, 40);
  const name =
    source.name ??
    (pluginName.safeParse(suggestion).success ? suggestion : "remote-app");
  return {
    name,
    displayName: source.displayName ?? info?.title ?? info?.name ?? hostname,
    description: info?.description ?? "",
    version: info?.version ?? "",
    icon: null,
    fileTypes: [],
    menu: [],
    entrypoints: [],
    runOn: "server",
    envKeys: [],
    skillCount: 0,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
  };
}
export async function inspect(source: Source, token?: string) {
  return session(source.url, token, async (plugin) =>
    plugin.catalog({
      metadata: identity(source, plugin.client.getServerVersion()),
      skills: [],
    }),
  );
}
class ChallengeError extends CommandError {
  constructor(
    readonly authenticateParams: ReturnType<
      typeof extractWWWAuthenticateParams
    >,
  ) {
    super(
      "connection_required",
      "Connect your account to this MCP server.",
      403,
    );
  }
}
export async function challenge(endpoint: string) {
  try {
    await inspect({ url: endpoint });
  } catch (err) {
    if (err instanceof ChallengeError) return err.authenticateParams;
    throw err;
  }
  throw new CommandError(
    "invalid_input",
    "This service does not require a connection.",
  );
}
