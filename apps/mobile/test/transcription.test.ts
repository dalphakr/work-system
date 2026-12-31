import assert from "node:assert/strict";
import test from "node:test";
import { conversationThread } from "@work-system/protocol/conversations";
import {
  type TranscriptTurn,
  transcriptionCommands,
} from "@work-system/protocol/transcriptions";
import { draft } from "../src/drafts.ts";
import { canEdit } from "../src/message-menu.ts";
import {
  mayPublish,
  readableBranch,
  restrictDraft,
} from "../src/private-threads.ts";
import {
  canTranscribe,
  duration,
  exchange,
  fitSpeech,
  inputLevel,
  offset,
  recordingSpan,
  recordingStart,
  restoreSpeaker,
  spokenTime,
  topicLabel,
  topicNames,
  transcriptMatches,
  unclearSpeech,
  unidentified,
  wallTime,
} from "../src/transcription.ts";

const speaker = { id: "unknown", name: "Speaker 1" };
function line(
  id: string,
  topic: number,
  text: string,
  startMs: number,
): TranscriptTurn {
  return {
    id,
    threadId: id,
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

test("the preview retains only the last exchange, replacing tentative words without duplicating a speaker", () => {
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

test("speech times are relative to capture start, never to posting or an imported file's timestamp", () => {
  const recordedAt = new Date(2026, 11, 31, 10, 0, 0).toISOString();
  const postedAt = new Date(2026, 11, 31, 10, 44, 0).toISOString();
  const meeting = { recordedAt, durationMs: 1180000, source: "mac" } as const;
  assert.equal(recordingStart(meeting), recordedAt);
  assert.equal(spokenTime(meeting, 1142000), "10:19 AM");
  assert.equal(wallTime(postedAt), "10:44 AM");
  assert.equal(recordingSpan(meeting), "10:00–10:19 AM");
  const imported = { ...meeting, source: "file" } as const;
  assert.equal(recordingStart(imported), undefined);
  assert.equal(spokenTime(imported, 1142000), "19:02");
  assert.equal(recordingSpan(imported), "19 min 40 s");
  assert.equal(spokenTime({ source: "room" }, 1142000), "19:02");
  const noon = {
    ...meeting,
    recordedAt: new Date(2026, 11, 31, 11, 55, 0).toISOString(),
  };
  assert.equal(recordingSpan(noon), "11:55 AM–12:14 PM");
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
