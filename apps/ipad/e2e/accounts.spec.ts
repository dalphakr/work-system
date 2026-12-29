import { once } from "node:events";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { loadServerIdentity } from "../../server/src/server-identity.ts";
import { tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Build the Swift iPad test host first.");

// Each fixture uses a distinct loopback origin. Two can represent different
// addresses for the same server, with real Work System address signatures.
async function address(target: string, data: string) {
  const remote = new URL(target);
  if (remote.hostname !== "127.0.0.1" || remote.protocol !== "http:")
    throw Error("Use the isolated workspace.");
  const issuer = loadServerIdentity(data);
  const signed: string[] = [];
  const cookies: string[] = [];
  let origin = "";
  const server = createServer((client, response) => {
    const path = client.url ?? "/";
    if (client.headers.cookie || client.headers.authorization)
      cookies.push(path.split("?")[0] ?? "");
    if (path.startsWith("/.well-known/")) {
      const args = new URL(path, origin);
      response.setHeader("content-type", "application/json");
      if (args.pathname.endsWith("/proof")) {
        const nonce = args.searchParams.get("nonce") ?? "";
        signed.push(nonce);
        response.end(JSON.stringify(issuer.proof(origin, nonce)));
      } else response.end(JSON.stringify(issuer.identity));
      return;
    }
    if (!path.startsWith("/api/commands/")) {
      response.writeHead(404).end();
      return;
    }
    const forward = request(
      {
        host: remote.hostname,
        port: Number(remote.port),
        method: client.method,
        path,
        headers: { ...client.headers, host: remote.host, origin: target },
      },
      (reply) => {
        response.writeHead(reply.statusCode ?? 500, reply.headers);
        reply.pipe(response);
      },
    );
    forward.on("error", () => response.destroy());
    client.pipe(forward);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = server.address();
  if (!endpoint || typeof endpoint === "string")
    throw Error("No fixture address");
  origin = "http://127.0.0.1:" + endpoint.port;
  return {
    origin,
    signed,
    cookies,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

test("verified address changes keep local work, reset HTTP sessions and preserve registration order", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page);
  const root = join(host.work, "owner");
  const source = await address(scenario.origin, root);
  const next = await address(scenario.origin, root);
  const other = await address(scenario.origin, join(host.work, "peer"));
  try {
    const send = async (path: string, body: object = {}) => {
      const response = await page.request.post(host.origin + path, {
        data: body,
        headers: { origin: host.origin },
      });
      return { status: response.status(), body: await response.json() };
    };
    async function native(path: string, body: object = {}) {
      const result = await send("/__ipad/" + path, body);
      expect(result.status, path + " " + result.body.error?.message).toBe(200);
      return result.body.value;
    }
    async function command(name: string, body: object = {}) {
      const result = await send("/api/commands/" + name, body);
      expect(result.status, name).toBe(200);
      return result.body;
    }
    const login = async (email: string, password: string) => {
      await command("auth.signIn", { email, password });
      return command("me.get");
    };
    await native("choose", { address: source.origin, trustedLAN: true });
    const first = await login(scenario.email, scenario.password);
    const scope = {
      expectedWorkspaceId: first.workspace.id,
      expectedMemberId: first.member.id,
    };
    const write = (version: string | null, amount: number) =>
      native("journal", {
        ...scope,
        expectedRevision: version,
        value: {
          ...scope,
          version: 1,
          rows: [{ change: { amount } }],
        },
      });
    const checkout = () =>
      native("checkout", { projectId: scenario.projectId });
    const original = await checkout();
    expect(original.identity.origin).toBe(source.origin);
    expect(original.identity.storageOrigin).toBe(source.origin);
    const before = await write(null, 40);
    await expect
      .poll(
        async () =>
          (await native("registrations")).registrations[0]?.hasServerIdentity,
      )
      .toBe(true);
    const owner = (await native("registrations")).registrations[0];
    expect(owner.memberId).toBe(scenario.memberId);
    await native("choose", { address: source.origin, trustedLAN: true });
    const second = await login(scenario.peerEmail, scenario.peerPassword);
    expect(second.member.id).toBe(scenario.peerId);
    expect((await send("/__ipad/journal", scope)).status).toBe(403);
    const snapshot = await native("unread");
    expect(
      snapshot.registrations.map((r: { memberId: string }) => r.memberId),
    ).toEqual([first.member.id, second.member.id]);
    expect(snapshot.registrations[0].notifications).toBe(
      (await scenario.owner("unread.getSummary", {})).notifications,
    );
    const peer = snapshot.registrations[1];
    await native("choose", { id: owner.id });
    await command("me.get");
    expect((await native("registrations")).registrations[1].id).toBe(peer.id);
    const move = (origin: string) =>
      native("registration/address", {
        ...owner,
        address: origin,
        trustedLAN: true,
      });
    expect(await move(other.origin)).toMatchObject({
      ok: false,
      code: "identity_mismatch",
    });
    expect(other.cookies).toEqual([]);
    expect((await native("registrations")).origin).toBe(source.origin);
    expect(await move(next.origin)).toMatchObject({
      ok: true,
      sessionValid: false,
      origin: next.origin,
    });
    expect(next.cookies).toEqual([]);
    expect(next.signed).toHaveLength(1);
    expect(next.signed[0]).not.toBe(other.signed[0]);
    expect((await send("/__ipad/journal", scope)).status).toBe(401);
    expect((await send("/__ipad/registration/work", owner)).status).toBe(403);
    await login(scenario.email, scenario.password);
    const relocated = await checkout();
    expect(relocated.identity).toEqual({
      ...original.identity,
      origin: next.origin,
    });
    expect(relocated.lease).not.toBe(original.lease);
    expect(
      (
        await send("/__ipad/disk", {
          lease: original.lease,
          op: "stat",
          path: "/repo",
        })
      ).status,
    ).toBe(403);
    expect((await native("journal", scope)).revision).toEqual(before.revision);
    const updated = { ...owner, origin: next.origin };
    const expected = await native("registration/work", updated);
    expect(expected.dataChanges).toBe(1);
    expect(
      (await send("/__ipad/choose", { id: owner.id, remove: true })).status,
    ).toBe(403);
    const latest = await write(before.revision, 42);
    const stale = await native("registration/remove", { ...updated, expected });
    expect(stale).toMatchObject({
      removed: false,
      counts: { dataChanges: 1, version: latest.revision },
    });
    expect((await native("journal", scope)).revision).toBe(latest.revision);
    expect(
      await native("registration/remove", {
        ...updated,
        expected: stale.counts,
      }),
    ).toEqual({ removed: true });
    const rest = await native("registrations");
    expect(rest.active).toBe("");
    expect(rest.registrations.map((row: { id: string }) => row.id)).toEqual([
      peer.id,
    ]);
    await native("choose", { id: peer.id });
    expect((await command("me.get")).member.id).toBe(peer.memberId);
    expect(
      source.cookies.filter((path) => path.startsWith("/.well-known")),
    ).toEqual([]);
  } finally {
    source.close();
    next.close();
    other.close();
    await host.close();
  }
});
