import { readDocument } from "../../../../editor/src/document";
import {
  type ComposerHarnessAction,
  type ComposerHarnessSkillInput,
  composerHarnessSkillInput,
} from "./composer-harness-menu";

export type PromptHarness = "codex" | "claude";

/** The public row returned by local.agent.listActions for either harness. */
export function reviewSkillAction(
  harness: PromptHarness,
): ComposerHarnessAction {
  return {
    id: `skill://${harness}/design-review`,
    kind: "skill",
    name: "design-review",
    description: "Compare the dashboard code with its design.",
    source: "Project A",
    available: true,
    slash: "/design-review",
  };
}

export function reviewSkillReference(harness: PromptHarness) {
  return `[/design-review](skill://${harness}/design-review)`;
}

export function reviewPrompt(harness: PromptHarness) {
  return `Use ${reviewSkillReference(harness)} to check the dashboard layout.`;
}

/** Resolve the stored references against this example device's advertised skills. */
export function resolvePromptSkills(
  source: string,
  harness: PromptHarness,
  actions: readonly ComposerHarnessAction[],
) {
  const skills: ComposerHarnessSkillInput[] = [];
  let unavailable: string | undefined;
  function visit(nodes: ReturnType<typeof readDocument>["content"]["content"]) {
    for (const node of nodes) {
      if (node.type === "composerSkill") {
        const name: unknown = node.attrs?.name;
        if (typeof name !== "string") continue;
        const id = `skill://${harness}/${encodeURIComponent(name)}`;
        const action = actions.find(
          (item) =>
            item.kind === "skill" &&
            item.available &&
            item.id === id &&
            item.name === name,
        );
        const input =
          action &&
          node.attrs?.harness === harness &&
          composerHarnessSkillInput(action);
        if (input) skills.push(input);
        else unavailable ??= name;
      } else if (node.content) {
        visit(node.content);
      }
    }
  }
  if (source.includes("skill://")) visit(readDocument(source).content.content);
  return { skills, unavailable };
}
