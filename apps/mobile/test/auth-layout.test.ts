import assert from "node:assert/strict";
import test from "node:test";
import {
  addressParts,
  authScrollDelta,
  fitAddress,
} from "../src/auth-layout.ts";

const width = (text: string) => text.length;

test("A narrower row removes whole leading labels and restores them when widened", () => {
  const host = "collaboration.asia-pacific.northwind.example.test";
  const parts = addressParts(`https://${host}`);
  const medium = "…asia-pacific.northwind.example.test";
  assert.equal(fitAddress(parts, medium.length, width), medium);
  assert.equal(
    fitAddress(parts, medium.length - 1, width),
    "…northwind.example.test",
  );
  assert.equal(fitAddress(parts, host.length, width), host);
  assert.equal(parts.join(""), host);
});

test("A lookalike prefix cannot displace the actual domain or its port", () => {
  const parts = addressParts(
    "https://team.example.com.sign-in-check.co.uk:8443",
  );
  assert.deepEqual(parts, [
    "team.",
    "example.",
    "com.",
    "sign-in-check.co.uk:8443",
  ]);
  const shortest = "…sign-in-check.co.uk:8443";
  assert.equal(fitAddress(parts, shortest.length, width), shortest);
  assert.equal(fitAddress(parts, shortest.length - 1, width), null);
  assert.equal(parts.join(""), "team.example.com.sign-in-check.co.uk:8443");
});

test("Private suffixes keep the tenant visible or wrap the original address", () => {
  const parts = addressParts("https://accounts.research.team.github.io:9090");
  assert.deepEqual(parts, ["accounts.", "research.", "team.github.io:9090"]);
  assert.equal(fitAddress(parts, 20, width), "…team.github.io:9090");
  assert.equal(fitAddress(parts, 19, width), null);
});

test("IP, loopback, LAN and unrecognized VPN hosts never lose labels", () => {
  for (const host of [
    "localhost:8080",
    "qa.team.localhost",
    "qa.team.local:3000",
    "172.16.1.7:4100",
    "[fd12:3456::1]:8080",
    "vpn",
    "alpha.region.workspace.corpinternal:8443",
    "a.example.org.:8443",
  ]) {
    const parts = addressParts(`https://${host}`);
    assert.deepEqual(parts, [host]);
    assert.equal(fitAddress(parts, host.length - 1, width), null);
  }
  assert.deepEqual(addressParts("http://[::1]:8080"), ["http://[::1]:8080"]);
  assert.deepEqual(addressParts("http://a.b.local:3000"), [
    "http://a.b.local:3000",
  ]);
});

test("The sign-in button clears the live accessory edge after a refit or keyboard resize", () => {
  const email = { top: 219, bottom: 293 };
  const button = { top: 411, bottom: 459 };
  const panel = { top: 62, bottom: 471 };
  assert.equal(authScrollDelta(panel, email, button, true), 0);
  assert.equal(
    authScrollDelta(panel, email, { top: 431, bottom: 479 }, true),
    20,
  );
  assert.equal(
    authScrollDelta({ top: 62, bottom: 401.5 }, email, button, true),
    70,
  );
  assert.equal(
    authScrollDelta({ top: 20, bottom: 235 }, email, button, true),
    236,
  );
});

test("Returning to Email reveals its label without pushing Sign in below the keyboard", () => {
  const panel = { top: 62, bottom: 356 };
  const email = { top: 32, bottom: 106 };
  assert.equal(
    authScrollDelta(panel, email, { top: 224, bottom: 272 }, true),
    -42,
  );
  assert.equal(
    authScrollDelta(panel, email, { top: 282, bottom: 330 }, true),
    -14,
  );
});

test("The long invitation form keeps the active field in view", () => {
  const panel = { top: 20, bottom: 320 };
  const field = { top: 260, bottom: 334 };
  assert.equal(
    authScrollDelta(panel, field, { top: 500, bottom: 548 }, false),
    26,
  );
});
