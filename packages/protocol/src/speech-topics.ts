import { overlap, type SpeechTurn } from "./speech-alignment.ts";
import type { CallEvidence } from "./speech-echo.ts";
import type { TranscriptionResult } from "./transcriptions.ts";

function key(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function combine(input: SpeechTurn[], echoes?: CallEvidence) {
  const ordered =
    echoes?.filter(input) ?? [...input].sort((a, b) => a.startMs - b.startMs);
  const turns: SpeechTurn[] = [];
  for (const row of ordered) {
    const text = row.text.trim();
    if (!text) continue;
    const turn = { ...row, text };
    // Only suppress repeated recognition at the same time. An intentional
    // repetition later in the recording is still an independent observation.
    let duplicate = false;
    for (let i = turns.length - 1; i >= 0; i--) {
      const prior = turns[i];
      if (!prior) continue;
      if (turn.startMs - prior.startMs > 1200) break;
      const common = overlap(prior, turn);
      if (
        common <
        0.75 * Math.max(prior.endMs - prior.startMs, turn.endMs - turn.startMs)
      )
        continue;
      const phrase = key(text);
      if (!phrase || key(prior.text) !== phrase) continue;
      // The call pass already checked its activity observations. A matching
      // string cannot override independent audio from another participant.
      if (
        echoes &&
        (prior.speaker !== turn.speaker || prior.speaker === "unknown")
      )
        continue;
      const echo =
        phrase.length >= 5 &&
        (prior.speaker === "me") !== (turn.speaker === "me");
      if (!echo && prior.speaker !== turn.speaker) continue;
      if (echo && prior.speaker === "me") turns[i] = turn;
      duplicate = true;
      break;
    }
    if (duplicate) continue;
    const prev = turns.at(-1);
    if (
      prev &&
      prev.speaker === turn.speaker &&
      !prev.uncertain &&
      !turn.uncertain &&
      turn.startMs - prev.endMs <= 420 &&
      turn.startMs >= prev.endMs - 80 &&
      prev.text.length + turn.text.length < 1000 &&
      turn.endMs - prev.startMs <= 27000 &&
      !/[.?!。！？]$/u.test(prev.text)
    ) {
      prev.text += ` ${text}`;
      prev.endMs = turn.endMs;
    } else turns.push(turn);
  }
  return turns.sort((a, b) => a.startMs - b.startMs);
}

// Favor repeated words and stems, including scripts without word separators.
// Score each branch against its most relevant utterance so a long side
// discussion cannot drown out an earlier proposal.
function features(text: string) {
  const out = new Set<string>();
  for (const word of text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
    // Recurring question frames and discourse markers do not establish
    // that a speaker has returned to a previous subject.
    if (breaks.has(word) || filler.test(word) || cue.test(word)) continue;
    out.add(`=${word}`);
    out.add(`^${word.slice(0, 3)}`);
    for (let i = 0; i + 3 <= word.length; i++) out.add(word.slice(i, i + 3));
  }
  return out;
}

// Title candidates already strip Korean case particles. Match common
// English noun inflections here only. Displayed words always come from ASR.
function subjectPairs(phrases: Map<string, number>) {
  const pairs = new Set<string>();
  for (const phrase of phrases.keys()) {
    const words = phrase.normalize("NFKC").toLowerCase().split(" ");
    if (words.length !== 2) continue;
    pairs.add(
      words
        .map((w) =>
          w
            .replace(/^([a-z]{3,})ies$/u, "$1y")
            .replace(/(ch|sh|x|ss)es$/u, "$1")
            .replace(/^([a-z]{3,}[^isu])s$/u, "$1"),
        )
        .join(" "),
    );
  }
  return pairs;
}

function topics(turns: SpeechTurn[], labels: Map<string, number>[]) {
  const rows = turns.map((t) => features(t.uncertain ? "" : t.text));
  const counts = new Map<string, number>();
  for (const row of rows)
    for (const k of row) counts.set(k, (counts.get(k) ?? 0) + 1);
  const weight = (k: string) =>
    Math.log1p(rows.length / (counts.get(k) ?? 1)) ** 2;
  const norm = rows.map(
    (row) => Math.sqrt([...row].reduce((sum, k) => sum + weight(k), 0)) || 1,
  );
  const index = new Map<string, number[]>();
  const result: number[] = [];
  const mentions = new Map<string, { topic: number; count: number }>();
  let current = 0,
    highest = 0,
    started = turns[0]?.startMs ?? 0;
  for (const [i, row] of rows.entries()) {
    const turn = turns[i],
      prev = turns[i - 1];
    if (!turn) break;
    const pairs = subjectPairs(labels[i] ?? new Map<string, number>());
    // Multiple mentions in one branch are stronger than a shared noun
    // or several trigrams from a single word. Never infer a return from
    // phrases that also occurred in another branch.
    const references = new Set<number>();
    for (const pair of pairs) {
      const seen = mentions.get(pair);
      if (seen && seen.count >= 2) references.add(seen.topic);
    }
    const matches = new Map<number, number>();
    for (const k of row) {
      const occurrences = index.get(k) ?? [];
      for (const j of occurrences) {
        const score = weight(k) / ((norm[i] ?? 1) * (norm[j] ?? 1));
        matches.set(j, (matches.get(j) ?? 0) + score);
      }
      occurrences.push(i);
      if (occurrences.length > 32) occurrences.shift();
      index.set(k, occurrences);
    }
    if (prev && row.size) {
      const scores = new Map<number, number>();
      for (const [j, score] of matches) {
        const topic = result[j] ?? 0;
        scores.set(topic, Math.max(scores.get(topic) ?? 0, score));
      }
      const [best, similarity] = [...scores].sort((a, b) => b[1] - a[1])[0] ?? [
        current,
        0,
      ];
      const cohesion = scores.get(current) ?? 0;
      const gap = turn.startMs - prev.endMs;
      const age = turn.startMs - started;
      const response = /[?？]$/u.test(prev.text) && gap < 15000;
      const question = /[?？]$/u.test(turn.text);
      const pause = gap >= 22000 || (question && gap >= 4500 && age >= 18000);
      // A later clarification can revisit a date or name repeated in
      // another branch. Prefer the earlier introduction by the same voice
      // when a long pause separates the clarification from both branches.
      const recalled = new Set<number>();
      if (gap >= 60000 && turn.speaker !== "unknown") {
        for (const k of row) {
          if (!k.startsWith("^") || k.length < 4) continue;
          const first = index.get(k)?.[0];
          if (
            first === undefined ||
            first === i ||
            turns[first]?.speaker !== turn.speaker
          )
            continue;
          const topic = result[first];
          if (topic !== undefined && topic !== current) recalled.add(topic);
        }
      }
      const [earlier] = recalled;
      const [subject] = references;
      const sharedWords = new Set<string>();
      for (const k of row) {
        if (
          k.startsWith("^") &&
          index.get(k)?.some((j) => j < i && result[j] === best)
        )
          sharedWords.add(k);
      }
      if (
        !response &&
        references.size === 1 &&
        subject !== undefined &&
        subject >= 0
      ) {
        if (current !== subject) started = turn.startMs;
        current = subject;
      } else if (
        !response &&
        earlier !== undefined &&
        recalled.size === 1 &&
        cohesion < 0.14
      ) {
        current = earlier;
        started = turn.startMs;
      } else if (
        !response &&
        !references.size &&
        best !== current &&
        sharedWords.size >= 2 &&
        similarity > cohesion + 0.17
      ) {
        current = best;
        started = turn.startMs;
      } else if (
        !response &&
        cohesion < (gap >= 60000 && question ? 0.42 : 0.14) &&
        (pause || (age > 60000 && (question || gap >= 1500)))
      ) {
        current = ++highest;
        started = turn.startMs;
      }
    }
    result.push(current);
    for (const pair of pairs) {
      const seen = mentions.get(pair);
      if (!seen) mentions.set(pair, { topic: current, count: 1 });
      else if (seen.topic === current) seen.count++;
      else seen.topic = -1;
    }
  }
  return result;
}

// Candidates are contiguous extracts, never generated decisions. Treat
// function words, fillers and sentence boundaries as phrase boundaries.
const breaks = new Set(
  `
  a about actually after again ahead all also am an and any anyway are as at
  back basically be because been before being but by can could did discuss
  discussing do does doing done even everything first for from get go going gonna had
  has have here how i if in into is it just know let like look lot may me might
  more most mostly much my need never no not now of off oh ok okay on only or
  our out please really regarding right said say see should so some still
  such sure than that the their them then there these they think this those
  to today tomorrow too try uh uh-huh um want was we well were what when
  where which who why will with would yeah yes yesterday you your
  above across against although among around aside below beside besides
  between beyond despite during except excluding including inside
  instead near nor outside over past per plus since through throughout
  toward towards under unless until upon via whereas whether while within
  without yet
`
    .trim()
    .split(/\s+/),
);
// Avoid promoting a verb after a subject or a negative to a topic title.
const predicate =
  /^(?:i|we|they|you|not|never|to|should|would|could|can|will|must|please|let|let['’]s|.*n['’]t|.*['’]ll)$/iu;

// Korean discourse markers, connective and polite endings, and final case
// particles. Keep at least two syllables when removing an attached particle.
const filler =
  /^(?:\uc74c+|\uc5b4+|\uc544+|\uadf8+|\ub124+|\uc608+|\uadf8\ub7fc|\uadf8\ub798\uc11c|\uadf8\ub7ec\uba74|\uc774\uc81c|\uc544\uae4c|\uc81c\uac00|\uc800\ud76c|\uc6b0\ub9ac|\uba3c\uc800|\uc544\uc9c1|\uc9c4\uc9dc|\uad00\ub828|\uadf8\ub9ac\uace0|\uadfc\ub370|\uadf8\ub7f0\ub370|\ud558\uc9c0\ub9cc|\uc624\ub298\uc740|\uadf8\ub0e5|\uc57d\uac04|\uc77c\ub2e8|\uc9c0\uae08|\uc815\ub9d0|\uc774\uac70|\uc800\ub294|\ud639\uc2dc|\uc808\ub300|\uc598\uae30|\uc774\uc57c\uae30)$/u;
const ending =
  /(?:\uae4c\uc694|\uc2b5\ub2c8\ub2e4|\uc138\uc694|\ud588\uc5b4\uc694|\ud574\uc694|\uc8e0|\ub294\ub370|\ud558\uba74|\ud55c\ud14c|\ud558\uace0|\ud558\ub294|\ud558\uc9c0|\ub098\uc694|\uc608\uc694|\uc694)$/u;
const particle =
  /^(\p{Script=Hangul}{2,}?)(?:\ubd80\ud130|\uae4c\uc9c0|\uc5d0\uc11c|\uc5d0\ub294|\uc73c\ub85c|\uc740|\ub294|\uc774|\uac00|\uc744|\ub97c|\ub3c4|\uc5d0|\uc758|\uc640|\uacfc|\ub85c)$/u;
const cue =
  /^(?:about|regarding|concerning|discuss|discussing|\uad00\ub828|\uad00\ud55c|\uc598\uae30.*|\uc774\uc57c\uae30.*)$/iu;

function candidates(text: string) {
  const found = new Map<string, number>();
  const words = Array.from(
    text.matchAll(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu),
  );
  let run: string[] = [];
  for (const [i, match] of words.entries()) {
    const token = match[0],
      word = token.toLowerCase();
    const prev = words[i - 1];
    if (prev && text.slice(prev.index + prev[0].length, match.index).trim())
      run = [];
    if (
      token.length < 2 ||
      !/\p{L}/u.test(word) ||
      breaks.has(word) ||
      cue.test(word) ||
      (prev && predicate.test(prev[0]) && /^[a-z]/u.test(word)) ||
      /^(?:h+m+|u+h+|u+m+|m+h+m+)$|['’](?:s|m|re|d|ll|ve|t)$/u.test(word) ||
      filler.test(word) ||
      ending.test(word)
    ) {
      run = [];
      continue;
    }
    const stem = word.match(particle)?.[1];
    run.push(stem ?? token);
    if (run.length > 4) run.shift();
    for (let n = 1; n <= run.length; n++) {
      const phrase = run.slice(-n).join(" ");
      if (phrase.length > 34 || new Set(run.slice(-n)).size !== n) continue;
      const named =
        cue.test(words[i - n]?.[0] ?? "") || cue.test(words[i + 1]?.[0] ?? "");
      const nounStart = /^(?:a|an|the|my|our|their|your|its)$/iu.test(
        words[i - n]?.[0] ?? "",
      );
      const identifier = /^[A-Z]{2,}\b/u.test(phrase);
      // An article or possessive is evidence for a noun. Keep the whole
      // phrase when possible, without requiring a multi-word label.
      const score =
        (n === 1 ? 0 : n === 2 ? 3 : n === 3 ? 3.1 : 2.9) +
        (named ? 3 : 0) +
        (nounStart ? 1.6 : 0) +
        (identifier ? 1.8 : 0) +
        Math.min(phrase.length, 18) / 30 +
        1 / (i - n + 2);
      found.set(phrase, Math.max(score, found.get(phrase) ?? 0));
    }
    if (stem) run = [];
  }
  return found;
}

type TitleCandidate = { text: string; support: number; score: number };
function topicTitles(labels: Map<string, number>[], branches: number[]) {
  const byTopic = new Map<number, Map<string, TitleCandidate>>();
  for (const [i, phrases] of labels.entries()) {
    if (!phrases.size) continue;
    const topic = branches[i] ?? 0;
    const counts = byTopic.get(topic) ?? new Map<string, TitleCandidate>();
    const first = counts.size === 0;
    const seen = new Set<string>();
    for (const [text, score] of phrases) {
      const id = key(text);
      if (seen.has(id)) continue;
      seen.add(id);
      const item = counts.get(id) ?? { text, support: 0, score: 0 };
      item.support++;
      item.score = Math.max(item.score, score + (first ? 0.5 : 0));
      counts.set(id, item);
    }
    byTopic.set(topic, counts);
  }
  const result = new Map<number, string>(),
    used = new Set<string>();
  for (const [topic, counts] of byTopic) {
    let best = -Infinity,
      title = "";
    for (const candidate of counts.values()) {
      // Count distinct reliable turns, not repetitions within one line.
      // A recurring subject beats a longer fragment heard only once.
      // A repeated Korean stem may be shared by several different phrases
      // after particles are removed. Prefer the full phrase in that case.
      const stemOnly = /^\p{Script=Hangul}+$/u.test(candidate.text);
      const score =
        candidate.score + (stemOnly ? 0.85 : 4) * Math.log2(candidate.support);
      if (score > best) {
        best = score;
        title = candidate.text;
      }
    }
    if (!title || used.has(key(title))) continue;
    result.set(topic, title);
    used.add(key(title));
  }
  return result;
}

// Topic stop words include meaningful answers and must never be used for
// editing speech. Only remove an opening hesitation before a complete phrase.
function postedBody(text: string, uncertain: boolean) {
  const line = text.replace(/\s+/gu, " ");
  if (uncertain) return line;
  const hesitation = /(?:um+|uh+|\uc74c+)(?: *(?:[,，…]|\.{3}) *| )/giuy;
  let end = 0,
    count = 0;
  for (const match of line.matchAll(hesitation)) {
    count++;
    end += match[0].length;
  }
  if (!count || (count === 1 && !/[,，….]/u.test(line.slice(0, end))))
    return line;
  const rest = line.slice(end);
  // Leave stand-alone sounds, acknowledgments and corrections verbatim.
  if (
    !/^[\p{L}\p{N}]+.* [\p{L}\p{N}]/u.test(rest) ||
    /^(?:um+|uh+|hmm+|yes|yeah|yep|no|nope|not|actually|sorry|rather|correction|i mean|i meant)\b/iu.test(
      rest,
    ) ||
    /^(?:\uc74c|\uc751|\ub124|\uc608|\uc544\ub2c8|\ub9de|\uc815\uc815|\ub2e4\uc2dc)/u.test(
      rest,
    )
  )
    return line;
  return rest.replace(
    /^[a-z]+\b/u,
    (word) => word.charAt(0).toUpperCase() + word.slice(1),
  );
}

export function organize(
  input: SpeechTurn[],
  echoes?: CallEvidence,
): TranscriptionResult {
  const turns = combine(input, echoes);
  const extracted = turns.map((t) =>
    t.uncertain || t.speaker === "unknown"
      ? new Map<string, number>()
      : candidates(t.text),
  );
  const branches = topics(turns, extracted);
  const titles = topicTitles(extracted, branches);
  // Include only complete labels, in the order their branches opened.
  const labels: string[] = [];
  for (const topic of new Set(branches)) {
    const label = titles.get(topic);
    if (!label) continue;
    if ([...labels, label].join(", ").length > 80) break;
    labels.push(label);
    if (labels.length === 3) break;
  }
  const title = labels.join(", ") || "Meeting transcript";
  return {
    title,
    turns: turns.map(({ speaker, startMs, endMs, text, uncertain }, i) => {
      // Preserve negations, conditions, corrections and repetitions.
      const topic = branches[i] ?? 0;
      const topicTitle = titles.get(topic);
      const body = postedBody(text, !!uncertain || speaker === "unknown");
      return {
        speaker,
        startMs,
        endMs,
        text,
        topic,
        ...(topicTitle ? { topicTitle } : {}),
        ...(uncertain ? { uncertain: true } : {}),
        ...(body !== text ? { body } : {}),
      };
    }),
  };
}
