import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  allowsBanner,
  paused,
  pushContent,
} from "../src/modules/push/alert.ts";
import { appleProvider } from "../src/modules/push/apple.ts";
import { loadPushTransport } from "../src/modules/push/configuration.ts";
import { firebaseProvider } from "../src/modules/push/firebase.ts";

const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const message = () => ({
  platform: "iphone",
  environment: "production",
  title: "Work System",
  body: "You have a new notification.",
  address: "a".repeat(64),
  binding: randomUUID(),
  noticeId: randomUUID(),
  viewDigest: "b".repeat(64),
  sound: true,
  expiresAt: Date.now() + 120000,
});
const signal = new AbortController().signal;
function checkJWT(value, key) {
  const [head, claims, signature] = value.split(".");
  const header = JSON.parse(Buffer.from(head, "base64url"));
  assert.ok(
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  );
  return { header, claims: JSON.parse(Buffer.from(claims, "base64url")) };
}

test("APNs alerts are visible without a background fetch and retries reuse the same collapse identifier", async () => {
  const note = message(),
    sent = [];
  let reply = { status: 200 };
  const server = appleProvider(
    "production",
    "app.work-system.mobile",
    {
      key: ec.privateKey,
      teamId: "TEAMINSIGN",
      keyId: "KEYINSIGN1",
    },
    async (headers, body) => {
      sent.push({ headers, payload: JSON.parse(body) });
      return reply;
    },
  );
  assert.deepEqual(await server.send(note, signal), { state: "sent" });
  const { headers, payload } = sent[0];
  assert.equal(headers[":method"], "POST");
  assert.equal(headers[":path"], `/3/device/${note.address}`);
  assert.equal(headers["apns-topic"], "app.work-system.mobile");
  assert.equal(headers["apns-push-type"], "alert");
  assert.equal(headers["apns-priority"], "10");
  assert.equal(headers["apns-collapse-id"], note.noticeId);
  assert.equal(
    headers["apns-expiration"],
    String(Math.floor(note.expiresAt / 1000)),
  );
  const { claims, header } = checkJWT(
    headers.authorization.slice(7),
    ec.publicKey,
  );
  assert.equal(header.alg, "ES256");
  assert.equal(claims.iss, "TEAMINSIGN");
  assert.deepEqual(payload, {
    aps: { alert: { title: note.title, body: note.body }, sound: "default" },
    wsBinding: note.binding,
    wsNoticeId: note.noticeId,
    wsView: note.viewDigest,
  });
  reply = { status: 429, retryAfter: "30" };
  assert.deepEqual(await server.send({ ...note, sound: false }, signal), {
    state: "retry",
    afterMs: 30000,
  });
  assert.equal(sent[1].headers.authorization, headers.authorization);
  assert.equal(sent[1].headers["apns-collapse-id"], note.noticeId);
  assert.equal(sent[1].payload.aps.sound, undefined);
  reply = { status: 410, body: { reason: "Unregistered", timestamp: 9000 } };
  assert.deepEqual(await server.send(note, signal), {
    state: "invalid",
    invalidSince: 9000,
  });
  reply = { status: 400, body: { reason: "BadDeviceToken" } };
  assert.deepEqual(await server.send(note, signal), { state: "drop" });
  server.close();
});

test("FCM addresses a registered installation with short-lived authorization and high-priority data for immediate, account-scoped display", async () => {
  const note = {
    ...message(),
    platform: "android",
    address: "c0123456789abcdef01234",
  };
  const calls = [];
  let auth = 0;
  let reply = () => Response.json({ name: "projects/fixture/messages/1" });
  const send = firebaseProvider(
    "fixture",
    "sender@example.test",
    rsa.privateKey,
    async (url, init) => {
      assert.equal(init.redirect, "error");
      if (url === "https://oauth2.googleapis.com/token") {
        const { header, claims } = checkJWT(
          init.body.get("assertion"),
          rsa.publicKey,
        );
        assert.equal(header.alg, "RS256");
        assert.equal(
          claims.scope,
          "https://www.googleapis.com/auth/firebase.messaging",
        );
        assert.equal(claims.iss, "sender@example.test");
        assert.equal(claims.aud, url);
        assert.equal(claims.exp - claims.iat, 3600);
        auth++;
        return Response.json({ access_token: "stub", expires_in: 3600 });
      }
      assert.equal(
        url,
        "https://fcm.googleapis.com/v1/projects/fixture/messages:send",
      );
      assert.equal(init.headers.authorization, "Bearer stub");
      calls.push(JSON.parse(init.body).message);
      return reply();
    },
  );
  assert.deepEqual(
    await Promise.all([
      send(note, signal),
      send({ ...note, sound: false }, signal),
    ]),
    [{ state: "sent" }, { state: "sent" }],
  );
  assert.equal(auth, 1);
  const { android, notification, data, fid } = calls[0];
  assert.equal(android.priority, "HIGH");
  assert.equal(notification, undefined);
  assert.equal(calls[1].data.wsChannel, "work-system.silent");
  assert.deepEqual(data, {
    wsBinding: note.binding,
    wsNoticeId: note.noticeId,
    wsView: note.viewDigest,
    wsTitle: note.title,
    wsBody: note.body,
    wsChannel: "work-system.messages",
  });
  assert.equal(fid, note.address);
  assert.equal("token" in calls[0], false);
  reply = () => Response.json({}, { status: 401 });
  assert.equal((await send(note, signal)).state, "retry");
  reply = () =>
    Response.json({}, { status: 429, headers: { "Retry-After": "15" } });
  assert.deepEqual(await send(note, signal), {
    state: "retry",
    afterMs: 60000,
  });
  assert.equal(auth, 2);
  reply = () =>
    Response.json({ error: { status: "NOT_FOUND" } }, { status: 404 });
  assert.deepEqual(await send(note, signal), { state: "drop" });
  reply = () =>
    Response.json(
      {
        error: {
          details: [
            {
              "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
              errorCode: "UNREGISTERED",
            },
          ],
        },
      },
      { status: 404 },
    );
  assert.deepEqual(await send(note, signal), { state: "invalid" });
});

