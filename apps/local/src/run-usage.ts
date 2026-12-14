import { z } from "zod";

const count = z.number().int().nonnegative();
const tokens = z.object({
  inputTokens: count,
  outputTokens: count,
  totalTokens: count,
});
const tokenUsage = z.object({
  last: tokens,
  total: tokens,
  modelContextWindow: count.nullish(),
});
// Claude Code's get_context_usage reports only the context's total, so a
// stored snapshot may lack the per-direction counts Codex sends (04 3-18).
export const contextUsage = z.object({
  last: tokens.partial({ inputTokens: true, outputTokens: true }),
  total: tokens.partial().optional(),
  modelContextWindow: count.nullish(),
  remainingPercent: count.nullable(),
  observedAt: z.string(),
});

/** A stored snapshot from get_context_usage, whose percentage is the share already used. */
export function claudeContextSnapshot(
  usage: { totalTokens: number; maxTokens: number; percentage?: number },
  observedAt: string,
): z.infer<typeof contextUsage> {
  const used = usage.percentage ?? (100 * usage.totalTokens) / usage.maxTokens;
  return {
    last: { totalTokens: usage.totalTokens },
    modelContextWindow: usage.maxTokens,
    remainingPercent: Math.max(0, Math.min(100, Math.round(100 - used))),
    observedAt,
  };
}

export function contextSnapshot(raw: unknown, observedAt: string) {
  const data = tokenUsage.safeParse(raw).data;
  if (!data) return;
  const size = data.modelContextWindow;
  return {
    ...data,
    remainingPercent: size
      ? Math.max(
          0,
          Math.min(100, Math.round(100 * (1 - data.last.totalTokens / size))),
        )
      : null,
    observedAt,
  };
}

export {
  accountWindow,
  accountWindows,
} from "@work-system/protocol/account-windows";

export type MeasuredUsage = {
  modelId: string;
  inputTokens?: number;
  outputTokens?: number;
};
const measured = z.object({
  inputTokens: count.optional(),
  outputTokens: count.optional(),
});

// Only differences after this turn's first observation belong to this run.
// The first event's last sample excludes consumption from earlier turns.
export class CodexTurnUsage {
  private baseline?: { inputTokens?: number; outputTokens?: number };
  read(raw: unknown, modelId: string): MeasuredUsage {
    const data = z
      .object({ last: measured, total: measured })
      .safeParse(raw).data;
    if (!data) return { modelId };
    this.baseline ??= {};
    const usage: MeasuredUsage = { modelId };
    for (const direction of ["inputTokens", "outputTokens"] as const) {
      const last = data.last[direction],
        total = data.total[direction];
      if (total === undefined || last === undefined || total < last) continue;
      this.baseline[direction] ??= total - last;
      const start = this.baseline[direction];
      if (total >= start) usage[direction] = total - start;
    }
    return usage;
  }
}

export function claudeResultUsage(
  raw: unknown,
  assistantModel?: string,
): MeasuredUsage | undefined {
  const entries = z.record(z.string(), measured).safeParse(raw).data;
  const models = Object.keys(entries ?? {});
  const modelId = models.length === 1 ? models[0] : assistantModel;
  if (!modelId || modelId === "<synthetic>") return;
  return { modelId, ...entries?.[modelId] };
}
