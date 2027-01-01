// The app cannot create or edit product data. Seed an isolated database in the
// server fixture, never in the client or an existing workspace.
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { openDatabase } from "../../../packages/db/src/connection.ts";
import { agentMentionReplies } from "../../../packages/db/src/schema/agent-mention-replies.ts";
import { cloudAgents } from "../../../packages/db/src/schema/cloud-agents.ts";
import { threads } from "../../../packages/db/src/schema/conversations.ts";
import { dataOnlyPulls } from "../../../packages/db/src/schema/data-pulls.ts";
import { projectPulls } from "../../../packages/db/src/schema/projects.ts";
import { openWriteOverlay } from "../../../packages/db/src/write-overlay.ts";
import { makeRegistry } from "../../server/src/commands.ts";
import { context } from "../../server/src/context.ts";
import { provisionExistingWorkspaces } from "../../server/src/modules/plugins/provision.ts";
import { QueryRuntime } from "../../server/src/modules/structured-data/query.ts";
import { attachEvents } from "../../server/src/realtime.ts";
import { loadServerIdentity } from "../../server/src/server-identity.ts";
import { listenToCommands } from "../../server/test/command-http.fixture.mjs";

const root = process.env.WORK_SYSTEM_DATA_DIR;
if (!root?.endsWith("-phone-only") || !process.send || process.env.DATABASE_URL)
  throw Error("This fixture needs a fresh data directory and test parent");