test("settings, quiet hours, private content and mobile previews apply at the destination", () => {
  for (const type of [
    "reply",
    "dm",
    "mention",
    "thread_activity",
    "pr_reviewed",
    "agent_run",
  ])
    assert.equal(allowsBanner(type, "mentions_replies_dms", false), true);
  for (const type of ["reaction", "share"])
    assert.equal(allowsBanner(type, "all", false), false);
  assert.equal(allowsBanner("mention", "all", true), true);
  assert.equal(allowsBanner("reply", "all", true), false);
  assert.equal(allowsBanner("mention", "off", true), false);
  assert.equal(
    allowsBanner("channel_thread", "mentions_replies_dms", false),
    false,
  );
  const prefs = {
    timeZone: "Asia/Seoul",
    pauseUntil: 0,
    quietHours: true,
    quietStart: "22:00",
    quietEnd: "08:00",
  };
  assert.equal(paused(prefs, new Date("2026-10-21T13:00:00Z")), true);
  assert.equal(paused(prefs, new Date("2026-10-21T23:00:00Z")), false);
  assert.equal(
    paused({ ...prefs, pauseUntil: Date.now() + 60000 }, new Date()),
    true,
  );
  const payload = {
    thread: { isPrivate: true },
    actor: { name: "Member" },
    location: "private",
    channelType: "workspace",
    excerpt: "do not send",
    event: null,
  };
  assert.deepEqual(pushContent(payload, true), {
    title: "Work System",
    body: "You have a new notification.",
  });
  const publicPost = {
    ...payload,
    thread: { isPrivate: false },
    excerpt: "가😃".repeat(100),
  };
  assert.deepEqual(pushContent(publicPost, false), pushContent(payload, true));
  assert.equal(pushContent(publicPost, true).body, "가😃".repeat(70));
  assert.equal(
    pushContent({ ...publicPost, event: { type: "review_requested" } }, true)
      .body,
    "Member requested your review",
  );
});

test("provider credentials stay server-side and destinations are environment-specific", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "push-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await loadPushTransport(dir, ""), undefined);
  await writeFile(
    join(dir, "apple.p8"),
    ec.privateKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600 },
  );
  await writeFile(
    join(dir, "service.json"),
    JSON.stringify({
      type: "service_account",
      project_id: "fixture",
      private_key: rsa.privateKey.export({ type: "pkcs8", format: "pem" }),
      client_email: "sender@example.test",
    }),
    { mode: 0o600 },
  );
  await writeFile(
    join(dir, "push.json"),
    JSON.stringify({
      apns: [
        {
          platform: "ipad",
          environment: "sandbox",
          topic: "app.work-system.ipad",
          teamId: "TEAMINSIGN",
          keyId: "KEYINSIGN1",
          privateKeyFile: "apple.p8",
        },
      ],
      fcm: {
        projectNumber: "100000000000",
        serviceAccountFile: "service.json",
      },
    }),
  );
  const transport = await loadPushTransport(dir, "");
  assert.deepEqual(
    transport.status({ platform: "ipad", environment: "sandbox" }),
    { available: true },
  );
  assert.deepEqual(
    transport.status({ platform: "ipad", environment: "production" }),
    { available: false },
  );
  assert.deepEqual(
    transport.status({ platform: "android", environment: "production" }),
    { available: true, projectNumber: "100000000000" },
  );
  assert.deepEqual(
    transport.status({ platform: "iphone", environment: "sandbox" }),
    { available: false },
  );
  transport.close();
});
