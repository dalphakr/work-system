import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { RegistrationDevice } from "../native/registration-device.mjs";
import { bundleHost } from "../scripts/bundle-host.mjs";

const name = "ws-123456789a.session_token";
const fingerprint = (key) => createHash("sha256").update(key).digest("hex");

async function launch(dir, upstream, slot) {
  const receipt = join(dir, `${slot}.json`);
  const processEnv = { ...process.env, REGISTRATION_TEST_RECEIPT: receipt };
  const host = spawn(
    process.execPath,
    [join(dir, "host.mjs"), upstream, slot],
    {
      env: processEnv,
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const exit = once(host, "exit");
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  async function next() {
    for (;;) {
      const { value, done } = await lines.next();
      assert.equal(done, false);
      const result = JSON.parse(value);
      if (!result.event) return result;
    }
  }
  const { origin, cookiePrefix } = await next();
  return {
    receipt,
    wrap: (cookie) => cookiePrefix + cookie,
    async ipc(type, args = {}) {
      host.stdin.write(`${JSON.stringify({ type, ...args })}\n`);
      return next();
    },
    async post(command, cookie, member) {
      return fetch(`${origin}/api/commands/${command}`, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          "X-Work-System-Registration-Device": "f".repeat(64),
          ...(cookie && { cookie }),
        },
        body: JSON.stringify({
          member,
          email: member && `${member}@example.test`,
        }),
      });
    },
    async stop() {
      if (!host.stdin.writableEnded) host.stdin.end();
      await exit;
    },
  };
}

