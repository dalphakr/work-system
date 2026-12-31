// Activity stays in this engine. The turn carries neither samples nor a
// fingerprint, even while it is waiting for the other call track.
import { overlap, type Range, type SpeechTurn } from "./speech-alignment.ts";

const frameMs = 20;
type Observation = {
  track: "mic" | "app";
  startMs: number;
  levels: Float32Array;
  turns: SpeechTurn[];
  retry?: { quiet: Uint8Array; turns: SpeechTurn[] };
};

function words(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ") ?? ""
  );
}

// A delayed observation may start midway through a decoder segment or
// span two segments on the direct track. Compare speech level changes over
// the entire proposed copy, independently of those text boundaries.
function match(
  turn: Range,
  copy: Observation,
  direct: Observation,
  quiet?: Uint8Array,
  knownLag?: number,
) {
  const start = Math.round((turn.startMs - copy.startMs) / frameMs);
  const end = Math.floor((turn.endMs - copy.startMs) / frameMs);
  const offset = Math.round((copy.startMs - direct.startMs) / frameMs);
  let best = 0,
    lag = 0,
    attenuation = 0;
  // The app track includes playout latency. A room microphone can hear
  // the physical source before the packet containing its audio arrives.
  const fixed =
    knownLag === undefined ? undefined : Math.round(knownLag / frameMs);
  for (
    let delay = fixed ?? -500 / frameMs;
    delay <= (fixed ?? 1000 / frameMs);
    delay++
  ) {
    const shift = offset - delay;
    const from = Math.max(start, -shift);
    const to = Math.min(end, direct.levels.length - shift);
    if (to - from < 0.8 * (end - start)) continue;
    let n = 0,
      x = 0,
      y = 0,
      xx = 0,
      yy = 0,
      xy = 0;
    for (let i = from; i < to; i++) {
      if (quiet && !quiet[i]) continue;
      n++;
      const u = copy.levels[i] ?? 0,
        v = direct.levels[i + shift] ?? 0;
      x += u;
      y += v;
      xx += u * u;
      yy += v * v;
      xy += u * v;
    }
    // Once independent windows agree on a delay, test the individual
    // utterance at that delay only, without fitting a peak to a short line.
    if (n < (fixed === undefined ? 40 : 24)) continue;
    const dx = xx - (x * x) / n,
      dy = yy - (y * y) / n;
    const minimum = (fixed === undefined ? 0.12 : 0.03) * n;
    if (dx < minimum || dy < minimum) continue;
    const coefficient = (xy - (x * y) / n) / Math.sqrt(dx * dy);
    if (coefficient > best) {
      best = coefficient;
      lag = delay * frameMs;
      attenuation = (y - x) / n;
    }
  }
  return { coefficient: best, lag, attenuation };
}

function covered(phrase: string, reference: string, minimum = 0.86) {
  // Count shared character triples with multiplicity. A repeated part of
  // an answer cannot account for a different number or an extra clause.
  if (phrase.length < 36 || /\p{N}/u.test(phrase)) return false;
  const counts = new Map<string, number>();
  for (let i = 0; i + 3 <= reference.length; i++) {
    const gram = reference.slice(i, i + 3);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i + 3 <= phrase.length; i++) {
    const gram = phrase.slice(i, i + 3),
      left = counts.get(gram) ?? 0;
    if (left > 0) {
      shared++;
      counts.set(gram, left - 1);
    }
  }
  return shared >= minimum * (phrase.length - 2);
}

// Never resolve a disagreement over a quantity or polarity by string
// similarity. Contractions count as negation even after punctuation cleanup.
const numberWords = new Set(
  `zero one two three four five six seven eight nine ten eleven twelve
  thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty
  thirty forty fifty sixty seventy eighty ninety hundred thousand million
  billion percent`.split(/\s+/u),
);

function hasQuantity(text: string) {
  // Korean numbers can be attached to a counter or a unit.
  return (
    /\p{N}/u.test(text) ||
    /(?:^|\s)(?:\ud55c|\ub450|\uc138|\ub124|\ub2e4\uc12f|\uc5ec\uc12f|\uc77c\uacf1|\uc5ec\ub35f|\uc544\ud649|\uc5f4|[\uc77c\uc774\uc0bc\uc0ac\uc624\uc721\uce60\ud314\uad6c\uc2ed\ubc31\ucc9c\ub9cc\uc5b5]+)\s*(?:\uac1c|\uba85|\uc2dc|\ubd84|\ucd08|\uc6d0|\uac74|\uc77c|\uc6d4|\ub144|\ubc88|\uc8fc|\ud37c\uc13c\ud2b8)/u.test(
      text,
    ) ||
    words(text)
      .split(" ")
      .some((part) => numberWords.has(part))
  );
}

