import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { gateway } from "../native/gateway.mjs";
import { Registrations } from "../native/registrations.mjs";
import {
  rewriteSessionCookieForOrigin,
  validServerIdentity,
  verifyOriginAgainstCandidates,
  verifyServerAddressMove,
} from "../native/server-identity.mjs";
import {
  copyShellForMigration,
  removeShell,
  removeStagedShell,
  restoreShell,
  saveShell,
} from "../native/shell-state.mjs";

function makeKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const encoded = Buffer.from(spki).toString("base64url");
  const fingerprint = createHash("sha256").update(spki).digest("hex");
  return {
    identity: { publicKey: encoded, fingerprint },
    privateKey,
    prove(origin, nonce) {
      const payload = Buffer.from(
        `work-system/address/v1\n${origin}\n${nonce}`,
        "utf8",
      );
      return {
        origin,
        nonce,
        signature: sign(null, payload, privateKey).toString("base64url"),
      };
    },
  };
}

async function mockWorkSystemServer(
  t,
  {
    keypair,
    workspace = { id: "ws-1", name: "Acme Workspace" },
    members = new Map([
      [
        "ws-0123456789.session_token=valid-a",
        { id: "mem-a", email: "alice@acme.test" },
      ],
    ]),
    redirectTo,
    omitIdentity = false,
    corruptSignature = false,
  } = {},
) {
  const seenCredentials = [];
  const server = createServer(async (req, res) => {
    if (req.headers.cookie || req.headers.authorization) {
      seenCredentials.push({
        url: req.url,
        cookie: req.headers.cookie ?? "",
        authorization: req.headers.authorization ?? "",
      });
    }
    if (redirectTo) {
      res.writeHead(302, { location: redirectTo + req.url }).end();
      return;
    }
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (reqUrl.pathname === "/healthz") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end('{"ok":true}');
      return;
    }
    if (reqUrl.pathname === "/.well-known/work-system/identity") {
      if (omitIdentity || !keypair) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          algorithm: "Ed25519",
          publicKey: keypair.identity.publicKey,
        }),
      );
      return;
    }
    if (reqUrl.pathname === "/.well-known/work-system/identity/proof") {
      if (omitIdentity || !keypair || req.method !== "GET") {
        res.writeHead(404).end();
        return;
      }
      const nonce = reqUrl.searchParams.get("nonce") ?? "";
      const proof = keypair.prove(reqUrl.origin, nonce);
      if (corruptSignature) {
        proof.signature = Buffer.alloc(64, 7).toString("base64url");
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(proof));
      return;
    }
    if (req.url === "/api/commands/server.getInfo") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ setupRequired: false }));
      return;
    }
    if (req.url === "/api/commands/me.get") {
      const member = members.get(req.headers.cookie);
      if (!member) {
        res.writeHead(401, { "content-type": "application/json" }).end("{}");
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ workspace, member }));
      return;
    }
    if (req.url === "/api/commands/unread.getSummary") {
      if (!members.has(req.headers.cookie)) {
        res.writeHead(401).end("{}");
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ notifications: 2 }));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  t.after(() => close());
  return { origin, seenCredentials, close, members, server };
}

test("verifyServerAddressMove succeeds via trusted old connection and via pinned key after old origin stops", async (t) => {
  const keypair = makeKeypair();
  const oldServer = await mockWorkSystemServer(t, { keypair });
  const newServer = await mockWorkSystemServer(t, { keypair });
  const cookie = "ws-0123456789.session_token=valid-a";

  // 1) Registration without pinned key succeeds while old connection is reachable.
  const viaOld = await verifyServerAddressMove({
    record: {
      origin: oldServer.origin,
      workspaceId: "ws-1",
      memberId: "mem-a",
      workspaceName: "Acme Workspace",
      memberEmail: "alice@acme.test",
      cookie,
    },
    newOrigin: newServer.origin,
  });
  assert.equal(viaOld.ok, true);
  assert.equal(viaOld.method, "trusted_old_connection");
  assert.deepEqual(viaOld.serverIdentity, keypair.identity);
  assert.equal(viaOld.sessionValid, true);
  assert.equal(viaOld.cookie, cookie);

  // Stop the old address completely.
  await oldServer.close();

  // 2) After old address stops, pinned identity still verifies the new address.
  const viaPinned = await verifyServerAddressMove({
    record: {
      origin: oldServer.origin,
      workspaceId: "ws-1",
      memberId: "mem-a",
      workspaceName: "Acme Workspace",
      memberEmail: "alice@acme.test",
      cookie,
      serverIdentity: keypair.identity,
    },
    newOrigin: newServer.origin,
  });
  assert.equal(viaPinned.ok, true);
  assert.equal(viaPinned.method, "pinned_identity");
  assert.equal(viaPinned.sessionValid, true);

  // 3) Without pinned identity and with old address stopped, verification fails closed (Q-69).
  const withoutIdentity = await verifyServerAddressMove({
    record: {
      origin: oldServer.origin,
      workspaceId: "ws-1",
      memberId: "mem-a",
      workspaceName: "Acme Workspace",
      memberEmail: "alice@acme.test",
      cookie,
    },
    newOrigin: newServer.origin,
  });
  assert.equal(withoutIdentity.ok, false);
  assert.equal(withoutIdentity.code, "missing_identity");
});

