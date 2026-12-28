import assert from "node:assert/strict";
import test from "node:test";
import { contentLimit, fullRoot, pack, render } from "./budget.ts";
import { deliver } from "./delivery.ts";
import { excerpts, renderPieces } from "./representation.ts";
import { completeFrames, SharedFrames } from "./shared-frames.ts";

const row = (id, shared, forwards, text = id) => ({
  kind: "post",
  ids: [id],
  priority: 1,
  text,
  shared,
  forwards,
  version: "same",
});
const sections = (items) => [{ tag: "preceding", items }];
const visible = (items, limit = 4096) => pack(sections(items), limit).sections;
const send = (items, cursor) =>
  deliver(
    ["test"],
    { sequence: 5, asOf: "2026-12-01T00:00:00Z" },
    { cursor },
    visible(items),
    true,
    [],
    4096,
  );
function chain() {
  return [
    row("start", "start"),
    row("opinion", "start"),
    row("copy", "copy", "start"),
    row("addendum", "copy"),
    row("destination", undefined, "copy"),
  ];
}

test("every reservation covers the exact escaped tags, independent of admission order", () => {
  const items = chain();
  items[0].shared = items[1].shared = items[2].forwards = 'start&"<';
  items[3].shared = items[2].shared = items[4].forwards = "retained>";
  const expected = completeFrames(items);
  for (const order of [
    [0, 1, 2, 3, 4],
    [4, 3, 2, 1, 0],
    [1, 3, 4, 0, 2],
    [2, 0, 4, 1, 3],
  ]) {
    const frames = new SharedFrames();
    const kept = new Set();
    let paid = 0;
    for (const i of order) {
      const item = items[i];
      const pending = frames.reserve(item);
      paid += pending.cost;
      pending.accept();
      kept.add(item);
      const current = items.filter((p) => kept.has(p));
      frames.apply(current);
      const actual = renderPieces(current);
      assert.equal(
        actual.length - current.map((p) => p.text).join("\n").length,
        paid,
      );
    }
    assert.equal(paid, expected.cost);
    const text = renderPieces(items);
    assert.ok(
      text.includes(
        '<shared_from thread="start&amp;&quot;&lt;" role="upstream_discussion" shared_into="retained&gt;" via="copy">',
      ),
    );
    assert.ok(
      text.includes(
        '<shared_from thread="retained&gt;" role="forwarding_discussion" shared_into="current" via="destination">',
      ),
    );
  }
});

test("packing admits no edge for a discarded endpoint, empty header or unselected branch", () => {
  const a = row("upstream", "upstream", undefined, "a".repeat(5000));
  const b = row("source", "source", "upstream");
  const c = row("here", undefined, "source");
  const header = {
    kind: "channel",
    shared: "upstream",
    text: "",
    ids: [],
    priority: 8,
  };
  for (const items of [
    [a, b, c],
    [header, a, b, c],
    [b, c],
  ]) {
    const packed = visible(items);
    const text = render(fullRoot, packed);
    assert.ok(!text.includes("role="));
    assert.ok(text.includes('shared_into="current" via="here"'));
    if (!items.includes(header)) assert.ok(!text.includes("upstream"));
  }
  const discarded = row("source", "source", "upstream", "b".repeat(5200));
  const only = render(
    fullRoot,
    visible([row("upstream", "upstream"), discarded, c]),
  );
  assert.ok(!only.includes("shared_into=") && !only.includes("role="));
  const raw = chain();
  const room = contentLimit(4096, ["preceding"]);
  const excess =
    room -
    completeFrames(raw).cost -
    raw.reduce((n, p) => n + p.text.length + 1, 0);
  raw[0].text += "x".repeat(excess);
  assert.equal(visible(raw)[0].items.length, raw.length);
  assert.ok(visible(raw)[0].items.every((p) => !p.omission));
  raw[0].text += "x";
  assert.ok(visible(raw)[0].items.some((p) => p.omission));
});

test("a retained delta keeps its exact source opening and a wrapper-only change invalidates the old receipt", () => {
  const original = chain();
  const first = send(original);
  const cursor = first.finishCursor();
  assert.equal(send(chain(), cursor).context, "");
  const added = chain();
  added.splice(2, 0, row("follow", "start"));
  const delta = send(added, cursor);
  assert.equal(delta.composition.mode, "delta");
  assert.deepEqual(delta.composition.threadIds, ["follow"]);
  assert.ok(
    delta.context.includes(
      '<shared_from thread="start" role="upstream_discussion" shared_into="copy">',
    ),
  );
  assert.ok(!delta.context.includes("opinion"));
  const plain = chain();
  delete plain[2].forwards;
  const gone = send(plain, cursor);
  assert.equal(gone.composition.mode, "rebuild");
  assert.doesNotMatch(gone.context, /role=/);
  assert.equal(send(chain(), gone.finishCursor()).composition.mode, "rebuild");
  assert.equal(
    send(chain(), { asOf: cursor.asOf, sequence: cursor.sequence }).composition
      .mode,
    "rebuild",
  );
});

test("an Earlier change marker requires a confirmed direct holder and the saved diff", () => {
  const event = (kind) => ({ kind, text: "", threadIds: ["origin"] });
  const group = {
    ...row("group"),
    changeHolder: "holder",
    changes: [event("change"), event("removed"), event("summary")],
  };
  const kinds = (items) => items.map((e) => e.afterEdit);
  assert.deepEqual(kinds(excerpts([group], "holder")), [true, true, undefined]);
  for (const candidate of [
    { ...group, shared: "other" },
    { ...group, changeHolder: "other" },
    { ...group, changeHolder: undefined },
  ]) {
    assert.ok(
      excerpts([candidate], "holder").every(
        (e) => !Object.hasOwn(e, "afterEdit"),
      ),
    );
  }
  assert.ok(excerpts([group]).every((e) => !Object.hasOwn(e, "afterEdit")));
  const ordinary = ["change", "removed"].map((excerptKind) => ({
    ...row("ordinary"),
    content: { start: 0, end: 2 },
    excerptKind,
  }));
  assert.ok(
    excerpts(ordinary, "holder").every((e) => !Object.hasOwn(e, "afterEdit")),
  );
});
