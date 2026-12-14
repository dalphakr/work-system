import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { installationToken, request } from "./github.ts";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const app = (installationId) => ({ appId: "1", installationId, privateKey });
// Lifetime of the tokens GitHub issues for each installation; null omits expires_at.
const lifetimes = { 10: 3600000, 20: 30000, 30: null };

test("an installation token is reused until it nears expiry or GitHub revokes it", async (t) => {
  let issued = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname;
    const installation = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
      path,
    )?.[1];
    if (installation) {
      issued++;
      const lifetime = lifetimes[installation];
      return Response.json({
        token: `token-${issued}`,
        ...(lifetime && {
          expires_at: new Date(Date.now() + lifetime).toISOString(),
        }),
      });
    }
    if (path === "/installation/repositories")
      return Response.json({}, { status: 401 });
    throw new Error(`unexpected ${path}`);
  });
  assert.equal(await installationToken(app("10")), "token-1");
  assert.equal(await installationToken(app("10")), "token-1");
  // GitHub revoked the token, so the next call issues a new one.
  await assert.rejects(request("/installation/repositories", "token-1"));
  assert.equal(await installationToken(app("10")), "token-2");
  assert.equal(await installationToken(app("10")), "token-2");
  // A token within a minute of expiring, or without an expiry, is not reused.
  assert.equal(await installationToken(app("20")), "token-3");
  assert.equal(await installationToken(app("20")), "token-4");
  assert.equal(await installationToken(app("30")), "token-5");
  assert.equal(await installationToken(app("30")), "token-6");
});
