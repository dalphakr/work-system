import assert from "node:assert/strict";
import test from "node:test";
import { registrationRemoval } from "../src/registration-removal.ts";

const key = {
  origin: "https://workspace.example.test",
  workspaceId: "w",
  memberId: "user",
};
test("Remove confirms the selected registration and preserves newly counted work until reconfirmed", async () => {
  let local = { dataChanges: 1, agentThreads: 1 };
  const calls = [],
    states = [];
  const guard = registrationRemoval(
    {
      async countLocalWork(registration) {
        assert.deepEqual(registration, key);
        return local;
      },
      async removeIfUnchanged(registration, expected) {
        assert.deepEqual(registration, key);
        calls.push(expected);
        return expected.dataChanges === local.dataChanges
          ? { removed: true }
          : { removed: false, counts: local };
      },
    },
    { ...key, workspaceName: "A" },
    (s) => states.push(s),
  );
  await guard.count();
  local = { dataChanges: 2, agentThreads: 1 };
  assert.equal(await guard.confirm(), false);
  assert.deepEqual(states.at(-1), {
    state: "counted",
    changed: true,
    ...local,
  });
  const first = guard.confirm();
  assert.equal(await guard.confirm(), false);
  assert.equal(await first, true);
  assert.deepEqual(calls, [{ dataChanges: 1, agentThreads: 1 }, local]);
});

test("missing or failed counts keep removal disabled and Retry reads fresh counts", async () => {
  let available = false,
    removals = 0;
  const states = [];
  const guard = registrationRemoval(
    {
      async countLocalWork() {
        if (!available) throw Error("Device is offline");
        return { dataChanges: 0, agentThreads: 2 };
      },
      async removeIfUnchanged() {
        removals++;
        throw Error("Recount failed");
      },
    },
    key,
    (s) => states.push(s),
  );
  await guard.count();
  assert.equal(states.at(-1).state, "failed");
  assert.equal(await guard.confirm(), false);
  assert.equal(removals, 0);
  available = true;
  const retry = guard.count();
  assert.deepEqual(states.at(-1), { state: "counting", retrying: true });
  assert.equal(await guard.confirm(), false);
  assert.equal(removals, 0);
  await retry;
  assert.equal(states.at(-1).state, "counted");
  assert.equal(await guard.confirm(), false);
  assert.equal(states.at(-1).state, "failed");
  const legacy = registrationRemoval(
    {
      remove() {
        throw Error("Unsafe removal");
      },
    },
    key,
    (s) => states.push(s),
  );
  await legacy.count();
  assert.equal(states.at(-1).state, "failed");
  assert.equal(await legacy.confirm(), false);
});

test("late counts cannot replace the count for a reopened dialog", async () => {
  const requests = [],
    states = [];
  const guard = registrationRemoval(
    {
      countLocalWork: () => new Promise((resolve) => requests.push(resolve)),
      removeIfUnchanged: async () => ({ removed: true }),
    },
    key,
    (s) => states.push(s),
  );
  const old = guard.count();
  guard.cancel();
  const current = guard.count();
  requests[1]({ dataChanges: 1, agentThreads: 2 });
  await current;
  requests[0]({ dataChanges: 0, agentThreads: 0 });
  await old;
  assert.deepEqual(states.at(-1), {
    state: "counted",
    dataChanges: 1,
    agentThreads: 2,
  });
});