const cleanup = [];
const secret = randomBytes(32).toString("hex");
loadServerIdentity(root);
const host = await openDatabase(root, undefined, { release: "b".repeat(40) });
const overlay = await openWriteOverlay();
const lifetime = new AbortController();
let query;
const registry = makeRegistry(host.userSql.available, () => query, overlay);
const server = await listenToCommands(
  { after: (fn) => cleanup.push(fn) },
  host.db,
  registry,
  secret,
);
if (process.env.MOBILE_SIMULATOR_ID || process.env.PAD_SIMULATOR_ID) {
  const { simulatorAlert } = await import("./simulator-alert.mjs");
  simulatorAlert(server, registry);
}
// The iPad can still expose its previous accessibility tree when it resumes,
// and the next navigation check temporarily hides both panes. Observe the
// real response before querying them. A linked table also needs its rows to
// finish loading before XCTest starts its expensive WebKit snapshots.
if (process.env.PAD_SIMULATOR_ID) {
  const tablet = (request) =>
    request.method === "POST" && request.headers.get("X-XCTest") === "ipad";
  // Acknowledge only when the host has finished switching the disposable
  // device. XCTest still verifies both rendered panes on the installed app.
  const device = process.env.PAD_SIMULATOR_ID;
  if (["conversations", "all"].includes(process.env.PAD_TEST_SUITE)) {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(device))
      throw Error("Expected a dedicated iPad simulator");
    for (const mode of ["dark", "light"]) {
      server.beforeNextCommand(`simulator.${mode}`, async (request) => {
        if (!tablet(request)) return new Response(null, { status: 403 });
        const start = Date.now();
        await promisify(execFile)(
          "xcrun",
          ["simctl", "ui", device, "appearance", mode],
          { timeout: 45_000 },
        );
        console.log(
          "iPad simctl completed",
          mode,
          "after ms",
          Date.now() - start,
        );
        return new Response(null, {
          status: 204,
          headers: { Connection: "close" },
        });
      });
    }
  }
  function watch(name, command) {
    server.beforeNextCommand(`simulator.watch${name}`, (request) => {
      if (!tablet(request)) return new Response(null, { status: 403 });
      const start = Date.now();
      let status;
      function observe(req, response) {
        if (req.method !== "POST" || req.url !== `/api/commands/${command}`)
          return;
        response.once("finish", () => {
          if (status !== undefined) return;
          server.server.off("request", observe);
          status = response.statusCode;
          console.log(
            "iPad received",
            command,
            status,
            "after ms",
            Date.now() - start,
          );
        });
      }
      server.server.on("request", observe);
      // Return immediately. A long-lived XCTest connection can time out
      // while the installed app is still restoring its first document.
      const headers = { Connection: "close" };
      const check = `simulator.wait${name}`;
      function report(req) {
        if (!tablet(req)) return new Response(null, { status: 403 });
        if (status === undefined) {
          server.beforeNextCommand(check, report);
          return new Response(null, { status: 202, headers });
        }
        return new Response(null, {
          status: status === 200 ? 204 : 502,
          headers,
        });
      }
      server.beforeNextCommand(check, report);
      return new Response(null, { status: 204, headers });
    });
  }
  watch("Resume", "navigation.checkLocations");
  watch("Rows", "table.rows");
}
// Record completion at the server, since the viewer can keep showing a cached
// page or playback position while a conditional refresh is still in flight.
server.server.on("request", (req, response) => {
  // The table requests rows only after the description is accepted. Record
  // the two stages separately without logging any request or result data.
  if (
    process.env.MOBILE_SIMULATOR_ID &&
    (req.url === "/api/commands/table.describe" ||
      req.url === "/api/commands/table.rows")
  ) {
    const command = req.url.slice("/api/commands/".length);
    const started = Date.now();
    console.log("iPhone reader received", command);
    // A missing finish can mean a stalled upload, a slow handler or a
    // disconnect. Observe the socket without consuming or replaying the body.
    const report = (state) =>
      console.log("iPhone reader", command, state, {
        elapsedMs: Date.now() - started,
        requestComplete: req.complete,
        headersSent: response.headersSent,
      });
    const slow = setTimeout(() => report("pending"), 15_000);
    slow.unref();
    response.once("close", () => {
      clearTimeout(slow);
      if (!response.writableFinished) report("closed before finish");
    });
    response.once("finish", () => {
      clearTimeout(slow);
      console.log(
        "iPhone reader completed",
        command,
        response.statusCode,
        "after ms",
        Date.now() - started,
      );
    });
  }
  const kind =
    req.url === "/api/project-media"
      ? "mediaStatus"
      : req.url === "/api/commands/projects.issue.update"
        ? "issueStatus"
        : req.url === "/api/commands/thread.create"
          ? "sendStatus"
          : req.url === "/api/commands/table.rows"
            ? "rowsStatus"
            : null;
  if (!kind) return;
  response.once("finish", () => {
    if (process.connected) process.send?.({ [kind]: response.statusCode });
  });
});
const stop = attachEvents(
  server.server,
  host.db,
  registry,
  secret,
  host.listen,
);
const run = async () => {
  const catalog = process.env.WORK_SYSTEM_REFERENCE_PACKAGES;
  if (catalog) await provisionExistingWorkspaces(host.db, catalog);
  const [workspace] = await host.db
    .$client`select id from work_system_internal.ws_workspace`;
  query = new QueryRuntime(
    host.userSql,
    workspace.id,
    "mobile-tests",
    lifetime.signal,
  );
  query.activateVerifiedGeneration("mobile-tests");
  await host.db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create schema sales`;
    await tx`create table sales.orders(id int primary key, customer text not null, region text, total numeric(10,2), status text, notes text)`;
    await tx`insert into sales.orders values (1001,'Anna Park','Seoul',1240,'Delivered',null),(1002,'Mina Kim','Busan',2185,'Pending','Confirm delivery details and the full address before dispatch.'),(1003,'Jo Lee','Osaka',960,'In transit',null)`;
    await tx`insert into sales.orders select 1000+n, 'Customer ' || n, case when n%3=0 then 'New York' else 'Paris' end, n*305.00,'Delivered',null from generate_series(4,62) n`;
  });
  process.send?.("ready");
};
// Stand in for the external service only. The real workspace owns the mention,
// access checks, thread association, persistence and live event delivery.
let dot;
async function connectAgent(memberId) {
  const [workspace] = await host.db
    .$client`select id from work_system_internal.ws_workspace`;
  const profile = {
    workspaceId: workspace.id,
    memberId,
    service: "chatgpt_dot",
  };
  [dot] = await host.db
    .insert(cloudAgents)
    .values([
      {
        ...profile,
        alias: "Dot",
        status: "connected",
        credentialHash: randomBytes(32).toString("hex"),
      },
      { ...profile, alias: "Offline", status: "disconnected" },
    ])
    .returning();
  process.send?.(dot.id);
}
async function answerMention() {
  const pending = await host.db.select().from(agentMentionReplies);
  if (!dot || pending.length !== 1 || pending[0].agentId !== dot.id)
    throw Error("Expected one request for Dot.");
  const { workspaceId, memberId, id: agentId } = dot;
  const id = { workspaceId, memberId, agentId };
  const reply = await host.db.transaction((tx) =>
    registry.commands.get("thread.replyToAgentMention").run(
      {
        requestId: pending[0].requestId,
        body: "The launch report is in the project folder.",
      },
      {
        ...context(tx, { ...id, role: "member" }),
        authenticatedMentionAgent: { ...id, name: "Dot" },
      },
    ),
  );
  process.send?.(reply.id);
}
// Hold the first two independent lists and interrupt the feed. This exercises
// real in-flight and recovery UI, without changing a production response path.
function exerciseRecovery() {
  for (const command of ["projects.list", "channel.list"])
    server.beforeNextCommand(command, () => delay(5000));
  // A live refresh can replace the first 503 before XCTest inspects it.
  // Keep only this iPhone feed unavailable until the error has been observed.
  const phone =
    process.env.MOBILE_SIMULATOR_ID &&
    (!process.env.MOBILE_IPHONE_SUITE ||
      process.env.MOBILE_IPHONE_SUITE === "PhoneFlow");
  let failures = 0;
  let restored = false;
  if (phone) {
    server.beforeNextCommand("simulator.restoreFeed", (request) => {
      if (
        request.method !== "POST" ||
        request.headers.get("X-XCTest") !== "iphone"
      )
        return new Response(null, { status: 403 });
      if (!failures) return new Response(null, { status: 409 });
      console.log("Interrupted iPhone feed reads before retry", failures);
      restored = true;
      return new Response(null, { status: 204 });
    });
  }
  server.beforeNextCommand("thread.listFollowed", function interrupt() {
    if (restored) return;
    failures++;
    if (phone) server.beforeNextCommand("thread.listFollowed", interrupt);
    return Response.json(
      {
        error: {
          code: "unavailable",
          message:
            "Couldn't load threads. Check your connection and try again.",
        },
      },
      { status: 503 },
    );
  });
  process.send?.("recovery-ready");
}
// Another member links a pull after the client has read its issue but before
// the server processes the next edit. The normal command handler must decide
// whether that edit would also change the files or data.
function linkOnEdit({
  projectId,
  channelId,
  authorId,
  issueId,
  kind,
  state,
  database,
  targetId,
}) {
  const command = "projects.issue.update";
  // Observe any explicit correction, or an unexpected automatic retry,
  // without installing the link a second time.
  const observe = async (request) => {
    server.beforeNextCommand(command, observe);
    process.send?.({ issueAttempt: await request.clone().json() });
  };
  server.beforeNextCommand(command, async (request) => {
    // Inspect only the body of this disposable issue command. Leave the
    // original request stream intact for normal parsing and authorization.
    await observe(request);
    const threadId = randomUUID();
    const title = "Update the June campaign";
    await host.db.transaction(async (db) => {
      await db.insert(threads).values({
        id: threadId,
        channelId,
        authorId,
        parentThreadId: issueId,
        rootId: issueId,
        path: [issueId],
        type: "pr",
        body: title,
        isPrivate: false,
        publishedAt: new Date().toISOString(),
      });
      // In a mixed pull, both records belong to the same discussion.
      // Keep the insert in the review only. It must never reach the table.
      if (kind !== "files") {
        await db.insert(dataOnlyPulls).values({
          threadId,
          issueId,
          title,
          state,
          version: 1,
          changes: [
            {
              id: randomUUID(),
              seq: 1,
              version: 1,
              recordedBy: authorId,
              recordedAgent: null,
              recordedAt: new Date().toISOString(),
              rdbId: database,
              op: "insert",
              targetId,
              targetKind: "table",
              schemaName: "sales",
              tableName: "orders",
              primaryKey: { id: "9009" },
              after: { id: "9009", customer: "Proposed order", total: 500 },
            },
          ],
          requestHash: "mobile-fixture",
        });
      }
      if (kind !== "data") {
        await db.insert(projectPulls).values({
          threadId,
          issueId,
          authorId,
          projectId,
          title,
          state,
          number: 407,
          nodeId: "PR_407",
          url: "https://example.test/pull/407",
          headSha: "a".repeat(40),
          headBranch: "june",
          baseBranch: "main",
          mergeability: "clean",
          changedFiles: 1,
          additions: 3,
          deletions: 2,
          dataVersion: kind === "mixed" ? 1 : 0,
          reviewRequired: false,
        });
      }
    });
  });
  process.send?.("link-ready");
}
let resumeDirectory;
let resumeDelivery;
function holdDelivery() {
  const gate = new Promise((resolve) => {
    resumeDelivery = resolve;
  });
  server.afterNextCommand("thread.create", async (response) => {
    if (!response.ok) {
      process.send?.("delivery-rejected");
      return response;
    }
    process.send?.("delivery-stored");
    const lost = await gate;
    if (!lost) return response;
    return Response.json(
      {
        error: {
          code: "unavailable",
          message: "The response was interrupted.",
        },
      },
      { status: 503 },
    );
  });
  process.send?.("delivery-ready");
}
function pauseDirectory() {
  const gate = new Promise((release) => {
    resumeDirectory = release;
  });
  let remaining = 5;
  const hold = async () => {
    if (--remaining > 0) server.beforeNextCommand("member.list", hold);
    else process.send?.("workers-busy");
    await gate;
  };
  server.beforeNextCommand("member.list", hold);
  process.send?.("directory-ready");
}
process.on("message", (message) => {
  if (message === "seed") void run();
  else if (message === "pause-directory") pauseDirectory();
  else if (message === "resume-directory") resumeDirectory?.();
  else if (message === "close-idle") {
    server.server.closeIdleConnections();
    process.send?.("closed-idle");
  } else if (message === "reject-next-post") {
    server.beforeNextCommand("thread.create", () =>
      Response.json(
        {
          error: {
            code: "unavailable",
            message: "Connection interrupted before delivery.",
          },
        },
        { status: 503 },
      ),
    );
    process.send?.("rejection-ready");
  } else if (message === "hold-delivery") holdDelivery();
  else if (message === "lose-delivery") resumeDelivery?.(true);
  else if (message === "resume-delivery") resumeDelivery?.(false);
  else if (message === "recovery") exerciseRecovery();
  else if (message?.connectAgent) void connectAgent(message.connectAgent);
  else if (message === "answerMention") void answerMention();
  else if (message?.linkOnEdit) linkOnEdit(message.linkOnEdit);
});
process.once("disconnect", async () => {
  resumeDirectory?.();
  resumeDelivery?.(false);
  await stop();
  server.server.closeAllConnections();
  for (const fn of cleanup.reverse()) await fn();
  await query?.drainForMaintenance();
  await overlay.close();
  await host.close();
});
process.send(server.origin);
