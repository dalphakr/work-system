/// <reference path="./speech-runtime.d.ts" />
// One dedicated worker per recording. All model I/O finishes before the first
// audio message. Termination releases both WASM heaps and the speaker profiles.
import createWhisper from "@fugood/node-whisper-wasm/wasm/whisper-node.js";
import whisperUrl from "@fugood/node-whisper-wasm/wasm/whisper-node.wasm?url";
import runtimeUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import {
  lowConfidence,
  type Phrase,
  regions,
  type Span,
} from "./speech-alignment.ts";
import { filterBank, Speakers } from "./speech-features.ts";

export type Task =
  | { prepare: true; native: boolean }
  | { reset: true }
  | { pcm: Int16Array; language: string; final: boolean; local: boolean };
export type Analysis = { speech?: Phrase[]; spans: Span[] };

const assets = {
  [whisperUrl]: [
    4732861,
    "74ba1af1c0ef0d1add730a5e4e17a8d0acf519c0d93dee538eff3f129bb1f264",
  ],
  [runtimeUrl]: [
    14848852,
    "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
  ],
  "ggml-base-q5_1.bin": [
    59707625,
    "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
  ],
  "segmentation.onnx": [
    5992913,
    "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079",
  ],
  "embed.onnx": [
    39593762,
    "f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498",
  ],
} as const;

