import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { attachmentChunkBytes } from "@work-system/protocol/conversations";
import { pluginCommands as c } from "@work-system/protocol/plugins";
import {
  inspectPackage,
  selectPackage,
  stagePackage,
} from "../src/features/plugins/package-install.ts";

const session = { workspace: { id: "workspace" }, member: { id: "owner" } };
const signal = new AbortController().signal;
function zip(bytes) {
  return selectPackage(new File([bytes], "review.zip"));
}

test("inspection waits for all chunks and pins the hash of the selected upload", async () => {
  const bytes = Buffer.alloc(attachmentChunkBytes + 3, 25);
  const first = zip(bytes);
  const hash = createHash("sha256").update(bytes).digest("hex");
  let received = 0;
  const client = {
    session,
    command: async ({ name }, input, transportSignal) => {
      assert.equal(transportSignal, signal);
      if (name === "attachment.upload") {
        assert.equal(input.expectedWorkspaceId, session.workspace.id);
        assert.equal(input.expectedMemberId, session.member.id);
        assert.equal(input.id, first.uploadId);
        assert.equal(input.offset, received);
        const chunk = Buffer.from(input.data, "base64");
        assert.deepEqual(
          chunk,
          bytes.subarray(received, received + chunk.length),
        );
        received += chunk.length;
        return { id: input.id, received, ready: received === bytes.length };
      }
      assert.equal(name, c.inspect.name);
      assert.deepEqual(c.inspect.input.parse(input), {
        source: "package",
        uploadId: first.uploadId,
      });
      assert.equal(received, bytes.length);
      return { source: "package", packageHash: hash };
    },
  };
  const reviewed = await inspectPackage(client, first, signal);
  // Replacing a file with the same display name cannot retarget the reviewed source.
  const second = zip("replacement");
  assert.notEqual(first.uploadId, second.uploadId);
  assert.deepEqual(
    c.add.input.parse({ ...reviewed.source, env: { TOKEN: "test" } }),
    {
      source: "package",
      uploadId: first.uploadId,
      packageHash: hash,
      env: { TOKEN: "test" },
    },
  );
});

test("an interrupted upload never reaches inspection or staging", async () => {
  const selection = zip("contents");
  const client = {
    session,
    command: async ({ name }, input) => {
      assert.equal(name, "attachment.upload");
      return { id: input.id, received: input.size, ready: false };
    },
  };
  await assert.rejects(
    inspectPackage(client, selection, signal),
    /incomplete/i,
  );
  const cancel = new AbortController();
  const aborting = {
    session,
    command: async ({ name }, input) => {
      assert.equal(name, "attachment.upload");
      cancel.abort();
      return { id: input.id, received: input.size, ready: true };
    },
  };
  await assert.rejects(
    stagePackage(aborting, "installed", selection, cancel.signal),
    { name: "AbortError" },
  );
});

test("retrying a failed update reuses the upload, and a replacement stages without activation", async () => {
  const original = zip("invalid");
  const replacement = zip("replacement");
  const checked = [];
  const client = {
    session,
    command: async ({ name }, input) => {
      if (name === "attachment.upload")
        return { id: input.id, received: input.size, ready: true };
      assert.equal(name, c.updates.name);
      assert.equal(input.pluginId, "installed");
      checked.push(c.updates.input.parse(input).uploadId);
      if (input.uploadId === original.uploadId)
        throw new Error("Invalid package");
      return { releaseId: "candidate", changed: checked.length === 3 };
    },
  };
  for (let retry = 0; retry < 2; retry++)
    await assert.rejects(
      stagePackage(client, "installed", original, signal),
      /Invalid package/,
    );
  assert.deepEqual(
    await stagePackage(client, "installed", replacement, signal),
    { releaseId: "candidate", changed: true },
  );
  assert.deepEqual(
    await stagePackage(client, "installed", replacement, signal),
    { releaseId: "candidate", changed: false },
  );
  assert.deepEqual(checked, [
    original.uploadId,
    original.uploadId,
    replacement.uploadId,
    replacement.uploadId,
  ]);
});
