import assert from "node:assert/strict";
import test from "node:test";
import { createOriginPolicy } from "../src/public-origin.ts";

const publicUrl = "https://workspace.example.test";

test("default policy without WORK_SYSTEM_TRUSTED_PROXIES trusts only loopback", () => {
  const policy = createOriginPolicy({ publicUrl });

  assert.equal(
    policy.requestOrigin(
      new URL("http://127.0.0.1:3000/api/commands/server.getInfo"),
      "127.0.0.1",
      "workspace.example.test",
    ),
    publicUrl,
  );
  assert.equal(
    policy.requestOrigin(
      new URL("http://[::1]:3000/api/commands/server.getInfo"),
      "::1",
      "workspace.example.test",
    ),
    publicUrl,
  );
  assert.equal(
    policy.clientAddress("127.0.0.1", "198.51.100.250, 203.0.113.10"),
    "203.0.113.10",
  );

  // Non-loopback peer is ignored without trusted proxy configuration.
  assert.equal(
    policy.requestOrigin(
      new URL("http://10.0.1.50:3000/api/commands/server.getInfo"),
      "10.0.1.50",
      "workspace.example.test",
    ),
    "http://10.0.1.50:3000",
  );
  assert.equal(
    policy.clientAddress("10.0.1.50", "203.0.113.10"),
    "10.0.1.50",
  );
});

test("default policy without WORK_SYSTEM_PUBLIC_URL ignores X-Forwarded-For from loopback", () => {
  const policy = createOriginPolicy({});
  assert.equal(
    policy.clientAddress("127.0.0.1", "203.0.113.10"),
    "127.0.0.1",
  );
});

test("trusted proxy CIDRs allow ALB/non-loopback IPv4, IPv4-mapped IPv6, and IPv6 peers", () => {
  const policy = createOriginPolicy({
    publicUrl,
    trustedProxies: "10.0.0.0/16, 172.16.5.4, fd00:1234::/32",
  });

  // ALB preserving Host header.
  assert.equal(
    policy.requestOrigin(
      new URL("http://workspace.example.test/api/commands/server.getInfo"),
      "10.0.1.50",
      undefined,
    ),
    publicUrl,
  );
  // Reverse proxy rewriting Host and sending X-Forwarded-Host from IPv4-mapped IPv6 peer.
  assert.equal(
    policy.requestOrigin(
      new URL("http://10.0.2.10:3000/api/commands/server.getInfo"),
      "::ffff:10.0.1.50",
      "WORKSPACE.EXAMPLE.TEST",
    ),
    publicUrl,
  );
  // Exact IPv4 host entry without prefix length.
  assert.equal(
    policy.requestOrigin(
      new URL("http://172.16.5.4:3000/"),
      "172.16.5.4",
      "workspace.example.test",
    ),
    publicUrl,
  );
  // IPv6 CIDR peer.
  assert.equal(
    policy.requestOrigin(
      new URL("http://[fd00:1234::1]:3000/"),
      "fd00:1234::abcd",
      "workspace.example.test",
    ),
    publicUrl,
  );
  // X-Forwarded-For extracts real client appended by trusted proxy, ignoring spoofed prefix.
  assert.equal(
    policy.clientAddress("::ffff:10.0.1.50", "198.51.100.250, 203.0.113.42"),
    "203.0.113.42",
  );
  // Multi-hop trusted proxies skip trusted proxy hops from the right and stop at the first untrusted client.
  assert.equal(
    policy.clientAddress(
      "172.16.5.4",
      "198.51.100.1, 203.0.113.77, 10.0.1.50",
    ),
    "203.0.113.77",
  );
  // Loopback continues to work alongside configured CIDRs.
  assert.equal(
    policy.requestOrigin(
      new URL("http://127.0.0.1:3000/"),
      "127.0.0.1",
      "workspace.example.test",
    ),
    publicUrl,
  );
});

