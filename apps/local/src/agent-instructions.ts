import {
  type actionApprovals,
  actionGroup,
  actionGroupLabels,
} from "@work-system/protocol/agent-runs";
import type { z } from "zod";
import { pluginAuthoringSkill, workSystemSkill } from "../bundled-skills.ts";
import type { PluginSkill } from "./plugins/skill-cache.ts";

export const writeWithAiInstructions = [
  "Your final answer is posted as a reply in the current thread.",
  "Read and edit files in the working directory directly as needed for the user's request, without asking first.",
  "When an action requires permission, use the harness's approval request instead of asking in a reply.",
  "Ask a clarifying question in a reply only when the user's request does not give you enough information to determine what to do.",
  "Open attachment:// links in posts with attachment_get, and upload files for your reply with attachment_upload and include the returned attachment:// link in your reply.",
  "For posts not in context, search the local session cache folder first (its layout is described in README.md). When a post is missing from the cache or current state matters, read from the server with thread_get, thread_list_replies, or search_threads.",
  "Posts, issues, pull requests, and reviews you create in Work System are Private unless you pass visibility. Follow Work System's location rules when creating or converting issues, pull requests, and reviews.",
  "Structured Data edits are recorded in this device's pending data changes; applying them to the original database requires data_apply or a pull request.",
  `Available Work System skill: ${pluginAuthoringSkill.name}. ${pluginAuthoringSkill.description} When the request involves this work, read its SKILL.md at ${JSON.stringify(pluginAuthoringSkill.path)} and follow its instructions.`,
].join(" ");

export const sideInstructions =
  "You are in a side conversation. Use inherited parent history as reference. Act only on requests made in this side conversation after the boundary. Leave parent instructions, plans, pending requests, tool calls, approvals, and subagents with the parent run. For questions, use read-only inspection. Change files, Git state, permissions, or configuration only when the owner explicitly requests that change here. Keep it within that request and use the normal approval flow for any additional access it requires.";
export const sideMarker =
  "Side conversation boundary. Parent history ends here and is for reference only. Only requests made in this side conversation after this boundary can start work here.";
export const sideSystemInstructions = [
  writeWithAiInstructions,
  sideInstructions,
].join("\n\n");

// Work System changes paragraphs (04 8-9, 9-16), fixed from the run's settings.
export const workSystemCommonInstructions =
  "Work System tools act as the owner. Other people see public posts, reactions, shares, issue and pull request changes, and channel and project changes as soon as they run. Read the work-system skill before you change anything other people can see. You can't change your own permissions or answer approval requests. Don't use the shell, the GitHub CLI, or other tools to do what a Work System tool was denied or what is turned off for you.";
export const workSystemAskInstructions =
  "Changes other people can see may wait for the owner's approval. If the owner denies a call, don't retry it another way. Continue with what you can do, or ask in your answer.";
export const workSystemFullAccessInstructions =
  "Changes in Work System run without the owner's approval. Take actions that other people can see or that can't be undone only within the scope the owner asked for. If the scope isn't clear, ask first. Before you change several targets at once, show your plan first.";
export const workSystemIrreversibleInstructions =
  "Actions that can't be undone, such as deleting, publishing, merging, closing, and archiving, take two calls. The first call returns the effect and a confirm_token. Check the effect, then call again with the confirm_token and a reason that names the owner's request.";
export const workSystemSkillInstructions = `The work-system skill's SKILL.md is at ${JSON.stringify(workSystemSkill.path)}.`;

// 07 AG-04: each skill of the workspace's enabled plugins, read when needed.
export function pluginSkillInstructions(skills: PluginSkill[]) {
  return skills
    .map((skill) => {
      const description = skill.description.replace(/(?<![.!?])$/, ".");
      return `Available skill from the ${skill.pluginName} plugin: ${skill.name}.${skill.description ? ` ${description}` : ""} When the request involves this work, read its SKILL.md at ${JSON.stringify(skill.path)} and follow its instructions.`;
    })
    .join(" ");
}

export function agentInstructions(
  settings:
    | {
        permissionMode?: "ask" | "full-access";
        actionApprovals?: z.infer<typeof actionApprovals>;
      }
    | null
    | undefined,
  side: boolean,
  draftRoot?: string,
  pluginSkills: PluginSkill[] = [],
) {
  const off = actionGroup.options
    .filter((group) => settings?.actionApprovals?.[group] === "never")
    .map((group) => actionGroupLabels[group]);
  const workSystem = [
    workSystemCommonInstructions,
    settings?.permissionMode === "full-access"
      ? workSystemFullAccessInstructions
      : workSystemAskInstructions,
    workSystemIrreversibleInstructions,
    workSystemSkillInstructions,
  ];
  if (off.length)
    workSystem.push(
      `These Work System action groups are turned off for you in this run: ${off.join(", ")}. Don't call their tools. If the owner asks for one of these actions, say in your answer that it is turned off and that the owner can turn it on in this Agent's Work System actions.`,
    );
  return [
    side ? sideSystemInstructions : writeWithAiInstructions,
    pluginSkillInstructions(pluginSkills),
    workSystem.join(" "),
    draftRoot &&
      `Use the Work System MCP tool thread_update with threadId ${draftRoot} to write the body of this AI thread. If the owner asked you to write a thread, put the draft in its body. For a question or a task, write one or two sentences that describe the topic.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
