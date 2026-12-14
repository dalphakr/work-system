import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalError } from "../src/http.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { PrivateStore } from "../src/private-store.ts";
import { openRunMcp } from "../src/run-mcp.ts";

// 04 9-11: attachment_upload takes a path on this device. A file in the work
// folder uploads at once, a file elsewhere waits for the owner's card, and
// offline the address comes back first and the file uploads with the post that
// names it (13-17).
test("attachment_upload uploads a file on this device by path", {
  timeout: 15000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws attachment upload "));
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "ws upload work ")));
  const elsewhere = await realpath(
    await mkdtemp(join(tmpdir(), "ws upload elsewhere ")),
  );
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    for (const path of [dir, cwd, elsewhere])
      await rm(path, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    connectionId: "agent",
    harness: "codex",
    sessionId: "native",
    cwd,
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  await writeFile(join(cwd, "notes.txt"), "notes");
  await writeFile(join(elsewhere, "report.csv"), "a,b\n1,2\n");

  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    const result =
      msg.method === "tools/list"
        ? {
            tools: [
              {
                name: "attachment_upload",
                description: "Chunked upload.",
                inputSchema: { type: "object" },
                _meta: { "work-system/command": "attachment.upload" },
              },
              {
                name: "get_thread",
                description: "Reads a post.",
                inputSchema: { type: "object" },
              },
            ],
          }
        : { content: [{ type: "text", text: "{}" }] };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));

  const uploads = [];
  const previews = [];
  const approvals = [];
  let offline = false;
  const upload = async (name, p) => {
    assert.equal(name, "attachment.upload");
    if (offline) throw new LocalError("unavailable", "Server down.", 503);
    uploads.push(p);
    const received = p.offset + Buffer.from(p.data, "base64").length;
    return { id: p.id, received, ready: received === p.size };
  };
  const access = {
    delegate: async () => "live",
    call: async (_token, name, input) => {
      assert.equal(name, "agentRun.previewAction");
      if (offline) throw new LocalError("unavailable", "Server down.", 503);
      previews.push(input);
      return {
        requiresApproval: true,
        inputHash: "1".repeat(64),
        effect: { command: input.command, input: input.input },
      };
    },
    human: async (name, p) => {
      if (name !== "agentRun.approveAction") return upload(name, p);
      approvals.push([p.command, p.decision]);
      return { decision: p.decision };
    },
  };
  let changed;
  const actions = new IssueActions(store, thread, run, access, () =>
    changed?.(),
  );
  t.after(() => actions.close());
  const proxy = await openRunMcp(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: "server" },
    actions,
  );
  t.after(() => proxy.close());
  const rpc = async (id, method, params) => {
    const response = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.mcp.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
    });
    return (await response.json()).result;
  };
  const call = (id, args) =>
    rpc(id, "tools/call", { name: "attachment_upload", arguments: args });
  const answer = (result) => JSON.parse(result.content[0].text);

  // The runtime's attachment_upload takes the place of the server's.
  const { tools } = await rpc(1, "tools/list", {});
  const offered = tools.filter((tool) => tool.name === "attachment_upload");
  assert.equal(offered.length, 1);
  assert.ok(offered[0].inputSchema.properties.path);
  assert.ok(tools.some((tool) => tool.name === "get_thread"));

  // A file in the work folder uploads without a card.
  const inside = answer(await call(2, { path: "notes.txt" }));
  assert.equal(inside.uploaded, true);
  assert.equal(inside.uri, `attachment://${inside.id}`);
  assert.equal(inside.markdown, `[notes.txt](attachment://${inside.id})`);
  assert.deepEqual(
    uploads.map((p) => [p.id, p.name, p.size, p.offset]),
    [[inside.id, "notes.txt", 5, 0]],
  );
  assert.equal(Buffer.from(uploads[0].data, "base64").toString(), "notes");
  assert.equal(previews.length, 0);

  // Offline, the address comes back first. The post that names it uploads the
  // file once under the same ID.
  offline = true;
  const later = answer(
    await call(3, { path: join(cwd, "notes.txt"), name: "summary.txt" }),
  );
  assert.equal(later.uploaded, false);
  assert.equal(later.markdown, `[summary.txt](attachment://${later.id})`);
  offline = false;
  uploads.length = 0;
  // A reply the Agent posts through the server sends it first, and the
  // device's own post sync doesn't send it again.
  const posted = `Here it is: ${later.markdown} and ${inside.markdown}`;
  for (let i = 0; i < 2; i++)
    await rpc(30 + i, "tools/call", {
      name: "thread_create",
      arguments: { channelId: "fixture", body: posted },
    });
  await store.attachments.uploadBody(
    posted,
    upload,
    "owner",
    undefined,
    () => false,
  );
  assert.deepEqual(
    uploads.map((p) => [p.id, p.name]),
    [[later.id, "summary.txt"]],
  );

  // A file elsewhere waits for the owner's card, which names the file, its
  // size and its digest.
  uploads.length = 0;
  const outsidePath = join(elsewhere, "report.csv");
  const sha256 = createHash("sha256").update("a,b\n1,2\n").digest("hex");
  const waitCard = () =>
    new Promise((resolve) => {
      changed = resolve;
    });
  let shown = waitCard();
  const denied = call(4, { path: outsidePath });
  await shown;
  let [card] = actions.cards();
  assert.deepEqual(card.choices, ["allow", "deny"]);
  assert.equal(card.params.command, "local.attachment.upload");
  assert.deepEqual(card.params.effect.input, {
    name: "report.csv",
    size: 8,
    path: outsidePath,
    sha256,
  });
  await actions.respond({
    requestId: card.requestId,
    runId: run.id,
    responseId: randomUUID(),
    result: { decision: "deny" },
  });
  const refusal = await denied;
  assert.equal(refusal.isError, true);
  assert.equal(
    JSON.parse(refusal.content[0].text).error.code,
    "approval_denied",
  );
  assert.equal(uploads.length, 0);

  shown = waitCard();
  const allowed = call(5, { path: outsidePath });
  await shown;
  [card] = actions.cards();
  await actions.respond({
    requestId: card.requestId,
    runId: run.id,
    responseId: randomUUID(),
    result: { decision: "allow" },
  });
  const outside = answer(await allowed);
  assert.equal(outside.uploaded, true);
  assert.deepEqual(
    uploads.map((p) => [
      p.id,
      p.name,
      Buffer.from(p.data, "base64").toString(),
    ]),
    [[outside.id, "report.csv", "a,b\n1,2\n"]],
  );
  // The server records the owner's ruling on each card (04 9-5).
  assert.deepEqual(approvals, [
    ["local.attachment.upload", "deny"],
    ["local.attachment.upload", "allow"],
  ]);

  // Offline, a file elsewhere can't get the server's ruling.
  offline = true;
  const unreachable = await call(6, { path: outsidePath });
  assert.equal(unreachable.isError, true);
  assert.equal(
    JSON.parse(unreachable.content[0].text).error.code,
    "unavailable",
  );
  offline = false;

  // A path with no file says so.
  const missing = await call(7, { path: "missing.txt" });
  assert.equal(missing.isError, true);
  assert.equal(JSON.parse(missing.content[0].text).error.code, "not_found");
});
