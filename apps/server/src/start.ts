import { randomInt } from "node:crypto";
import { writeSync } from "node:fs";
import { access, readFile, rmdir } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { installationSecret, openDatabase } from "@work-system/db/connection";
import { avatars, workspaces } from "@work-system/db/schema/account";
import { generationWriteOverlay } from "@work-system/db/write-overlay";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { isAllowedProofOrigin } from "./address-identity-origins.ts";
import { appNotice, configuredDownloadUrl } from "./app-notice.ts";
import { registerCommandHttp } from "./command-http.ts";
import { commandFailure, execute, makeRegistry } from "./commands.js";
import { context } from "./context.js";
import { dockerProductRelease } from "./docker-product-release.ts";
import { githubWebhookRoute } from "./github-webhook.ts";
import { resetMovedWebhookUrls } from "./github-webhook-state.ts";
import {
  installedRelease,
  installedReleaseRefusal,
} from "./installed-release.ts";
import { consumeHostProof, inheritedHostProof } from "./integrated-host.ts";
import {
  addressProof,
  admitConnection,
  integratedSettings,
  proofPath,
  setListeningPort,
  startIntegratedNetwork,
} from "./integrated-network.ts";
import { mcpResponse } from "./mcp.js";
import type { RequestState } from "./modules/account/auth.js";
import { principal } from "./modules/account/auth.js";
import { startModelRecovery } from "./modules/account/model.ts";
import { releaseInfo } from "./modules/account/release-info.ts";
import { requests } from "./modules/account/request.ts";
import { stopServerCodex } from "./modules/account/server-codex/logins.ts";
import { bindLegacySubscriptions } from "./modules/account/server-codex/migration.ts";
import { cliPath, cliScript, mcpPath } from "./modules/cloud-agents/cli.ts";
import { startCloudAgentEvents } from "./modules/cloud-agents/events.ts";
import { cloudAgentMcpResponse } from "./modules/cloud-agents/mcp.ts";
import { oauthRoutes } from "./modules/cloud-agents/oauth.ts";
import { startContextJobs } from "./modules/context/jobs.js";
import { packageResponse } from "./modules/plugins/device-runtime.ts";
import { startPluginMaintenance } from "./modules/plugins/maintenance.js";
import { mediaResponse } from "./modules/plugins/media.ts";
import { provisionExistingWorkspaces } from "./modules/plugins/provision.ts";
import {
  allowLocalNetworkSetting,
  blocksLocalNetwork,
  initializeServerPluginRuntime,
} from "./modules/plugins/runtime.ts";
import { receiveGithubCallback } from "./modules/projects/callback.js";
import { sealStoredGithubSecrets } from "./modules/projects/github-secrets.ts";
import { registerProjectMediaHttp } from "./modules/projects/media.ts";
import { startProjectSync } from "./modules/projects/sync.js";
import { syncGithubWebhook } from "./modules/projects/webhook-sync.ts";
import { inheritedContainerControl } from "./modules/structured-data/container-control.ts";
import { startExternalRdbHealth } from "./modules/structured-data/external-rdb-health.ts";
import { inheritedIntegratedControl } from "./modules/structured-data/integrated-control.ts";
import { inheritedReadControl } from "./modules/structured-data/managed-launch.ts";
import { inheritedOverlayLifetime } from "./modules/structured-data/overlay-lifetime.ts";
import { QueryRuntime } from "./modules/structured-data/query.ts";
import { startStructureRefresh } from "./modules/structured-data/refresh-job.ts";
import { startRowTracking } from "./modules/structured-data/row-tracking-job.ts";
import {
  attachManagedReadControl,
  attachVerifiedReadControl,
} from "./modules/structured-data/serve-control.ts";
import {
  checkBrowserOrigin,
  clientAddress,
  requestOrigin,
  trustedProxy,
} from "./public-origin.js";
import { attachEvents } from "./realtime.js";
import { startReferenceCleanup } from "./reference-cleanup.ts";
import { CommandError } from "./registry.js";
import { loadServerIdentity } from "./server-identity.ts";
import { backfillThreadBodies } from "./thread-body-parts.ts";
import { webClient } from "./web-client.ts";

