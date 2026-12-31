// Activity stays in this engine. The turn carries neither samples nor a
// fingerprint, even while it is waiting for the other call track.
import { overlap, type SpeechTurn } from "./speech-alignment.ts";

const frameMs = 20;
type Observation = {
  track: "mic" | "app";
  startMs: number;
  levels: Float32Array;
  turns: SpeechTurn[];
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
function match(turn: SpeechTurn, copy: Observation, direct: Observation) {
  const start = Math.round((turn.startMs - copy.startMs) / frameMs);
  const end = Math.floor((turn.endMs - copy.startMs) / frameMs);
  const offset = Math.round((copy.startMs - direct.startMs) / frameMs);
  let best = 0,
    lag = 0,
    attenuation = 0;
  for (let delay = 0; delay <= 1000 / frameMs; delay++) {
    const shift = offset - delay;
    const from = Math.max(start, -shift);
    const to = Math.min(end, direct.levels.length - shift);
    const n = to - from;
    if (n < 40 || n < 0.8 * (end - start)) continue;
    let x = 0,
      y = 0,
      xx = 0,
      yy = 0,
      xy = 0;
    for (let i = from; i < to; i++) {
      const u = copy.levels[i] ?? 0,
        v = direct.levels[i + shift] ?? 0;
      x += u;
      y += v;
      xx += u * u;
      yy += v * v;
      xy += u * v;
    }
    const dx = xx - (x * x) / n,
      dy = yy - (y * y) / n;
    if (dx < 0.12 * n || dy < 0.12 * n) continue;
    const coefficient = (xy - (x * y) / n) / Math.sqrt(dx * dy);
    if (coefficient > best) {
      best = coefficient;
      lag = delay * frameMs;
      attenuation = (y - x) / n;
    }
  }
  return { coefficient: best, lag, attenuation };
}

function covered(phrase: string, reference: string) {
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
  return shared >= 0.86 * (phrase.length - 2);
}

function echo(turn: SpeechTurn, copy: Observation, direct: Observation) {
  const phrase = words(turn.text);
  if (phrase.length < 12) return false;
  const { coefficient, lag, attenuation } = match(turn, copy, direct);
  if (coefficient < 0.8) return false;
  const aligned = { startMs: turn.startMs - lag, endMs: turn.endMs - lag };
  const sources = direct.turns.filter((t) => overlap(t, aligned) > 120);
  const reference = words(sources.map((t) => t.text).join(" "));
  if (!reference) return false;
  if (phrase === reference) {
    // A strong but simultaneous direct app signal takes precedence over
    // the microphone copy. Preserve a clearly louder original microphone.
    return (
      attenuation > Math.log(2) ||
      (copy.track === "mic" && attenuation >= -Math.log(2))
    );
  }
  if (
    coefficient >= 0.9 &&
    phrase.length >= 20 &&
    ` ${reference} `.includes(` ${phrase} `)
  )
    return true;
  // Differing recognition requires both a close physical match and
  // substantial attenuation. Similar wording on its own is insufficient.
  return (
    coefficient >= 0.94 &&
    attenuation > Math.log(2) &&
    covered(phrase, reference)
  );
}

export class CallEvidence {
  private signals = new WeakMap<SpeechTurn, Observation>();

  observe(
    track: "mic" | "app",
    pcm: Int16Array,
    startMs: number,
    turns: SpeechTurn[],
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
  }

  filter(turns: SpeechTurn[]) {
    const ordered = [...turns].sort((a, b) => a.startMs - b.startMs);
    const removed = new Set<SpeechTurn>();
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
    return ordered.filter((t) => !removed.has(t));
  }

  clear() {
    this.signals = new WeakMap();
  }
}
