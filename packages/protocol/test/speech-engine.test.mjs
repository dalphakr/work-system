import assert from "node:assert/strict";
import test from "node:test";
import { align, lowConfidence, regions } from "../src/speech-alignment.ts";
import { CallEvidence } from "../src/speech-echo.ts";
import { prepareSpeech } from "../src/speech-engine.ts";
import { callAudio, filterBank, Speakers } from "../src/speech-features.ts";
import { organize } from "../src/speech-topics.ts";
import { transcriptionResult } from "../src/transcriptions.ts";

const tone = (hz = 260, ms = 1500) =>
  Int16Array.from({ length: ms * 16 }, (_, i) =>
    Math.round(12000 * Math.sin((i * hz * Math.PI) / 8000)),
  );
const native = (recognize) => ({ prepareSpeech: async () => true, recognize });
const turn = (startMs, speaker, text, duration = 2400) => ({
  startMs,
  endMs: startMs + duration,
  speaker,
  text,
});

test("bridge receives LE PCM only, text is bounded to the absolute clip and the caller owns its buffer", async () => {
  const pcm = tone();
  const original = pcm.slice();
  const calls = [];
  const bridge = native(async (input) => {
    calls.push(input);
    return [{ startMs: -50, endMs: 1700, text: "  I can't sign off.  " }];
  });
  const engine = await prepareSpeech({
    language: "en-US",
    native: bridge,
    source: "room",
  });
  const rows = await engine.recognize("mic", pcm, 23000, true);
  assert.equal(calls[0].language, "en-US");
  assert.equal(calls[0].final, true);
  const bytes = Buffer.from(calls[0].pcm, "base64");
  assert.equal(bytes.byteLength, pcm.byteLength);
  assert.equal(bytes.readInt16LE(60), pcm[30]);
  assert.deepEqual(pcm, original);
  assert.deepEqual(rows, [turn(23000, "s1", "I can't sign off.", 1500)]);
  assert.deepEqual(
    await engine.recognize("mic", new Int16Array(24000), 0, false),
    [],
  );
  assert.equal(calls.length, 1);
  await assert.rejects(
    engine.recognize("mic", new Int16Array(400001), 0, true),
    RangeError,
  );
  await assert.rejects(engine.recognize("app", pcm, 0, true), RangeError);
  engine.dispose();
  await assert.rejects(engine.organize(rows), { name: "AbortError" });
});

test("simultaneous tracks stay independent and only the call microphone is me", async () => {
  for (const source of ["mac", "call", "file", "room"]) {
    const engine = await prepareSpeech({
      source,
      language: "ko-KR",
      native: native(async ({ final }) => [
        { startMs: 0, endMs: 1500, text: final ? "Please wait." : "Can I go?" },
      ]),
    });
    const [first] = await engine.recognize("mic", tone(), 20, false);
    if (source === "call" || source === "mac") {
      const [second] = await engine.recognize("app", tone(920), 330, true);
      const { turns } = await engine.organize([second, first]);
      assert.deepEqual(
        turns.map((t) => t.speaker),
        ["me", "s1"],
      );
      assert.equal(turns[1].startMs, 330);
    } else assert.equal(first.speaker, "s1");
    engine.dispose();
  }
});

test("cancellation rejects late native output without releasing text", async () => {
  const stop = new AbortController();
  const bridge = native(async () => {
    stop.abort();
    return [{ startMs: 0, endMs: 1000, text: "Late words." }];
  });
  const options = {
    native: bridge,
    language: "en-US",
    source: "room",
    signal: stop.signal,
  };
  const engine = await prepareSpeech(options);
  await assert.rejects(engine.recognize("mic", tone(), 0, true), {
    name: "AbortError",
  });
  await assert.rejects(prepareSpeech(options), { name: "AbortError" });
});

test("failure to find either engine rejects instead of using a remote recognizer", async () => {
  await assert.rejects(
    prepareSpeech({
      language: "en-US",
      source: "room",
      native: { prepareSpeech: async () => false },
    }),
  );
});

