import type { aiModelCommands } from "@work-system/protocol/ai-model";

type UsageGroups = ReturnType<
  typeof aiModelCommands.listUsage.output.parse
>["groups"];

export function totalReportedTokens(groups: UsageGroups): number | null {
  if (
    groups.length > 0 &&
    groups.every(
      (group) =>
        group.inputMeasuredCalls === 0 && group.outputMeasuredCalls === 0,
    )
  )
    return null;
  return groups.reduce(
    (sum, group) => sum + group.inputTokens + group.outputTokens,
    0,
  );
}
