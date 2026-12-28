import type { DatabaseSync } from "node:sqlite";
import {
  type ActionGroup,
  actionApprovals,
} from "@work-system/protocol/agent-runs";
import { z } from "zod";
import { LocalError } from "./http.ts";

export const agentKey = z.object({
  aiModelId: z.uuid().optional(),
  connectionId: z.string().min(1).max(160),
  model: z.string().min(1).max(150),
});
export const agentProfile = agentKey.extend({
  harness: z.enum(["codex", "claude", "work-system"]),
  alias: z.string().min(1).max(150),
  prefix: z.string().min(1).max(160),
  efforts: z.array(z.string().max(80)),
  defaultEffort: z.string().max(80).optional(),
  permissionMode: z.enum(["ask", "full-access"]).optional(),
  // Work System action settings per group, "ask" when missing (04 9-13).
  actionApprovals: actionApprovals.optional(),
  // When this device first registered the Agent (04 화면, Agents).
  addedAt: z.string().max(40).optional(),
});
const choice = agentKey.extend({ effort: z.string().max(80) });
const harness = agentProfile.shape.harness;
const prefix = z.string().trim().min(1).max(20);
const prefs = z.object({
  agents: z.array(agentProfile),
  selected: choice.nullable(),
  harnessPrefixes: z.partialRecord(harness, prefix).optional(),
});
const matches = (a: z.output<typeof agentKey>, b: z.output<typeof agentKey>) =>
  a.connectionId === b.connectionId &&
  a.model === b.model &&
  a.aiModelId === b.aiModelId;

export const legacyConnections = z
  .object({ codex: z.string(), claude: z.string() })
  .strict();
export const legacyAgentData = z.object({
  agents: z.array(
    agentProfile.extend({ harness: z.enum(["codex", "claude"]) }),
  ),
  selection: choice.nullish(),
});
export function hasAgentPreferences(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM agent_registrations WHERE id=1").get();
}
export function importNativeAgents(
  db: DatabaseSync,
  values: z.output<typeof legacyAgentData>,
  connections: z.output<typeof legacyConnections>,
) {
  if (hasAgentPreferences(db))
    return { status: "already_initialized" as const };
  const { agents, selection } = values;
  if (agents.some((a) => a.connectionId !== connections[a.harness]))
    throw new LocalError(
      "invalid_connection",
      "The recovered agent belongs to another registration.",
      403,
    );
  // .510 might have kept a stale selection after removing its agent.
  const selected =
    selection &&
    agents.some(
      (a) =>
        matches(a, selection) &&
        (!selection.effort || a.efforts.includes(selection.effort)),
    )
      ? selection
      : null;
  db.prepare("INSERT INTO agent_registrations(id,data) VALUES(1,?)").run(
    JSON.stringify({ agents, selected }),
  );
  return { status: "imported" as const };
}