test("speaker profiles bridge clips but are cleared between meetings", async () => {
  const segments = [
    { startMs: 0, endMs: 1500, text: "The estimate has changed." },
  ];
  const options = {
    source: "room",
    native: native(async () => segments),
    language: "en-US",
  };
  const first = await prepareSpeech(options);
  const rows = await Promise.all(
    [150, 800, 150].map((hz, i) =>
      first.recognize("mic", tone(hz), 2000 * i, true),
    ),
  );
  assert.deepEqual(
    rows.flat().map((t) => t.speaker),
    ["s1", "s2", "s1"],
  );
  // A final pass starts at speaker 1 even if the same voice had another
  // number during live recognition. Reset waits for the last pending clip.
  const last = first.recognize("mic", tone(800), 6000, false);
  await first.resetForFinal();
  assert.equal((await last)[0].speaker, "s2");
  assert.equal(
    (await first.recognize("mic", tone(800), 0, true))[0].speaker,
    "s1",
  );
  first.dispose();
  await assert.rejects(first.resetForFinal(), { name: "AbortError" });
  const next = await prepareSpeech(options);
  assert.equal(
    (await next.recognize("mic", tone(800), 0, true))[0].speaker,
    "s1",
  );
  next.dispose();
});

test("speaker observations with insufficient support cannot move a centroid", () => {
  const speakers = new Speakers();
  const vector = Float32Array.of(4, 0);
  assert.equal(speakers.identify(vector, false), "unknown");
  assert.equal(speakers.identify(vector, true), "s1");
  assert.equal(speakers.identify(Float32Array.of(0, 4), true), "s2");
  assert.equal(speakers.identify(Float32Array.of(2, 2), true), "unknown");
  assert.equal(speakers.identify(Float32Array.of(3, 0), false), "s1");
  speakers.clear();
  assert.equal(speakers.identify(vector, false), "unknown");
});

test("log Mel rows are finite and mean-centered per band", () => {
  const data = filterBank(Float32Array.from(tone(), (x) => x / 32768));
  assert.equal(data.length, 148 * 80);
  assert.ok(data.every(Number.isFinite));
  for (let i = 0; i < 80; i++) {
    let sum = 0;
    for (let j = i; j < data.length; j += 80) sum += data[j];
    assert.ok(Math.abs(sum / 148) < 0.00001);
  }
});

test("low headset bleed is gated only when another part of the clip establishes a louder voice", () => {
  const pcm = tone();
  pcm.fill(12, 0, 12000);
  const filtered = callAudio(pcm);
  assert.equal(filtered[100], 0);
  assert.equal(filtered[15000], pcm[15000]);
  assert.equal(pcm[100], 12);
  assert.equal(callAudio(new Int16Array(16000).fill(12))[100], 12);
});

test("a mixed collision yields one uncertain turn and no attributed duplicate", () => {
  const phrase = { text: "Before approval", startMs: 0, endMs: 2500 };
  const spans = [
    { startMs: 30, endMs: 1100, speaker: "s1" },
    { startMs: 1100, endMs: 2300, speaker: "unknown" },
    { startMs: 2300, endMs: 3100, speaker: "s2" },
  ];
  assert.deepEqual(align([phrase], spans, 15000, 3300, false), [
    { ...turn(15030, "unknown", "Before approval", 2470), uncertain: true },
  ]);
});

test("a word-aligned speaker change splits one recognition without rewriting it", () => {
  const input = {
    text: "Can I? No.",
    startMs: 0,
    endMs: 2400,
    tokens: [
      { text: "Can", startMs: 0, endMs: 550 },
      { text: " I?", startMs: 550, endMs: 1050 },
      { text: " No.", startMs: 1340, endMs: 2200 },
    ],
  };
  const spans = [
    { speaker: "s1", startMs: 10, endMs: 1110 },
    { speaker: "s2", startMs: 1300, endMs: 2290 },
  ];
  const rows = align([input], spans, 4000, 2400, false);
  assert.deepEqual(rows, [
    turn(4010, "s1", "Can I?", 1100),
    turn(5300, "s2", "No.", 990),
  ]);
  assert.equal(rows.map((t) => t.text).join(" "), input.text);
});

