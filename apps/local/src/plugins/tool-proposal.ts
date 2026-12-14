import { isDeepStrictEqual } from "node:util";
import type { Catalog, Tool } from "@work-system/plugin-runtime";
import type { actionInput } from "@work-system/protocol/agent-runs";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import {
  type offeredTool,
  pluginToolAnnotations,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { LocalError } from "../http.ts";
import { hash } from "../projects.ts";

const metadata = z.object({
  ui: z
    .object({
      visibility: z.array(z.string()).optional(),
      resourceUri: z.string().optional(),
    })
    .optional(),
  "openai/outputTemplate": z.string().optional(),
});
// Undefined means the declaration is hidden from the model, null means it has no result UI.
export function modelResource(tool: Tool) {
  const m = metadata.parse(tool._meta ?? {});
  if (m.ui?.visibility && !m.ui.visibility.includes("model")) return undefined;
  const uri = m.ui?.resourceUri ?? m["openai/outputTemplate"];
  return uri?.startsWith("ui://") ? uri : null;
}
export function toolProposal(
  tool: z.output<typeof offeredTool>,
  input: z.output<typeof actionInput>,
  catalog: Catalog,
) {
  const declaration = catalog.tools.find((t) => t.name === tool.toolName);
  if (
    !declaration ||
    !isDeepStrictEqual(declaration.inputSchema, tool.inputSchema) ||
    modelResource(declaration) !== tool.resource
  )
    throw new LocalError("release_changed", "Review the updated tool.", 409);
  const hints = pluginToolAnnotations.safeParse(declaration.annotations).data;
  const requiresApproval = hints?.readOnlyHint !== true;
  const effect = {
    pluginId: tool.pluginId,
    releaseId: tool.releaseId,
    pluginDisplayName: catalog.metadata.displayName,
    toolName: tool.toolName,
    toolTitle:
      typeof declaration.title === "string"
        ? declaration.title
        : (hints?.title ?? tool.toolName),
    input,
    // The card shows a tool the plugin marks destructive (04 15-2).
    ...(hints?.destructiveHint && { destructive: true }),
  };
  return {
    requiresApproval,
    effect,
    inputHash: hash(canonicalJson([effect, requiresApproval])),
  };
}
