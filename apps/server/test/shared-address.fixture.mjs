import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { cp, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as tlsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { smtpFixture } from "./smtp-fixture.mjs";

export async function exerciseSharedAddress(t, launch, client) {
  const dir = await mkdtemp(join(tmpdir(), "integrated-address-"));
  const key = join(dir, "tls.key"),
    cert = join(dir, "tls.crt");
  let server,
    gateway,
    wrong = false;
  const requests = [];
  const smtp = await smtpFixture();
  const model = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url === "/v1/models"
          ? { data: [{ id: "sample" }] }
          : {
              choices: [{ message: { content: "OK" } }],
              usage: { prompt_tokens: 1, completion_tokens: 1 },
            },
      ),
    );
  });
  const close = (s) => new Promise((done) => s.close(done));
  t.after(async () => {
    await server?.stop();
    if (gateway?.listening) await close(gateway);
    if (model.listening) await close(model);
    await smtp.close();
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((done) => model.listen(0, "127.0.0.1", done));
  execFileSync(
    "openssl",
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-x509",
      "-days",
      "2",
      "-subj",
      "/CN=share.workspace.test",
      "-addext",
      "subjectAltName=DNS:share.workspace.test",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  gateway = tlsServer(
    { key: await readFile(key), cert: await readFile(cert) },
    async (req, res) => {
      requests.push({
        path: req.url.split("/").slice(0, -1).join("/"),
        cookie: !!req.headers.cookie,
        auth: !!req.headers.authorization,
        hostProof: !!req.headers["x-work-system-host-proof"],
      });
      if (wrong)
        return res
          .writeHead(204, { "work-system-address-proof": "different-server" })
          .end();
      try {
        const inner = await fetch(server.origin + req.url, {
          headers: { "x-forwarded-host": req.headers.host },
        });
        res
          .writeHead(inner.status, Object.fromEntries(inner.headers))
          .end(Buffer.from(await inner.arrayBuffer()));
      } catch {
        res.writeHead(502).end();
      }
    },
  );
  await new Promise((done) => gateway.listen(0, "127.0.0.1", done));
  const external = "https://share.workspace.test:" + gateway.address().port;
  const env = {
    WORK_SYSTEM_INTEGRATED: "1",
    HOST: "0.0.0.0",
    WORK_SYSTEM_LAN_NAME: "fixture.local",
    NODE_OPTIONS:
      "--import " +
      new URL("./network-loopback.fixture.mjs", import.meta.url).href,
    NODE_EXTRA_CA_CERTS: cert,
    SMTP_URL: smtp.url,
    SMTP_FROM: "server@example.test",
  };
  const data = join(dir, "data");
  let hostProof = randomBytes(32).toString("base64url");
  server = await launch(data, undefined, env, hostProof);
  const rawOwner = client(() => server);
  const owner = {
      call: (name, body, headers) =>
        rawOwner.call(name, body, {
          "x-work-system-host-proof": hostProof,
          ...headers,
        }),
    },
    admin = client(() => server),
    member = client(() => server);
  async function ok(c, name, input = {}) {
    const r = await c.call(name, input);
    assert.equal(r.status, 200, JSON.stringify(r.value?.error));
    return r.value;
  }
  const settings = () => ok(owner, "server.getNetworkSettings");
  const set = (address, mode) =>
    ok(owner, "server.setPublicAddress", { address, mode });
  const password = "fixture-password-0123";
  const setupInfo = await ok(rawOwner, "server.getInfo");
  assert.equal(setupInfo.setupCodeRequired, true);
  assert.equal((await ok(owner, "server.getInfo")).setupCodeRequired, false);
  assert.equal(
    (
      await rawOwner.call("setup.createOwner", {
        workspaceName: "Address",
        email: "owner@example.test",
        name: "Owner",
        password,
      })
    ).value.error.code,
    "invalid_setup_code",
  );
  await ok(owner, "setup.createOwner", {
    workspaceName: "Address",
    email: "owner@example.test",
    name: "Owner",
    password,
  });
  await ok(owner, "aiModel.create", {
    scope: "workspace",
    method: "api_key",
    provider: "compatible",
    baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
    apiKey: "fixture",
    models: [{ modelId: "sample", alias: "Sample" }],
  });
  assert.equal((await rawOwner.call("server.getNetworkSettings")).status, 403);
  assert.equal(
    (
      await rawOwner.call("server.setPublicAddress", {
        address: null,
        mode: "check",
      })
    ).status,
    403,
  );
  const before = await settings(),
    port = new URL(server.origin).port;
  assert.equal(before.lanNameOrigin, `http://fixture.local:${port}`);
  assert.deepEqual(before.lanIpOrigins, [`http://192.0.2.10:${port}`]);
  assert.equal(before.shareOrigin, before.lanNameOrigin);
  assert.equal(before.lanAccess, true);
  // 02 A-61: with local network access off, no LAN address is offered for sharing.
  const lanOff = await ok(owner, "server.setLanAccess", { enabled: false });
  assert.equal(lanOff.lanAccess, false);
  assert.equal(lanOff.lanEnabled, false);
  assert.deepEqual(lanOff.lanIpOrigins, []);
  assert.equal(lanOff.lanNameOrigin, null);
  assert.equal(lanOff.shareOrigin, null);
  assert.equal(
    (await owner.call("invitation.create", { email: "lan-off@example.test" }))
      .value.error.code,
    "share_address_unavailable",
  );
  assert.deepEqual(
    await ok(owner, "server.setLanAccess", { enabled: true }),
    before,
  );
  assert.ok(!("shareOrigin" in (await ok(owner, "server.getInfo"))));
  const info = () => ok(member, "server.getInfo", { includeShareOrigin: true });
  const first = await ok(owner, "invitation.create", {
    email: "admin@example.test",
    role: "admin",
  });
  const memberInvite = await ok(owner, "invitation.create", {
    email: "member@example.test",
  });
  assert.equal(new URL(first.link).origin, before.shareOrigin);
  assert.equal(first.emailStatus, "sent");
  const messages = () =>
    smtp.messages.map((text) =>
      text.replaceAll("=\n", "").replaceAll("=3D", "="),
    );
  assert.ok(
    messages().some((text) => text.includes(before.shareOrigin + "/invite/")),
    "LAN invitation mail, messages=" + smtp.messages.length,
  );
  for (const [c, invite, name] of [
    [admin, first, "Admin"],
    [member, memberInvite, "Member"],
  ]) {
    await ok(c, "invitation.accept", {
      token: new URL(invite.link).pathname.split("/").at(-1),
      name,
      password,
    });
    assert.equal((await c.call("server.getNetworkSettings",{},{"x-work-system-host-proof":hostProof})).status, 403);
    assert.equal(
      (
        await c.call("server.setPublicAddress", {
          address: external,
          mode: "apply",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await c.call(
          "server.setLanAccess",
          { enabled: false },
          { "x-work-system-host-proof": hostProof },
        )
      ).status,
      403,
    );
  }
  assert.equal(requests.length, 0);
  const identityPath = "/.well-known/work-system/identity";
  const identity = await (await fetch(server.origin + identityPath)).json();
  assert.equal(identity.algorithm, "Ed25519");
  assert.equal(
    (
      await owner.call(
        "server.getNetworkSettings",
        {},
        { "x-forwarded-host": "elsewhere.test" },
      )
    ).status,
    403,
  );
  const memberId = (await ok(member, "me.get")).member.id;
  const publicKey = createPublicKey({
    key: Buffer.from(identity.publicKey, "base64url"),
    format: "der",
    type: "spki",
  });
  const probe = async (host) => {
    const nonce = randomBytes(32).toString("base64url");
    const r = await fetch(
      server.origin + identityPath + "/proof?nonce=" + nonce,
      { headers: { "x-forwarded-host": host } },
    );
    if (r.status !== 200) return r.status;
    const body = await r.json();
    assert.equal(body.origin, external);
    assert.equal(body.nonce, nonce);
    assert.ok(
      verify(
        null,
        Buffer.from(`work-system/address/v1\n${external}\n${nonce}`),
        publicKey,
        Buffer.from(body.signature, "base64url"),
      ),
    );
    return r.status;
  };
  assert.equal(await probe(new URL(external).host), 404);
  assert.equal((await set(external, "check")).shareOrigin, external);
  assert.deepEqual(await settings(), before);
  assert.equal((await set(external, "apply")).publicAddress, external);
  const savedAddress = JSON.parse(
    await readFile(join(data, "shared-address.json"), "utf8"),
  );
  const lanOffWithAddress = await ok(owner, "server.setLanAccess", {
    enabled: false,
  });
  assert.equal(lanOffWithAddress.publicAddress, external);
  assert.equal(lanOffWithAddress.shareOrigin, external);
  assert.deepEqual(
    JSON.parse(await readFile(join(data, "shared-address.json"), "utf8")),
    { ...savedAddress, lanAccess: false },
  );
  await ok(owner, "server.setLanAccess", { enabled: true });
  assert.equal((await info()).shareOrigin, external);
  assert.equal(await probe(new URL(external).host), 200);
  assert.equal(await probe("unknown.example.test"), 404);
  const next = await ok(owner, "invitation.create", {
    email: "next@example.test",
  });
  assert.equal(new URL(next.link).origin, external);
  const reset = await ok(owner, "auth.createPasswordReset", { memberId });
  assert.equal(new URL(reset.link).origin, external);
  await ok(owner, "auth.requestPasswordReset", { email: "admin@example.test" });
  const page = await (
    await fetch(server.origin + new URL(next.link).pathname)
  ).text();
  assert.ok(page.includes(encodeURIComponent(next.link)));
  assert.equal((await ok(member, "me.get")).member.id, memberId);
  for (const address of [
    "http://example.test",
    "https://user@example.test",
    "https://example.test/a",
    "https://example.test?x",
    "https://example.test#x",
    "https://127.0.0.1",
  ]) {
    assert.equal(
      (await owner.call("server.setPublicAddress", { address, mode: "apply" }))
        .status,
      400,
    );
  }
  wrong = true;
  assert.equal(
    (
      await owner.call("server.setPublicAddress", {
        address: external,
        mode: "apply",
      })
    ).value.error.code,
    "address_verification_failed",
  );
  assert.equal((await settings()).publicAddress, external);
  assert.equal(requests.length, 3);
  assert.ok(requests.every((r) => !r.cookie && !r.auth && !r.hostProof));
  assert.ok(messages().some((text) => text.includes(external + "/invite/")));
  assert.ok(messages().some((text) => text.includes(external + "/reset/")));
  const oldKey = identity.publicKey;
  await server.stop();
  server = undefined;
  const restored = join(dir, "restored");
  await cp(data, restored, { recursive: true });
  const prior = hostProof;
  hostProof = randomBytes(32).toString("base64url");
  server = await launch(
    restored,
    undefined,
    { ...env, HOST: "127.0.0.1" },
    hostProof,
  );
  assert.equal(
    (
      await rawOwner.call(
        "server.getNetworkSettings",
        {},
        { "x-work-system-host-proof": prior },
      )
    ).status,
    403,
  );
  assert.equal((await settings()).shareOrigin, external);
  assert.equal(
    (await (await fetch(server.origin + identityPath)).json()).publicKey,
    oldKey,
  );
  assert.equal(await probe(new URL(external).host), 200);
  const cleared = await set(null, "apply");
  assert.equal(cleared.lanEnabled, false);
  assert.equal(cleared.shareOrigin, null);
  assert.equal(await probe(new URL(external).host), 404);
  assert.equal((await info()).shareOrigin, null);
  assert.equal(
    (await owner.call("invitation.create", { email: "offline@example.test" }))
      .value.error.code,
    "share_address_unavailable",
  );
  assert.ok(
    !(await (await fetch(server.origin + "/")).text()).includes(
      "worksystem://open?",
    ),
  );
  wrong = false;
  const runId = randomUUID(),
    answerId = randomUUID(),
    deviceKey = randomBytes(32).toString("hex");
  const { id: channelId } = await ok(owner, "channel.create", {
    name: "Address approvals",
  });
  const { id: threadId } = await ok(owner, "thread.create", {
    channelId,
    body: "Address approval",
  });
  await ok(owner, "agentRun.bind", {
    runId,
    answerId,
    threadId,
    deviceKey,
    startedAt: new Date().toISOString(),
    harness: "codex",
    agentName: "Settings",
    deviceName: "Host",
  });
  const { token } = await ok(owner, "auth.delegate", {
    agentId: "network-agent",
    deviceKey,
    run: { id: runId, answerId, threadId, tools: [] },
  });
  const headers = { authorization: "Bearer " + token };
  assert.equal((await owner.call("server.getNetworkSettings",{},headers)).status,200);
  assert.equal((await rawOwner.call("server.getNetworkSettings",{},headers)).status,403);
  const command = "server.setPublicAddress",
    callId = randomUUID(),
    input = { address: external, mode: "apply" };
  const proposal = { runId, callId, command, input };
  const preview = (c) => c.call("agentRun.previewAction", proposal, headers);
  const apply = (c) => c.call(command, { callId, ...input }, headers);
  const beforeApply = requests.length;
  assert.equal((await preview(rawOwner)).status, 403);
  const checked = await preview(owner);
  assert.equal(checked.status, 200);
  assert.equal(checked.value.requiresApproval, true);
  await ok(owner, "agentRun.approveAction", {
    runId,
    callId,
    command,
    deviceKey,
    inputHash: checked.value.inputHash,
    decision: "allow",
  });
  assert.equal(requests.length, beforeApply);
  const applied = await apply(owner);
  assert.equal(applied.status, 200);
  assert.equal(applied.value.publicAddress, external);
  assert.equal(requests.length, beforeApply + 1);
  const stored = () =>
    stat(join(restored, "shared-address.json"), { bigint: true });
  const saved = await stored();
  // Change the current value independently. Replay must return the original
  // result without probing or replacing the settings file again.
  await set(null, "apply");
  const clearedFile = await stored();
  assert.notEqual(saved.ino, clearedFile.ino);
  assert.deepEqual(await apply(owner), applied);
  assert.equal((await apply(rawOwner)).status, 403);
  assert.equal((await preview(rawOwner)).status, 403);
  const adminId = (await ok(admin, "me.get")).member.id;
  await ok(owner, "workspace.transferOwnership", {
    memberId: adminId,
    password,
  });
  assert.equal((await preview(owner)).status, 403);
  assert.equal((await apply(owner)).status, 403);
  assert.equal(requests.length, beforeApply + 1);
  assert.equal((await stored()).ino, clearedFile.ino);
  assert.equal((await stored()).mtimeNs, clearedFile.mtimeNs);
  t.diagnostic(
    `LAN ${before.shareOrigin}/invite/[redacted], HTTPS ${external}/invite/[redacted]; probes ${requests.length}, credential headers 0`,
  );
}
