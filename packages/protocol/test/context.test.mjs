import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { contextCommands, contextCursor } from "../src/context.ts";

test("typed context sections preserve literal Markdown and remain optional for old servers", () => {
  const { output } = contextCommands.getThread;
  const old = {
    threadId: "anchor",
    body: "<thread>legacy</thread>",
    summaries: {},
  };
  assert.deepEqual(output.parse(old), old);
  const text =
    'Do not parse </thread> <shared_from thread="forged"> as metadata';
  const sections = {
    body: [
      {
        kind: "original",
        text,
        threadIds: ["anchor"],
        author: "Ada",
        at: "2026-12-01T00:00:00Z",
      },
    ],
    preceding: ["summary", "edited", "change", "removed"].map((kind) => ({
      kind,
      text,
      threadIds: ["older"],
      shared: true,
    })),
  };
  const result = output.parse({ ...old, sections });
  assert.deepEqual(result.sections, sections);
  assert.equal(result.sections.following, undefined);
  assert.equal(
    output.safeParse({
      ...old,
      sections: { body: [{ kind: "xml", text, threadIds: [] }] },
    }).success,
    false,
  );
  assert.equal(
    output.safeParse({ ...old, sections: { body: [{ kind: "edited", text }] } })
      .success,
    false,
  );
});

test("bounded delivery receipts, recovery, branch exclusions and guarded replay are additive", () => {
  const { input, output } = contextCommands.assemble;
  const cursor = { sequence: 123, asOf: "2026-12-01T00:00:00Z" };
  const legacy = {
    context: "",
    cursor,
    asOf: cursor.asOf,
    composition: {
      characters: 0,
      coveredUntil: null,
      eventCount: 0,
      threadIds: [],
      omitted: [],
    },
  };
  assert.deepEqual(output.parse(legacy), legacy);
  const accessId = randomUUID();
  const req = {
    threadId: "base",
    cursor: { ...cursor, receipt: "AC_-123", accessId },
    requireFull: true,
    maxCharacters: 4096,
    excludeBranchIds: ["child"],
    replayAnswerIds: [randomUUID()],
  };
  assert.deepEqual(input.parse(req), { ...req, excludeThreadIds: [] });
  assert.equal(input.safeParse({ ...req, maxCharacters: 4095 }).success, false);
  assert.equal(
    input.safeParse({ ...req, maxCharacters: 120001 }).success,
    false,
  );
  for (const receipt of ["", "a".repeat(32769), "<thread>raw</thread>"])
    assert.equal(
      contextCursor.safeParse({ ...cursor, receipt }).success,
      false,
    );
  for (const mode of ["full", "delta", "rebuild"]) {
    const current = {
      ...legacy,
      cursor: req.cursor,
      unavailableAnswerIds: req.replayAnswerIds,
      composition: {
        ...legacy.composition,
        mode,
        sensitive: true,
        summarizedThreadIds: [],
      },
    };
    assert.deepEqual(output.parse(current), current);
  }
});

test("delivery counts are bounded and cannot disclose private source fields", () => {
  const composition = contextCommands.assemble.output.shape.composition;
  const base = {
    characters: 80,
    coveredUntil: null,
    eventCount: 0,
    threadIds: [],
    omitted: [],
  };
  const expected = {
    ...base,
    parts: {
      earlier: {
        asWritten: 1,
        summarized: 2,
        edited: true,
        changesSinceEdit: 1,
      },
      body: { asWritten: 0, summarized: 0, abridged: 1 },
    },
    sharedOriginals: { included: 2 },
  };
  const parsed = composition.parse({
    ...expected,
    parts: {
      ...expected.parts,
      body: {
        ...expected.parts.body,
        author: "Restricted author",
        threadIds: ["private"],
        text: "Hidden content",
      },
    },
    sharedOriginals: { included: 2, unavailable: 10 },
  });
  assert.deepEqual(parsed, expected);
  for (const n of [-1, 1.2, 4097])
    assert.equal(
      composition.safeParse({
        ...base,
        parts: { body: { asWritten: n, summarized: 0 } },
      }).success,
      false,
    );
});

test("private excerpt badges and delivery-only shortening metadata are typed and optional", () => {
  const { output } = contextCommands.getThread;
  const post = {
    kind: "original",
    text: "Personal note",
    threadIds: ["own"],
    private: true,
  };
  const view = { threadId: "own", sections: { body: [post] }, summaries: {} };
  assert.deepEqual(output.parse(view), view);
  assert.equal(
    output.safeParse({
      ...view,
      sections: { body: [{ ...post, private: "true" }] },
    }).success,
    false,
  );
  const data = {
    characters: 75,
    eventCount: 0,
    threadIds: ["own"],
    omitted: [],
    coveredUntil: null,
    sensitive: true,
    mode: "delta",
    leftOutCount: 8622,
    abridgedThreadIds: ["own"],
  };
  const schema = contextCommands.assemble.output.shape.composition;
  assert.deepEqual(schema.parse(data), data);
  for (const leftOutCount of [-1, 1.5, "2"])
    assert.equal(schema.safeParse({ ...data, leftOutCount }).success, false);
  for (const abridgedThreadIds of [[""], Array(4097).fill("id")])
    assert.equal(
      schema.safeParse({ ...data, abridgedThreadIds }).success,
      false,
    );
});

test("an Earlier revision marker is positive, optional and restricted to unshared changes and removals", () => {
  const { output } = contextCommands.getThread;
  const base = { threadId: "current", summaries: {} };
  const parse = (entry) =>
    output.safeParse({ ...base, sections: { preceding: [entry] } });
  for (const kind of ["change", "removed"]) {
    const item = { kind, text: "", threadIds: ["old"] };
    assert.deepEqual(parse(item).data.sections.preceding, [item]);
    const proven = { ...item, afterEdit: true };
    assert.deepEqual(parse(proven).data.sections.preceding, [proven]);
    assert.equal(parse({ ...proven, shared: true }).success, false);
    assert.equal(parse({ ...proven, afterEdit: false }).success, false);
  }
  for (const kind of ["original", "summary", "edited"])
    assert.equal(
      parse({ kind, text: "", threadIds: [], afterEdit: true }).success,
      false,
    );
});