const dataDir = resolve(
  process.env.WORK_SYSTEM_DATA_DIR ?? join(homedir(), ".work-system"),
);
const code = fileURLToPath(import.meta.url);
const refusal = installedReleaseRefusal(dataDir, code);
if (refusal) {
  console.error(refusal);
  process.exit(1);
}
const launcherProof = await inheritedHostProof();
const overlayLifetime = await inheritedOverlayLifetime(
  dataDir,
  Boolean(launcherProof),
);
const readControlSocket = inheritedReadControl(dataDir, code);
const integratedControl = await inheritedIntegratedControl(
  dataDir,
  code,
  overlayLifetime,
);
const containerControl = inheritedContainerControl(dataDir, code);
const workspaceControl = integratedControl ?? containerControl;
if (
  (workspaceControl && readControlSocket) ||
  (integratedControl && containerControl)
)
  throw Error("Conflicting server control channels.");
if (process.argv.slice(2).includes("--integrated-update-probe")) {
  if (!launcherProof || !overlayLifetime || !integratedControl)
    throw Error("Update preflight requires the integrated launcher.");
  try {
    // A missing source cluster must not turn this check into a fresh install.
    await access(join(dataDir, "postgres", "PG_VERSION"));
    const db = await openDatabase(dataDir, undefined, {
      release: integratedControl.release,
      referenceCleanup: true,
    });
    try {
      if (
        overlayLifetime.signal.aborted ||
        integratedControl.socket.destroyed ||
        integratedControl.socket.readableEnded
      )
        throw Error("Update preflight launcher disconnected.");
      writeSync(1, `WORK_SYSTEM_PREFLIGHT_OK=${integratedControl.release}\n`);
    } finally {
      await db.close();
    }
  } finally {
    integratedControl.socket.destroy();
    await overlayLifetime.close();
  }
  process.exit(0);
}
const managedGeneration = process.env.WORK_SYSTEM_MANAGED_OVERLAY_GENERATION;
delete process.env.WORK_SYSTEM_MANAGED_OVERLAY_GENERATION;
const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new Error("Invalid PORT.");
let listeningPort = port;
const secret = await installationSecret(dataDir, "auth.secret");
startIntegratedNetwork(dataDir, host, port);
const identity = loadServerIdentity(dataDir);
const pluginRuntime = await initializeServerPluginRuntime();
if (!pluginRuntime.available)
  console.warn(`Server-run plugins disabled: ${pluginRuntime.reason}`);
else if (!blocksLocalNetwork())
  console.warn(
    `Server-run plugins can reach host and link-local addresses because ${allowLocalNetworkSetting}=1.`,
  );
const database = await openDatabase(dataDir, process.env.DATABASE_URL, {
  release: workspaceControl?.release ?? installedRelease(dataDir, code),
  referenceCleanup: true,
  externalProductRelease: process.env.DATABASE_URL
    ? dockerProductRelease(code)
    : undefined,
});
let readControl = readControlSocket
  ? await attachManagedReadControl(
      readControlSocket,
      database,
      dataDir,
      code,
      overlayLifetime?.overlay,
      managedGeneration,
    )
  : undefined;
