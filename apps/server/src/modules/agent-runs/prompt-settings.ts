import {
  agentRuns,
  threadPromptChoices as choices,
} from "@work-system/db/schema/agent-runs";
import {
  agentRunCommands as c,
  promptSettings,
} from "@work-system/protocol/agent-runs";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { readsWorkSystemRuns } from "./read-harness.ts";
import { ownsThread } from "./session-requests.ts";

type Settings = z.output<typeof promptSettings>;
export function registerPromptSettings(registry: Registry) {
  registry.register(c.getPromptSettings, async ({ aiThreadId }, ctx) => {
    if (!(await ownsThread(ctx, aiThreadId)))
      throw new CommandError("not_found", "AI thread not found.", 404);
    const [row] = await ctx.db
      .select()
      .from(choices)
      .where(eq(choices.threadId, aiThreadId));
    const settings = row
      ? promptSettings.omit({ skills: true }).parse(row.settings)
      : null;
    return {
      revision: row?.revision ?? 0,
      settings:
        settings?.harness === "work-system" && !readsWorkSystemRuns()
          ? null
          : settings,
    };
  });
}

// Callers hold the thread queue lock. An offline send keeps its actual settings
// even when another device has already advanced the thread defaults.
export async function recordChoice(
  ctx: CommandContext,
  threadId: string,
  runId: string,
  settings: Settings,
  expected?: number,
  editing = false,
) {
  const [last] = await ctx.db
    .select()
    .from(choices)
    .where(eq(choices.threadId, threadId));
  const current = last?.revision ?? 0;
  const applies = editing
    ? last?.runId === runId
    : expected === undefined || expected === current;
  const revision = applies ? current + 1 : null;
  await ctx.db
    .update(agentRuns)
    .set({ promptSettings: settings, settingsRevision: revision })
    .where(eq(agentRuns.id, runId));
  if (revision === null) return null;
  // Skills and the Agent's action settings belong to this run only.
  const { skills, actionApprovals, ...defaults } = settings;
  const value = { runId, revision, settings: defaults };
  await ctx.db
    .insert(choices)
    .values({ threadId, ...value })
    .onConflictDoUpdate({ target: choices.threadId, set: value });
  await ctx.emit(
    "aiThread.promptSettingsUpdated",
    { aiThreadId: threadId, revision },
    { type: "aiThreadOwner", id: threadId },
  );
  return revision;
}
