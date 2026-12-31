// Keep recognition text separate from speaker observations. A label can change
// without modifying the first recognition or manufacturing an additional line.
import type { TranscribeResult } from "@fugood/node-whisper-wasm";
import { filterBank, type Speakers } from "./speech-features.ts";

export interface Range {
  startMs: number;
  endMs: number;
}
export type Span = Range & { speaker: string };
export type Phrase = Range & {
  text: string;
  uncertain?: boolean;
  tokens?: (Range & { text: string })[];
};
export type SpeechTurn = Span & { text: string; uncertain?: boolean };

// Confidence is a review signal, never a reason to insert, remove or
// replace a word. An uncertain onset can change a whole answer even when
// the later tokens were strong.
export function lowConfidence(segment: TranscribeResult["segments"][number]) {
  const score = segment.avgLogprob ?? 0;
  const words = segment.tokens?.filter((t) => t.text.trim()) ?? [];
  const weak = words.filter((t) => t.p < 0.35).length;
  return (
    score < -0.65 ||
    ((words[0]?.p ?? 1) < 0.32 &&
      (segment.t1 - segment.t0 <= 2400 || score < -0.4)) ||
    (score < -0.45 && weak >= Math.max(2, words.length / 6)) ||
    ((segment.noSpeechProb ?? 0) > 0.7 && score < -0.5)
  );
}

export function overlap(a: Range, b: Range) {
  return Math.max(
    0,
    Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs),
  );
}

function split(phrase: Phrase, spans: Span[]): Phrase[] {
  const tokens = phrase.tokens;
  if (!tokens?.length || tokens.map((t) => t.text).join("") !== phrase.text)
    return [phrase];
  const groups: Phrase[] = [];
  let first = 0;
  for (let i = 1; i < spans.length; i++) {
    const left = spans[i - 1],
      right = spans[i];
    if (!left || !right) continue;
    if (
      left.speaker === "unknown" ||
      right.speaker === "unknown" ||
      left.speaker === right.speaker
    )
      continue;
    const boundary = (left.endMs + right.startMs) / 2;
    let cut = -1,
      distance = 450;
    for (let j = first + 1; j < tokens.length; j++) {
      const token = tokens[j];
      if (!token) continue;
      if (!/^\s+\S/u.test(token.text)) continue;
      const delta = Math.abs(token.startMs - boundary);
      if (delta < distance) {
        distance = delta;
        cut = j;
      }
    }
    if (cut < 0) continue;
    const text = tokens
      .slice(first, cut)
      .map((t) => t.text)
      .join("");
    groups.push({
      startMs: groups.at(-1)?.endMs ?? phrase.startMs,
      endMs: Math.round(boundary),
      text,
      uncertain: phrase.uncertain,
    });
    first = cut;
  }
  if (!first) return [phrase];
  groups.push({
    startMs: groups.at(-1)?.endMs ?? phrase.startMs,
    endMs: phrase.endMs,
    text: tokens
      .slice(first)
      .map((t) => t.text)
      .join(""),
    uncertain: phrase.uncertain,
  });
  return groups;
}