let workspaceAttachment: Promise<void> | undefined;
function attachWorkspace() {
  if (!workspaceControl || workspaceAttachment) return;
  // Normally ready is sent before setup returns. If DDL holds the guard,
  // release the HTTP caller and keep SQL closed until the same attempt succeeds.
  let onDdlBusy = () => {};
  const busy = new Promise<void>((resolve) => {
    onDdlBusy = resolve;
  });
  workspaceAttachment = attachVerifiedReadControl(
    workspaceControl.socket,
    database,
    dataDir,
    workspaceControl.release,
    containerControl?.overlay ?? overlayLifetime?.overlay,
    workspaceControl.generation,
    { onDdlBusy, waitForActivation: Boolean(containerControl) },
  ).then((control) => {
    readControl = control;
  });
  return Promise.race([workspaceAttachment, busy]);
}
const externalLifetime = new AbortController();
let externalRuntime: QueryRuntime | undefined;
let externalOverlay: ReturnType<typeof generationWriteOverlay> | undefined;
if (!readControl && !workspaceControl && database.userSql.externalReads) {
  const existingWorkspaces = await database.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .limit(2);
  const initialWorkspaceId =
    existingWorkspaces.length === 1 ? (existingWorkspaces[0]?.id ?? "") : "";
  externalRuntime = new QueryRuntime(
    database.userSql,
    initialWorkspaceId,
    { externalReads: true },
    externalLifetime.signal,
  );
  externalOverlay = generationWriteOverlay();
}
// Integrated and container launches attach their verified generation after
// the first Owner, so commands read the current runtime when they run.
const registry = makeRegistry(
  database.userSql.available,
  externalRuntime ?? (() => readControl?.runtime),
  externalOverlay ??
    readControl?.overlay ??
    containerControl?.overlay ??
    overlayLifetime?.overlay,
);
await sealStoredGithubSecrets(database.db);
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const setupCode = Array.from(
  { length: 8 },
  () => alphabet[randomInt(alphabet.length)],
).join("");
const app = new Hono<{ Bindings: HttpBindings }>();
app.get("/healthz", (c) => c.json({ ok: true }));
if (integratedSettings()) {
  app.get(proofPath + ":key", (c) => {
    const peer = c.env.incoming.socket.remoteAddress;
    const proof = addressProof(
      c.req.param("key") ?? "",
      new URL(c.req.url).host,
      trustedProxy(peer)
        ? c.req.header("x-forwarded-host")?.trim().toLowerCase()
        : undefined,
    );
    if (!proof) return c.notFound();
    return c.body(null, 204, {
      "cache-control": "no-store",
      "work-system-address-proof": proof,
    });
  });
}
app.get("/.well-known/work-system/identity", (c) =>
  c.json(identity.identity, 200, { "cache-control": "no-store" }),
);
app.get("/.well-known/work-system/identity/proof", (c) => {
  const origin = requestOrigin(
    new URL(c.req.url),
    c.env.incoming.socket.remoteAddress,
    c.req.header("x-forwarded-host"),
  );
  if (!isAllowedProofOrigin(origin, host, listeningPort)) return c.notFound();
  const proof = identity.proof(origin, c.req.query("nonce") ?? "");
  return proof
    ? c.json(proof, 200, { "cache-control": "no-store" })
    : c.notFound();
});
app.onError((error) => {
  const e = commandFailure(error);
  return Response.json(
    { error: { code: e.code, message: e.message, details: e.httpDetails } },
    { status: e.status },
  );
});
app.use("*", async (c, next) => {
  // The OAuth token and revocation endpoints authenticate the client without
  // cookies, so a browser origin there grants nothing (P-271).
  if (
    c.req.method === "POST" &&
    c.req.path !== "/oauth/token" &&
    c.req.path !== "/oauth/revoke"
  ) {
    const origin = requestOrigin(
      new URL(c.req.url),
      c.env.incoming.socket.remoteAddress,
      c.req.header("x-forwarded-host"),
    );
    checkBrowserOrigin(
      origin,
      c.req.header("origin"),
      c.req.header("sec-fetch-site"),
    );
  }
  await next();
});
function requestState(request: Request, peer: string): RequestState {
  const headers = new Headers(request.headers);
  const hostVerified = consumeHostProof(headers, launcherProof);
  return {
    origin: requestOrigin(
      new URL(request.url),
      peer,
      request.headers.get("x-forwarded-host"),
    ),
    headers,
    hostVerified,
    responseHeaders: new Headers(),
    address: clientAddress(
      peer,
      request.headers.get("x-forwarded-for"),
      request.headers.get("cloudfront-viewer-address"),
    ),
    secret,
    setupCode,
  };
}
registerCommandHttp(app, database.db, registry, requestState, attachWorkspace);
registerProjectMediaHttp(app, database.db, requestState);
app.post("/mcp", (c) =>
  mcpResponse(
    c.req.raw,
    requestState(c.req.raw, c.env.incoming.socket.remoteAddress ?? ""),
    database.db,
    registry,
  ),
);
app.get("/api/plugin-packages/:pluginId/:releaseId", async (c) => {
  const state = requestState(
    c.req.raw,
    c.env.incoming.socket.remoteAddress ?? "",
  );
  return database.db.transaction(async (tx) => {
    const { actor, sessionId } = await principal(tx, state);
    return requests.run({ ...state, sessionId }, () =>
      packageResponse(
        context(tx, actor),
        c.req.param("pluginId"),
        c.req.param("releaseId"),
        c.req.raw,
      ),
    );
  });
});
app.get("/api/plugin-media/:id", async (c) => {
  const state = requestState(
    c.req.raw,
    c.env.incoming.socket.remoteAddress ?? "",
  );
  return database.db.transaction(async (tx) => {
    const { actor, sessionId } = await principal(tx, state);
    if (actor.agentId)
      throw new CommandError("forbidden", "Permission denied.", 403);
    return requests.run({ ...state, sessionId }, () =>
      mediaResponse(
        database.db,
        registry,
        context(tx, actor),
        c.req.param("id"),
        c.req.raw,
      ),
    );
  });
});
// Cloud Agents download the CLI that matches this server (P-249).
app.get(
  cliPath,
  () =>
    new Response(cliScript, {
      headers: {
        "content-type": "text/x-python; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    }),
);
// The read-only MCP and its OAuth 2.1 authorization server for cloud Agents
// (04 9-17, P-271).
app.all(mcpPath, (c) =>
  cloudAgentMcpResponse(
    c.req.raw,
    requestState(c.req.raw, c.env.incoming.socket.remoteAddress ?? ""),
    database.db,
    registry,
  ),
);
app.route("/", oauthRoutes(database.db));
app.get("/api/avatars/:id", async (c) => {
  const state = requestState(
    c.req.raw,
    c.env.incoming.socket.remoteAddress ?? "",
  );
  return database.db.transaction(async (tx) => {
    await principal(tx, state);
    const [photo] = await tx
      .select()
      .from(avatars)
      .where(eq(avatars.memberId, c.req.param("id")));
    if (!photo) throw new CommandError("not_found", "Photo not found.", 404);
    return new Response(Buffer.from(photo.data, "base64"), {
      headers: {
        "content-type": "image/webp",
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
      },
    });
  });
});
app.all("/api/*", () =>
  Response.json(
    { error: { code: "not_found", message: "Endpoint not found." } },
    { status: 404 },
  ),
);
app.get("/plugins/oauth/callback", async (c) => {
  const url = new URL(c.req.url);
  const state = requestState(
    c.req.raw,
    c.env.incoming.socket.remoteAddress ?? "",
  );
  const headers = {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-type": "text/plain; charset=utf-8",
  };
  try {
    await execute(
      database.db,
      registry,
      "plugin.completeConnection",
      Object.fromEntries(
        [...url.searchParams].filter(([k]) =>
          ["state", "code", "iss", "error"].includes(k),
        ),
      ),
      state,
    );
    return new Response(
      url.searchParams.has("error")
        ? "Connection canceled. Return to Work System."
        : "Connected. Return to Work System.",
      { headers },
    );
  } catch (error) {
    return new Response(
      "Connection incomplete. Return to Work System and connect again.",
      { headers, status: commandFailure(error).status },
    );
  }
});
app.route(
  "/github",
  githubWebhookRoute(database.db, secret, syncGithubWebhook),
);
app.get("/github/callback", (c) =>
  receiveGithubCallback(
    database.db,
    c.req.raw,
    requestOrigin(
      new URL(c.req.url),
      c.env.incoming.socket.remoteAddress,
      c.req.header("x-forwarded-host"),
    ),
  ),
);
const root = fileURLToPath(new URL("../../web/dist/", import.meta.url));
// Members allow a cloud Agent's OAuth request on this page in any browser,
// including where the product screens are desktop only (02 A-59).
app.get("/oauth/consent", async () => {
  return new Response(await readFile(join(root, "oauth.html")), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
});
// Browsers only get the app notice (02 A-59). Browser end-to-end tests and
// local development opt back into the web client.
if (process.env.WORK_SYSTEM_BROWSER_CLIENT === "1")
  app.route("/", await webClient(root, join(dataDir, "web-assets")));
else {
  // The consent page's scripts and styles.
  app.use("/assets/*", serveStatic({ root }));
  app.route(
    "/",
    appNotice<{ Bindings: HttpBindings }>(root, {
      address(c) {
        const url = new URL(c.req.url);
        const network = integratedSettings();
        const origin = network
          ? network.shareOrigin
          : requestOrigin(
              url,
              c.env.incoming.socket.remoteAddress,
              c.req.header("x-forwarded-host"),
            );
        if (!origin) return null;
        // Assign path components inside the chosen origin, including paths starting with "//".
        const address = new URL(origin);
        address.pathname = url.pathname;
        address.search = url.search;
        return address;
      },
      async workspaceName() {
        const [workspace] = await database.db
          .select({ name: workspaces.name })
          .from(workspaces)
          .limit(1);
        return workspace?.name ?? null;
      },
      async installerPublished() {
        return (await releaseInfo()).desktop !== null;
      },
      downloadUrl: configuredDownloadUrl,
    }),
  );
}
const server = createServer(getRequestListener(app.fetch));
server.on("connection", admitConnection);
const closeSockets = attachEvents(
  server,
  database.db,
  registry,
  secret,
  database.listen,
);
const stopJobs: Array<() => Promise<void>> = [];
let stopAnchorCleanup: (() => Promise<void>) | undefined;
let stopping: Promise<void> | undefined;
function stop() {
  // Closing the lifetime pipe also requests a stop. Every caller waits for
  // the same shutdown, including when the auxiliary cluster failed to open.
  stopping ??= Promise.resolve().then(shutdown);
  return stopping;
}
async function shutdown() {
  // Also interrupt an identity check waiting for an independent DDL transaction.
  containerControl?.socket.destroy();
  externalLifetime.abort();
  const drains = await Promise.allSettled([
    readControl?.stop(),
    externalRuntime?.drainForMaintenance(),
    containerControl?.overlay.close(),
    overlayLifetime?.close(),
    workspaceAttachment,
  ]);
  const anchorStopped = stopAnchorCleanup?.();
  stopServerCodex();
  closeSockets();
  if (server.listening)
    await new Promise<void>((done) => server.close(() => done()));
  const results = await Promise.allSettled([
    externalOverlay?.close(),
    anchorStopped,
    ...stopJobs.map((stopJob) => stopJob()),
  ]);
  await database.close();
  if (containerControl && drains.every((drain) => drain.status === "fulfilled"))
    await rmdir(containerControl.directory);
  for (const result of [...drains, ...results])
    if (result.status === "rejected") throw result.reason;
}
try {
  const [workspace] = await database.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .limit(1);
  if (workspace) {
    await attachWorkspace();
    await bindLegacySubscriptions(database.db);
  }
  await backfillThreadBodies(database.db);
  await provisionExistingWorkspaces(database.db);
  await resetMovedWebhookUrls(database.db);
  // P-279: original rows are editable from the first request.
  stopJobs.push(
    await startRowTracking(database.db.$client, database.userSql.available),
  );
  if (!workspace) console.error(`WORK_SYSTEM_SETUP_CODE=${setupCode}`);
  await new Promise<void>((done, reject) =>
    server.once("error", reject).listen(port, host, done),
  );
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No TCP address.");
  listeningPort = addr.port;
  setListeningPort(addr.port);
  if (database.cleanupNextReferenceAnchor)
    stopAnchorCleanup = startReferenceCleanup(
      database.cleanupNextReferenceAnchor,
    );
  else
    console.warn(
      "Anchor cleanup is pending external database role configuration.",
    );
  stopJobs.push(startProjectSync(database.db, context));
  stopJobs.push(startExternalRdbHealth(database.db));
  stopJobs.push(startStructureRefresh(database.db, database.userSql.available));
  stopJobs.push(startPluginMaintenance(database.db));
  stopJobs.push(startContextJobs(database.db));
  stopJobs.push(startModelRecovery(database.db));
  stopJobs.push(startCloudAgentEvents(database.db, secret));
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
  database.takeOwnershipOfShutdownSignals();
  overlayLifetime?.signal.addEventListener("abort", () => void stop(), {
    once: true,
  });
  // A wildcard listener is reached on loopback from this Mac. The host app
  // connects there, so its requests stay local (02 A-61).
  const reachable =
    addr.address === "0.0.0.0"
      ? "127.0.0.1"
      : addr.address === "::"
        ? "::1"
        : addr.address;
  if (overlayLifetime?.signal.aborted) await stop();
  else
    console.log(
      `WORK_SYSTEM_URL=http://${addr.family === "IPv6" ? `[${reachable}]` : reachable}:${addr.port}`,
    );
} catch (error) {
  await stop();
  throw error;
}
