import { z } from "zod";

const count = z.number().int().nonnegative();
const windowData = z.object({
  usedPercent: z.number().nonnegative(),
  resetsAt: count.nullish(),
  windowDurationMins: count.nullish(),
});
const bucket = z.object({
  limitId: z.string().nullish(),
  limitName: z.string().nullish(),
  primary: windowData.nullish(),
  secondary: windowData.nullish(),
});
export const accountWindow = windowData.extend({
  limitId: z.string(),
  limitName: z.string().nullable(),
  window: z.enum(["primary", "secondary"]),
  observedAt: z.string(),
});
export type AccountWindow = z.infer<typeof accountWindow>;
const snapshots = z.object({
  rateLimits: bucket.optional(),
  rateLimitsByLimitId: z.record(z.string(), bucket).nullish(),
});

export function accountWindows(
  current: AccountWindow[],
  raw: unknown,
  observedAt: string,
  baseline: boolean,
) {
  const data = snapshots.safeParse(raw).data;
  if (!data) return current;
  const rows = new Map(
    current.map((w) => [JSON.stringify([w.limitId, w.window]), w]),
  );
  const advertised = Object.entries(data.rateLimitsByLimitId ?? {});
  // The unkeyed rateLimits field mirrors the default bucket on older servers.
  if (
    data.rateLimits &&
    !advertised.some(([key]) => key === (data.rateLimits?.limitId ?? "codex"))
  )
    advertised.push([data.rateLimits.limitId ?? "codex", data.rateLimits]);
  for (const [key, b] of advertised) {
    const limitId = b.limitId ?? key;
    for (const window of ["primary", "secondary"] as const) {
      const values = b[window];
      if (!values) continue;
      const id = JSON.stringify([limitId, window]);
      const previous = rows.get(id);
      if (baseline && previous) continue;
      rows.set(id, {
        ...previous,
        ...values,
        limitId,
        limitName: b.limitName ?? previous?.limitName ?? null,
        window,
        observedAt,
      });
    }
  }
  return [...rows.values()];
}

// A notice can arrive while a snapshot is in flight.
export function mergeAccountWindows(
  current: AccountWindow[],
  incoming: AccountWindow[],
) {
  const key = (w: AccountWindow) => JSON.stringify([w.limitId, w.window]);
  const rows = new Map(current.map((w) => [key(w), w]));
  for (const w of incoming) {
    const previous = rows.get(key(w));
    if (!previous || previous.observedAt <= w.observedAt)
      rows.set(key(w), { ...previous, ...w });
  }
  return [...rows.values()];
}
