// The app cannot create or edit product data. Seed an isolated database in the
// server fixture, never in the client or an existing workspace.
import { randomBytes } from "node:crypto";
import { openDatabase } from "../../../packages/db/src/connection.ts";
import { openWriteOverlay } from "../../../packages/db/src/write-overlay.ts";
import { makeRegistry } from "../../server/src/commands.ts";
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
// Record completion at the server, since the viewer can keep showing a cached
// page or playback position while a conditional refresh is still in flight.
server.server.on("request", (req, response) => {
  if (req.url !== "/api/project-media") return;
  response.once("finish", () => {
    if (process.connected) process.send?.({ mediaStatus: response.statusCode });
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
process.on("message", (message) => {
  if (message === "seed") void run();
});
process.once("disconnect", async () => {
  await stop();
  server.server.closeAllConnections();
  for (const fn of cleanup.reverse()) await fn();
  await query?.drainForMaintenance();
  await overlay.close();
  await host.close();
});
process.send(server.origin);
