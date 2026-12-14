import assert from "node:assert/strict";
import test from "node:test";
import {
  pluginBridge,
  pluginBridgeResults,
  pluginCommands,
} from "../src/plugins.ts";

test("only overwrite requires the etag from the displayed conflict", () => {
  const resolve = pluginBridge["work-system/resolveConflict"];
  for (const etag of [undefined, null, ""])
    assert.equal(
      resolve.safeParse({ choice: "overwrite", etag }).success,
      false,
    );
  const banner = { choice: "overwrite", etag: "source-and-content-A" };
  const action = resolve.parse(banner);
  assert.deepEqual(action, banner);
  const write = pluginBridge["openai/resources/write"].parse({
    uri: "ws-file://P/notes.md",
    text: "edited",
    revision: 3,
    ifMatch: action.etag,
  });
  assert.equal(write.ifMatch, banner.etag);
  for (const choice of ["keepEditing", "recreate", "reload", "discard"])
    assert.deepEqual(resolve.parse({ choice }), { choice });
});

test("picker control identifies one opening and only the chosen Markdown crosses the frame", () => {
  const pickerId = "opening-1";
  const open = {
    pickerId,
    kind: "member",
    query: "김",
    rect: { x: -1, y: 6, width: 0, height: 18 },
  };
  assert.deepEqual(pluginBridge["work-system/picker.open"].parse(open), open);
  assert.equal(
    pluginBridge["work-system/picker.open"].safeParse({
      ...open,
      rect: { ...open.rect, height: -1 },
    }).success,
    false,
  );
  for (const [method, params] of [
    ["update", { query: "김수" }],
    ["key", { key: "Enter" }],
    ["close", {}],
  ]) {
    const schema = pluginBridge[`work-system/picker.${method}`];
    assert.equal(schema.safeParse(params).success, false);
    assert.deepEqual(schema.parse({ pickerId, ...params }), {
      pickerId,
      ...params,
    });
    assert.equal(
      pluginBridgeResults[`work-system/picker.${method}`].safeParse({
        count: 1,
      }).success,
      false,
    );
  }
  const result = pluginBridgeResults["work-system/picker.open"];
  assert.deepEqual(result.parse({ markdown: null }), { markdown: null });
  assert.deepEqual(result.parse({ markdown: "[@김수](member://m1)" }), {
    markdown: "[@김수](member://m1)",
  });
  assert.equal(
    result.safeParse({ markdown: null, candidates: [] }).success,
    false,
  );
});

test("link batches cap at 200 and misses disclose no display metadata", () => {
  const request = pluginBridge["work-system/links.resolve"];
  const result = pluginBridgeResults["work-system/links.resolve"];
  assert.equal(
    request.safeParse({ targets: Array(200).fill("[[a]]") }).success,
    true,
  );
  assert.equal(
    request.safeParse({ targets: Array(201).fill("[[a]]") }).success,
    false,
  );
  const items = [
    { found: false },
    { found: true, kind: "file", name: "노트.md", icon: "file-text" },
    { found: false },
  ];
  assert.deepEqual(result.parse({ items }), { items });
  for (const field of ["kind", "name", "icon", "error", "target"])
    assert.equal(
      result.safeParse({ items: [{ found: false, [field]: "hidden" }] })
        .success,
      false,
    );
});

test("the outer embed receives only its handle and URL, and a separate size notification", () => {
  const method = "work-system/embed.create";
  const markdown = "![[이미지.png]]";
  assert.deepEqual(pluginBridge[method].parse({ markdown }), { markdown });
  const handle = { id: "child", url: "https://embed.invalid/once" };
  assert.deepEqual(pluginBridgeResults[method].parse(handle), handle);
  for (const field of ["input", "content", "structuredContent", "_meta"])
    assert.equal(
      pluginBridgeResults[method].safeParse({ ...handle, [field]: {} }).success,
      false,
    );
  const size = { id: "child", height: 301.5 };
  assert.deepEqual(
    pluginBridge["work-system/notifications/embed-size-changed"].parse(size),
    size,
  );
});

test("frame selections and comments round-trip a wrapped text anchor; server storage stays flat", () => {
  const text = { quote: "원문", prefix: "앞", suffix: "뒤", line: 2 };
  const selection = { anchor: { text }, quote: text.quote };
  assert.deepEqual(
    pluginBridge["work-system/comments.compose"].parse(selection),
    selection,
  );
  const answer = pluginBridgeResults["work-system/comments.selection"];
  assert.deepEqual(answer.parse({ selection }), { selection });
  assert.deepEqual(answer.parse({ selection: null }), { selection: null });
  const create = pluginBridge["work-system/comments.create"];
  const body = "확인";
  assert.deepEqual(
    create.parse({ body, anchor: text }),
    create.parse({ body, anchor: { text } }),
  );
  const plugin = { plugin: "crm", data: { field: "name" }, label: "이름" };
  assert.deepEqual(create.parse({ body, anchor: plugin }).anchor, plugin);
  const command = pluginCommands.commentsCreate.input;
  assert.deepEqual(
    command.parse({ body, viewId: "bound", anchor: text }).anchor,
    text,
  );
  assert.equal(
    command.safeParse({ body, viewId: "bound", anchor: { text } }).success,
    false,
  );
  const row = {
    id: "comment",
    authorId: "member",
    createdAt: "now",
    firstLine: body,
    body,
    replyCount: 0,
    isPrivate: false,
    anchor: text,
    viaPlugin: null,
  };
  assert.deepEqual(pluginCommands.commentsCreate.output.parse(row), row);
  assert.deepEqual(
    pluginCommands.commentsCreate.output.parse({
      ...row,
      authorName: "Alice",
    }),
    { ...row, authorName: "Alice" },
  );
  assert.deepEqual(
    pluginCommands.commentsCreate.output.parse({ ...row, authorName: null }),
    { ...row, authorName: null },
  );
  const list = pluginBridgeResults["work-system/comments.list"];
  assert.equal(list.safeParse({ comments: [row] }).success, false);
  assert.deepEqual(
    list.parse({
      comments: [{ ...row, authorName: "Alice", anchor: { text } }],
    }).comments[0],
    { ...row, authorName: "Alice", anchor: { text } },
  );
  assert.deepEqual(
    pluginBridge["work-system/comments.setOutdated"].parse({ threadIds: [] }),
    { threadIds: [] },
  );
});