test("the desktop host supplies only the authenticated registration key to its private Runtime bind", {
  timeout: 20000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "native registration "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await bundleHost(dir);
  await mkdir(join(dir, "web"));
  await writeFile(join(dir, "web/index.html"), "<main>Work System</main>");
  await writeFile(
    join(dir, "local.mjs"),
    `
    import {createInterface} from 'node:readline';
    import {createHash} from 'node:crypto';
    import {writeFileSync} from 'node:fs';
    console.log(JSON.stringify({type:'ready',version:1,token:'local-fixture',baseUrl:'http://127.0.0.1:1'}));
    for await (const line of createInterface({input:process.stdin})) {
      const request=JSON.parse(line);
      if(request.type==='bind') {
        const proof=request.documentDevice;
        if(proof && createHash('sha256').update(proof.deviceKey).digest('hex')!==proof.deviceId) process.exit(1);
        writeFileSync(process.env.REGISTRATION_TEST_RECEIPT,JSON.stringify({member:request.accountId,proof:proof?.deviceId??null}));
      }
      console.log(JSON.stringify({requestId:request.requestId,result:{}}));
    }
  `,
  );
  const sessions = new Map([[`${name}=legacy`, { member: "owner" }]]);
  let sequence = 0;
  const seen = new Map();
  const server = createServer(async (req, res) => {
    const command = req.url.split("/").pop();
    const cookie = req.headers.cookie?.split("; ")[0];
    const session = sessions.get(cookie);
    const header = req.headers["x-work-system-registration-device"];
    seen.set(command, header);
    res.setHeader("content-type", "application/json");
    if (command === "server.getInfo") return res.end('{"setupRequired":false}');
    if (command === "me.get" && session) {
      return res.end(
        JSON.stringify({
          workspace: { id: "workspace", name: "QA" },
          member: {
            id: session.member,
            email: `${session.member}@example.test`,
          },
        }),
      );
    }
    if (
      ["setup.createOwner", "invitation.accept", "auth.signIn"].includes(
        command,
      )
    ) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { member } = JSON.parse(body);
      if (!member) return res.writeHead(401).end("{}");
      const next = `${name}=token-${++sequence}`;
      sessions.set(next, { member, header });
      res.setHeader("set-cookie", `${next}; HttpOnly; Path=/`);
      return res.end("{}");
    }
    if (command === "auth.signOut") sessions.delete(cookie);
    res.writeHead(command === "me.get" ? 401 : 200).end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const upstream = `http://127.0.0.1:${server.address().port}`;
  const owner = await launch(dir, upstream, "owner");
  t.after(() => owner.stop());
  const other = await launch(dir, upstream, "other");
  t.after(() => other.stop());
  const legacy = owner.wrap(`${name}=legacy`);
  assert.equal(
    (await owner.ipc("pendingRegistration", { cookie: legacy })).result,
    null,
  );
  assert.equal(
    (await owner.ipc("register", { cookie: legacy })).result.documentDeviceKey,
    undefined,
  );
  assert.equal(
    (await owner.ipc("discover", { cookie: legacy })).result.accountId,
    "owner",
  );
  assert.deepEqual(JSON.parse(await readFile(owner.receipt)), {
    member: "owner",
    proof: null,
  });

  async function authenticate(host, command, member, previous) {
    const response = await host.post(command, undefined, member);
    assert.equal(response.status, 200);
    const cookie = response.headers.getSetCookie()[0].split(";", 1)[0];
    if (previous) assert.notEqual(cookie, previous);
    const pending = (await host.ipc("pendingRegistration", { cookie })).result;
    assert.equal(pending.memberId, member);
    const proof = fingerprint(pending.documentDeviceKey);
    assert.equal(seen.get(command), proof);
    assert.notEqual(proof, "f".repeat(64));
    await host.ipc("registrationStored", { record: pending });
    const reply = (await host.ipc("discover", { cookie })).result;
    assert.equal(reply.accountId, member);
    assert.equal(
      JSON.stringify(reply).includes(pending.documentDeviceKey),
      false,
    );
    assert.deepEqual(JSON.parse(await readFile(host.receipt)), {
      member,
      proof,
    });
    return { cookie, proof, record: pending };
  }

  const memberFirst = await authenticate(other, "invitation.accept", "member");
  const { cookie: _cookie, ...knownMember } = memberFirst.record;
  await owner.ipc("initializeRegistration", { known: [knownMember] });
  const ownerFirst = await authenticate(owner, "setup.createOwner", "owner");
  // A cold launch validates both parts of the saved account before opening its window.
  const restore = (record) =>
    owner.ipc("initializeRegistration", { record, verifySession: true });
  assert.deepEqual((await restore(ownerFirst.record)).result, {});
  for (const record of [
    undefined,
    memberFirst.record,
    { ...ownerFirst.record, cookie: "" },
    { ...ownerFirst.record, memberId: "other-member" },
    { ...ownerFirst.record, workspaceId: "other-workspace" },
  ]) {
    assert.ok((await restore(record)).error);
  }
  assert.notEqual(ownerFirst.proof, memberFirst.proof);
  assert.equal(
    (await owner.ipc("pendingRegistration", { cookie: memberFirst.cookie }))
      .result,
    null,
  );
  const wrong = await owner.post("auth.signIn", undefined, "member");
  assert.equal(wrong.status, 409);
  assert.deepEqual(wrong.headers.getSetCookie(), []);
  assert.equal(seen.get("auth.signIn"), undefined);
  assert.equal(
    (await owner.post("plugin.open", ownerFirst.cookie)).status,
    200,
  );
  assert.equal(seen.get("plugin.open"), undefined);
  assert.equal(
    (await owner.post("auth.signOut", ownerFirst.cookie)).status,
    200,
  );
  assert.equal(
    (await owner.ipc("discover", { cookie: ownerFirst.cookie })).result,
    undefined,
  );
  assert.ok((await restore(ownerFirst.record)).error);
  const switched = await authenticate(
    owner,
    "auth.signIn",
    "member",
    memberFirst.cookie,
  );
  assert.equal(switched.proof, memberFirst.proof);
  assert.notEqual(switched.proof, ownerFirst.proof);
  assert.equal((await owner.post("auth.signOut", switched.cookie)).status, 200);
  const ownerAgain = await authenticate(
    owner,
    "auth.signIn",
    "owner",
    ownerFirst.cookie,
  );
  assert.equal(ownerAgain.proof, ownerFirst.proof);
});

test("a late save cannot bind a signed-out account or clear its replacement's pending key", async () => {
  const device = new RegistrationDevice();
  async function stage(memberId) {
    const identity = {
      origin: "https://example.test",
      workspaceId: "ws",
      memberId,
    };
    const cookie = `${name}=${memberId}`;
    const attempt = device.begin("auth.signIn");
    await device.authenticate(attempt, [cookie], async () => identity);
    return {
      ...identity,
      cookie,
      documentDeviceKey: device.pending(identity, cookie),
      documentDeviceBound: true,
    };
  }
  const previous = await stage("first");
  device.signOut();
  const current = await stage("second");
  device.stored(previous);
  assert.equal(device.proof(previous, previous.cookie), undefined);
  assert.equal(device.proof(current, current.cookie), undefined);
  assert.ok(device.hasPending(current.cookie));
  device.stored(current);
  assert.ok(device.proof(current, current.cookie));
  assert.equal(device.proof(previous, previous.cookie), undefined);
});
