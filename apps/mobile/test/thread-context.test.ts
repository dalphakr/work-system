import assert from "node:assert/strict";
import test from "node:test";
import {
  changeSummary,
  permitsContextAction,
  saveSummaryDraft,
  summaryContent,
  summaryDraft,
  summaryLinks,
  summaryMarkdown,
  summaryRequest,
  summaryResetCopy,
  writtenMessages,
} from "../src/context-summary.ts";
import { active, pop, push, rootNavigation } from "../src/navigation.ts";

const author = { joined: true, canPost: true, archived: false };
const summary = {
  updatedAt: "2026-12-27T10:00:00Z",
  editedBy: "member-a",
  summary: "Keep the draft.",
};
const record = { threadId: "discussion", summaries: { following: summary } };

test("context is a separate stack entry and Back preserves the target reply", () => {
  const topic = push(rootNavigation(), {
    kind: "thread",
    id: "root",
    target: "discussion",
    section: "Replies",
  });
  const reader = push(topic, { kind: "context", id: "discussion" });
  assert.equal(active(reader).route.kind, "context");
  assert.deepEqual(active(pop(reader)), active(topic));
});

test("each tab requests only its own summary and only Body falls back to the actual post", () => {
  const data = {
    threadId: "one",
    preceding: "private routing metadata",
    body: "body envelope",
    following: "reply envelope",
    summaries: { body: null, following: null },
  };
  for (const part of ["preceding", "body", "following"] as const) {
    assert.deepEqual(summaryRequest(data.threadId, part), {
      excludePrivateThreads: true,
      threadId: "one",
      parts: [part],
      summariesOnly: true,
    });
    assert.equal(
      summaryContent(data, part, "Original").original,
      part === "body" ? "Original" : undefined,
    );
  }
  const summarized = { ...data, summaries: { body: summary } };
  assert.deepEqual(summaryContent(summarized, "body", "Original"), {
    saved: summary,
    original: undefined,
    unavailable: false,
  });
  assert.equal(
    permitsContextAction(author, data, "preceding", { kind: "refresh" }),
    false,
  );
});

test("a reset cannot discard a newer edit made while confirmation is open", () => {
  const reset = {
    kind: "reset",
    updatedAt: summary.updatedAt,
    editedBy: summary.editedBy,
  } as const;
  assert.equal(permitsContextAction(author, record, "following", reset), true);
  for (const changed of [
    { updatedAt: "2026-12-27T11:00:00Z" },
    { editedBy: "peer" },
    { editedBy: null },
  ]) {
    const latest = {
      ...record,
      summaries: { following: { ...summary, ...changed } },
    };
    assert.equal(
      permitsContextAction(author, latest, "following", reset),
      false,
    );
  }
  const save = { kind: "save", summary: "A change" } as const;
  assert.equal(permitsContextAction(author, record, "following", save), true);
  assert.equal(permitsContextAction(author, record, "body", save), false);
  assert.equal(
    permitsContextAction(author, record, "following", {
      kind: "save",
      summary: "  ",
    }),
    false,
  );
  for (const change of [
    { canPost: false },
    { joined: false },
    { archived: true },
  ]) {
    const latest = { ...author, ...change };
    assert.equal(
      permitsContextAction(latest, record, "following", reset),
      false,
    );
    assert.equal(
      permitsContextAction(latest, record, "following", save),
      false,
    );
    assert.equal(
      permitsContextAction(latest, record, "following", { kind: "refresh" }),
      true,
    );
  }
});

test("duplicate filenames, channel targets and member links retain their own original spelling", () => {
  const first = "[Release notes.md](/projects/plan/files/Release notes.md)";
  const second =
    "[Release notes.md](/projects/plan/files/Release%20notes.md?ref=release#L4)";
  const channel = "[# launch](/#/channel/launch)";
  const people = "[@Alex](member://a) [@Alex](member://b)";
  const original = [first, second, channel, people].join(" ");
  const draft = summaryDraft(original, "https://example.test");
  assert.equal(
    draft.text,
    "Release notes.md Release notes.md # launch @Alex @Alex",
  );
  assert.equal(
    summaryLinks(original).markdown,
    original.replace("files/Release notes", "files/Release%20notes"),
  );
  assert.equal(summaryMarkdown(draft), original);
  const start = draft.text.indexOf("# launch");
  const typed = changeSummary(draft, draft.text.replace("# launch", "here"), {
    start,
    end: start + 8,
  });
  assert.equal(
    summaryMarkdown(typed),
    [first, second, "here", people].join(" "),
  );
});

test("a delayed save cannot close a newer draft and retry submits only the edited text", async () => {
  const mention = "[@Sam](member://alpha)";
  let current = summaryDraft(mention, "https://example.test");
  const sent: string[] = [];
  const saving = saveSummaryDraft(
    current,
    (input) => {
      sent.push(input.summary);
      return Promise.resolve(true);
    },
    () => current,
  );
  current = changeSummary(current, "@Sam 한글");
  assert.equal(await saving, false);
  assert.equal(
    await saveSummaryDraft(
      current,
      async () => false,
      () => current,
    ),
    false,
  );
  assert.equal(
    await saveSummaryDraft(
      current,
      async (input) => {
        sent.push(input.summary);
        return true;
      },
      () => current,
    ),
    true,
  );
  assert.deepEqual(sent, [mention, `${mention} 한글`]);
});