test("fake servers (wrong key, bad signature, missing identity, HTTP redirect) fail with ZERO credentials sent", async (t) => {
  const realKey = makeKeypair();
  const fakeKey = makeKeypair();
  const realServer = await mockWorkSystemServer(t, { keypair: realKey });
  const wrongKeyServer = await mockWorkSystemServer(t, {
    keypair: fakeKey,
    workspace: { id: "ws-1", name: "Acme Workspace" },
  });
  const badSigServer = await mockWorkSystemServer(t, {
    keypair: realKey,
    corruptSignature: true,
  });
  const noIdentityServer = await mockWorkSystemServer(t, {
    omitIdentity: true,
  });
  const redirectServer = await mockWorkSystemServer(t, {
    redirectTo: realServer.origin,
  });
  const cookie = "ws-0123456789.session_token=valid-a";
  const record = {
    origin: realServer.origin,
    workspaceId: "ws-1",
    memberId: "mem-a",
    workspaceName: "Acme Workspace",
    memberEmail: "alice@acme.test",
    cookie,
    serverIdentity: realKey.identity,
  };

  for (const [label, target, expectedCode] of [
    ["wrong key", wrongKeyServer, "identity_mismatch"],
    ["corrupt signature", badSigServer, "identity_mismatch"],
    ["missing identity", noIdentityServer, "not_verified"],
    ["http redirect", redirectServer, "not_verified"],
  ]) {
    const result = await verifyServerAddressMove({
      record,
      newOrigin: target.origin,
    });
    assert.equal(result.ok, false, `${label} must fail verification`);
    assert.equal(result.code, expectedCode, `${label} error code`);
    assert.deepEqual(
      target.seenCredentials,
      [],
      `${label} must receive ZERO credentials before verification`,
    );
  }
});

test("expired session moves registration as signed-out while HTTP<->HTTPS rewrites __Secure- cookie prefix", async (t) => {
  const keypair = makeKeypair();
  const newServer = await mockWorkSystemServer(t, {
    keypair,
    members: new Map(), // session revoked on server
  });

  const moved = await verifyServerAddressMove({
    record: {
      origin: "http://192.168.0.10:3000",
      workspaceId: "ws-1",
      memberId: "mem-a",
      workspaceName: "Acme Workspace",
      memberEmail: "alice@acme.test",
      cookie: "ws-0123456789.session_token=expired-token",
      serverIdentity: keypair.identity,
    },
    newOrigin: newServer.origin,
  });
  assert.equal(moved.ok, true);
  assert.equal(moved.sessionValid, false);
  assert.equal(moved.cookie, "");

  assert.equal(
    rewriteSessionCookieForOrigin(
      "ws-0123456789.session_token=abc; other=1",
      "http://192.168.0.10:3000",
      "https://work.example.com",
    ),
    "__Secure-ws-0123456789.session_token=abc; other=1",
  );
  assert.equal(
    rewriteSessionCookieForOrigin(
      "__Secure-ws-0123456789.session_token=abc; other=1",
      "https://work.example.com",
      "http://192.168.0.10:3000",
    ),
    "ws-0123456789.session_token=abc; other=1",
  );
});

test("Registrations backfills serverIdentity on verified existing registration", async (t) => {
  const keypair = makeKeypair();
  const server = await mockWorkSystemServer(t, { keypair });
  const pinned = [];
  const manager = new Registrations(
    () => {},
    () => {},
    () => {},
    (entry) => pinned.push(entry),
  );
  t.after(() => manager.close());

  manager.watch({
    origin: server.origin,
    workspaceId: "ws-1",
    memberId: "mem-a",
    workspaceName: "Acme Workspace",
    memberEmail: "alice@acme.test",
    slot: "slot-a",
    cookie: "ws-0123456789.session_token=valid-a",
  });
  for (let i = 0; i < 80 && pinned.length === 0; i++) await delay(25);
  assert.equal(pinned.length, 1);
  assert.deepEqual(pinned[0].serverIdentity, keypair.identity);
  assert.deepEqual(
    validServerIdentity(pinned[0].serverIdentity),
    keypair.identity,
  );
});

