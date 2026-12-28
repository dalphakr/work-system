import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { offlineContext } from "../src/offline-context.ts";
import { PrivateStore } from "../src/private-store.ts";
import { withRunLocation } from "../src/run-location.ts";

const post = (id, parent, postedAt, body, extra = {}) =>
  JSON.stringify({
    id,
    parent_id: parent,
    channel_id: "channel",
    author: "Anna",
    agent: null,
    ai_thread_id: null,
    posted_at: postedAt,
    edited_at: null,
    visibility: "public",
    type: "thread",
    issue: null,
    shared_from: null,
    deleted: false,
    body,
    ...extra,
  });

test("without the server the run Context comes from the session cache and the work log says Offline (04 13-5)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws offline context "));
  const store = new PrivateStore(join(dir, "store"));
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const channelDir = join(dir, "channels", "general--channel");
  const threads = join(channelDir, "threads");
  await mkdir(threads, { recursive: true });
  await writeFile(
    join(channelDir, "context.md"),
    "# Channel context\n\nLaunch is on Friday.\n",
  );
  const ids = Array.from({ length: 12 }, () => randomUUID());
  for (const [index, id] of ids.entries())
    await writeFile(
      join(threads, `${id}.jsonl`),
      `${post(id, null, `2026-12-01T00:00:${String(index).padStart(2, "0")}Z`, `Root ${index}`)}\n`,
    );
  const reply = randomUUID(),
    nested = randomUUID(),
    removed = randomUUID();
  await writeFile(
    join(threads, `${ids[0]}.jsonl`),
    [
      post(ids[0], null, "2026-12-01T00:00:00Z", "Root 0"),
      post(reply, ids[0], "2026-12-01T00:01:00Z", "First reply"),
      post(removed, ids[0], "2026-12-01T00:01:30Z", "", { deleted: true }),
      post(nested, reply, "2026-12-01T00:02:00Z", "Nested reply"),
      "not json",
    ].join("\n"),
  );
  const cache = {
    readChannelMeta: async (id) => ({ id, status: "ready", type: "workspace" }),
    channelDirPath: async (id) => (id === "channel" ? channelDir : null),
    threadFilePath: async (id) =>
      [ids[0], reply, nested].includes(id)
        ? join(threads, `${ids[0]}.jsonl`)
        : null,
  };

  const channel = await offlineContext(cache, "channel", null);
  // The 04 8-7 layout lets the run's location go in front (8-5 item 2).
  assert.ok(
    channel.startsWith(
      '<work_system_context version="1">\n<channel_context status="ready">\n# Channel context\n\nLaunch is on Friday.',
    ),
  );
  assert.ok(channel.endsWith("</preceding>\n</work_system_context>"));
  assert.equal(channel.includes(`id="${ids[1]}"`), false);
  assert.ok(channel.includes(`<thread id="${ids[2]}" author="Anna"`));
  assert.ok(channel.indexOf("Root 2") < channel.indexOf("Root 11"));
  assert.match(
    withRunLocation(channel, {
      workspace: { name: "Acme" },
      channel: { type: "channel", name: "general" },
      workFolder: "/work",
    }),
    /^<work_system_context version="1">\n<location workspace="Acme" channel="#general" cwd="\/work" \/>\n<channel_context /,
  );

  const thread = await offlineContext(cache, "channel", nested);
  const order = ["Root 0", "First reply", "Nested reply"].map((body) =>
    thread.indexOf(`>\n${body}\n</thread>`),
  );
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2]);
  assert.ok(thread.includes(`<thread id="${nested}" parent="${reply}"`));
  assert.equal(await offlineContext(cache, "missing", null), undefined);

  const conversation = {
    id: randomUUID(),
    channelId: "channel",
    connectionId: "agent",
    harness: "codex",
    sessionId: "native",
  };
  const online = store.newRun(conversation, "Online", true);
  const offline = store.newRun(conversation, "Offline", true);
  store.retries.remember(online, "Server context", false);
  store.retries.remember(offline, thread, false, true);
  assert.ok(store.retries.input(offline).prompt.includes("Nested reply"));
  for (const run of [online, offline])
    store.events.append(
      run,
      "notification",
      "item/completed",
      {
        item: {
          id: `input-${run.id}`,
          type: "userMessage",
          content: [{ type: "text", text: run.prompt, text_elements: [] }],
        },
      },
      { threadId: "native", turnId: "turn", itemId: `input-${run.id}` },
    );
  const contextItem = (run) =>
    store.delivery
      .view(conversation.id, run.answerId, 0, 50)
      .items.find((item) => item.entry.kind === "context")?.entry;
  assert.equal(contextItem(online).detail.offline, undefined);
  assert.equal(contextItem(offline).detail.offline, true);
});