test("Save validates the trimmed source of each part, including hidden destinations", () => {
  const earlier = { ...summary, sources: [], changesSinceEdit: 0 };
  const data = {
    threadId: "root",
    summaries: { preceding: earlier, body: summary, following: summary },
  };
  const limits = { preceding: 24000, body: 2000, following: 3000 };
  for (const part of ["preceding", "body", "following"] as const) {
    const accepts = (value: string) =>
      permitsContextAction(author, data, part, {
        kind: "save",
        summary: value,
      });
    const full = "한".repeat(limits[part]);
    assert.equal(accepts(" \n\t"), false);
    assert.equal(accepts(`  ${full}\n`), true);
    assert.equal(accepts(`${full}a`), false);
    const value = summaryDraft(
      `${full.slice(20)} [@Lee](member://same-name)`,
      "https://example.test",
    );
    assert.equal(accepts(value.text), true);
    assert.equal(accepts(summaryMarkdown(value)), false);
  }
});

test("reset and save never submit a generated legacy envelope", () => {
  const data = {
    threadId: "root",
    preceding: "private routing",
    summaries: {
      preceding: {
        ...summary,
        editedBy: null,
        sources: [],
        changesSinceEdit: 0,
        summary: "<thread>routing</thread>",
      },
    },
  };
  assert.equal(summaryContent(data, "preceding", "post").saved, undefined);
  assert.equal(
    permitsContextAction(author, data, "preceding", {
      kind: "save",
      summary: "New value",
    }),
    false,
  );
  assert.equal(
    permitsContextAction(author, data, "preceding", {
      kind: "reset",
      editedBy: summary.editedBy,
      updatedAt: summary.updatedAt,
    }),
    false,
  );
});

test("composition, cancellation and a new editor isolate an outstanding save", async () => {
  const original = summaryDraft("Text", "https://example.test");
  for (const replacement of [
    undefined,
    summaryDraft("Text", "https://example.test"),
  ]) {
    let current: typeof original | undefined = original;
    const result = saveSummaryDraft(
      original,
      async () => true,
      () => current,
    );
    current = replacement;
    assert.equal(await result, false);
  }
  let calls = 0;
  const empty = changeSummary(original, "\n");
  assert.equal(
    await saveSummaryDraft(
      empty,
      async () => {
        calls++;
        return true;
      },
      () => empty,
    ),
    false,
  );
  assert.equal(calls, 0);
});

test("reset identifies the part without exposing a source or claiming a peer's edits", () => {
  for (const [part, label, source] of [
    ["preceding", "Earlier", "its sources"],
    ["body", "Body", "the original post"],
    ["following", "Replies", "the replies"],
  ] as const) {
    for (const own of [false, true]) {
      const prompt = summaryResetCopy(part, own);
      assert.equal(prompt.title, `Reset the ${label} summary?`);
      assert.equal(
        prompt.description,
        `${own ? "Your" : "The"} edits will be discarded. The summary will be rebuilt from ${source}.`,
      );
    }
  }
});

test("each reset is bound to the displayed edit and cannot be repeated after reconstruction", () => {
  const preceding = { ...summary, sources: ["private"], changesSinceEdit: 1 };
  const data = {
    threadId: "root",
    summaries: { preceding, body: summary, following: summary },
  };
  const action = {
    kind: "reset",
    editedBy: summary.editedBy,
    updatedAt: summary.updatedAt,
  } as const;
  for (const part of ["preceding", "body", "following"] as const) {
    const canReset = (result: Parameters<typeof permitsContextAction>[1]) =>
      permitsContextAction(author, result, part, action);
    assert.ok(canReset(data));
    assert.equal(canReset(undefined), false);
    for (const updated of [
      null,
      { ...data.summaries[part], editedBy: null },
      { ...data.summaries[part], editedBy: "another-reader" },
      { ...data.summaries[part], updatedAt: "2026-12-28T10:00:00Z" },
    ]) {
      assert.equal(
        canReset({
          ...data,
          summaries: { ...data.summaries, [part]: updated },
        }),
        false,
      );
    }
  }
});

test("the earlier message reader keeps paragraphs together and ignores incomplete or legacy bylines", () => {
  const first = "초안 👋\n\n[Plan](/projects/a/files/June.md)";
  const second = "Looks good.";
  const bylines = [
    {
      threadId: "one",
      author: "Mina",
      postedAt: "2026-12-24T07:40:00Z",
      codeUnits: first.length,
    },
    {
      threadId: "two",
      author: "Anna",
      postedAt: "2026-12-24T07:52:00Z",
      codeUnits: second.length,
    },
  ];
  const preceding = {
    ...summary,
    editedBy: null,
    summary: `${first}\n\n${second}`,
    bylines,
    sources: ["one", "two"],
    changesSinceEdit: 0,
  };
  const data = { threadId: "current", summaries: { preceding } };
  assert.deepEqual(
    writtenMessages(data)?.map((m) => [m.author, m.body]),
    [
      ["Mina", first],
      ["Anna", second],
    ],
  );
  for (const patch of [
    { editedBy: "Anna" },
    { bylines: undefined },
    { sources: ["one"] },
    { summary: `${first}${second}` },
    { summary: `${preceding.summary}extra` },
  ]) {
    assert.equal(
      writtenMessages({
        ...data,
        summaries: { preceding: { ...preceding, ...patch } },
      }),
      undefined,
    );
  }
  assert.equal(
    writtenMessages({ ...data, preceding: "<thread>internal</thread>" }),
    undefined,
  );
});