test("topic return, correction and original wording survive serialization", () => {
  const rows = [
    turn(130000, "s1", "Should we open on Tuesday?"),
    turn(
      138000,
      "s2",
      "The accessibility checks aren't done. Let's try Friday at three.",
    ),
    turn(155000, "s1", "I will share  the results by Thursday."),
    turn(494000, "s2", "Should we send the email on Friday?"),
    turn(506000, "s3", "I'll check the email first."),
    turn(
      1142000,
      "s2",
      "Back to the launch. Friday is tentative. Do not ship without approval.",
    ),
  ];
  const result = transcriptionResult.parse(organize(rows.toReversed()));
  assert.deepEqual(
    result.turns.map((t) => t.topic),
    [0, 0, 0, 1, 1, 0],
  );
  assert.deepEqual(
    result.turns.map((t) => t.text),
    rows.map((t) => t.text),
  );
  assert.equal(result.turns[2].body, "I will share the results by Thursday.");
  assert.equal(
    result.title,
    [result.turns[0].topicTitle, result.turns[3].topicTitle].join(", "),
  );
  assert.deepEqual(organize([]).turns, []);
});

test("join short continuations, preserve distinct answers, and suppress synchronized echoes", () => {
  const rows = [
    turn(0, "s1", "I will", 700),
    turn(760, "s1", "check.", 700),
    turn(1700, "s1", "Ready?", 900),
    turn(2660, "s1", "No.", 500),
    turn(3500, "me", "Wait until approval."),
    turn(3570, "s1", "Wait until approval."),
    turn(6500, "s1", "Wait until approval."),
  ];
  const result = organize(rows);
  assert.deepEqual(
    result.turns.map((t) => t.text),
    [
      "I will check.",
      "Ready?",
      "No.",
      "Wait until approval.",
      "Wait until approval.",
    ],
  );
  assert.equal(rows[0].text, "I will");
  assert.equal(result.turns[3].speaker, "s1");
});

test("language detection uses separate clean utterances without slicing a collision", () => {
  const clean = [
    turn(30, "s1", "A", 3000),
    turn(3800, "s2", "B", 5350),
    turn(9690, "s1", "C", 2800),
  ];
  const final = regions(clean, 13000, true);
  assert.equal(final.length, 3);
  for (const [i, range] of final.entries()) {
    assert.ok(
      range.startMs <= clean[i].startMs && range.endMs >= clean[i].endMs,
    );
    if (i > 0) assert.ok(range.startMs >= final[i - 1].endMs);
  }
  assert.equal(regions(clean, 13000, false).length, 1);
  assert.equal(
    regions(
      [turn(0, "s1", "A"), turn(2400, "unknown", "B"), turn(4800, "s2", "C")],
      7200,
      true,
    ).length,
    1,
  );
  assert.equal(
    regions([turn(0, "me", "A"), turn(6500, "me", "B")], 9000, true).length,
    1,
  );
});

test("a short low-evidence answer is never confidently attributed, even to the call microphone", () => {
  const answer = [{ startMs: 0, endMs: 1350, text: "I disagree." }];
  for (const local of [true, false]) {
    const [row] = align(
      answer,
      [{ startMs: 130, endMs: 980, speaker: local ? "me" : "s1" }],
      0,
      2000,
      local,
    );
    assert.equal(row.speaker, "unknown");
    assert.equal(row.uncertain, true);
    assert.equal(row.text, answer[0].text);
  }
});

test("word uncertainty keeps strong anonymous voice evidence but never links a personal account", () => {
  const phrases = [
    { startMs: 0, endMs: 3500, text: "Wait until Friday.", uncertain: true },
  ];
  const voice = { startMs: 80, endMs: 3400, speaker: "s2" };
  const [stable] = align(phrases, [voice], 0, 4000, false);
  assert.equal(stable.speaker, "s2");
  assert.equal(stable.uncertain, true);
  assert.equal(organize([stable]).title, "Meeting transcript");
  for (const [local, spans] of [
    [true, [{ ...voice, speaker: "me" }]],
    [false, [{ ...voice, endMs: 1900 }]],
    [
      false,
      [
        { ...voice, endMs: 2900 },
        { startMs: 2910, endMs: 3300, speaker: "unknown" },
      ],
    ],
  ]) {
    const [line] = align(phrases, spans, 0, 4000, local);
    assert.equal(line.speaker, "unknown");
    assert.equal(line.uncertain, true);
  }
});

