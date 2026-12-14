import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  formatSkillInvocation,
  formatSkillsForSystemPrompt,
  loadSkills,
} from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "@earendil-works/pi-agent-core/node";
import { missing, skillReferences } from "../prompt-skills.ts";

// Codex reads at most this many bytes of the project's instruction files.
const instructionLimit = 32 * 1024;

/** The folders from the repository root down to cwd, or cwd alone outside a repository. */
function projectFolders(cwd: string) {
  const folders = [cwd];
  let folder = cwd;
  while (!existsSync(join(folder, ".git"))) {
    const parent = dirname(folder);
    if (parent === folder) return [cwd];
    folder = parent;
    folders.unshift(folder);
  }
  return folders;
}

/** Skills from .agents/skills in the home folder and the project folders. */
export async function projectSkills(cwd: string) {
  const { skills } = await loadSkills(new NodeExecutionEnv({ cwd }), [
    join(homedir(), ".agents", "skills"),
    ...projectFolders(cwd).map((folder) => join(folder, ".agents", "skills")),
  ]);
  return skills;
}

/**
 * A prompt with skill chips from the composer's / menu (04 4-15). Like pi
 * coding agent's /skill:name, each chosen skill's instructions come before
 * the prompt, and the chip reads as /name where it was.
 */
export async function workSystemSkillPrompt(
  body: string,
  expanded: string,
  cwd: string,
) {
  const refs = skillReferences(body, "work-system");
  if (!refs.length) return expanded;
  const skills = await projectSkills(cwd);
  const blocks = new Set(
    refs.map((ref) => {
      const found = skills.filter((skill) => skill.name === ref.name);
      if (found.length !== 1 || !found[0]) throw missing(ref.name);
      return formatSkillInvocation(found[0]);
    }),
  );
  const text = refs.reduceRight(
    (prompt, ref) =>
      prompt.slice(0, ref.start) + "/" + ref.name + prompt.slice(ref.end),
    body,
  );
  const at = expanded.lastIndexOf(body);
  const prompt =
    at < 0
      ? text
      : expanded.slice(0, at) + text + expanded.slice(at + body.length);
  return [...blocks, prompt].join("\n\n");
}

/**
 * The project instruction files and skills for the Work System harness. Like
 * Codex, it reads AGENTS.md from the repository root down to the working
 * folder. A folder without one may have CLAUDE.md, as pi coding agent reads.
 * Skills come from .agents/skills in those folders and in the home folder.
 */
export async function projectContext(cwd: string) {
  const folders = projectFolders(cwd);
  const files: string[] = [];
  let remaining = instructionLimit;
  for (const folder of folders) {
    const path = [join(folder, "AGENTS.md"), join(folder, "CLAUDE.md")].find(
      (candidate) => existsSync(candidate),
    );
    if (!path || remaining <= 0) continue;
    // An unreadable file is left out like a missing one. The limit counts
    // UTF-8 bytes, and a character the limit cuts through is left out.
    const bytes = (await readFile(path).catch(() => Buffer.alloc(0))).subarray(
      0,
      remaining,
    );
    remaining -= bytes.length;
    const text = new TextDecoder().decode(bytes, { stream: true }).trim();
    if (text)
      files.push(`<instructions path="${path}">\n${text}\n</instructions>`);
  }
  const skills = await projectSkills(cwd);
  const parts = [
    files.length
      ? "Project instructions from the working folder and its parents. Follow them; the deeper file wins when they conflict.\n\n" +
        files.join("\n\n")
      : "",
    formatSkillsForSystemPrompt(skills),
  ].filter(Boolean);
  return parts.length ? "\n\n" + parts.join("\n\n") : "";
}