async function asset(file: keyof typeof assets) {
  const pin = assets[file];
  if (!pin) throw new Error("Unknown speech asset");
  const [size, expected] = pin;
  const binary = file === whisperUrl || file === runtimeUrl;
  const base = new URL(self.location.href);
  const target = new URL(binary ? file : `/speech/${file}`, base);
  // WebKit gives the phone's immutable bundle an opaque origin. This is
  // the only scheme with CORS reads, restricted to its exact bundle host.
  const phone =
    base.protocol === "work-system-mobile:" && base.host === "bundle";
  if (
    target.protocol !== base.protocol ||
    target.host !== base.host ||
    target.username ||
    target.password ||
    (!phone && !["http:", "https:"].includes(base.protocol))
  )
    throw new Error("Invalid speech asset origin");
  const url = target.href;
  const cache =
    phone || binary
      ? undefined
      : await self.caches?.open("work-system-speech-v1").catch(() => undefined);
  async function verify(response: Response) {
    if (!response.ok) return;
    const data = await response.arrayBuffer();
    if (data.byteLength !== size) return;
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    if (
      Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join("") ===
      expected
    )
      return new Uint8Array(data);
  }
  const cached = await cache?.match(url).catch(() => undefined);
  if (cached) {
    const bytes = await verify(cached);
    if (bytes) return bytes;
    await cache?.delete(url).catch(() => false);
  }
  const response = await fetch(url, {
    mode: phone ? "cors" : "same-origin",
    credentials: "same-origin",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  const bytes = await verify(response);
  if (!bytes) throw new Error("Speech model verification failed");
  if (cache) await cache.put(url, new Response(bytes)).catch(() => undefined);
  return bytes;
}

async function loadWhisper() {
  // Use the pinned single-thread module directly. No dynamic script loader,
  // remote model resolution, nested workers or shared memory required.
  const module = await WebAssembly.compile(await asset(whisperUrl));
  const runtime = await createWhisper({
    instantiateWasm(imports, receive) {
      receive(new WebAssembly.Instance(module, imports), module);
    },
    print: () => {},
    printErr: () => {},
  });
  const file = "/model.bin";
  runtime.FS.writeFile(file, await asset("ggml-base-q5_1.bin"));
  const context = await runtime.__wasm_init_whisper(file, false, false, "", -1);
  runtime.FS.unlink(file);
  if (!context.ok) throw new Error("Unable to load local speech model");
  return async (
    samples: Float32Array,
    language: string,
    final: boolean,
  ): Promise<Phrase[]> => {
    const preferred = language.split("-")[0]?.toLowerCase() || "auto";
    const recognize = (language: string) =>
      runtime.__wasm_transcribe(context.id, samples, {
        language,
        translate: false,
        maxThreads: 1,
        maxContext: 0,
        beamSize: final ? 3 : 1,
        bestOf: 1,
        temperature: 0,
        temperatureInc: 0,
        audioCtx: "auto",
        suppressNst: true,
        tokenTimestamps: true,
        includeTokens: true,
      });
    // The device locale is a hint. Detect a switch on complete utterances
    // before decoding. A very short backchannel needs the locale instead.
    const detect = final && samples.length >= 32000;
    let result = await recognize(detect ? "auto" : preferred);
    if (
      detect &&
      preferred !== "auto" &&
      result.language !== preferred &&
      (result.languageProb ?? 0) < 0.5 &&
      result.language !== "ko" &&
      result.language !== "en"
    ) {
      result = await recognize(preferred);
    }
    if (!result.ok || result.isAborted)
      throw new Error("Local speech recognition failed");
    return result.segments.map((s) => ({
      startMs: s.t0,
      endMs: s.t1,
      text: s.text,
      uncertain: lowConfidence(s),
      tokens: s.tokens?.map((t) => ({
        text: t.text,
        startMs: t.t0,
        endMs: t.t1,
      })),
    }));
  };
}

let decode: Awaited<ReturnType<typeof loadWhisper>> | undefined;
let segmentation: InferenceSession;
let embedding: InferenceSession;
const voices = new Speakers();

async function prepare(native: boolean) {
  env.wasm.numThreads = 1;
  env.wasm.proxy = false;
  env.wasm.wasmBinary = (await asset(runtimeUrl)).buffer;
  env.logLevel = "error";
  const options = { executionProviders: ["wasm"], enableCpuMemArena: false };
  segmentation = await InferenceSession.create(
    await asset("segmentation.onnx"),
    options,
  );
  embedding = await InferenceSession.create(await asset("embed.onnx"), options);
  if (!native) decode = await loadWhisper();
}

async function embed(samples: Float32Array, strong: boolean) {
  // Bound the feature memory for a monologue.
  const bank = filterBank(samples.subarray(0, 64000));
  const result = await embedding.run({
    x: new Tensor("float32", bank, [1, bank.length / 80, 80]),
  });
  const vector = result.embedding?.data;
  if (!(vector instanceof Float32Array))
    throw new Error("Invalid speaker model");
  return voices.identify(vector, strong);
}

async function diarize(samples: Float32Array, local: boolean) {
  // The segmentation model classifies silence, one of three window-local
  // voices, or a pair. Keep the central part of overlapping 10 s windows.
  const length = Math.floor(samples.length / 16);
  const windows = Math.max(1, 1 + Math.ceil((length - 10000) / 7500));
  const step = windows === 1 ? 0 : (length - 10000) / (windows - 1);
  const spans: Span[] = [];
  for (let i = 0; i < windows; i++) {
    const offset = Math.round(i * step);
    const left = i === 0 ? 0 : Math.round(5000 + (i - 0.5) * step);
    const right =
      i === windows - 1 ? length : Math.round(5000 + (i + 0.5) * step);
    const block = new Float32Array(160000);
    block.set(samples.subarray(offset * 16, offset * 16 + 160000));
    const result = await segmentation.run({
      x: new Tensor("float32", block, [1, 1, 160000]),
    });
    const scores = result.y?.data;
    if (!(scores instanceof Float32Array))
      throw new Error("Invalid speech model");
    const runs: { label: number; startMs: number; endMs: number }[] = [];
    for (let j = 0; j < scores.length; j += 7) {
      let label = 0;
      for (let k = 1; k < 7; k++)
        if ((scores[j + k] ?? -Infinity) > (scores[j + label] ?? -Infinity))
          label = k;
      if (label === 0) continue;
      const time = offset + Math.round((495 + (j / 7) * 270) / 16);
      if (time >= length) continue;
      if (label >= 4) label = 4;
      const last = runs.at(-1);
      if (last && label === last.label && time - last.endMs < 320)
        last.endMs = Math.min(time + 17, length);
      else
        runs.push({ label, startMs: time, endMs: Math.min(time + 17, length) });
    }
    const labels = new Map<number, string>();
    for (const run of runs) {
      if (
        run.label === 4 ||
        labels.has(run.label) ||
        local ||
        run.endMs <= left ||
        run.startMs >= right
      )
        continue;
      // Reconcile a voice that spans the center cut using shared speech,
      // before comparing its embedding with older meeting-local profiles.
      const previous = spans.at(-1);
      if (
        previous &&
        previous.speaker !== "unknown" &&
        previous.endMs >= left - 40 &&
        Math.min(left, previous.endMs) -
          Math.max(previous.startMs, run.startMs) >
          400
      ) {
        labels.set(run.label, previous.speaker);
        continue;
      }
      const clips = runs.filter(
        (r) => r.label === run.label && r.endMs - r.startMs >= 120,
      );
      const total = clips.reduce((n, r) => n + r.endMs - r.startMs, 0);
      if (total < 400) continue;
      const voice = new Float32Array(total * 16);
      let at = 0;
      for (const r of clips) {
        const clip = samples.subarray(r.startMs * 16, r.endMs * 16);
        voice.set(clip, at);
        at += clip.length;
      }
      labels.set(run.label, await embed(voice, total >= 850));
    }
    for (const run of runs) {
      const label = run.label,
        startMs = Math.max(left, run.startMs),
        endMs = Math.min(right, run.endMs);
      if (endMs - startMs < 110) continue;
      const speaker =
        label === 4
          ? "unknown"
          : local
            ? "me"
            : (labels.get(label) ?? "unknown");
      const last = spans.at(-1);
      if (last && speaker === last.speaker && startMs - last.endMs < 350)
        last.endMs = endMs;
      else spans.push({ speaker, startMs, endMs });
    }
  }
  return spans;
}

async function analyze(task: Task): Promise<Analysis> {
  if ("reset" in task) {
    voices.clear();
    return { spans: [] };
  }
  if ("prepare" in task) {
    await prepare(task.native);
    return { spans: [] };
  }
  const samples = Float32Array.from(task.pcm, (x) => x / 32768);
  const spans = await diarize(samples, task.local);
  if (!decode) return { spans };
  const speech: Phrase[] = [];
  for (const region of regions(
    spans,
    Math.floor(samples.length / 16),
    task.final,
  )) {
    const { startMs: begin, endMs: end } = region;
    const clip = samples.subarray(begin * 16, end * 16);
    const peak = clip.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    if (peak < 0.25) {
      const gain = Math.min(32, 0.8 / peak);
      for (const [i, x] of clip.entries()) clip[i] = x * gain;
    }
    const phrases = await decode(clip, task.language, task.final);
    for (const phrase of phrases) {
      phrase.startMs += begin;
      phrase.endMs = Math.min(end, begin + phrase.endMs);
      if (region.voicedMs < 1100 && /\S+\s+\S/u.test(phrase.text.trim()))
        phrase.uncertain = true;
      for (const t of phrase.tokens ?? []) {
        t.startMs += begin;
        t.endMs += begin;
      }
      if (phrase.startMs < phrase.endMs) speech.push(phrase);
    }
  }
  return { spans, speech };
}

self.onmessage = async (event: MessageEvent<Task>) => {
  try {
    self.postMessage(await analyze(event.data));
  } catch {
    self.postMessage(null);
  }
};