test("an offline Context keeps to 120,000 characters the way the server's does (04 8-6, 13-5)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws offline context limit "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const threads = join(dir, "threads");
  await mkdir(threads, { recursive: true });
  const ids = Array.from({ length: 10 }, () => randomUUID());
  for (const [index, id] of ids.entries())
    await writeFile(
      join(threads, `${id}.jsonl`),
      `${post(id, null, `2026-12-01T00:00:0${index}Z`, `Root ${index} ${"x".repeat(15000)}`)}\n`,
    );
  const long = randomUUID();
  await writeFile(
    join(threads, "long.jsonl"),
    `${post(long, null, "2026-11-30T00:00:00Z", `Start ${"y".repeat(150000)} End`)}\n`,
  );
  const cache = {
    readChannelMeta: async (id) => ({ id, status: "ready", type: "workspace" }),
    channelDirPath: async () => dir,
    threadFilePath: async (id) =>
      id === long ? join(threads, "long.jsonl") : null,
  };

  // The oldest latest threads go first and the newest stay.
  const channel = await offlineContext(cache, "channel", null);
  assert.ok(channel.length <= 120000);
  assert.ok(channel.includes(`id="${ids[9]}"`));
  assert.equal(channel.includes(`id="${ids[0]}"`), false);
  assert.match(channel, /<omitted read="thread_list">\d+ recent<\/omitted>/);

  // A long body keeps its start and end around the cut.
  const thread = await offlineContext(cache, "channel", long);
  assert.ok(thread.length <= 120000);
  assert.ok(thread.includes(">\nStart "));
  assert.ok(thread.includes(" End\n</thread>"));
  assert.match(
    thread,
    new RegExp(
      `<omitted read="thread_get">\\d+ characters from ${long}</omitted>`,
    ),
  );
});

test("offline selection checks the whole chain and never imports private history or another channel", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws offline isolation "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "posts.jsonl");
  const cache = {
    channelDirPath: async () => dir,
    threadFilePath: async () => file,
    readChannelMeta: async (id) => ({ id, status: "ready", type: "workspace" }),
  };
  const time = "2026-12-01T00:00:00Z";
  const rows = Array.from({ length: 1000 }, (_, i) =>
    post(
      String(i),
      i ? String(i - 1) : null,
      time,
      i === 0
        ? "First objective."
        : i === 355
          ? "Decision changed to quartz."
          : i === 999
            ? "Current </thread>"
            : "Discussion ".repeat(20),
    ),
  );
  await writeFile(file, rows.join("\n"));
  const result = await offlineContext(cache, "channel", "999", {
    query: "quartz",
    maxCharacters: 4096,
  });
  assert.ok(result.length <= 4096);
  assert.match(result, /First objective/);
  assert.match(result, /changed to quartz/);
  assert.match(result, /Current &lt;\/thread&gt;/);
  for (const extra of [
    { visibility: "private" },
    { ai_thread_id: "other" },
    { shared_from: "x" },
    { deleted: true },
    { channel_id: "wrong" },
    { parent_id: "999" },
  ]) {
    await writeFile(
      file,
      [...rows, post("2", "1", time, "private", extra)].join("\n"),
    );
    assert.equal(await offlineContext(cache, "channel", "999"), undefined);
  }
  await writeFile(file, rows.join("\n"));
  for (const type of ["dm", "group_dm", "self", "project", "table"]) {
    assert.equal(
      await offlineContext(
        {
          ...cache,
          readChannelMeta: async (id) => ({ id, type, status: "ready" }),
        },
        "channel",
        "999",
      ),
      undefined,
    );
  }
});
