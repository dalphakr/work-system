export function offset(ms: number) {
  const seconds = Math.floor(Math.max(ms, 0) / 1000);
  return [Math.floor(seconds / 60), seconds % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

export function duration(ms: number) {
  const minutes = Math.floor(ms / 60000);
  return `${minutes ? `${minutes} min ` : ""}${Math.floor((ms % 60000) / 1000)} s`;
}

const time = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});
export function recordingStart(value?: string) {
  return value && Number.isFinite(Date.parse(value)) ? value : undefined;
}

export function spokenAt(start: string | undefined, ms: number) {
  const recorded = recordingStart(start);
  return recorded ? time.format(Date.parse(recorded) + ms) : offset(ms);
}

export function timeRange(start: string | undefined, durationMs: number) {
  const recorded = recordingStart(start);
  if (!recorded) return duration(durationMs);
  const from = spokenAt(recorded, 0);
  const to = spokenAt(recorded, durationMs);
  if (durationMs < 60_000 || from === to)
    return `${from} · ${duration(durationMs)}`;
  return `${from.slice(-2) === to.slice(-2) ? from.slice(0, -3) : from}–${to}`;
}

export type Voice = { id: string; name: string; memberId?: string };
export function unknownSpeakerName(name: string) {
  return /^Unknown speaker$/i.test(name);
}

export function unidentified(voice: Voice) {
  return (
    !voice.memberId &&
    (unknownSpeakerName(voice.name) || /^Speaker \d+$/i.test(voice.name))
  );
}

export function voiceIdentity(voice: Voice) {
  if (voice.memberId) return { memberId: voice.memberId };
  return unidentified(voice) ? {} : { name: voice.name };
}

export function postCount(count: number) {
  return `${count} ${count === 1 ? "post" : "posts"}`;
}

/** Prefer a complete final sentence, then a clause, before trimming individual words. */
export function tailStart(
  text: string,
  from: number,
  fits: (at: number, reserveLine: boolean) => boolean,
) {
  if (fits(from, false)) return from;
  const sentences: number[] = [];
  const clauses: number[] = [];
  const words: number[] = [];
  for (const part of text.matchAll(/\S+\s+/gu)) {
    const end = part.index + part[0].length;
    if (end <= from || end >= text.length) continue;
    words.push(end);
    if (/[.?!…][’”"')\]]*$/u.test(part[0].trimEnd())) sentences.push(end);
    else if (/[,，、][’”"')\]]*$/u.test(part[0].trimEnd())) clauses.push(end);
  }
  for (const [points, reserve] of [
    [sentences, false],
    [clauses, false],
    [words, true],
  ] as const) {
    let lo = 0,
      hi = points.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (fits(points[mid] ?? from, reserve)) hi = mid;
      else lo = mid + 1;
    }
    const start = points[lo];
    if (start !== undefined) return start;
  }
  // A single long token may span the entire preview.
  let lo = from,
    hi = text.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, false)) hi = mid;
    else lo = mid + 1;
  }
  return /[\uDC00-\uDFFF]/u.test(text.charAt(lo)) ? lo + 1 : lo;
}
