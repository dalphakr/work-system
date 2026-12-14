import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Agents } from "../src/agents.ts";

test("Work System requires explicit consent for the current member and device before plan sign-in", async () => {
  let starts = 0;
  const device = {
    ownerId: randomUUID(),
    workspaceId: randomUUID(),
    connection: () => "device-A",
    chatGPTPlan: {
      async signIn() {
        starts++;
      },
    },
    async connectionStatus() {
      return { state: "ready" };
    },
  };
  const start = (fields) =>
    Agents.prototype.command.call(device, "local.agent.signIn", {
      harness: "work-system",
      expectedMemberId: device.ownerId,
      expectedWorkspaceId: device.workspaceId,
      expectedConnectionId: device.connection(),
      ...fields,
    });
  for (const acceptedRisk of [undefined, false, "true"]) {
    await assert.rejects(start({ acceptedRisk }), { code: "consent_required" });
  }
  for (const changes of [
    { expectedMemberId: randomUUID() },
    { expectedMemberId: undefined },
    { expectedWorkspaceId: randomUUID() },
    { expectedWorkspaceId: undefined },
    { expectedConnectionId: "device-B" },
    { expectedConnectionId: undefined },
  ]) {
    await assert.rejects(start({ acceptedRisk: true, ...changes }), {
      code: "wrong_account",
    });
  }
  assert.equal(starts, 0);
  assert.equal((await start({ acceptedRisk: true })).state, "ready");
  assert.equal(starts, 1);
});
