import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { z } from "zod";
import type { Codex, Fields } from "./codex.ts";
import { LocalError } from "./http.ts";

type Harness = "codex" | "claude" | "work-system";
export interface Skill {
  name: string;
  description: string;
  source: string;
  enabled: boolean;
  path?: string;
}
function validName(name: string) {
  return (
    !!name &&
    name.length <= 256 &&
    !/[\s/\\?#]/u.test(name) &&
    name !== "." &&
    name !== ".."
  );
}
export function missing(name: string) {
  return new LocalError(
    "skill_unavailable",
    `${name} is not available on this device.`,
    409,
  );
}
export function skillReferences(body: string, harness: Harness) {
  const refs: { name: string; start: number; end: number }[] = [];
  if (!body.includes("skill://")) return refs;
  const doc = fromMarkdown(body);
  function visit(n: typeof doc | (typeof doc.children)[number]) {
    if (n.type === "link" && n.url.startsWith("skill://")) {
      const link = /^skill:\/\/(codex|claude|work-system)\/([^/?#]+)$/u.exec(
        n.url,
      );
      if (!link?.[2]) throw missing("Skill");
      let name: string;
      try {
        name = decodeURIComponent(link[2]);
      } catch {
        throw missing("Skill");
      }
      if (!validName(name)) throw missing("Skill");
      if (
        link[1] !== harness ||
        n.children.length !== 1 ||
        n.children[0]?.type !== "text" ||
        n.children[0].value !== "/" + name
      )
        throw missing(name);
      const start = n.position?.start.offset,
        end = n.position?.end.offset;
      if (start !== undefined && end !== undefined)
        refs.push({ name, start, end });
    } else if ("children" in n) for (const child of n.children) visit(child);
  }
  visit(doc);
  return refs;
}
export async function codexSkills(rpc: Codex, cwd: string) {
  const { data } = z
    .object({
      data: z.array(
        z.object({
          cwd: z.string(),
          skills: z.array(
            z.object({
              name: z.string(),
              description: z.string(),
              path: z.string(),
              enabled: z.boolean(),
              scope: z.string(),
            }),
          ),
        }),
      ),
    })
    .parse(await rpc.rpc("skills/list", { cwds: [cwd], forceReload: true }));
  const root = await realpath(cwd);
  const entries: Skill[] = [];
  for (const entry of data) {
    if (entry.cwd !== cwd && entry.cwd !== root) continue;
    for (const skill of entry.skills)
      if (validName(skill.name) && isAbsolute(skill.path))
        entries.push({ ...skill, source: skill.scope });
  }
  return entries;
}
export function skillActions(harness: Harness, skills: Skill[]) {
  return [...new Set(skills.map((s) => s.name))]
    .filter(validName)
    .map((name) => {
      const options = skills.filter((s) => s.name === name && s.enabled);
      const s = options[0] ?? skills.find((s) => s.name === name);
      return {
        id: `skill://${harness}/${encodeURIComponent(name)}`,
        kind: "skill",
        name,
        description: s?.description ?? "",
        source: s?.source ?? harness,
        available: options.length === 1,
        ...(options.length !== 1 && {
          unavailableReason: missing(name).message,
        }),
        slash: "/" + name,
      };
    });
}
export async function skillInput(
  body: string,
  expanded: string,
  input: Fields[],
  rpc: Codex,
  cwd: string,
  remember: (path: string, name: string) => void,
) {
  const refs = skillReferences(body, "codex");
  if (!refs.length) return input;
  const skills = await codexSkills(rpc, cwd);
  const parts: Fields[] = [];
  const addText = (text: string) => {
    if (text.trim()) parts.push({ type: "text", text, text_elements: [] });
  };
  let pos = 0;
  // The context around the prompt (project directory, cache, history, and the
  // closing </request>) applies to a skill-only prompt too.
  const { before, after } = aroundPrompt(expanded, body);
  addText(before);
  for (const ref of refs) {
    addText(body.slice(pos, ref.start));
    const found = skills.filter((s) => s.enabled && s.name === ref.name);
    const path = found[0]?.path;
    if (found.length !== 1 || !path) throw missing(ref.name);
    remember(path, ref.name);
    parts.push({ type: "skill", name: ref.name, path });
    pos = ref.end;
  }
  addText(body.slice(pos));
  addText(after);
  if (typeof input[0]?.text === "string")
    addText(input[0].text.slice(expanded.length));
  return [...parts, ...input.slice(1)];
}
// The prompt sits last in the expanded text, before an optional </request>
// (04 8-7).
function aroundPrompt(expanded: string, body: string) {
  const closing = "\n</request>";
  const end = expanded.endsWith(body + closing)
    ? expanded.length - closing.length
    : expanded.length;
  if (!expanded.slice(0, end).endsWith(body)) return { before: "", after: "" };
  return {
    before: expanded.slice(0, end - body.length),
    after: expanded.slice(end),
  };
}
export function claudeSkillPrompt(
  body: string,
  expanded: string,
  skills: Skill[],
) {
  const refs = skillReferences(body, "claude");
  if (!refs.length) return expanded;
  for (const ref of refs)
    if (skills.filter((s) => s.enabled && s.name === ref.name).length !== 1)
      throw missing(ref.name);
  const remainder = refs
    .reduceRight((s, r) => s.slice(0, r.start) + s.slice(r.end), body)
    .trim();
  const { before, after } = aroundPrompt(expanded, body);
  const args = before + remainder + after;
  return [
    ...refs.map((r) => "/" + r.name),
    ...(args.trim() ? [args.trim()] : []),
  ].join(" ");
}
