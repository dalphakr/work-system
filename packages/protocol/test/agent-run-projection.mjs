import assert from "node:assert/strict";
import test from "node:test";
import {
  agentRunCommands,
  localRunJournal,
  projectRunLog,
  runLogItem,
  subagentItemId,
} from "../src/agent-runs.ts";

const base = {
  seq: 1,
  at: "2026-11-27T15:00:00Z",
  itemId: null,
  method: "test",
};
const project = (kind, detail) =>
  projectRunLog(runLogItem.parse({ ...base, kind, detail })).entry;
test("Unicode display limits preserve both ends, report original lengths and retain CRLF in command output", () => {
  const family = "👩‍👩‍👧‍👦";
  const front = "e\u0301".repeat(8000),
    back = family.repeat(8000);
  const entry = project("message", { text: front + "한" + back });
  assert.equal(entry.detail.text, front + back);
  assert.deepEqual(entry.truncation, [
    { field: "text", unit: "characters", original: 16001, omitted: 1 },
  ]);
  assert.deepEqual(projectRunLog(entry).entry, entry);
  const lines = Array.from(
    { length: 210 },
    (_, i) => String(i) + " " + family + "\r\n",
  );
  const command = project("command", {
    command: "x".repeat(4001),
    cwd: "z".repeat(4001),
    output: lines.join(""),
    exitCode: 2,
    durationMs: 300,
    status: "failed",
  });
  assert.equal(command.detail.output, lines.slice(-200).join(""));
  assert.deepEqual(
    command.truncation.find((c) => c.unit === "lines"),
    { field: "output", unit: "lines", original: 210, omitted: 10 },
  );
  assert.equal(command.detail.exitCode, 2);
  assert.equal(command.detail.cwd.length, 4000);
  assert.equal(
    project("command", {
      command: "x",
      output: "x".repeat(2000) + "y".repeat(16000),
    }).detail.output,
    "y".repeat(16000),
  );
});
test("patches share the run budget while all file headers and progress limits survive", () => {
  const files = Array.from({ length: 10 }, (_, i) => ({
    path: "file" + i,
    kind: "add",
    added: 42,
    patch: "p".repeat(16001),
  }));
  const { entry, patchChars } = projectRunLog(
    runLogItem.parse({ ...base, kind: "file_change", detail: { files } }),
  );
  assert.equal(patchChars, 128000);
  assert.deepEqual(
    entry.detail.files.map((f) => f.path),
    files.map((f) => f.path),
  );
  assert.equal(entry.detail.files[9].patch, "");
  assert.equal(entry.detail.files[9].added, 42);
  assert.equal(projectRunLog(entry, 128000).patchChars, 128000);
  const tool = project("tool_call", {
    name: "fixture",
    status: "complete",
    argumentsSummary: "i".repeat(8100),
    resultSummary: "o".repeat(8200),
    progress: ["first", ...Array(20).fill("p".repeat(1001))],
  });
  assert.deepEqual(
    [
      tool.detail.argumentsSummary.length,
      tool.detail.resultSummary.length,
      tool.detail.progress.length,
      tool.detail.progress[0].length,
    ],
    [8000, 8000, 20, 1000],
  );
  assert.equal(
    project("unknown", { raw: "x".repeat(5000) }).detail.length,
    4000,
  );
});