function negatives(text: string) {
  return (
    text.match(
      /\b(?:no|not|never|cannot|without|neither|nothing|[a-z]+n['’]t)\b|\uc544\ub2c8|\uc54a|\uc5c6|\ub9d0\uc544|\ub9c8\uc138|(?:^|\s)(?:\uc548|\ubabb)(?=\s)/giu,
    ) ?? []
  ).length;
}

// Prepare an alternative only for an entirely uncertain microphone clip
// with sparse close speech and sustained much quieter activity. The second
// decode uses the existing local worker. No PCM is retained for later use.
function nearSpeech(observation: Observation, pcm: Int16Array) {
  const { levels, turns, startMs } = observation;
  const first = turns[0],
    last = turns.at(-1);
  if (
    !first ||
    !last ||
    turns.length < 2 ||
    turns.some((t) => !t.uncertain || hasQuantity(t.text))
  )
    return;
  const sorted = levels.slice().sort();
  const strong = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
  const floor = Math.log1p(Math.min(45, Math.expm1(strong) * 0.2));
  if (!floor || floor < (sorted[Math.floor(sorted.length * 0.9)] ?? 0)) return;
  const quiet = new Uint8Array(levels.length).fill(1);
  for (const [i, level] of levels.entries()) {
    if (level >= floor) quiet.fill(0, Math.max(0, i - 10), i + 11);
  }
  const from = Math.max(0, Math.round((first.startMs - startMs) / frameMs));
  const to = Math.floor((last.endMs - startMs) / frameMs);
  let low = 0,
    protectedFrames = 0;
  for (let i = from; i < to; i++) {
    if (!quiet[i]) protectedFrames++;
    else if (levels[i]) low++;
  }
  if (low * frameMs < 3000 || protectedFrames * frameMs < 500) return;
  const samples = pcm.slice();
  const size = frameMs * 16;
  for (const [i, muted] of quiet.entries())
    if (muted) samples.fill(0, i * size, (i + 1) * size);
  return {
    samples,
    submit(retry: SpeechTurn[]) {
      if (!retry.length) return;
      // Reject a decoder continuation over the muted part of the input.
      for (const turn of retry) {
        const begin = Math.max(
          0,
          Math.floor((turn.startMs - startMs) / frameMs),
        );
        const end = Math.ceil((turn.endMs - startMs) / frameMs);
        if (!levels.subarray(begin, end).some((x) => x >= floor)) return;
      }
      // Every sustained close burst must still have a recognized turn. A
      // strong overlapping interjection can be shorter than an ASR segment.
      let missed = 0;
      for (let i = from; i < to; i++) {
        const ms = startMs + i * frameMs;
        if (
          (levels[i] ?? 0) >= floor &&
          !retry.some((t) => ms >= t.startMs - 100 && ms <= t.endMs + 100)
        )
          missed++;
      }
      if (missed * frameMs >= 100) return;
      observation.retry = { quiet, turns: retry };
    },
  };
}

function corroborated(mic: Observation, app: Observation) {
  const retry = mic.retry,
    first = mic.turns[0],
    last = mic.turns.at(-1);
  if (!retry || !first || !last || app.track !== "app") return false;
  const { startMs } = first,
    { endMs } = last;
  if (
    endMs + 500 <= app.startMs ||
    startMs - 1000 >= app.startMs + app.levels.length * frameMs
  )
    return false;
  const middle = (startMs + endMs) / 2;
  const left = match({ startMs, endMs: middle }, mic, app, retry.quiet);
  const right = match({ startMs: middle, endMs }, mic, app, retry.quiet);
  if (
    Math.min(left.coefficient, right.coefficient) < 0.65 ||
    (left.coefficient + right.coefficient) / 2 < 0.75 ||
    Math.min(left.attenuation, right.attenuation) < Math.log(12) ||
    Math.abs(left.lag - right.lag) > 80
  )
    return false;
  const lag = (left.lag + right.lag) / 2;
  const range = { startMs: startMs - lag, endMs: endMs - lag };
  const direct = app.turns.filter(
    (t) => !t.uncertain && overlap(t, range) > 120,
  );
  if (
    direct.reduce((sum, t) => sum + overlap(t, range), 0) <
    (endMs - startMs) * 0.75
  )
    return false;
  const text = (turns: SpeechTurn[]) => turns.map((t) => t.text).join(" ");
  const original = text(mic.turns),
    replacement = text([...retry.turns, ...direct]);
  if (
    hasQuantity(replacement) ||
    negatives(original) !== negatives(replacement)
  )
    return false;
  // A high score for the whole window cannot explain away an unrelated
  // quiet reply. Each line needs its own near speech or corroboration at
  // the shared delay. A negative in a different sentence cannot stand in
  // for a lost negative here.
  for (const turn of mic.turns) {
    const length = turn.endMs - turn.startMs;
    const near = retry.turns.filter((t) => overlap(t, turn) > 120);
    const phrase = words(turn.text);
    // Very short replies have too little lexical context to reconcile.
    if (
      turn.text.trim().split(/\s+/u).length <= 2 &&
      !near.some((t) => words(t.text) === phrase)
    )
      return false;
    const retained = near.reduce((sum, t) => sum + overlap(t, turn), 0);
    if (retained >= length * 0.6) {
      if (negatives(turn.text) !== negatives(text(near))) return false;
      continue;
    }
    const aligned = { startMs: turn.startMs - lag, endMs: turn.endMs - lag };
    const remote = direct.filter((t) => overlap(t, aligned) > 120);
    if (
      remote.reduce((sum, t) => sum + overlap(t, aligned), 0) < length * 0.6 ||
      negatives(turn.text) > negatives(text([...near, ...remote]))
    )
      return false;
    const support = match(turn, mic, app, retry.quiet, lag);
    if (support.coefficient < 0.55 || support.attenuation < Math.log(8))
      return false;
  }
  return covered(words(original), words(replacement), 0.6);
}

function echo(turn: SpeechTurn, copy: Observation, direct: Observation) {
  const phrase = words(turn.text);
  if (phrase.length < 12) return false;
  const { coefficient, lag, attenuation } = match(turn, copy, direct);
  // Searching both directions must not let a louder, earlier original
  // get mistaken for a prefix of the delayed recording.
  if (
    coefficient < 0.8 ||
    attenuation < -Math.log(2) ||
    (lag < 0 && attenuation < Math.log(2))
  )
    return false;
  const aligned = { startMs: turn.startMs - lag, endMs: turn.endMs - lag };
  const sources = direct.turns.filter((t) => overlap(t, aligned) > 120);
  const raw = sources.map((t) => t.text).join(" ");
  const reference = words(raw);
  if (!reference) return false;
  // Punctuation can encode a sign, decimal point or time separator.
  if ((hasQuantity(turn.text) || hasQuantity(raw)) && turn.text !== raw)
    return false;
  if (phrase === reference) {
    // A strong but simultaneous direct app signal takes precedence over
    // the microphone copy. Preserve a clearly louder original microphone.
    return (
      attenuation > Math.log(2) ||
      (copy.track === "mic" && attenuation >= -Math.log(2))
    );
  }
  if (negatives(turn.text) !== negatives(raw)) return false;
  if (
    coefficient >= 0.9 &&
    phrase.length >= 20 &&
    ` ${reference} `.includes(` ${phrase} `)
  )
    return true;
  // Differing recognition requires both a close physical match and
  // substantial attenuation. Similar wording on its own is insufficient.
  if (
    coefficient < 0.94 ||
    attenuation <= Math.log(2) ||
    !covered(phrase, reference)
  )
    return false;
  // Only account for omitted words. A substitution or an extra word
  // in the quieter utterance can be a correction or a genuine repetition.
  const source = reference.split(" ");
  let next = 0;
  for (const word of phrase.split(" ")) {
    const index = source.indexOf(word, next);
    if (index === -1) return false;
    next = index + 1;
  }
  return true;
}

export class CallEvidence {
  private signals = new WeakMap<SpeechTurn, Observation>();

  observe(
    track: "mic" | "app",
    pcm: Int16Array,
    startMs: number,
    turns: SpeechTurn[],
    canRetry = true,
  ) {
    if (!turns.length) return;
    const size = frameMs * 16;
    const levels = new Float32Array(Math.floor(pcm.length / size));
    for (let i = 0; i < levels.length; i++) {
      const samples = pcm.subarray(i * size, (i + 1) * size);
      const power =
        samples.reduce((sum, sample) => sum + sample * sample, 0) / size;
      levels[i] = Math.log1p(Math.sqrt(power));
    }
    const observation = { track, levels, startMs, turns };
    for (const turn of turns) this.signals.set(turn, observation);
    if (track === "mic" && canRetry) return nearSpeech(observation, pcm);
  }

  filter(turns: SpeechTurn[]) {
    const ordered = [...turns].sort((a, b) => a.startMs - b.startMs);
    const removed = new Set<SpeechTurn>();
    const extra: SpeechTurn[] = [];
    const available = new Set(ordered);
    const observations = new Set(ordered.map((t) => this.signals.get(t)));
    for (const mic of observations) {
      if (!mic?.retry || !mic.turns.every((t) => available.has(t))) continue;
      for (const app of observations) {
        if (app?.track !== "app" || !app.turns.every((t) => available.has(t)))
          continue;
        if (!corroborated(mic, app)) continue;
        for (const turn of mic.turns) removed.add(turn);
        extra.push(...mic.retry.turns);
        break;
      }
    }
    for (const [i, a] of ordered.entries()) {
      if (removed.has(a)) continue;
      const one = this.signals.get(a);
      if (!one) continue;
      for (let j = i + 1; j < ordered.length; j++) {
        const b = ordered[j];
        if (!b || b.startMs >= a.endMs) break;
        const two = this.signals.get(b);
        if (!two || one.track === two.track || removed.has(b)) continue;
        if (
          overlap(a, b) <
          0.45 * Math.min(a.endMs - a.startMs, b.endMs - b.startMs)
        )
          continue;
        if (echo(a, one, two)) {
          removed.add(a);
          break;
        }
        if (echo(b, two, one)) removed.add(b);
      }
    }
    return ordered
      .filter((t) => !removed.has(t))
      .concat(extra)
      .sort((a, b) => a.startMs - b.startMs);
  }

  clear() {
    this.signals = new WeakMap();
  }
}