test("CloudFront-Viewer-Address names the client only when enabled behind a trusted proxy", () => {
  const forwardedFor = "198.51.100.7, 130.176.1.2";
  const enabled = createOriginPolicy({
    publicUrl,
    trustedProxies: "10.42.0.0/24",
    trustCloudFrontViewerAddress: true,
  });
  // X-Forwarded-For ends at the CloudFront edge; the viewer header names the client.
  assert.equal(
    enabled.clientAddress("10.42.0.17", forwardedFor, "198.51.100.7:46532"),
    "198.51.100.7",
  );
  assert.equal(
    enabled.clientAddress("10.42.0.17", forwardedFor, "2001:db8::7:443"),
    "2001:db8::7",
  );
  // A direct, untrusted peer cannot choose its address with the header.
  assert.equal(
    enabled.clientAddress("203.0.113.9", forwardedFor, "198.51.100.7:46532"),
    "203.0.113.9",
  );
  // A missing or malformed header falls back to X-Forwarded-For.
  assert.equal(
    enabled.clientAddress("10.42.0.17", forwardedFor, "198.51.100.7"),
    "130.176.1.2",
  );
  assert.equal(
    enabled.clientAddress("10.42.0.17", forwardedFor, null),
    "130.176.1.2",
  );
  // A loopback viewer would make the request look local (isLocal skips the
  // setup code), so it falls back to X-Forwarded-For.
  for (const loopback of ["127.0.0.1:443", "[::1]:443", "[::ffff:127.0.0.1]:443"])
    assert.equal(
      enabled.clientAddress("10.42.0.17", forwardedFor, loopback),
      "130.176.1.2",
    );

  // Without the opt-in, the header is ignored (Mac mini tunnel behavior is unchanged).
  assert.equal(
    createOriginPolicy({ publicUrl, trustedProxies: "10.42.0.0/24" }).clientAddress(
      "10.42.0.17",
      forwardedFor,
      "198.51.100.7:46532",
    ),
    "130.176.1.2",
  );
  assert.equal(
    createOriginPolicy({ publicUrl }).clientAddress(
      "127.0.0.1",
      forwardedFor,
      "198.51.100.7:46532",
    ),
    "130.176.1.2",
  );
});

test("untrusted peers cannot select configured HTTPS origin or spoof client address", () => {
  const policy = createOriginPolicy({
    publicUrl,
    trustedProxies: "10.0.0.0/16, fd00:1234::/32",
  });

  assert.equal(
    policy.requestOrigin(
      new URL("http://workspace.example.test/api/commands/server.getInfo"),
      "198.51.100.99",
      "workspace.example.test",
    ),
    "http://workspace.example.test",
  );
  assert.equal(
    policy.requestOrigin(
      new URL("http://10.1.0.5:3000/"),
      "10.1.0.5",
      "workspace.example.test",
    ),
    "http://10.1.0.5:3000",
  );
  assert.equal(
    policy.clientAddress("198.51.100.99", "127.0.0.1"),
    "198.51.100.99",
  );
  assert.equal(
    policy.clientAddress("2001:db8::9", "203.0.113.10"),
    "2001:db8::9",
  );
});

test("forged X-Forwarded-Host and malformed X-Forwarded-For headers are rejected even from trusted peers", () => {
  const policy = createOriginPolicy({
    publicUrl,
    trustedProxies: "10.0.0.0/16",
  });

  // Forged host cannot select HTTPS origin or inject an attacker origin.
  assert.equal(
    policy.requestOrigin(
      new URL("http://evil.example.test/"),
      "10.0.1.50",
      "evil.example.test",
    ),
    "http://evil.example.test",
  );
  // Comma-separated or duplicate X-Forwarded-Host headers are rejected.
  assert.equal(
    policy.requestOrigin(
      new URL("http://10.0.2.10:3000/"),
      "10.0.1.50",
      "workspace.example.test, evil.example.test",
    ),
    "http://10.0.2.10:3000",
  );
  assert.equal(
    policy.requestOrigin(
      new URL("http://10.0.2.10:3000/"),
      "10.0.1.50",
      ["workspace.example.test", "evil.example.test"],
    ),
    "http://10.0.2.10:3000",
  );
  // Spoofed loopback in left of X-Forwarded-For is ignored when real client is appended.
  assert.equal(
    policy.clientAddress("10.0.1.50", "127.0.0.1, 203.0.113.99"),
    "203.0.113.99",
  );
  // Malformed rightmost X-Forwarded-For does not fall back to an attacker-supplied leftmost IP.
  assert.equal(
    policy.clientAddress("10.0.1.50", "127.0.0.1, not-an-ip"),
    "10.0.1.50",
  );
  assert.equal(
    policy.clientAddress("10.0.1.50", "127.0.0.1, "),
    "10.0.1.50",
  );
});

test("invalid WORK_SYSTEM_TRUSTED_PROXIES entries fail fast", () => {
  assert.throws(
    () =>
      createOriginPolicy({
        publicUrl,
        trustedProxies: "0.0.0.0/0",
      }),
    /WORK_SYSTEM_TRUSTED_PROXIES/,
  );
  assert.throws(
    () =>
      createOriginPolicy({
        publicUrl,
        trustedProxies: "::/0",
      }),
    /WORK_SYSTEM_TRUSTED_PROXIES/,
  );
  assert.throws(
    () =>
      createOriginPolicy({
        publicUrl,
        trustedProxies: "10.0.0.0/99",
      }),
    /WORK_SYSTEM_TRUSTED_PROXIES/,
  );
  assert.throws(
    () =>
      createOriginPolicy({
        publicUrl,
        trustedProxies: "not-a-cidr",
      }),
    /WORK_SYSTEM_TRUSTED_PROXIES/,
  );
  assert.throws(
    () =>
      createOriginPolicy({
        publicUrl,
        trustedProxies: "10.0.0.0/16,,172.16.0.0/12",
      }),
    /WORK_SYSTEM_TRUSTED_PROXIES/,
  );
});
