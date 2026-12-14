import assert from "node:assert/strict";
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installationSecret } from "@work-system/db/connection";
import { invitationId, invitationToken } from "../src/modules/account/auth.ts";
import {
  encrypt as encryptModelCredentials,
  readCredentials,
} from "../src/modules/account/model-provider.ts";
import {
  openSecret,
  sealSecret,
} from "../src/modules/projects/github-secrets.ts";
import { decrypt, encrypt } from "../src/sealed-value.ts";
import { authSecret, deriveSecretKey } from "../src/secret-key.ts";

function legacyEncrypt(value, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(secret, "hex"), iv);
  const encrypted = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), encrypted]
    .map((v) => v.toString("base64url"))
    .join(".");
}

function legacyDecrypt(value, secret) {
  const [iv, tag, data] = value.split(".");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(secret, "hex"),
    Buffer.from(iv, "base64url"),
  );
  cipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    cipher.update(Buffer.from(data, "base64url")),
    cipher.final(),
  ]).toString();
}

test("deriveSecretKey produces distinct 32-byte keys per purpose", () => {
  const secret = randomBytes(32).toString("hex");
  const otherSecret = randomBytes(32).toString("hex");
  const purposes = [
    "model-credentials",
    "github-webhook-secret",
    "github-secrets",
    "invitation-token",
    "agent-retry-delegation",
    "agent-result-sync",
    "agent-personal-subscription",
  ];
  const derived = purposes.map((purpose) => deriveSecretKey(secret, purpose));
  const hexes = derived.map((key) => key.toString("hex"));

  assert.equal(new Set(hexes).size, purposes.length);
  for (const key of derived) {
    assert.equal(key.length, 32);
    assert.notEqual(key.toString("hex"), secret);
  }
  assert.deepEqual(
    deriveSecretKey(secret, "invitation-token"),
    deriveSecretKey(secret, "invitation-token"),
  );
  assert.notDeepEqual(
    deriveSecretKey(secret, "invitation-token"),
    deriveSecretKey(otherSecret, "invitation-token"),
  );
});

test("sealed-value separates AES-256-GCM keys by purpose while reading legacy values", () => {
  const secret = randomBytes(32).toString("hex");
  const webhookCipher = encrypt("whsec_live", secret, "github-webhook-secret");
  const modelCipher = encrypt(
    JSON.stringify({ baseUrl: "https://api.example.test/v1", apiKey: "sk-1" }),
    secret,
    "model-credentials",
  );

  assert.ok(webhookCipher.startsWith("v2."));
  assert.ok(modelCipher.startsWith("v2."));

  // Must not use the raw master secret directly.
  assert.throws(() => legacyDecrypt(webhookCipher, secret));
  assert.throws(() => legacyDecrypt(modelCipher, secret));

  // Cross-purpose decryption and malformed inputs must fail.
  assert.equal(
    decrypt(webhookCipher, secret, "github-webhook-secret"),
    "whsec_live",
  );
  assert.throws(() => decrypt(webhookCipher, secret, "model-credentials"));
  assert.throws(() => decrypt(webhookCipher, secret, "github-secrets"));
  assert.throws(() => decrypt(modelCipher, secret, "github-webhook-secret"));
  assert.throws(() =>
    decrypt(`v3.${webhookCipher.slice(3)}`, secret, "github-webhook-secret"),
  );
  assert.throws(() => decrypt("not-valid", secret, "github-webhook-secret"));

  // Legacy values encrypted before HKDF key derivation remain readable.
  const legacy = legacyEncrypt("whsec_legacy", secret);
  assert.equal(
    decrypt(legacy, secret, "github-webhook-secret"),
    "whsec_legacy",
  );
});

test("model credentials encrypt under their own derived key and read legacy rows", () => {
  const secret = randomBytes(32).toString("hex");
  const payload = {
    baseUrl: "https://api.example.test/v1",
    apiKey: "sk-secret",
  };
  const stored = encryptModelCredentials(JSON.stringify(payload), secret);
  assert.throws(() => legacyDecrypt(stored, secret));
  assert.throws(() => decrypt(stored, secret, "github-webhook-secret"));
  assert.deepEqual(
    readCredentials({ baseUrl: "", secret: stored }, secret),
    payload,
  );

  const legacy = legacyEncrypt(JSON.stringify(payload), secret);
  assert.deepEqual(
    readCredentials({ baseUrl: "", secret: legacy }, secret),
    payload,
  );
});

test("invitation tokens derive an isolated HMAC key while still verifying legacy links", () => {
  const secret = randomBytes(32).toString("hex");
  const id = randomUUID();
  const token = invitationToken(id, secret);
  const legacyToken =
    id +
    "." +
    createHmac("sha256", secret).update(`invitation/${id}`).digest("base64url");

  assert.notEqual(token, legacyToken);
  assert.equal(invitationId(token, secret), id);
  assert.equal(invitationId(legacyToken, secret), id);
  assert.throws(() => invitationId(`${id}.invalid`, secret));
});

test("GitHub secrets seal under a dedicated derived key while opening legacy sealed values", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-gh-secret-hkdf-"));
  const otherDir = await mkdtemp(join(tmpdir(), "ws-gh-secret-hkdf-other-"));
  const previous = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
    await rm(otherDir, { recursive: true, force: true });
  });

  const secret = await installationSecret(dir, "auth.secret");
  const otherSecret = await installationSecret(otherDir, "auth.secret");
  assert.equal(await authSecret(dir), secret);
  assert.equal(await authSecret(otherDir), otherSecret);
  assert.notEqual(secret, otherSecret);

  const sealed = await sealSecret("ghu_new_token");
  assert.match(sealed, /^sealed:v1:v2\./);
  const body = sealed.slice("sealed:v1:".length);
  assert.throws(() => legacyDecrypt(body, secret));
  assert.throws(() => decrypt(body, secret, "model-credentials"));
  assert.equal(await openSecret(sealed), "ghu_new_token");

  const legacySealed = `sealed:v1:${legacyEncrypt("ghu_legacy_token", secret)}`;
  assert.equal(await openSecret(legacySealed), "ghu_legacy_token");
});
