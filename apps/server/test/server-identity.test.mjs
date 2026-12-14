import assert from "node:assert/strict";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { allowedStandaloneProofOrigins } from "../src/address-identity-origins.ts";
import { loadServerIdentity } from "../src/server-identity.ts";

test("server identity persists in dataDir and signs only valid 32-byte nonces", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "server-identity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = loadServerIdentity(dir);
  const second = loadServerIdentity(dir);
  assert.equal(first.identity.algorithm, "Ed25519");
  assert.equal(first.identity.publicKey, second.identity.publicKey);

  const origin = "https://work.example.test";
  const nonce = randomBytes(32).toString("base64url");
  const proof = second.proof(origin, nonce);
  assert.ok(proof);
  assert.equal(proof.origin, origin);
  assert.equal(proof.nonce, nonce);
  const publicKey = createPublicKey({
    key: Buffer.from(first.identity.publicKey, "base64url"),
    format: "der",
    type: "spki",
  });
  assert.equal(
    verify(
      null,
      Buffer.from(`work-system/address/v1\n${origin}\n${nonce}`),
      publicKey,
      Buffer.from(proof.signature, "base64url"),
    ),
    true,
  );
  assert.equal(second.proof(origin, "too-short"), null);
  assert.equal(second.proof(origin, `${nonce}=`), null);
});

test("standalone proof origins allow configured public URL only when set, or actual listening origins", () => {
  const configured = allowedStandaloneProofOrigins(
    "127.0.0.1",
    43123,
    "https://work.example.test",
  );
  assert.deepEqual([...configured], ["https://work.example.test"]);
  assert.equal(configured.has("http://127.0.0.1:43123"), false);

  const loopback = allowedStandaloneProofOrigins("127.0.0.1", 43123, undefined);
  assert.equal(loopback.has("http://127.0.0.1:43123"), true);
  assert.equal(loopback.has("http://localhost:43123"), true);
  assert.equal(loopback.has("http://[::1]:43123"), true);
  assert.equal(loopback.has("http://evil.example.test:43123"), false);
  assert.equal(loopback.has("http://127.0.0.1:43124"), false);
});
