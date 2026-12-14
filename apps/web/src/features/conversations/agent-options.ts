import {
  type SkillReference,
  skillReference,
} from "@work-system/markdown/syntax";
import type { ComposerAIModel } from "@work-system/ui/patterns/composer/composer-context";
import { fromMarkdown } from "mdast-util-from-markdown";
import { z } from "zod";
import type { Session } from "../../feature";
import { localCommand } from "../local/client.ts";
import type { Agent, AgentChoice } from "../local/composer";

const actionDetails = {
  id: z.string(),
  name: z.string().min(1),
  description: z.string(),
  source: z.string(),
  available: z.boolean(),
  unavailableReason: z.string().optional(),
};
const skillActions = z.object({
  actions: z.array(
    z.discriminatedUnion("kind", [
      z.object({
        ...actionDetails,
        kind: z.literal("skill"),
        slash: z.templateLiteral(["/", z.string().min(1)]),
      }),
      // Codex Review. Each target ID is the review/start target (04 4-15).
      z.object({
        ...actionDetails,
        kind: z.literal("command"),
        command: z.literal("review"),
        targets: z.array(
          z.object({
            id: z.string(),
            label: z.string(),
            description: z.string().optional(),
          }),
        ),
      }),
    ]),
  ),
});

export async function listSkillActions(
  session: Session,
  agent: Pick<Agent, "harness" | "connectionId">,
  projectId: string | null,
  threadId?: string,
) {
  const result = await localCommand("local.agent.listActions", {
    harness: agent.harness,
    connectionId: agent.connectionId,
    projectId,
    threadId,
    workspaceName: session.workspace.name,
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
  });
  return skillActions.parse(result).actions;
}

export function draftSkillReferences(body: string) {
  const references: SkillReference[] = [];
  if (!body.includes("skill://")) return references;
  const tree = fromMarkdown(body);
  function visit(node: typeof tree | (typeof tree.children)[number]) {
    if (node.type === "link") {
      const reference = skillReference(node.url);
      if (reference) references.push(reference);
    }
    if ("children" in node) node.children.forEach(visit);
  }
  visit(tree);
  return references;
}

// Two registrations can use the same provider model on one connection.
export function matchesAgent(agent: Agent, choice: AgentChoice | null) {
  return (
    !!choice &&
    agent.connectionId === choice.connectionId &&
    agent.model === choice.model &&
    agent.aiModelId === choice.aiModelId
  );
}

function modelOption(agent: Agent) {
  return JSON.stringify([agent.model, agent.aiModelId ?? null]);
}

type MenuAgent = Agent & {
  /** Its model is turned off in Models (v0.1 04, rule 12-9). */
  disabled?: boolean;
};

// 04 2-2: remember the last chosen Agent per harness on this device.
const lastAgentByHarness = new Map<string, AgentChoice>();

// An Agent whose model is off stays in the menu turned off (rule 12-9).
export function modelSteps(
  agents: ReadonlyArray<MenuAgent>,
  selected: AgentChoice | null,
  choose: (value: AgentChoice) => void,
  onManageAgents?: () => void,
): ComposerAIModel | undefined {
  const current = agents.find((agent) => matchesAgent(agent, selected));
  if (current && selected)
    lastAgentByHarness.set(current.connectionId, selected);
  const connection =
    current ??
    agents.find((agent) => agent.connectionId === selected?.connectionId) ??
    agents[0];
  if (!connection) return undefined;
  const connections = [
    ...new Map(agents.map((agent) => [agent.connectionId, agent])).values(),
  ];
  const models = agents.filter(
    (agent) => agent.connectionId === connection.connectionId,
  );
  function switchModel(agent: MenuAgent | undefined) {
    if (!agent || agent.disabled) return;
    const nextEffort =
      selected?.effort && agent.efforts.includes(selected.effort)
        ? selected.effort
        : agent.defaultEffort && agent.efforts.includes(agent.defaultEffort)
          ? agent.defaultEffort
          : "";
    const next: AgentChoice = {
      connectionId: agent.connectionId,
      model: agent.model,
      aiModelId: agent.aiModelId,
      effort: nextEffort,
    };
    lastAgentByHarness.set(agent.connectionId, next);
    choose(next);
  }
  return {
    harness: {
      value: connection.connectionId,
      options: connections.map((a) => ({
        value: a.connectionId,
        label: a.prefix,
        disabled: agents.every(
          (b) => b.connectionId !== a.connectionId || b.disabled,
        ),
      })),
      onValueChange: (id) => {
        const remembered = lastAgentByHarness.get(id);
        const preferred =
          remembered &&
          agents.find((a) => !a.disabled && matchesAgent(a, remembered));
        switchModel(
          preferred ?? agents.find((a) => a.connectionId === id && !a.disabled),
        );
      },
    },
    model: {
      value: current ? modelOption(current) : "Choose model",
      options: models.map((a) => ({
        value: modelOption(a),
        label: a.alias,
        disabled: !!a.disabled,
      })),
      onValueChange: (id) =>
        switchModel(models.find((a) => modelOption(a) === id)),
    },
    reasoningEffort:
      current && selected && current.efforts.length
        ? reasoningEffortStep(current, selected, choose)
        : undefined,
    onManageAgents,
  };
}

// 04 2-2: the menu lists only the efforts the model supports. An empty
// choice runs at the model's default effort, so it shows that effort.
function reasoningEffortStep(
  current: MenuAgent,
  selected: AgentChoice,
  choose: (value: AgentChoice) => void,
) {
  const value =
    selected.effort ||
    (current.defaultEffort && current.efforts.includes(current.defaultEffort)
      ? current.defaultEffort
      : "");
  const options = current.efforts.map((effort) => ({
    value: effort,
    label: effort,
  }));
  return {
    value,
    // A model without a known default still needs a label for the harness default.
    options: value ? options : [{ value: "", label: "Default" }, ...options],
    onValueChange: (effort: string) => choose({ ...selected, effort }),
  };
}
