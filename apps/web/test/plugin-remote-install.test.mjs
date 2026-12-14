import assert from "node:assert/strict";
import test from "node:test";
import { pluginCommands as c } from "@work-system/protocol/plugins";
import {
  canAddRemote,
  inspectRemote,
} from "../src/features/plugins/remote-install.ts";

const url = "https://mcp.example.test/service";
const signal = new AbortController().signal;

test("the reviewed MCP address and corrected name are reused without package installation fields", async () => {
  const command = async (definition, input, receivedSignal) => {
    assert.equal(definition.name, c.inspect.name);
    assert.deepEqual(c.inspect.input.parse(input), {
      source: "remote",
      url,
      name: "notes-two",
    });
    assert.equal(receivedSignal, signal);
    return {
      source: "remote",
      name: "notes-two",
      displayName: "Notes",
      requiresOAuth: false,
    };
  };
  const reviewed = await inspectRemote(
    command,
    " " + url + " ",
    " notes-two ",
    signal,
  );
  assert.deepEqual(c.add.input.parse(reviewed.source), {
    source: "remote",
    url,
    name: "notes-two",
    displayName: "Notes",
  });
});
test("a remote that requires sign-in cannot be added as an anonymous installation", async () => {
  const command = async () => ({ source: "remote", requiresOAuth: true });
  const before = await inspectRemote(command, url, undefined, signal);
  assert.equal(canAddRemote(before.metadata), false);
  assert.equal(
    canAddRemote({
      ...before.metadata,
      connection: { connected: false, accountLabel: "old label" },
    }),
    false,
  );
  assert.equal(
    canAddRemote({
      ...before.metadata,
      connection: { connected: true, accountLabel: null },
    }),
    true,
  );
});
test("invalid addresses and names do not start inspection", async () => {
  const unexpected = () => assert.fail("unexpected network request");
  for (const bad of [
    "http://mcp.example.test",
    "https://user:secret@mcp.example.test",
    "https://mcp.example.test/#token",
  ])
    await assert.rejects(
      inspectRemote(unexpected, bad, undefined, signal),
      /HTTPS service URL/,
    );
  await assert.rejects(
    inspectRemote(unexpected, url, "Not a valid name", signal),
    /lowercase/,
  );
});
