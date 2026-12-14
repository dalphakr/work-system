import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalError } from "../src/http.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { PrivateStore } from "../src/private-store.ts";
import { openRunMcp } from "../src/run-mcp.ts";

// 04 8-16: attachment_get answers with this device's copy of the file and the
// image itself. The copy outlives the run until the attachment becomes
// unreadable or the member signs out (13-18).
test("attachment_get adds the saved path and the image to the server's answer", {
  timeout: 10000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws attachment get "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    connectionId: "agent",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  const png = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000",
    "hex",
  );
  const text = Buffer.from("notes");
  const files = {
    [randomUUID()]: { name: "pixel.png", bytes: png, preview: "image/png" },
    [randomUUID()]: { name: "notes.txt", bytes: text, preview: null },
  };
  const [imageId, textId] = Object.keys(files);
  const revokedId = randomUUID();
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    const id = msg.params?.arguments?.id;
    const file = files[id];
    const result =
      msg.method === "tools/list"
        ? { tools: [] }
        : id === revokedId
          ? {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    id,
                    name: "gone.txt",
                    size: 4,
                    preview: null,
                    ready: true,
                  }),
                },
              ],
            }
          : file
            ? {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      id,
                      name: file.name,
                      size: file.bytes.length,
                      preview: file.preview,
                      ready: true,
                    }),
                  },
                ],
              }
            : {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({ error: { code: "not_found" } }),
                  },
                ],
              };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const reads = [];
  const access = {
    delegate: async () => "live",
    call: async () => {
      throw Error("No delegated call is expected.");
    },
    human: async (name, p) => {
      reads.push([name, p.id]);
      assert.equal(name, "attachment.read");
      if (p.id === revokedId)
        throw new LocalError("not_found", "Attachment unavailable.", 404);
      return { data: files[p.id].bytes.toString("base64") };
    },
  };
  const actions = new IssueActions(store, thread, run, access, () => {});
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "server" },
    actions,
  );
  t.after(() => proxy.close());
  const call = async (id, attachmentId) => {
    const response = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        id,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "attachment_get", arguments: { id: attachmentId } },
      }),
    });
    return (await response.json()).result;
  };

  const image = await call(1, imageId);
  const imageMeta = JSON.parse(image.content[0].text);
  assert.equal(imageMeta.id, imageId);
  assert.equal(imageMeta.name, "pixel.png");
  assert.deepEqual(await readFile(imageMeta.path), png);
  assert.deepEqual(image.content[1], {
    type: "image",
    data: png.toString("base64"),
    mimeType: "image/png",
  });

  const plain = await call(2, textId);
  const plainMeta = JSON.parse(plain.content[0].text);
  assert.deepEqual(await readFile(plainMeta.path), text);
  assert.equal(plain.content.length, 1);

  // A server refusal passes through unchanged and nothing is read.
  const missing = await call(3, randomUUID());
  assert.equal(missing.isError, true);
  assert.equal(JSON.parse(missing.content[0].text).error.code, "not_found");

  // The member's read checks access again; a refusal there becomes a tool error.
  const revoked = await call(4, revokedId);
  assert.equal(revoked.isError, true);
  assert.equal(JSON.parse(revoked.content[0].text).error.code, "not_found");
  assert.deepEqual(reads, [
    ["attachment.read", imageId],
    ["attachment.read", textId],
    ["attachment.read", revokedId],
  ]);

  store.attachments.releaseRun(run.id);
  assert.deepEqual(await readFile(plainMeta.path), text);
  // The session cache correction removes only the attachment that became
  // unreadable.
  await store.attachments.pruneDownloads(async (name, input) => {
    if (input.id === imageId)
      throw new LocalError("not_found", "Not found.", 404);
    return {};
  });
  await assert.rejects(readFile(imageMeta.path), { code: "ENOENT" });
  assert.deepEqual(await readFile(plainMeta.path), text);

  // Signing out removes what the device downloaded.
  const again = JSON.parse((await call(5, textId)).content[0].text);
  assert.deepEqual(await readFile(again.path), text);
  store.attachments.clearDownloads();
  await assert.rejects(readFile(again.path), { code: "ENOENT" });
});
