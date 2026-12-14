import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import { z } from "zod";
import { readStorageJson, type StorageTarget } from "../../storage.ts";

export type PluginDraftAuthor = PluginIdentity & {
  /** The installation verified by the host that delivered the draft. */
  pluginId?: string;
};

export type PluginDraft = {
  plugin: PluginDraftAuthor;
  markdown: string;
  linkedThreadId?: string;
  /** Host-issued reference for the original device's direct user prompt. */
  pluginMessage?: { viewId: string; requestId: string };
  send: boolean;
};

export type PluginDraftReceiver = (
  draft: PluginDraft,
) => Promise<{ status: "drafted" | "sent" | "unavailable" }>;

const storedIdentity = z.object({
  name: z.string(),
  displayName: z.string(),
  pluginId: z.uuid().optional().catch(undefined),
});
export function restoreDraftAuthor(
  draftKey: string,
  storage: StorageTarget = "local",
): PluginDraftAuthor | undefined {
  return storedIdentity.safeParse(readStorageJson(draftKey, storage)).data;
}