export function readAgentPreferences(db: DatabaseSync) {
  const row = db
    .prepare("SELECT data FROM agent_registrations WHERE id=1")
    .get();
  return row ? prefs.parse(JSON.parse(String(row.data))) : undefined;
}
function saveAgentPreferences(db: DatabaseSync, state: z.output<typeof prefs>) {
  db.prepare(
    "INSERT INTO agent_registrations(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  ).run(JSON.stringify(state));
}
type RunAgent = {
  harness: "codex" | "claude" | "work-system";
  connectionId: string;
  model: string | null;
  aiModelId?: string;
};
// The registration a run uses. A run without a model registration ID belongs to
// the first registration of its connection and model.
function runRegistration(
  agents: z.output<typeof agentProfile>[],
  run: RunAgent,
) {
  const same = agents.filter(
    (a) =>
      a.harness === run.harness &&
      a.connectionId === run.connectionId &&
      a.model === run.model,
  );
  return run.aiModelId
    ? same.find((a) => a.aiModelId === run.aiModelId)
    : same[0];
}
// Default prefixes per harness (04 1-4).
const harnessPrefixes = {
  codex: "Codex",
  claude: "Claude Code",
  "work-system": "Work System",
};
// The name a run's answer keeps when the client sends none, "{Prefix}
// {alias}" of its registration (04 1-6). Without one the harness's default
// prefix stands alone.
export function registeredAgentName(db: DatabaseSync, run: RunAgent) {
  const state = readAgentPreferences(db);
  const agent = runRegistration(state?.agents ?? [], run);
  return agent
    ? `${agent.prefix} ${agent.alias}`
    : (state?.harnessPrefixes?.[run.harness] ?? harnessPrefixes[run.harness]);
}
// A new side conversation uses the current registration, even when the
// edited prompt ran under a one-off permission override (04 4-10, 4-13).
export function registeredPermissionMode(db: DatabaseSync, run: RunAgent) {
  const agents = readAgentPreferences(db)?.agents ?? [];
  return runRegistration(agents, run)?.permissionMode ?? "ask";
}
export function registeredActionApprovals(db: DatabaseSync, run: RunAgent) {
  const agents = readAgentPreferences(db)?.agents ?? [];
  return runRegistration(agents, run)?.actionApprovals;
}
// The card's "Always allow" also changes this device's Agent (04 9-5, 9-13).
export function alwaysAllowActionGroup(
  db: DatabaseSync,
  run: RunAgent,
  group: ActionGroup,
) {
  const state = readAgentPreferences(db);
  const agent = state && runRegistration(state.agents, run);
  if (!state || !agent) return;
  agent.actionApprovals = { ...agent.actionApprovals, [group]: "always_allow" };
  saveAgentPreferences(db, state);
}

// The enclosing SQLite transaction belongs to the bound remote origin, workspace and member.
export function agentRegistrations(
  db: DatabaseSync,
  command: string,
  input: unknown,
  connection: (harness: string) => string,
) {
  z.object({
    expectedMemberId: z.string().min(1),
    expectedWorkspaceId: z.string().min(1),
  }).parse(input);
  const stored = readAgentPreferences(db);
  const state: z.output<typeof prefs> = stored ?? {
    agents: [],
    selected: null,
  };
  if (command === "local.agent.registrations.get") {
    if (stored) return stored;
    const { legacy } = z.object({ legacy: prefs.optional() }).parse(input);
    if (!legacy) return state;
    state.agents = legacy.agents.filter(
      (a) => a.connectionId === connection(a.harness),
    );
    if (!state.agents.length) return state;
    const selected = legacy.selected;
    if (
      selected &&
      state.agents.some(
        (a) =>
          matches(a, selected) &&
          (!selected.effort || a.efforts.includes(selected.effort)),
      )
    )
      state.selected = selected;
  } else if (command === "local.agent.registrations.setPrefix") {
    const { harness: selected, prefix: next } = z
      .object({ harness, prefix })
      .parse(input);
    state.harnessPrefixes = { ...state.harnessPrefixes, [selected]: next };
    for (const agent of state.agents)
      if (agent.harness === selected) agent.prefix = next;
  } else if (
    command === "local.agent.registrations.add" ||
    command === "local.agent.registrations.update"
  ) {
    const { agent } = z.object({ agent: agentProfile }).parse(input);
    if (agent.connectionId !== connection(agent.harness))
      throw new LocalError(
        "invalid_connection",
        "Choose this device's connection.",
        403,
      );
    // Clients that do not edit action settings keep the stored ones.
    const prior = state.agents.find((a) => matches(a, agent));
    if (command === "local.agent.registrations.update" && !prior)
      throw new LocalError("not_registered", "Choose a registered agent.", 409);
    agent.permissionMode ??= prior?.permissionMode;
    const savedPrefix = state.harnessPrefixes?.[agent.harness];
    if (savedPrefix) agent.prefix = savedPrefix;
    else if (!prior || agent.prefix !== prior.prefix)
      agent.prefix = prefix.parse(agent.prefix);
    agent.actionApprovals ??= prior?.actionApprovals;
    agent.addedAt = prior ? prior.addedAt : new Date().toISOString();
    state.agents = [...state.agents.filter((a) => !matches(a, agent)), agent];
    if (
      state.selected &&
      matches(agent, state.selected) &&
      state.selected.effort &&
      !agent.efforts.includes(state.selected.effort)
    )
      state.selected = null;
  } else if (command === "local.agent.registrations.remove") {
    const target = agentKey.parse(input);
    state.agents = state.agents.filter((a) => !matches(a, target));
    if (state.selected && matches(state.selected, target))
      state.selected = null;
  } else if (command === "local.agent.registrations.select") {
    const target = choice.parse(input);
    if (!state.agents.some((a) => matches(a, target)))
      throw new LocalError("not_registered", "Choose a registered agent.", 409);
    state.selected = target;
  } else
    throw new LocalError(
      "unknown_command",
      "Unknown registration command.",
      404,
    );
  saveAgentPreferences(db, state);
  return state;
}