test("weak onsets, low overall likelihood and several weak tokens require review", () => {
  const segment = {
    t0: 0,
    t1: 3100,
    avgLogprob: -0.5,
    tokens: [
      { text: "Before", p: 0.88 },
      { text: " noon", p: 0.85 },
    ],
  };
  assert.equal(lowConfidence(segment), false);
  assert.equal(lowConfidence({ ...segment, avgLogprob: -0.79 }), true);
  assert.equal(
    lowConfidence({
      ...segment,
      tokens: [{ text: "Not", p: 0.16 }, ...segment.tokens],
    }),
    true,
  );
  assert.equal(
    lowConfidence({
      ...segment,
      tokens: [
        ...segment.tokens,
        { text: " on", p: 0.29 },
        { text: " Friday", p: 0.32 },
      ],
    }),
    true,
  );
});

function modulated(seed, ms = 4000) {
  let n = seed;
  return tone(250, ms).map((sample, i) => {
    if (i % 320 === 0) n = (n * 16807) % 2147483647;
    return Math.round(sample * (0.03 + (n % 1000) / 1000));
  });
}

test("a delayed microphone echo with a different segment boundary is removed only with matching audio", async () => {
  const message = "The figures in the workbook are still provisional.";
  const source = modulated(291);
  const responder = modulated(82);
  const bridge = native(async ({ pcm }) => [
    {
      startMs: 0,
      endMs: Buffer.from(pcm, "base64").length / 32,
      text: message,
    },
  ]);
  const engine = await prepareSpeech({
    source: "call",
    language: "en-US",
    native: bridge,
  });
  const [app] = await engine.recognize("app", source, 0, true);
  const echo = source.subarray(0, 32000).map((x) => Math.round(x / 3));
  const [mic] = await engine.recognize("mic", echo, 450, true);
  const [reply] = await engine.recognize(
    "mic",
    responder.subarray(0, 32000),
    450,
    true,
  );
  const [independent] = await engine.recognize("mic", responder, 80, true);
  assert.equal((await engine.organize([independent, app])).turns.length, 2);
  const result = await engine.organize([mic, app]);
  assert.equal(result.turns.length, 1);
  assert.equal(result.turns[0].speaker, app.speaker);
  assert.equal((await engine.organize([reply, app])).turns.length, 2);
  assert.equal(
    (await engine.organize([app, { ...mic, startMs: 4200, endMs: 6200 }])).turns
      .length,
    2,
  );
  assert.deepEqual(Object.keys(app).sort(), [
    "endMs",
    "speaker",
    "startMs",
    "text",
  ]);
  engine.dispose();
});

test("a contained suffix needs acoustic support, while a new value and a real repeat stay separate", async () => {
  const full =
    "I will review the results and share them with the team on Friday.";
  const suffix = "and share them with the team on Friday.";
  const answers = [
    full,
    suffix,
    suffix,
    suffix.replace("Friday", "Tuesday"),
    suffix,
  ];
  const bridge = native(async ({ pcm }) => [
    {
      startMs: 0,
      endMs: Buffer.from(pcm, "base64").length / 32,
      text: answers.shift(),
    },
  ]);
  const engine = await prepareSpeech({
    source: "mac",
    language: "en-US",
    native: bridge,
  });
  const speech = modulated(17);
  const tail = speech.subarray(32000);
  const [remote] = await engine.recognize("app", speech, 0, true);
  const [partial] = await engine.recognize("mic", tail, 2440, true);
  const [different] = await engine.recognize(
    "mic",
    modulated(911, 2000),
    2440,
    true,
  );
  const [correction] = await engine.recognize("mic", tail, 2440, true);
  const [later] = await engine.recognize("mic", tail, 4440, true);
  const result = await engine.organize([remote, partial, later]);
  assert.deepEqual(
    result.turns.map((t) => t.text),
    [full, suffix],
  );
  for (const real of [different, correction])
    assert.equal((await engine.organize([remote, real])).turns.length, 2);
  engine.dispose();
});

