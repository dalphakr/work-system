import assert from "node:assert/strict";
import test from "node:test";
import { conversationThread } from "@work-system/protocol/conversations";
import {
  type TranscriptionPost,
  type TranscriptTurn,
  transcriptionCommands,
} from "@work-system/protocol/transcriptions";
import { hasOriginalTranscript } from "@work-system/ui/patterns/transcription/original-action";
import { draft } from "../src/drafts.ts";
import { canEdit } from "../src/message-menu.ts";
import {
  mayPublish,
  readableBranch,
  restrictDraft,
} from "../src/private-threads.ts";
import { replyPages } from "../src/reply-pages.ts";
import {
  canTranscribe,
  duration,
  exchange,
  fitExchange,
  fitSpeech,
  followupBoundary,
  inputLevel,
  isRecordingRoot,
  offset,
  processingRecording,
  recordingStart,
  restoreSpeaker,
  topicLabel,
  topicNames,
  transcriptMatches,
  turnLocation,
  unclearSpeech,
  unidentified,
  wallTime,
} from "../src/transcription.ts";

const speaker = { id: "unknown", name: "Speaker 1" };
const ready: TranscriptionPost = {
  rootId: "meeting",
  source: "room",
  status: "ready",
  durationMs: 1200000,
  speakerCount: 3,
  revision: 1,
  canManage: true,
};
function line(
  id: string,
  topic: number,
  text: string,
  startMs: number,
): TranscriptTurn {
  return {
    id,
    threadId: id,
    topicThreadId: `topic-${topic}`,
    topic,
    text,
    startMs,
    endMs: startMs + 1000,
    speaker,
  };
}

test("only writable workspace and project composers can create a meeting", () => {
  const room = { type: "workspace", canPost: true, archived: false } as const;
  assert.ok(canTranscribe(room));
  assert.ok(canTranscribe({ ...room, type: "project" }));
  assert.ok(!canTranscribe(room, true));
  assert.ok(!canTranscribe({ ...room, archived: true }));
  assert.ok(!canTranscribe({ ...room, canPost: false }));
  for (const type of ["file", "table", "dm", "group_dm", "self"] as const)
    assert.ok(!canTranscribe({ ...room, type }));
  assert.ok(!canTranscribe(null));
});

test("the preview height probe uses the last exchange without duplicating tentative words", () => {
  const old = line("a", 1, "Start", 10);
  const prior = line("b", 1, "Question?", 200);
  const initial = { ...line("c", 1, "Yes", 3000), interim: true };
  const final = {
    ...initial,
    text: "Yes, but only after approval.",
    interim: false,
  };
  assert.deepEqual(
    exchange([old, prior, initial, final, line("d", 2, " ", 4500)]),
    [prior, final],
  );
});

test("compact speech fits the latest words within the phone ceiling and gives back unused lines", () => {
  const previous = `${"a".repeat(60)}ASK`;
  const latest = `${"b".repeat(60)}HOLD`;
  const measure = (text: string) => Math.ceil(text.length / 8) * 22;
  const normal = { maxHeight: 138, lineHeight: 22, gap: 6 };
  const narrow = { ...normal, maxHeight: 160 };
  const tail = (text: string, rows: number) => `…${text.slice(1 - rows * 8)}`;

  assert.deepEqual(exchange([]), []);
  assert.deepEqual(fitExchange("Hi", undefined, normal, measure), ["Hi"]);
  assert.deepEqual(fitExchange(latest, undefined, normal, measure), [
    tail(latest, 5),
  ]);
  assert.deepEqual(fitExchange(latest, previous, normal, measure), [
    tail(previous, 1),
    tail(latest, 3),
  ]);
  assert.deepEqual(fitExchange(latest, previous, narrow, measure), [
    tail(previous, 1),
    tail(latest, 4),
  ]);
  assert.deepEqual(fitExchange("Hold.", previous, narrow, measure), [
    tail(previous, 4),
    "Hold.",
  ]);
  assert.deepEqual(fitExchange("Hold.", "Send?", normal, measure), [
    "Send?",
    "Hold.",
  ]);
});

test("the phone preserves the correction, leading ellipsis and unbroken character boundaries with bounded reflows", () => {
  const fit = (value: string) => value.length <= 24;
  assert.equal(
    fitSpeech("We first discussed Tuesday. Do not publish yet.", fit),
    "… Do not publish yet.",
  );
  assert.equal(fitSpeech("Do not publish yet.", fit), "Do not publish yet.");
  assert.equal(
    fitSpeech("longtoken🎯🎯", (text) => text.length <= 5),
    "…🎯🎯",
  );
  let measurements = 0;
  const result = fitSpeech(`${"word ".repeat(3000)}last`, (text) => {
    measurements++;
    return fit(text);
  });
  assert.match(result, /^… .*last$/);
  assert.ok(measurements < 20);
});

