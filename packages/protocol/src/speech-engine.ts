import {
  acousticSpans,
  align,
  type Phrase,
  type SpeechTurn,
} from "./speech-alignment.ts";
import { CallEvidence } from "./speech-echo.ts";
import { callAudio, Speakers } from "./speech-features.ts";
import { organize } from "./speech-topics.ts";
import type { Analysis, Task } from "./speech-worker.ts";
import type {
  TranscriptionResult,
  TranscriptionSource,
} from "./transcriptions.ts";

export type { SpeechTurn } from "./speech-alignment.ts";

export interface NativeSpeech {
  prepareSpeech(language: string): Promise<boolean>;
  recognize(input: {
    language: string;
    pcm: string;
    final: boolean;
  }): Promise<Phrase[]>;
}

export interface SpeechEngine {
  resetForFinal(): Promise<void>;
  recognize(
    track: "mic" | "app",
    pcm: Int16Array,
    startMs: number,
    final: boolean,
  ): Promise<SpeechTurn[]>;
  organize(turns: SpeechTurn[]): Promise<TranscriptionResult>;
  dispose(): void;
}

function base64(pcm: Int16Array) {
  const bytes = new Uint8Array(pcm.length * 2);
  for (const [i, sample] of pcm.entries()) {
    bytes[i * 2] = sample;
    bytes[i * 2 + 1] = sample >> 8;
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function aborted() {
  return new DOMException("Speech processing stopped", "AbortError");
}

class Processor {
  private worker = new Worker(new URL("./speech-worker.ts", import.meta.url), {
    type: "module",
  });
  private cancel?: (error: Error) => void;

  run(task: Task) {
    return new Promise<Analysis>((resolve, reject) => {
      const timeout = setTimeout(
        () => fail(new Error("Speech processing timed out")),
        120000,
      );
      const clear = () => {
        clearTimeout(timeout);
        this.cancel = undefined;
        this.worker.onmessage = null;
        this.worker.onerror = null;
        this.worker.onmessageerror = null;
      };
      const fail = (error: Error) => {
        clear();
        this.worker.terminate();
        reject(error);
      };
      const unavailable = () =>
        fail(new Error("On-device speech processing is unavailable"));
      this.cancel = fail;
      this.worker.onmessage = (event: MessageEvent<Analysis | null>) => {
        if (!event.data) return unavailable();
        clear();
        resolve(event.data);
      };
      this.worker.onerror = unavailable;
      this.worker.onmessageerror = unavailable;
      this.worker.postMessage(task);
    });
  }

  dispose() {
    this.cancel?.(aborted());
    this.worker.terminate();
  }
}

export async function prepareSpeech(options: {
  language: string;
  native?: NativeSpeech;
  source: TranscriptionSource;
  signal?: AbortSignal;
}): Promise<SpeechEngine> {
  const { language, source, signal } = options;
  if (signal?.aborted) throw aborted();
  const native = (await options.native?.prepareSpeech?.(language))
    ? options.native
    : undefined;
  const call = source === "call" || source === "mac";
  let processor: Processor | undefined;
  let disposed = false;
  const voices = new Speakers();
  const echoes = call ? new CallEvidence() : undefined;
  function check() {
    if (disposed || signal?.aborted) throw aborted();
  }
  function dispose() {
    disposed = true;
    signal?.removeEventListener("abort", dispose);
    processor?.dispose();
    voices.clear();
    echoes?.clear();
  }
  check();
  signal?.addEventListener("abort", dispose, { once: true });
  try {
    processor = new Processor();
    await processor.run({ prepare: true, native: !!native });
  } catch (error) {
    processor?.dispose();
    processor = undefined;
    if (!native) {
      dispose();
      throw error;
    }
  }
  check();
  async function recognize(
    track: "mic" | "app",
    pcm: Int16Array,
    startMs: number,
    final: boolean,
  ) {
    check();
    if (
      !Number.isSafeInteger(startMs) ||
      startMs < 0 ||
      pcm.length > 400000 ||
      (!call && track === "app")
    )
      throw new RangeError("Invalid speech clip");
    if (call) pcm = callAudio(pcm);
    const first = pcm[0] ?? 0;
    if (pcm.length < 1600 || !pcm.some((x) => Math.abs(x - first) > 8))
      return [];
    const local = call && track === "mic";
    // A rejected native job must not leave a worker reply that a later
    // track could consume. Finish both sides before advancing the queue.
    const [activity, words] = await Promise.allSettled([
      processor?.run({ pcm, language, final, local }),
      native?.recognize({ language, pcm: base64(pcm), final }),
    ]);
    check();
    if (words.status === "rejected") throw words.reason;
    if (activity.status === "rejected") {
      processor = undefined;
      if (!native) {
        dispose();
        throw activity.reason;
      }
    }
    const analysis =
      activity.status === "fulfilled" ? activity.value : undefined;
    const phrases = words.value ?? analysis?.speech;
    if (!phrases) throw new Error("Missing speech result");
    const spans =
      analysis?.spans ?? (local ? [] : acousticSpans(phrases, pcm, voices));
    const turns = align(
      phrases,
      spans,
      startMs,
      Math.floor(pcm.length / 16),
      local,
    );
    if (final && echoes) {
      const retry = echoes.observe(track, pcm, startMs, turns, !native);
      if (retry && processor) {
        const second = await processor.run({
          pcm: retry.samples,
          language,
          final,
          local,
        });
        check();
        if (second.speech)
          retry.submit(
            align(
              second.speech,
              second.spans,
              startMs,
              Math.floor(pcm.length / 16),
              local,
            ),
          );
      }
    }
    return turns;
  }

  // The native context and speaker profiles are stateful. Concurrent tracks
  // keep their input order without ever summing the waveforms.
  let tail = Promise.resolve();
  return {
    async resetForFinal() {
      // Finish any in-flight inference before clearing the per-pass profiles.
      // Keep the already verified decoder for this recording only. Starting
      // another module worker at Stop would require connectivity in a browser.
      await tail;
      check();
      voices.clear();
      echoes?.clear();
      if (processor) await processor.run({ reset: true });
      check();
    },
    recognize(track, pcm, startMs, final) {
      const job = tail.then(() => recognize(track, pcm, startMs, final));
      tail = job.then(
        () => {},
        () => {},
      );
      return job;
    },
    async organize(turns) {
      check();
      return organize(turns, echoes);
    },
    dispose,
  };
}