test("web search preserves optional detail and bounds sources and opened pages together", () => {
  assert.deepEqual(project("web_search", {}).detail, {});
  const query = "first\nsecond";
  const url = "https://example.test/" + "x".repeat(1980);
  const emoji = "👩‍👩‍👦";
  const sources = Array.from({ length: 49 }, (_, i) => ({
    url: "source/" + i,
  }));
  sources[3] = { url, title: emoji.repeat(2001) };
  const result = project("web_search", {
    query,
    sources,
    openedPages: [{ url }, { url: "second page" }],
  });
  const displayUrl = url.slice(0, 2000);
  assert.deepEqual(result.detail, {
    query,
    sources: sources.map((s, i) =>
      i === 3 ? { url: displayUrl, title: emoji.repeat(2000) } : s,
    ),
    openedPages: [{ url: displayUrl }],
  });
  assert.deepEqual(result.truncation, [
    { field: "sources.3.url", unit: "characters", original: 2001, omitted: 1 },
    {
      field: "sources.3.title",
      unit: "characters",
      original: 2001,
      omitted: 1,
    },
    { field: "openedPages", unit: "entries", original: 2, omitted: 1 },
    {
      field: "openedPages.0.url",
      unit: "characters",
      original: 2001,
      omitted: 1,
    },
  ]);
  assert.deepEqual(projectRunLog(result).entry, result);

  const both = project("web_search", {
    sources: Array.from({ length: 52 }, (_, i) => ({ url: String(i) })),
    openedPages: [{ url: "opened" }],
  });
  assert.deepEqual(
    both.detail.sources.map((s) => s.url),
    Array.from({ length: 50 }, (_, i) => String(i)),
  );
  assert.deepEqual(both.detail.openedPages, []);
  assert.deepEqual(both.truncation, [
    { field: "sources", unit: "entries", original: 52, omitted: 2 },
    { field: "openedPages", unit: "entries", original: 1, omitted: 1 },
  ]);
  assert.deepEqual(
    project("web_search", { openedPages: [{ url }] }).truncation,
    [
      {
        field: "openedPages.0.url",
        unit: "characters",
        original: 2001,
        omitted: 1,
      },
    ],
  );
});

test("a todo list keeps its steps within the step and length limits", () => {
  const plan = Array.from({ length: 120 }, (_, i) => ({
    step: `Step ${i} ${"s".repeat(100)}`,
    status: i ? "pending" : "inProgress",
  }));
  plan[1].step = "l".repeat(1001);
  const todo = projectRunLog(
    runLogItem.parse({
      ...base,
      method: "turn/plan/updated",
      kind: "unknown",
      detail: { plan },
    }),
  ).entry;
  // The todo list stays a list of steps, not raw text cut at 4,000 characters (04 3-16).
  assert.equal(todo.detail.plan.length, 100);
  assert.deepEqual(todo.detail.plan[0], plan[0]);
  assert.equal(todo.detail.plan[1].step, "l".repeat(1000));
  assert.deepEqual(todo.truncation, [
    { field: "plan", unit: "entries", original: 120, omitted: 20 },
    { field: "plan.1.step", unit: "characters", original: 1001, omitted: 1 },
  ]);
  assert.deepEqual(projectRunLog(todo).entry, todo);
  // Other unclassified records keep the 4,000-character cap.
  const other = projectRunLog(
    runLogItem.parse({
      ...base,
      method: "other/updated",
      kind: "unknown",
      detail: { plan },
    }),
  ).entry;
  assert.equal(typeof other.detail, "string");
});

test("subagent identity and projection keep each child's prompt, result and progress limits independent", () => {
  const agentThreadId = "x".repeat(256),
    itemId = subagentItemId(agentThreadId);
  const family = "👩‍👩‍👧‍👦";
  const raw = { ...base, kind: "subagent", itemId, detail: { agentThreadId } };
  assert.deepEqual(projectRunLog(runLogItem.parse(raw)).entry.detail, {
    agentThreadId,
  });
  assert.equal(
    runLogItem.safeParse({ ...raw, itemId: subagentItemId("different") })
      .success,
    false,
  );
  assert.equal(
    runLogItem.safeParse({ ...raw, parentItemId: itemId }).success,
    false,
  );
  const nested = runLogItem.parse({
    ...base,
    parentItemId: itemId,
    kind: "reasoning",
    detail: { text: "child work" },
  });
  assert.equal(projectRunLog(nested).entry.parentItemId, itemId);
  const full = runLogItem.parse({
    ...raw,
    detail: {
      agentThreadId,
      prompt: family.repeat(8001),
      result: "r".repeat(8002),
      progress: ["old", "p".repeat(1001), ...Array(19).fill("new")],
    },
  });
  const { entry } = projectRunLog(full);
  assert.equal(entry.detail.prompt, family.repeat(8000));
  assert.equal(entry.detail.result, "r".repeat(8000));
  assert.deepEqual(entry.detail.progress, [
    "p".repeat(1000),
    ...Array(19).fill("new"),
  ]);
  assert.deepEqual(entry.truncation, [
    { field: "prompt", unit: "characters", original: 8001, omitted: 1 },
    { field: "result", unit: "characters", original: 8002, omitted: 2 },
    { field: "progress", unit: "entries", original: 21, omitted: 1 },
    { field: "progress.0", unit: "characters", original: 1001, omitted: 1 },
  ]);
  assert.deepEqual(projectRunLog(entry).entry, entry);
});