test("multiple decoder segments can explain one delayed copy without consuming another answer", async () => {
  const source = modulated(112);
  const first = "I can send a draft of the document";
  const last = "before the next meeting.";
  const full = `${first} ${last}`;
  let pass = 0;
  const bridge = native(async () =>
    pass++ === 0
      ? [
          { startMs: 0, endMs: 2000, text: first },
          { startMs: 2000, endMs: 4000, text: last },
        ]
      : [{ startMs: 0, endMs: 4000, text: full }],
  );
  const engine = await prepareSpeech({
    source: "call",
    language: "en-US",
    native: bridge,
  });
  const app = await engine.recognize("app", source, 700, true);
  const overlay = await engine.recognize(
    "mic",
    source.map((x) => Math.round(x * 0.25)),
    1060,
    true,
  );
  const repeated = await engine.recognize("mic", source, 6000, true);
  const result = await engine.organize([...app, ...overlay, ...repeated]);
  assert.deepEqual(
    result.turns.map((t) => t.text),
    [full, full],
  );
  assert.deepEqual(
    result.turns.map((t) => t.startMs),
    [700, 6000],
  );
  engine.dispose();
});

test("labels come from reliable speech and repeat across the branch after a correction", () => {
  const rows = [
    turn(1000, "s1", "Um, what about the travel budget?"),
    turn(4000, "s2", "I can check the travel budget."),
    turn(56000, "s3", "The parking permits need a review."),
    turn(61000, "s1", "I'll check the parking permits."),
    turn(180000, "s1", "Back to the travel budget. We have no approval yet."),
  ];
  const result = transcriptionResult.parse(organize(rows));
  assert.deepEqual(
    result.turns.map((t) => t.topicTitle),
    [
      "travel budget",
      "travel budget",
      "parking permits",
      "parking permits",
      "travel budget",
    ],
  );
  assert.deepEqual(
    result.turns.map((t) => t.text),
    rows.map((t) => t.text),
  );
});

test("Korean particles and filler words are excluded from short local labels", () => {
  // A filler, a two-word request, an attached object particle and a polite ending.
  const phrase = "\uace0\uac1d \uc0c1\ub2f4";
  const text = `\uc74c, ${phrase}\uc744 \ubd80\ud0c1\ub4dc\ub9bd\ub2c8\ub2e4.`;
  const result = organize([
    turn(0, "s1", text),
    turn(3000, "s2", "Could we discuss it now?"),
  ]);
  assert.deepEqual(
    result.turns.map((t) => t.topicTitle),
    [phrase, phrase],
  );
  assert.equal(result.turns[0].text, text);
});

test("topic labels avoid invented action, uncertainty and unsupported filler-only text", () => {
  for (const text of [
    "Hmm. Uh, yes.",
    "I don't think so.",
    "I can't ship it tomorrow.",
  ]) {
    assert.equal(
      organize([turn(0, "s1", text)]).turns[0].topicTitle,
      undefined,
    );
  }
  const risky = {
    ...turn(1000, "unknown", "Signed approval."),
    uncertain: true,
  };
  assert.equal(organize([risky]).turns[0].topicTitle, undefined);
  const result = organize([
    risky,
    turn(4000, "s1", "We do not approve the purchase request."),
  ]);
  assert.equal(result.turns[0].topicTitle, "purchase request");
  assert.equal(result.turns[1].topicTitle, "purchase request");
});

test("long possible labels stay bounded, contiguous, and in the speaker's words", () => {
  const text =
    "Well, our consolidated international administrative project documentation policy needs attention.";
  const label = organize([turn(100, "s1", text)]).turns[0].topicTitle;
  assert.ok(label && label.length <= 34 && label.split(" ").length <= 4);
  assert.ok(text.includes(label));
});