test("search uses the original words and attributed name, preserving the later correction's native reply ID", () => {
  const turns = [
    line("first", 8, "Friday?", 130000),
    {
      ...line("second", 23, "Invitation?", 200000),
      speaker: { id: "external", name: "Lee" },
    },
    line("third", 8, "Friday is tentative.", 1142000),
  ];
  assert.deepEqual(
    [...topicNames(turns)],
    [
      [8, "Topic 1"],
      [23, "Topic 2"],
    ],
  );
  assert.deepEqual(
    transcriptMatches(turns, "  FRIDAY ").map((t) => t.threadId),
    ["first", "third"],
  );
  assert.equal(transcriptMatches(turns, "lee")[0]?.threadId, "second");
  assert.deepEqual(transcriptMatches(turns, " "), []);
  assert.deepEqual(transcriptMatches(turns, "Tuesday"), []);
  assert.equal(offset(1142000), "19:02");
  assert.equal(offset(3723000), "62:03");
  assert.equal(duration(391000), "6 min 31 s");
});

test("undo restores the prior attribution without linking by display name", () => {
  const guest = { id: "external", name: "Sam" };
  const member = { ...guest, memberId: "member" };
  assert.ok(unidentified(speaker));
  assert.ok(!unidentified({ ...speaker, memberId: "member" }));
  assert.deepEqual(restoreSpeaker(speaker), {});
  assert.deepEqual(restoreSpeaker(guest), { name: "Sam" });
  assert.deepEqual(restoreSpeaker(member), { memberId: "member" });
  const request = {
    rootId: crypto.randomUUID(),
    turnId: "turn",
    revision: 7,
    scope: "turn",
  };
  for (const who of [guest, member, speaker])
    assert.ok(
      transcriptionCommands.identify.input.safeParse({
        ...request,
        ...restoreSpeaker(who),
      }).success,
    );
  assert.ok(
    !transcriptionCommands.identify.input.safeParse({
      ...request,
      name: "Sam",
      memberId: "member",
    }).success,
  );
});

test("the recorder owns a private turn even when its speaker is linked to a different member", () => {
  const rootId = crypto.randomUUID();
  const turn = {
    ...line("reply", 0, "Keep this private", 1200),
    speaker: { id: "other", name: "Lee", memberId: "other" },
  };
  const post = conversationThread.parse({
    id: turn.threadId,
    rootId,
    channelId: "c",
    parentThreadId: rootId,
    authorId: "recorder",
    authorAgent: null,
    isFollowing: false,
    savedState: null,
    agentPostKind: null,
    type: "thread",
    isPrivate: true,
    sendToChannel: false,
    body: turn.text,
    createdAt: "2026-12-30T04:00:00Z",
    publishedAt: null,
    editedAt: null,
    deletedAt: null,
    source: null,
    shared: false,
    sourceDeleted: false,
    replyCount: 0,
    shareCount: 0,
    reactions: [],
    transcription: {
      rootId,
      turn,
      source: "room",
      status: "ready",
      durationMs: 4000,
      speakerCount: 1,
      revision: 1,
      canManage: true,
    },
  });
  const detail = { thread: post, ancestors: [], privateReplyCount: 0 };
  assert.ok(readableBranch(detail, "recorder"));
  assert.ok(!readableBranch(detail, "other"));
  assert.ok(!canEdit(post, "recorder"));
  assert.ok(!mayPublish(post, "recorder"));
  const reply = restrictDraft(
    draft.parse({ body: "Answer", mirror: true }),
    true,
  );
  assert.equal(reply.body, "Answer");
  assert.equal(reply.isPrivate, true);
  assert.equal(reply.mirror, false);
});

test("original actions require a ready recording, topic or matching turn, without management rights", () => {
  const source = { ...ready, canManage: false };
  const root = {
    id: source.rootId,
    type: "thread",
    deletedAt: null,
    transcription: source,
  };
  const topic = {
    ...root,
    id: "topic-0",
    transcription: { ...source, topic: 0 },
  };
  const turn = line("turn", 0, "Keep the draft private.", 1000);
  const speech = {
    ...root,
    id: turn.threadId,
    transcription: { ...source, turn },
  };
  for (const row of [root, topic, speech]) {
    assert.ok(hasOriginalTranscript(row));
    assert.ok(
      !hasOriginalTranscript({ ...row, deletedAt: "2026-12-31T00:00:00Z" }),
    );
    for (const status of [
      "selecting",
      "receiving",
      "separating",
      "organizing",
      "failed",
    ]) {
      assert.ok(
        !hasOriginalTranscript({
          ...row,
          transcription: { ...row.transcription, status },
        }),
      );
    }
  }
  assert.ok(!hasOriginalTranscript({ ...root, transcription: undefined }));
  assert.ok(!hasOriginalTranscript({ ...root, id: "later-reply" }));
  assert.ok(!hasOriginalTranscript({ ...speech, id: "other-turn" }));
  assert.ok(!hasOriginalTranscript({ ...topic, type: "activity" }));
});

