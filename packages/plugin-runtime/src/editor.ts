import { createHash } from "node:crypto";
import type { pluginOpenInput } from "@work-system/protocol/plugins";
import type { z } from "zod";

// Apply only to the result of a successful, freshly authorized open. Packaged
// HTML has no tool. MCP templates (including modals) always have a tool name.
export function editorResponse<
  T extends {
    entrypoint: string;
    pluginId: string;
    releaseId: string;
    toolName: string | null;
    resource: { text: string; uri: string };
  },
>(view: T, cached?: z.output<typeof pluginOpenInput>["cachedEditor"]) {
  if (view.toolName !== null) return view;
  const sha256 = createHash("sha256").update(view.resource.text).digest("hex");
  const reused =
    cached?.releaseId === view.releaseId &&
    cached.uri === view.resource.uri &&
    cached.sha256 === sha256;
  return {
    ...view,
    editor: { sha256, reused },
    resource: reused ? { ...view.resource, text: "" } : view.resource,
  };
}