test("the recording title uses a repeated subject instead of a leading filler or an unfinished phrase", () => {
  const first =
    "So, um, it is actually much easier to see our team except for one thing. ".repeat(
      2,
    );
  const result = organize([
    turn(0, "s1", first),
    turn(5000, "s2", "Can we keep the notes in a ledger?"),
    turn(8500, "s1", "I can put them into the ledger."),
  ]);
  assert.equal(result.title, "ledger");
  assert.ok(result.turns.every((row) => row.topicTitle === result.title));
  assert.equal(result.turns[0].text, first.trim());
});

test("a recording uses at most three distinct complete topic labels in original order", () => {
  const labels = [
    "energy costs",
    "research permits",
    "volunteer training",
    "summer exhibitions",
  ];
  const rows = labels.map((label, i) =>
    turn(i * 90000, "s1", `What about the ${label}?`),
  );
  const result = organize(rows);
  assert.deepEqual(
    result.turns.map((r) => r.topicTitle),
    labels,
  );
  assert.equal(
    result.title,
    "energy costs, research permits, volunteer training",
  );
  const long = organize(
    [
      "International equipment logistics",
      "Conference scheduling policies",
      "Emergency transportation network",
    ].map((text, i) => turn(i * 90000, "s2", text)),
  );
  assert.ok(long.title.length <= 80);
  assert.equal(
    long.title,
    long.turns
      .slice(0, 2)
      .map((r) => r.topicTitle)
      .join(", "),
  );
});

test("silence, filler and uncertain words cannot supply a speculative recording title", () => {
  assert.equal(organize([]).title, "Meeting transcript");
  assert.equal(
    organize([
      turn(0, "s1", "Oh, yeah."),
      { ...turn(4300, "unknown", "Budget approved."), uncertain: true },
    ]).title,
    "Meeting transcript",
  );
});

test("only the posted body drops an opening hesitation before a longer phrase", () => {
  const question =
    "\ud654\uc694\uc77c \uc624\uc804\uc5d0 \uc5f4\uba74 \uc5b4\ub5a8\uae4c\uc694?";
  for (const [raw, expected] of [
    ["Um, uh, can we wait?", "Can we wait?"],
    ["Um uh can we wait?", "Can we wait?"],
    ["Umm…  I can't promise it by 4.", "I can't promise it by 4."],
    ["Uh, iOS version 26 is installed.", "iOS version 26 is installed."],
    [`\uc74c, ${question}`, question],
  ]) {
    const original = turn(7600, "s2", raw);
    const {
      turns: [out],
    } = transcriptionResult.parse(organize([original]));
    assert.equal(out.body, expected);
    assert.equal(out.text, raw);
    assert.equal(original.text, raw);
    assert.equal(out.startMs, 7600);
    assert.equal(out.endMs, 10000);
  }
});

test("preserve answers, corrections, uncertain speech, and words that resemble fillers", () => {
  for (const text of [
    "Um.",
    "Uh?",
    "Um, uh.",
    "Uh-huh, I'll check.",
    "Hmm, perhaps.",
    "Um, wait?",
    "Yes.",
    "No, I meant Monday.",
    "Um, no, that's wrong.",
    "Uh, yes, I agree.",
    "Um, I meant the other file.",
    "Are we ready?",
    "Can we, um, wait?",
    "I, I didn't promise that.",
    "Umberto can attend.",
    "\uc74c",
    "\ub124, \ub9de\uc544\uc694.",
    "\uc74c, \uc544\ub2c8\uc694.",
  ]) {
    const [out] = organize([turn(0, "s1", text)]).turns;
    assert.equal(out.text, text);
    assert.equal(out.body, undefined, text);
  }
  const raw = {
    ...turn(0, "unknown", "Um, uh, can we wait?"),
    uncertain: true,
  };
  const [out] = organize([raw]).turns;
  assert.equal(out.text, raw.text);
  assert.equal(out.body, undefined);
});