test("only the recording root shows processing, including when the first topic has index zero", () => {
  const root = { id: "meeting", transcription: ready };
  const topic = { id: "topic-0", transcription: { ...ready, topic: 0 } };
  assert.ok(isRecordingRoot(root));
  assert.ok(!isRecordingRoot(topic));
  assert.ok(!isRecordingRoot({ id: "human" }));
  assert.equal(processingRecording(root), undefined);
  assert.equal(processingRecording(topic), undefined);
  for (const status of [
    "receiving",
    "separating",
    "organizing",
    "failed",
  ] as const) {
    const record = { ...ready, status };
    assert.equal(
      processingRecording({ ...root, transcription: record }),
      record,
    );
    assert.equal(
      processingRecording({ ...topic, transcription: { ...record, topic: 0 } }),
      undefined,
    );
  }
});

test("visible generated siblings and later manual replies share one boundary at each level", () => {
  const root = { id: "meeting", transcription: ready };
  const topic = {
    id: "topic-0",
    parentThreadId: root.id,
    deletedAt: null,
    transcription: { ...ready, topic: 0 },
  };
  const other = {
    ...topic,
    id: "topic-1",
    transcription: { ...ready, topic: 1 },
  };
  const opening = line("first", 0, "Question", 0);
  const turn = {
    id: opening.threadId,
    parentThreadId: topic.id,
    deletedAt: null,
    transcription: { ...ready, turn: opening },
  };
  const human = { id: "reply", parentThreadId: topic.id, deletedAt: null };
  const second = { ...human, id: "next" };
  const rootReply = { ...human, parentThreadId: root.id };
  assert.equal(followupBoundary(root, [topic, other]), undefined);
  assert.equal(followupBoundary(root, [topic, other, rootReply]), rootReply.id);
  assert.equal(followupBoundary(topic, [turn]), undefined);
  assert.equal(followupBoundary(topic, [human, second]), undefined);
  assert.equal(followupBoundary(topic, [turn, human, second]), human.id);
  assert.equal(
    followupBoundary(topic, [turn, { ...human, deletedAt: "removed" }, second]),
    second.id,
  );
  assert.equal(
    followupBoundary(topic, [{ ...turn, deletedAt: "removed" }, human]),
    undefined,
  );
  assert.equal(followupBoundary(topic, [turn, rootReply]), undefined);
  assert.equal(
    followupBoundary(turn, [{ ...human, parentThreadId: turn.id }]),
    undefined,
  );
  assert.equal(followupBoundary({ id: topic.id }, [turn, human]), undefined);
});

test("Go to post anchors the first utterance and a later correction to their actual topic page", () => {
  const opening = line("one", 0, "Question", 0);
  const later = line("last", 0, "Correction", 1142000);
  for (const turn of [opening, later]) {
    const route = turnLocation("meeting", turn);
    assert.deepEqual(route, {
      kind: "thread",
      id: "topic-0",
      target: turn.threadId,
    });
    assert.ok(route);
    const query = replyPages(
      {
        call: async () => {
          throw Error("Unexpected request");
        },
      },
      route.id,
      route.target,
    );
    assert.deepEqual(query.initialPageParam, {
      around: { threadId: turn.threadId },
    });
  }
  for (const topicThreadId of ["", "meeting", "last"])
    assert.equal(
      turnLocation("meeting", { ...later, topicThreadId }),
      undefined,
    );
});

test("the original retains capture time and file imports only have offsets", () => {
  const recordedAt = new Date(2026, 11, 31, 10, 0, 0).toISOString();
  const postedAt = new Date(2026, 11, 31, 10, 44, 0).toISOString();
  assert.equal(recordingStart({ source: "mac", recordedAt }), recordedAt);
  assert.equal(wallTime(postedAt), "10:44 AM");
  assert.equal(recordingStart({ source: "file", recordedAt }), undefined);
  assert.equal(recordingStart({ source: "room" }), undefined);
  assert.equal(offset(1142000), "19:02");
});

test("topic names stay intact across branches and retain the existing numbering for untitled topics", () => {
  const title =
    "Renewal pricing, incentives and launch timing for the next quarter";
  const named = { ...line("first", 8, "Friday?", 130000), topicTitle: title };
  const unnamed = line("second", 23, "Invitation?", 200000);
  const later = line("third", 8, "Friday is tentative.", 1142000);
  assert.equal(topicLabel(named, 1), title);
  assert.equal(topicLabel(unnamed, 2), "Topic 2");
  assert.deepEqual(
    [...topicNames([named, unnamed, later])],
    [
      [8, title],
      [23, "Topic 2"],
    ],
  );
});

test("uncertain turns include their elapsed time and never use initials for an unknown voice", () => {
  assert.equal(
    unclearSpeech(167555),
    "Unclear speech · 02:47 · Some words may be missing",
  );
  const unknown = { id: "guest", name: "Unknown speaker" };
  assert.equal(unidentified(unknown), true);
  assert.deepEqual(restoreSpeaker(unknown), {});
  assert.equal(unidentified({ ...unknown, memberId: "confirmed" }), false);
});

test("the input meter clamps the device signal and goes flat on pause", () => {
  assert.equal(inputLevel(0, false), 0);
  assert.equal(inputLevel(Number.NaN, false), 0);
  assert.equal(inputLevel(-0.1, false), 0);
  assert.equal(inputLevel(0.5, false), 0.5);
  assert.equal(inputLevel(1.5, false), 1);
  assert.equal(inputLevel(1, true), 0);
});