export function align(
  phrases: Phrase[],
  spans: Span[],
  offset: number,
  length: number,
  local: boolean,
) {
  const output: SpeechTurn[] = [];
  for (const raw of phrases) {
    if (!Number.isFinite(raw.startMs) || !Number.isFinite(raw.endMs))
      throw new Error("Invalid speech timing");
    const phrase = {
      ...raw,
      startMs: Math.max(0, Math.round(raw.startMs)),
      endMs: Math.min(length, Math.round(raw.endMs)),
    };
    const matches = spans.filter((s) => overlap(phrase, s) > 120);
    for (const part of split(phrase, matches)) {
      const text = part.text.trim();
      if (
        !text ||
        part.endMs <= part.startMs ||
        /^\[[^\]]+\]$|^[♪♫\s]+$/u.test(text)
      )
        continue;
      const scores = new Map<string, number>();
      let start = part.endMs,
        end = part.startMs;
      for (const span of spans) {
        const common = overlap(part, span);
        if (!common) continue;
        scores.set(span.speaker, (scores.get(span.speaker) ?? 0) + common);
      }
      const ranking = [...scores].sort((a, b) => b[1] - a[1]);
      const primary = ranking[0],
        secondary = ranking[1];
      const mixed =
        (scores.get("unknown") ?? 0) >= 190 ||
        (secondary &&
          secondary[1] >= Math.max(220, (primary?.[1] ?? 0) * 0.18));
      // A very short multi-word response offers little evidence for its
      // first word. A lost syllable here can reverse the speaker's intent.
      const weak = !!primary && primary[1] < 1000 && /\S+\s+\S/u.test(text);
      const uncertain =
        part.uncertain ||
        weak ||
        mixed ||
        (!local && (!primary || primary[0] === "unknown"));
      for (const span of spans) {
        if (!overlap(part, span) || (!mixed && span.speaker !== primary?.[0]))
          continue;
        start = Math.min(start, span.startMs);
        end = Math.max(end, span.endMs);
      }
      // Remove leading and trailing silence from seek links, retaining short
      // interjections even when the activity model missed one.
      const startMs =
        offset + (primary ? Math.max(start, part.startMs) : part.startMs);
      const endMs = offset + (primary ? Math.min(end, part.endMs) : part.endMs);
      // The words can be uncertain while one anonymous voice is clear.
      // A short answer, a collision or a personal account needs stronger
      // evidence. Never infer the recorder's identity from a weak phrase.
      const clearVoice =
        !local &&
        primary &&
        !secondary &&
        primary[0] !== "unknown" &&
        primary[1] >= 1500 &&
        primary[1] >= (part.endMs - part.startMs) * 0.7;
      output.push({
        text,
        startMs,
        endMs,
        speaker:
          uncertain && !clearVoice
            ? "unknown"
            : local
              ? "me"
              : (primary?.[0] ?? "unknown"),
        ...(uncertain ? { uncertain: true } : {}),
      });
    }
  }
  return output.sort((a, b) => a.startMs - b.startMs);
}

// Native recognition can also run where WebAssembly or public model storage
// is unavailable. Use only speech-bearing intervals from that recognizer.
export function acousticSpans(
  phrases: Phrase[],
  pcm: Int16Array,
  voices: Speakers,
): Span[] {
  return phrases.map(({ startMs, endMs }) => {
    const clip = pcm.subarray(
      Math.max(0, startMs * 16),
      Math.min(endMs, startMs + 3500) * 16,
    );
    const span = { startMs, endMs, speaker: "unknown" };
    if (clip.length < 6400) return span;
    const bank = filterBank(
      Float32Array.from(clip, (s) => s / 32768),
      false,
    );
    const features = new Float32Array(40);
    for (let i = 0; i < bank.length; i++) {
      const band = Math.floor((i % 80) / 2);
      features[band] =
        (features[band] ?? 0) + (bank[i] ?? 0) / (bank.length / 40);
    }
    const mean = features.reduce((a, b) => a + b, 0) / features.length;
    const centered = features.map((x) => x - mean);
    if (centered.some((x) => Math.abs(x) > 0.01))
      span.speaker = voices.identify(centered, clip.length >= 13600, 0.93);
    return span;
  });
}

// A decoder that chooses one language for an entire clip can translate or
// silently omit the shorter side of a bilingual exchange. Split only at
// observed breaks. Keep mixed voices together and decode them once.
export function regions(spans: Span[], length: number, final: boolean) {
  const groups: (Range & { voicedMs: number })[] = [];
  for (const [i, span] of spans.entries()) {
    const group = groups.at(-1),
      prev = spans[i - 1];
    const duration = span.endMs - span.startMs;
    const gap = span.startMs - (prev?.endMs ?? 0);
    const change =
      prev &&
      prev.speaker !== span.speaker &&
      span.speaker !== "unknown" &&
      prev.speaker !== "unknown";
    // Keep replies by the same microphone speaker in context, including
    // rephrased questions separated by an answer on the other track.
    const sameMic = prev?.speaker === "me" && span.speaker === "me";
    if (
      !group ||
      (final &&
        (gap > 6000 ||
          (!sameMic &&
            group.voicedMs >= 1600 &&
            duration >= 1500 &&
            (gap >= 500 || change))))
    ) {
      groups.push({
        startMs: span.startMs,
        endMs: span.endMs,
        voicedMs: duration,
      });
    } else {
      group.endMs = span.endMs;
      group.voicedMs += duration;
    }
  }
  return groups.map((r, i) => {
    const prev = groups[i - 1],
      next = groups[i + 1];
    return {
      startMs: Math.max(
        prev ? Math.round((prev.endMs + r.startMs) / 2) : 0,
        r.startMs - 240,
      ),
      endMs: Math.min(
        next ? Math.round((next.startMs + r.endMs) / 2) : length,
        r.endMs + 500,
      ),
      voicedMs: r.voicedMs,
    };
  });
}