// Deterministic level changes model a quiet copy arriving before playout.
// Two near bursts include a genuine interruption inside the app sentence.
function microphoneTrial({
  shift = 9,
  other = false,
  skipReply = false,
  invert = false,
  movedNegative = false,
  unsupported = false,
  quietReply = false,
  brief = false,
  number = false,
  clear = false,
  partial = false,
} = {}) {
  const echoes = new CallEvidence();
  const frames = 410;
  const mic = new Int16Array(frames * 320),
    app = new Int16Array(frames * 320);
  let seed = 49;
  const sample = () => {
    seed = (seed * 16807) % 2147483647;
    return 2 ** (1 + (seed % 4));
  };
  for (let i = 0; i < frames; i++) {
    const level = sample();
    mic.fill(level, i * 320, (i + 1) * 320);
    const j = i + shift;
    if (j >= 0 && j < frames)
      app.fill((other ? sample() : level) * 80, j * 320, (j + 1) * 320);
  }
  for (const frame of [8, 153]) mic.fill(300, frame * 320, (frame + 13) * 320);
  const explanation =
    "We may need extra time for the new equipment inspection and follow-up work.";
  const remote = [turn(500, "s1", explanation, 6900)];
  const original = [
    { ...turn(100, "unknown", "I cannot agree.", 400), uncertain: true },
    {
      ...turn(
        500,
        "unknown",
        number ? `I need 15 minutes. ${explanation}` : explanation,
        6800,
      ),
      uncertain: !clear,
    },
  ];
  const answer = [
    {
      ...turn(
        120,
        "unknown",
        invert || movedNegative ? "I agree." : "I can't agree.",
        400,
      ),
      uncertain: true,
    },
    {
      ...turn(
        3000,
        "unknown",
        movedNegative ? "Don't wait." : "Please wait.",
        400,
      ),
      uncertain: true,
    },
  ];
  if (unsupported)
    answer.push({
      ...turn(5900, "unknown", "It is ready.", 500),
      uncertain: true,
    });
  if (quietReply || brief) {
    original[1].endMs = 6500;
    original.push({
      ...turn(6500, "unknown", brief ? "Agreed." : "That sounds good.", 800),
      uncertain: true,
    });
    // The whole interval still correlates strongly when the tail does not.
    if (quietReply) mic.fill(6, 6500 * 16, 7300 * 16);
  }
  const before = mic.slice();
  const pass = echoes.observe("mic", mic, 0, original);
  assert.deepEqual(mic, before);
  if (pass) pass.submit(skipReply ? answer.slice(0, 1) : answer);
  echoes.observe("app", app, 0, remote);
  const input = partial ? original : [...original, ...remote];
  return { pass: !!pass, rows: echoes.filter(input), original, remote, answer };
}

test("a corroborated quieter copy can lead or lag the app while the near interruption survives", () => {
  for (const shift of [-7, 5, 13]) {
    const { pass, rows, answer, remote } = microphoneTrial({ shift });
    assert.ok(pass);
    assert.deepEqual(rows, [answer[0], remote[0], answer[1]]);
  }
});

test("reject a second pass with unrelated audio, missing evidence, lost polarity or a missing interruption", () => {
  for (const flag of [
    "other",
    "partial",
    "invert",
    "movedNegative",
    "skipReply",
    "unsupported",
    "quietReply",
    "brief",
  ]) {
    const { pass, rows, original } = microphoneTrial({ [flag]: true });
    assert.ok(pass);
    for (const row of original) assert.ok(rows.includes(row), flag);
  }
  for (const flag of ["number", "clear"]) {
    const { pass, rows, original } = microphoneTrial({ [flag]: true });
    assert.equal(pass, false);
    for (const row of original) assert.ok(rows.includes(row), flag);
  }
});

test("similar wording does not remove quantities, corrections or changed negation", () => {
  const phrase =
    "The workshop uses the reserved rehearsal space with the entire group.";
  for (const modifier of [
    "not ",
    "12 ",
    "three ",
    "never ",
    "fifteen ",
    "red ",
    "uses ",
  ]) {
    const echoes = new CallEvidence();
    const signal = modulated(99);
    const a = turn(300, "s1", phrase, 4000);
    const b = turn(
      480,
      "me",
      phrase.replace("the reserved", `${modifier}the reserved`),
      4000,
    );
    echoes.observe("app", signal, 300, [a]);
    echoes.observe(
      "mic",
      signal.map((n) => Math.round(n / 8)),
      480,
      [b],
    );
    assert.deepEqual(echoes.filter([a, b]), [a, b]);
  }
});

