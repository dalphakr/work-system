import type { SpeechEngine, SpeechTurn } from "./speech-engine.ts";
import type { LiveTurn } from "./transcription-client.ts";
import { nativeRecorder, type Track } from "./transcription-media.ts";
import type { SourceTurn } from "./transcription-organizer.ts";
import { type LocalMeeting, readClip } from "./transcription-vault.ts";

export function meetingTracks(row: LocalMeeting): Track[] {
  if (row.source !== "call" && row.source !== "mac") return ["mic"];
  return row.microphoneOff ? ["app"] : ["mic", "app"];
}
export async function localEngine(row: LocalMeeting, signal: AbortSignal) {
  const { prepareSpeech } = await import("./speech-engine.ts");
  return prepareSpeech({
    language: row.language,
    source: row.source,
    native: nativeRecorder(),
    signal,
  });
}

// End a long recognition pass near a quiet stretch, not every N words. Use
// distinct boundaries per source so one speaker never cuts off the other.
export function quietCut(pcm: Int16Array) {
  const length = Math.floor(pcm.length / 16);
  let best = Infinity,
    cut = length;
  for (let ms = 15_000; ms <= length - 160; ms += 20) {
    let energy = 0;
    for (let i = (ms - 120) * 16; i < (ms + 120) * 16; i += 4) {
      const value = pcm[i] ?? 0;
      energy += value * value;
    }
    if (energy <= best) {
      best = energy;
      cut = ms;
    }
  }
  return cut;
}

export async function recognizeMeeting(
  row: LocalMeeting,
  signal: AbortSignal,
  prepared?: SpeechEngine,
): Promise<SourceTurn[]> {
  const engine = prepared ?? (await localEngine(row, signal));
  const cancel = () => engine.dispose();
  if (prepared) signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (prepared) await engine.resetForFinal();
    const turns: SpeechTurn[] = [];
    for (const track of meetingTracks(row)) {
      let from = 0;
      while (from < row.durationMs) {
        signal.throwIfAborted();
        const end = Math.min(from + 24_000, row.durationMs);
        const clip = await readClip(row, track, from, end);
        if (!clip) {
          from = end;
          continue;
        }
        const size = end < row.durationMs ? quietCut(clip) : end - from;
        const speech = await engine.recognize(
          track,
          clip.subarray(0, size * 16),
          from,
          true,
        );
        turns.push(...speech);
        from += size;
      }
    }
    signal.throwIfAborted();
    // The device reconciles echoes and segment boundaries. Only the original
    // speech fields cross into composition, never heuristic topics or edits.
    const raw = await engine.organize(
      turns.sort((a, b) => a.startMs - b.startMs),
    );
    signal.throwIfAborted();
    return raw.turns.map(({ speaker, startMs, endMs, text, uncertain }) => ({
      speaker,
      startMs,
      endMs,
      text,
      ...(uncertain !== undefined && { uncertain }),
    }));
  } finally {
    signal.removeEventListener("abort", cancel);
    engine.dispose();
  }
}

function speakerName(id: string) {
  if (id === "me") return "You";
  if (id === "unknown") return "Unknown speaker";
  return `Speaker ${id.match(/\d+$/)?.[0] ?? id}`;
}
export const caption = (
  turn: SpeechTurn,
  id: string,
  interim: boolean,
): LiveTurn => ({
  ...turn,
  id,
  interim,
  speaker: { id: turn.speaker, name: speakerName(turn.speaker) },
});

// Keep a committed prefix for each input. Re-decode the provisional suffix
// when new frames arrive. If decoding falls behind, process contiguous windows
// instead of dropping everything but the last few seconds.
export class LiveSpeech {
  private cursor = 0;
  private closed = false;
  private running = false;
  private rows = new Map<Track, LiveTurn[]>();
  private readonly row: LocalMeeting;
  private readonly engine: SpeechEngine;
  private readonly update: (rows: LiveTurn[]) => void;
  private readonly interrupted: (reason: unknown) => void;
  constructor(
    row: LocalMeeting,
    engine: SpeechEngine,
    update: (rows: LiveTurn[]) => void,
    interrupted: (reason: unknown) => void,
  ) {
    this.row = row;
    this.engine = engine;
    this.update = update;
    this.interrupted = interrupted;
  }
  takeForFinal(): SpeechEngine | undefined {
    if (this.closed) return;
    this.closed = true;
    this.rows.clear();
    return this.engine;
  }
  stop() {
    this.takeForFinal()?.dispose();
  }
  tick() {
    if (this.closed || this.running || this.row.durationMs - this.cursor < 2200)
      return;
    this.running = true;
    this.next()
      .catch((reason) => {
        if (!this.closed) this.interrupted(reason);
      })
      .finally(() => {
        this.running = false;
        if (!this.closed && this.row.durationMs - this.cursor > 4500)
          this.tick();
      });
  }
  private async next() {
    const end = Math.min(this.row.durationMs, this.cursor + 12_000);
    const tracks = meetingTracks(this.row);
    for (const track of tracks) {
      if (this.closed) return;
      const previous = this.rows.get(track) ?? [];
      const keep = previous.filter((line) => line.endMs <= end - 7000);
      const start = Math.max(0, this.cursor - 6500, keep.at(-1)?.endMs ?? 0);
      const pcm = await readClip(this.row, track, start, end);
      if (this.closed) return;
      if (!pcm) continue;
      const result = await this.engine.recognize(track, pcm, start, false);
      if (this.closed) return;
      const stable = result.length ? keep : previous;
      const tail = result.map((turn, index) =>
        caption(
          turn,
          `${track}-${turn.startMs}-${index}`,
          index === result.length - 1,
        ),
      );
      this.rows.set(track, [
        ...stable.map((t) => ({ ...t, interim: false })),
        ...tail,
      ]);
    }
    this.cursor = end;
    this.update(
      [...this.rows.values()].flat().sort((a, b) => a.startMs - b.startMs),
    );
  }
}
