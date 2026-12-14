import type { Parent, PhrasingContent, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Plugin } from "unified";

export interface TeamMention {
  organization: string;
  slug: string;
}

// The server reads the same pattern when it records team mentions (01 M-06).
const pattern = /(?<![\w@./-])@([A-Za-z\d](?:[A-Za-z\d-]{0,38}))\/([\w-]+)/gu;
const literalTypes = new Set(["link", "linkReference", "inlineCode", "code"]);

function teamKey(organization: string, slug: string) {
  return `${organization}/${slug}`.toLowerCase();
}

export function teamMentionKeys(
  teams: readonly TeamMention[],
): ReadonlySet<string> {
  return new Set(
    teams.map(({ organization, slug }) => teamKey(organization, slug)),
  );
}

export function teamMentionMatches(value: string, known: ReadonlySet<string>) {
  if (!known.size) return [];
  return [...value.matchAll(pattern)].filter(
    ([, organization = "", slug = ""]) =>
      known.has(teamKey(organization, slug)),
  );
}

/** Keep only the display identity of known teams mentioned in a queued body. */
export function matchingTeamMentions(
  source: string,
  teams: readonly TeamMention[],
): TeamMention[] {
  const known = teamMentionKeys(teams);
  if (!known.size) return [];

  const mentioned = new Set<string>();
  function collect(node: Parent) {
    for (const child of node.children) {
      if (child.type === "text") {
        for (const [, organization = "", slug = ""] of teamMentionMatches(
          child.value,
          known,
        ))
          mentioned.add(teamKey(organization, slug));
      } else if (!literalTypes.has(child.type) && "children" in child) {
        collect(child);
      }
    }
  }
  collect(fromMarkdown(source));
  return teams.flatMap(({ organization, slug }) =>
    mentioned.has(teamKey(organization, slug)) ? [{ organization, slug }] : [],
  );
}

function linkTeams(
  value: string,
  known: ReadonlySet<string>,
): PhrasingContent[] {
  const parts: PhrasingContent[] = [];
  let last = 0;
  for (const match of teamMentionMatches(value, known)) {
    const [text, organization = "", slug = ""] = match;
    if (match.index > last)
      parts.push({ type: "text", value: value.slice(last, match.index) });
    parts.push({
      type: "link",
      url: `https://github.com/orgs/${encodeURIComponent(organization)}/teams/${encodeURIComponent(slug)}`,
      data: { hProperties: { dataTeamMention: true } },
      children: [{ type: "text", value: text }],
    });
    last = match.index + text.length;
  }
  if (!parts.length) return [{ type: "text", value }];
  if (last < value.length)
    parts.push({ type: "text", value: value.slice(last) });
  return parts;
}

function visit(node: Parent, known: ReadonlySet<string>) {
  node.children = node.children.flatMap((child): RootContent[] => {
    if (child.type === "text") return linkTeams(child.value, known);
    if (!literalTypes.has(child.type) && "children" in child)
      visit(child, known);
    return [child];
  });
}

/** Draws the team mentions the server recorded as links to the GitHub team page. */
export const remarkTeamMentions: Plugin<[readonly TeamMention[]], Root> =
  (teams) => (tree) =>
    visit(tree, teamMentionKeys(teams));
