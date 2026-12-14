import { fixtureConnection } from "../../server/test/model-connection.fixture.mjs";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../../../packages/db/src/connection.ts";
import { models } from "../../../packages/db/src/schema/account.ts";
import { makeRegistry } from "../../server/src/commands.ts";
import { attachEvents } from "../../server/src/realtime.ts";
import { webClient } from "../../server/src/web-client.ts";
import { listenToCommands } from "../../server/test/command-http.fixture.mjs";
import { signup } from "../../server/test/directory-session.fixture.mjs";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";

export async function withExternalRdb(
  exercise,
  openExternal = openExternalRdbFixture,
  { thirdMember = false } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "external-rdb-browser-"));
  const before = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const cleanup = [];
  try {
    const host = await openDatabase(dir);
    cleanup.push(() => host.close());
    const external = await openExternal().catch(() => {
      throw new Error("Could not prepare the isolated warehouse.");
    });
    cleanup.push(() => external.close());
    await external.enableTls();
    const secret = randomBytes(32).toString("hex");
    const sql = host.db.$client;
    const [workspace] =
      await sql`insert into work_system_internal.ws_workspace(name, singleton)
        values ('External RDB QA',true) returning id`;
    const a = await signup(host, "ExternalOwner", workspace.id, secret);
    const b = await signup(host, "ExternalMember", workspace.id, secret);
    const c = thirdMember
      ? await signup(host, "ExternalReader", workspace.id, secret)
      : undefined;
    await sql`update work_system_internal.ws_member set role='owner' where id=${a.id}`;
    await sql`update work_system_internal.ws_member set role='member' where id=${b.id}`;
    if (c)
      await sql`update work_system_internal.ws_member set role='member' where id=${c.id}`;
    await host.db.insert(models).values({
      workspaceId: workspace.id,
      creatorId: a.id,
      modelId: "qa",
      alias: "QA",
      ...(await fixtureConnection(dir)),
    });
    const registry = makeRegistry();
    const transport = await listenToCommands(
      { after: (fn) => cleanup.push(fn) },
      host.db,
      registry,
      secret,
    );
    cleanup.push(
      attachEvents(transport.server, host.db, registry, secret, host.listen),
    );
    const site = await webClient(
      fileURLToPath(new URL("../dist/", import.meta.url)),
      join(dir, "web-assets"),
    );
    const { getRequestListener } = createRequire(
      new URL("../../server/package.json", import.meta.url),
    )("@hono/node-server");
    const servePage = getRequestListener(site.fetch);
    const [serveCommands] = transport.server.listeners("request");
    transport.server.off("request", serveCommands);
    transport.server.on("request", (req, res) =>
      req.method === "GET" && !req.url?.startsWith("/api/")
        ? servePage(req, res)
        : serveCommands(req, res),
    );
    await exercise({
      a,
      b,
      c,
      writer: external.writer,
      reader: external.reader,
      external,
      database: host.db,
      ...transport,
    });
  } finally {
    try {
      for (const dispose of cleanup.reverse()) await dispose();
    } finally {
      if (before === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
      else process.env.WORK_SYSTEM_DATA_DIR = before;
      await rm(dir, { recursive: true, force: true });
    }
  }
}
