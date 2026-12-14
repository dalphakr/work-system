import { actionGroupLabels } from "@work-system/protocol/agent-runs";
import { pluginCommands } from "@work-system/protocol/plugins";
import type {
  ApprovalPropertyChange,
  ApprovalRequest,
} from "@work-system/ui/patterns/agent/index";
import { z } from "zod";

// A Dev plugin's card carries only the tool name and the destructive mark, so
// the plugin's details stay off the synced work log (#806).
const pluginToolCall = z.object({
  command: z.literal(pluginCommands.callRunTool.name),
  effect: z.object({
    toolName: z.string(),
    pluginDisplayName: z.string().optional(),
    toolTitle: z.string().optional(),
    input: z.record(z.string(), z.json()).optional(),
    destructive: z.literal(true).optional(),
  }),
});

// A plugin tool call names the tool and the plugin, and shows the input and
// whether the plugin marks the tool destructive (04 15-2).
export function pluginToolApproval(
  params: unknown,
): ApprovalRequest | undefined {
  const result = pluginToolCall.safeParse(params);
  if (!result.success) return undefined;
  const { toolName, pluginDisplayName, toolTitle, input, destructive } =
    result.data.effect;
  const changes: ApprovalPropertyChange[] = Object.entries(input ?? {}).map(
    ([property, value]) => ({
      property,
      to: typeof value === "string" ? value : JSON.stringify(value),
    }),
  );
  const plugin = pluginDisplayName ?? "The plugin";
  return {
    type: "public-change",
    group: actionGroupLabels.plugin_tools,
    title: pluginDisplayName
      ? `Use ${toolTitle ?? toolName} from ${pluginDisplayName}?`
      : `Use ${toolTitle ?? toolName}?`,
    ...(changes.length > 0 && { changes }),
    ...(destructive && {
      content: `${plugin} marks this tool as able to delete or overwrite data.`,
    }),
  };
}
