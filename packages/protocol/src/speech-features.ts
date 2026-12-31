// ERes2Net expects 80 mean-centered log Mel bands sampled every 10 ms.
// PCM is 16 kHz, with a 25 ms Povey window and a 512-point power spectrum.
const size = 512;
const bins = 80;
const windowSize = 400;
const taper = Float64Array.from(
  { length: windowSize },
  (_, i) =>
    (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (windowSize - 1))) ** 0.85,
);
const cos = Float64Array.from({ length: size / 2 }, (_, i) =>
  Math.cos((-2 * Math.PI * i) / size),
);
const sin = Float64Array.from({ length: size / 2 }, (_, i) =>
  Math.sin((-2 * Math.PI * i) / size),
);

function mel(hz: number) {
  return Math.log1p(hz / 700);
}
const filters = Array.from({ length: size / 2 }, (_, k) => {
  const position =
    ((bins + 1) * (mel((k * 16000) / size) - mel(20))) / (mel(8000) - mel(20));
  return {
    left: Math.floor(position) - 1,
    fraction: position - Math.floor(position),
  };
});

function fft(real: Float64Array, imag: Float64Array) {
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    while ((j & bit) !== 0) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j] ?? 0, real[i] ?? 0];
  }
  for (let n = 1; n < size; n *= 2) {
    const stride = size / (2 * n);
    for (let block = 0; block < size; block += 2 * n) {
      for (let i = 0; i < n; i++) {
        const a = i + block,
          b = a + n;
        const c = cos[i * stride] ?? 0,
          s = sin[i * stride] ?? 0;
        const r = (real[b] ?? 0) * c - (imag[b] ?? 0) * s;
        const t = (real[b] ?? 0) * s + (imag[b] ?? 0) * c;
        real[b] = (real[a] ?? 0) - r;
        imag[b] = (imag[a] ?? 0) - t;
        real[a] = (real[a] ?? 0) + r;
        imag[a] = (imag[a] ?? 0) + t;
      }
    }
  }
}

export function filterBank(samples: Float32Array, center = true) {
  const frames = Math.max(
    0,
    Math.floor((samples.length - windowSize) / 160) + 1,
  );
  const output = new Float32Array(frames * bins);
  const means = new Float64Array(bins);
  const real = new Float64Array(size),
    imag = new Float64Array(size);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * 160;
    let mean = 0;
    for (let i = 0; i < windowSize; i++) mean += samples[start + i] ?? 0;
    mean /= windowSize;
    let previous = (samples[start] ?? 0) - mean;
    for (let i = 0; i < windowSize; i++) {
      const sample = (samples[start + i] ?? 0) - mean;
      real[i] = (sample - 0.97 * previous) * (taper[i] ?? 0);
      previous = sample;
    }
    real.fill(0, windowSize);
    imag.fill(0);
    fft(real, imag);
    const row = frame * bins;
    for (let i = 1; i < size / 2; i++) {
      const power = (real[i] ?? 0) ** 2 + (imag[i] ?? 0) ** 2;
      const filter = filters[i];
      if (!filter) continue;
      const { left, fraction } = filter;
      if (left >= 0 && left < bins)
        output[row + left] = (output[row + left] ?? 0) + power * (1 - fraction);
      if (left >= -1 && left < bins - 1)
        output[row + left + 1] =
          (output[row + left + 1] ?? 0) + power * fraction;
    }
    for (let k = 0; k < bins; k++) {
      output[row + k] = Math.log(
        Math.max(1.1920928955078125e-7, output[row + k] ?? 0),
      );
      means[k] = (means[k] ?? 0) + (output[row + k] ?? 0) / frames;
    }
  }
  if (center) {
    for (let i = 0; i < output.length; i++)
      output[i] = (output[i] ?? 0) - (means[i % bins] ?? 0);
  }
  return output;
}

export function normalize(data: Float32Array) {
  const norm = Math.sqrt(data.reduce((sum, v) => sum + v * v, 0));
  if (!Number.isFinite(norm) || norm === 0)
    throw new Error("Invalid speaker features");
  return data.map((n) => n / norm);
}

// A profile never outlives this meeting. Keep short or ambiguous interjections
// out of the centroids so a weak observation cannot move an established voice.
export class Speakers {
  private profiles: Float32Array[] = [];
  identify(features: Float32Array, strong: boolean, threshold = 0.44) {
    const vector = normalize(features);
    let first = -1,
      runnerUp = -1,
      index = -1;
    for (const [i, profile] of this.profiles.entries()) {
      const score = profile.reduce(
        (sum, x, j) => sum + x * (vector[j] ?? 0),
        0,
      );
      if (score > first) {
        runnerUp = first;
        first = score;
        index = i;
      } else runnerUp = Math.max(runnerUp, score);
    }
    if (first < threshold) {
      if (!strong || this.profiles.length >= 64) return "unknown";
      this.profiles.push(vector);
      return `s${this.profiles.length}`;
    }
    if (first - runnerUp < 0.045) return "unknown";
    const profile = this.profiles[index];
    if (strong && profile) {
      this.profiles[index] = normalize(
        profile.map((x, j) => 0.7 * x + 0.3 * (vector[j] ?? 0)),
      );
    }
    return `s${index + 1}`;
  }
  clear() {
    for (const profile of this.profiles) profile.fill(0);
    this.profiles = [];
  }
}

// Meeting headsets often contain a faint copy of the other participant.
// Attenuate sustained low-level bleed only on isolated call inputs. A room
// microphone must keep softer distant speakers and interruptions intact.
export function callAudio(pcm: Int16Array) {
  const frame = 320;
  const levels = Array.from(
    { length: Math.ceil(pcm.length / frame) },
    (_, i) => {
      const samples = pcm.subarray(i * frame, (i + 1) * frame);
      return Math.sqrt(
        samples.reduce((sum, x) => sum + x * x, 0) / samples.length,
      );
    },
  );
  const loud =
    [...levels].sort((a, b) => b - a)[Math.floor(levels.length * 0.05)] ?? 0;
  const floor = Math.min(loud * 0.09, 45);
  const filtered = pcm.slice();
  for (let i = 0; i < levels.length; i++) {
    const peak = Math.max(...levels.slice(Math.max(i - 10, 0), i + 11));
    if (peak < floor) filtered.fill(0, i * frame, (i + 1) * frame);
  }
  return filtered;
}