test("image projection hides legacy paths, inline data and incomplete raw fragments", () => {
  const event = {
    ...base,
    kind: "unknown",
    method: "item/completed",
    itemId: "native",
  };
  for (const [native, kind] of [
    ["imageGeneration", "generation"],
    ["imageView", "view"],
  ]) {
    const raw = {
      item: {
        type: native,
        path: "/device-only.png",
        result: "inline",
        attachmentId: crypto.randomUUID(),
      },
    };
    const json = JSON.stringify(raw);
    for (const detail of [raw, json, json.slice(0, -2)]) {
      const input = runLogItem.parse({ ...event, detail });
      const projected = projectRunLog(input).entry;
      assert.equal(projected.kind, "image");
      assert.deepEqual(projected.detail, { kind });
      assert.deepEqual(projectRunLog(projected).entry, projected);
      assert.deepEqual(input.detail, detail);
    }
  }
  const clipped = runLogItem.parse({
    ...event,
    detail: '{"item":{"path":"/private',
    truncation: [
      { field: "raw", unit: "characters", original: 9000, omitted: 5000 },
    ],
  });
  assert.deepEqual(projectRunLog(clipped).entry.detail, {});
  const knownOther = {
    ...clipped,
    detail: '{"item":{"type":"newControl","field":"clipped',
  };
  assert.deepEqual(projectRunLog(knownOther).entry, knownOther);
  assert.deepEqual(
    project("unknown", { item: { type: "custom", value: "keep" } }).detail,
    { item: { type: "custom", value: "keep" } },
  );
});
test("the shared image entry accepts one bounded raster thumbnail with its attachment", () => {
  const id = crypto.randomUUID();
  const thumb = (n) => {
    const bytes = Buffer.alloc(n);
    Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
    return { mimeType: "image/png", data: bytes.toString("base64") };
  };
  const parse = (detail) =>
    runLogItem.safeParse({ ...base, kind: "image", detail });
  const full = thumb(256 * 1024);
  assert.ok(
    parse({ kind: "generation", attachmentId: id, thumbnail: full }).success,
  );
  assert.ok(parse({ kind: "view" }).success);
  for (const extra of [
    { thumbnail: thumb(256 * 1024 + 1) },
    { thumbnail: [full] },
    { thumbnail: { ...full, mimeType: "image/webp" } },
    { thumbnail: { ...full, data: "not-base64" } },
    { path: "/a.png" },
    { result: "inline" },
  ]) {
    assert.equal(
      parse({ kind: "generation", attachmentId: id, ...extra }).success,
      false,
    );
  }
  assert.equal(parse({ kind: "generation", thumbnail: full }).success, false);
});

test("a long device message is readable locally and still limited in the shared journal", () => {
  const full = "QA9-" + "가나다0123456789".repeat(9000) + "-END";
  const entry = { ...base, kind: "message", detail: { text: full } };
  const page = {
    run: null,
    items: [{ entry, cursor: 1, resolution: null }],
    nextCursor: 1,
    hasMore: false,
  };
  assert.equal(localRunJournal.parse(page).items[0].entry.detail.text, full);
  assert.equal(agentRunCommands.get.output.safeParse(page).success, false);
  assert.equal(
    localRunJournal.safeParse({
      ...page,
      items: [{ ...page.items[0], entry: { ...entry, detail: { text: 42 } } }],
    }).success,
    false,
  );
});
