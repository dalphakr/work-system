import { fileURLToPath } from "node:url";

// This module and the packaged local.mjs both sit next to the skills directory.
export const pluginAuthoringSkill = {
  name: "work-system-plugin",
  description:
    "Create and maintain Work System MCP plugins and custom file types in the selected project.",
  path: fileURLToPath(
    new URL("./skills/work-system-plugin/SKILL.md", import.meta.url),
  ),
};
// Every run gets this skill: what each Work System actions group changes, who
// sees it, how to undo it, and what to do when a call is held (04 9-16).
export const workSystemSkill = {
  name: "work-system",
  description:
    "What Work System tools change, who sees it, whether it can be undone, and how to handle approval_required, confirmation_required, and agent_action_off.",
  path: fileURLToPath(
    new URL("./skills/work-system/SKILL.md", import.meta.url),
  ),
};
