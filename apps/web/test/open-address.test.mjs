import assert from "node:assert/strict";
import test from "node:test";
import { planAddress } from "../src/features/account/open-address.ts";

const server = "https://work.example.com";
const registration = (memberId, extra = {}) => ({
  origin: server,
  workspaceId: "w1",
  memberId,
  ...extra,
});

test("a typed address keeps only the server unless it is an account link", () => {
  for (const [input, address] of [
    ["work.example.com/threads/1/", "work.example.com"],
    [`${server}/`, server],
    [`${server}/#/thread/1`, server],
    [`${server}/invite/abc`, `${server}/invite/abc`],
    ["work.example.com/reset/xyz/", "work.example.com/reset/xyz/"],
  ])
    assert.deepEqual(planAddress(input, "typed", [registration("m1")]), {
      kind: "connect",
      address,
    });
});

test("a received account link opens that server regardless of registrations", () => {
  assert.deepEqual(
    planAddress(`${server}/invite/abc?x=1`, "link", [registration("m1")]),
    { kind: "connect", address: `${server}/invite/abc` },
  );
});

test("a received location without a registration fills Add a workspace", () => {
  const other = { ...registration("m1"), origin: "https://other.example.com" };
  assert.deepEqual(planAddress(`${server}/#/thread/t1`, "link", [other]), {
    kind: "add",
    server,
    path: "/#/thread/t1",
  });
});

test("a received location prefers the current, then the last used registration", () => {
  const first = registration("m1", { lastUsedAt: 10 });
  const latest = registration("m2", { lastUsedAt: 30 });
  const current = registration("m3", { current: true, lastUsedAt: 20 });
  const plan = (rows) => planAddress(`${server}/#/thread/t1`, "link", rows);
  assert.equal(plan([first, latest, current]).registration, current);
  assert.equal(plan([first, latest]).registration, latest);
  assert.equal(
    plan([registration("m4"), registration("m5")]).registration.memberId,
    "m4",
  );
});

test("worksystem://open carries the address to open", () => {
  const link = `worksystem://open?url=${encodeURIComponent(`${server}/#/thread/t1`)}`;
  assert.deepEqual(planAddress(link, "link", [registration("m1")]), {
    kind: "select",
    registration: registration("m1"),
    path: "/#/thread/t1",
  });
});
