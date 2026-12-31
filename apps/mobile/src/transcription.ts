import type {
  LiveTurn,
  TranscriptionState,
} from "@work-system/protocol/transcription-client";
import type {
  TranscriptionPost,
  TranscriptionSpeaker,
  TranscriptTurn,
} from "@work-system/protocol/transcriptions";
import type { Channel } from "./api";

export function canTranscribe(
  channel?: Pick<Channel, "type" | "archived" | "canPost"> | null,
  nested = false,
) {
  return (
    !!channel &&
    !nested &&
    channel.canPost &&
    !channel.archived &&
    (channel.type === "workspace" || channel.type === "project")
  );
}

export function liveCapture(state: TranscriptionState) {
  return state.phase === "recording" || state.phase === "paused";
}

export function offset(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

export const audioPrivacy =
  "Audio stays on the recording device. Only the transcript is posted.";

export function unclearSpeech(startMs: number) {
  return `Unclear speech · ${offset(startMs)} · Some words may be missing`;
}

export function inputLevel(level: number, paused: boolean) {
  return !paused && Number.isFinite(level)
    ? Math.max(0, Math.min(level, 1))
    : 0;
}

export function duration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60
    ? `${seconds} s`
    : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const clock = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});

export function wallTime(timestamp: string) {
  return clock.format(new Date(timestamp));
}

type Timing = Pick<TranscriptionPost, "recordedAt" | "source">;

// File creation and posting times tell us nothing about when a person spoke.
export function recordingStart(record: Timing) {
  return record.source === "file" ? undefined : record.recordedAt;
}

export function spokenTime(record: Timing, startMs: number) {
  const start = recordingStart(record);
  return start ? clock.format(Date.parse(start) + startMs) : offset(startMs);
}

export function recordingSpan(record: Timing & { durationMs: number }) {
  const start = recordingStart(record);
  if (!start) return duration(record.durationMs);
  const first = clock.format(new Date(start));
  const last = clock.format(Date.parse(start) + record.durationMs);
  if (first === last || record.durationMs < 60_000)
    return `${first} · ${duration(record.durationMs)}`;
  const suffix = last.slice(-2);
  return `${first.endsWith(suffix) ? first.slice(0, -2).trimEnd() : first}–${last}`;
}

export function countLabel(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function unidentified(speaker: TranscriptionSpeaker) {
  return (
    !speaker.memberId && /^(Speaker \d+|Unknown speaker)$/i.test(speaker.name)
  );
}

export function restoreSpeaker(speaker: TranscriptionSpeaker) {
  if (speaker.memberId) return { memberId: speaker.memberId };
  return unidentified(speaker) ? {} : { name: speaker.name };
}

export function topicLabel(turn: TranscriptTurn | undefined, number: number) {
  return turn?.topicTitle ?? `Topic ${number}`;
}

export function topicNames(turns: TranscriptTurn[]) {
  const names = new Map<number, string>();
  for (const turn of turns) {
    if (!names.has(turn.topic))
      names.set(turn.topic, topicLabel(turn, names.size + 1));
  }
  return names;
}

export function transcriptMatches(turns: TranscriptTurn[], query: string) {
  const key = query.trim().toLowerCase();
  return key
    ? turns.filter((turn) =>
        [turn.speaker.name, turn.text].some((value) =>
          value.toLowerCase().includes(key),
        ),
      )
    : [];
}

export function exchange(turns: LiveTurn[]) {
  const recent: LiveTurn[] = [];
  for (let i = turns.length - 1; i >= 0 && recent.length < 2; i--) {
    const turn = turns[i];
    if (turn?.text.trim() && !recent.some((row) => row.id === turn.id))
      recent.unshift(turn);
  }
  return recent;
}

// Prefer a complete sentence, then a clause, then a whole word. A single
// unbroken word may be longer than the preview, so keep its newest characters.
export function fitSpeech(text: string, fits: (value: string) => boolean) {
  if (fits(text)) return text;
  const words = text.trim().split(/\s+/);
  // Use logarithmic layout reads even if a single utterance spans minutes.
  let start = 1;
  let end = words.length;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (fits(`… ${words.slice(mid).join(" ")}`)) end = mid;
    else start = mid + 1;
  }
  if (start < words.length) {
    for (const boundary of [/[.?!…][’”"')\]]*$/, /[,，、][’”"')\]]*$/]) {
      for (let i = start; i < words.length; i++) {
        if (boundary.test(words[i - 1] ?? ""))
          return `… ${words.slice(i).join(" ")}`;
      }
    }
    return `… ${words.slice(start).join(" ")}`;
  }
  const chars = Array.from(words.at(-1) ?? "");
  let lo = 0,
    hi = chars.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(`…${chars.slice(mid).join("")}`)) hi = mid;
    else lo = mid + 1;
  }
  return `…${chars.slice(lo).join("")}`;
}