test("the same acoustic envelope does not erase numeric signs or different amounts", () => {
  for (const [original, correction] of [
    ["Allow 1.5 hours for the fixtures.", "Allow 1-5 hours for the fixtures."],
    ["Set the total at 500 this time.", "Set the total at -500 this time."],
    [
      "We have fifteen seats for this class.",
      "We have fifty seats for this class.",
    ],
    [
      "\uc2dc\uc791 \uc2dc\uac04\uc740 \ub450 \uc2dc\ub85c \uc815\ud588\uc5b4\uc694.",
      "\uc2dc\uc791 \uc2dc\uac04\uc740 \uc138 \uc2dc\ub85c \uc815\ud588\uc5b4\uc694.",
    ],
  ]) {
    const echoes = new CallEvidence();
    const app = modulated(149);
    const a = turn(350, "s1", original, 3700);
    const b = turn(150, "me", correction, 3700);
    echoes.observe(
      "mic",
      app.map((n) => Math.round(n / 12)),
      b.startMs,
      [b],
    );
    echoes.observe("app", app, a.startMs, [a]);
    assert.deepEqual(echoes.filter([a, b]), [b, a]);
  }
});

function discussion(statements) {
  const times = [0, 6800, 14700, 27300, 34000, 41100, 49000];
  return organize(
    statements.map((text, i) =>
      turn(times[i], i % 2 ? "s2" : "s1", text, 3200),
    ),
  ).turns;
}

test("repeated subject pairs survive Korean case particles across a short topic change", () => {
  // Meeting times and reservation changes, with accusative and topic particles.
  const labels = ["\ud68c\uc758 \uc2dc\uac04", "\uc608\uc57d \ubcc0\uacbd"];
  const rows = discussion([
    `\uc624\ub298 ${labels[0]}\uc744 \uc815\ud560\uae4c\uc694?`,
    "\uc810\uc2ec \uc774\ud6c4\uac00 \uc88b\uc544\uc694.",
    `${labels[0]}\uc740 \ub0b4\uc77c\uae4c\uc9c0 \uacf5\uc720\ud560\uac8c\uc694.`,
    `${labels[1]}\ub3c4 \uac00\ub2a5\ud560\uae4c\uc694?`,
    `${labels[1]}\uc744 \uc694\uccad\ud588\uc5b4\uc694.`,
    "\ub2f5\uc7a5\uc774 \uc624\uba74 \uc5f0\ub77d\ud560\uac8c\uc694.",
    `\uc544\uae4c \ub9d0\ud588\ub358 ${labels[0]}\uc744 \uc7a0\uae50 \ubbf8\ub8f0\uac8c\uc694. \ucc38\uc11d \uc778\uc6d0\uc774 \ub298\uc5c8\uc5b4\uc694.`,
  ]);
  assert.deepEqual(
    rows.map((t) => t.topic),
    [0, 0, 0, 1, 1, 1, 0],
  );
  assert.equal(rows[0].topicTitle, rows.at(-1).topicTitle);
});

test("a recurring English phrase can return across inflections but one shared word does not", () => {
  const start = [
    "We should confirm the membership policies.",
    "Please check the full cost first.",
    "The membership policy is due for a review.",
    "What about the outdoor seating plan?",
    "The seating plan needs more shade.",
    "I can ask the architect.",
  ];
  const recalled = discussion([
    ...start,
    "Back to the membership policies, let's put the change on hold while legal gets back to us.",
  ]);
  assert.deepEqual(
    recalled.map((t) => t.topic),
    [0, 0, 0, 1, 1, 1, 0],
  );
  for (const last of [
    "Membership.",
    "The seating plan also depends on membership.",
    "Shade matters for the membership area.",
    "The membership policy is due for a review alongside our seating plan.",
  ]) {
    assert.deepEqual(
      discussion([...start, last]).map((t) => t.topic),
      [0, 0, 0, 1, 1, 1, 1],
    );
  }
});