test("A-63 1 verifyOriginAgainstCandidates verifies additional address with ZERO credentials", async (t) => {
  const keypair = makeKeypair();
  const fakeKey = makeKeypair();
  const lan = await mockWorkSystemServer(t, { keypair });
  const external = await mockWorkSystemServer(t, { keypair });
  const fake = await mockWorkSystemServer(t, { keypair: fakeKey });

  const candidates = [
    {
      origin: lan.origin,
      workspaceId: "ws-1",
      memberId: "mem-a",
      slot: "slot-a",
      serverIdentity: keypair.identity,
      verifiedOrigins: [],
    },
  ];

  const matched = await verifyOriginAgainstCandidates(
    external.origin,
    candidates,
  );
  assert.equal(matched.ok, true);
  assert.equal(matched.matches.length, 1);
  assert.equal(matched.matches[0].origin, lan.origin);
  assert.deepEqual(external.seenCredentials, []);

  const rejected = await verifyOriginAgainstCandidates(fake.origin, candidates);
  assert.equal(rejected.ok, false);
  assert.deepEqual(fake.seenCredentials, []);
});

test("shell migration copies only confirmed owner layout, supports abort rollback, and restores at new origin", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "shell-move-"));
  const before = process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
  process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = dir;
  t.after(async () => {
    if (before === undefined) delete process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
    else process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = before;
    await rm(dir, { recursive: true, force: true });
  });

  const keypair = makeKeypair();
  const oldServer = await mockWorkSystemServer(t, { keypair });
  const newServer = await mockWorkSystemServer(t, { keypair });
  const cookie = "ws-0123456789.session_token=valid-a";
  const shellKey = 'work-system:shell:v1:["ws-1","mem-a"]';
  const layout = JSON.stringify({
    tabs: [{ path: "/#/thread/t-9" }],
    active: 0,
  });

  await saveShell(
    oldServer.origin,
    "slot-a",
    cookie,
    { [shellKey]: layout },
    {
      origin: oldServer.origin,
      slot: "slot-a",
      cookie,
      workspaceId: "ws-1",
      memberId: "mem-a",
    },
    true,
  );

  // Copy for migration, then abort: old remains intact, target removed.
  const firstCopy = await copyShellForMigration(
    oldServer.origin,
    newServer.origin,
    "slot-a",
    "ws-1",
    "mem-a",
  );
  assert.deepEqual(firstCopy, { copied: true });
  await removeStagedShell(newServer.origin, "slot-a");
  assert.equal(await restoreShell(newServer.origin, "slot-a", cookie), null);
  assert.equal(
    (await restoreShell(oldServer.origin, "slot-a", cookie))?.value,
    layout,
  );

  // Copy again, finalize by removing old shell, and verify restore at new origin.
  await copyShellForMigration(
    oldServer.origin,
    newServer.origin,
    "slot-a",
    "ws-1",
    "mem-a",
  );
  await removeShell(oldServer.origin, "slot-a");
  assert.equal(await restoreShell(oldServer.origin, "slot-a", cookie), null);
  assert.equal(
    (await restoreShell(newServer.origin, "slot-a", cookie))?.value,
    layout,
  );
});

test("gateway injects and updates work-system-verified-origins meta tag", async (t) => {
  const assets = await mkdtemp(join(tmpdir(), "gw-assets-"));
  await writeFile(
    join(assets, "index.html"),
    "<html><head></head><body>ok</body></html>",
  );
  const server = await mockWorkSystemServer(t, {});
  const gw = await gateway(
    new URL(server.origin),
    assets,
    async () => null,
    () => {},
    "slot-a",
    () => {},
    () => {},
    async () => null,
    () => {},
    false,
    () => ({}),
    undefined,
    ["https://work.example.com"],
  );
  t.after(async () => {
    gw.close();
    await rm(assets, { recursive: true, force: true });
  });

  const html1 = await (await fetch(`${gw.origin}/`)).text();
  assert.match(
    html1,
    /<meta name="work-system-verified-origins" content="\[&quot;https:\/\/work\.example\.com&quot;\]">/,
  );

  gw.setVerifiedOrigins(["https://work.example.com", "http://mini.local:3000"]);
  const html2 = await (await fetch(`${gw.origin}/`)).text();
  assert.match(html2, /mini\.local:3000/);
});
