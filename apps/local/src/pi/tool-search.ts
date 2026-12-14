import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type Tool, Type } from "@earendil-works/pi-ai";

/**
 * The most tools one model request may carry where the provider is known to
 * limit them. OpenAI takes 128, for an API key and a ChatGPT plan alike (P-319).
 */
export function providerToolLimit(provider: string): number | undefined {
  return provider === "openai" ? 128 : undefined;
}

const searchInput = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: 500,
    description:
      "What you want to do, in a few words, such as 'create issue' or 'github pull request'",
  }),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 20,
      description: "The most tools to return. Defaults to 8.",
    }),
  ),
});

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

// 1 for the query word itself, and half for a longer or shorter form of it, such as issue and issues.
function mentions(list: string[], term: string) {
  if (list.includes(term)) return 1;
  const related = list.some(
    (word) =>
      term.length >= 3 &&
      word.length >= 3 &&
      (word.startsWith(term) || term.startsWith(word)),
  );
  return related ? 0.5 : 0;
}

/**
 * Codex's tool_search for a run whose tools pass the provider's limit (P-319).
 * The deferred tools stay out of the model requests until the search finds
 * them, and then the next requests of the run carry them.
 */
export function toolSearch(deferred: readonly AgentTool[], capacity: number) {
  const deferredNames = new Set(deferred.map((tool) => tool.name));
  // The tools found so far, the latest last. The oldest give way past the capacity.
  const found: string[] = [];
  const tool: AgentTool<typeof searchInput, undefined> = {
    name: "tool_search",
    label: "Tool search",
    description: `Find tools that are not loaded yet among ${deferred.length}: the Work System workspace tools and the tools of the user's MCP servers, named mcp__{server}__{tool}. Search by what you want to do. The tools it finds can be called from your next step.`,
    parameters: searchInput,
    execute: async (_id, input) => {
      const terms = words(input.query);
      const matches = deferred
        .map((candidate) => {
          const name = words(candidate.name.replaceAll("_", " "));
          const about = words(`${candidate.label} ${candidate.description}`);
          const score = terms.reduce(
            (sum, term) =>
              sum + 3 * mentions(name, term) + mentions(about, term),
            0,
          );
          return { candidate, score };
        })
        .filter((match) => match.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.min(input.limit ?? 8, capacity));
      if (!matches.length)
        return {
          content: [
            { type: "text", text: "No tools matched. Try other words." },
          ],
          details: undefined,
        };
      for (const { candidate } of matches) {
        const index = found.indexOf(candidate.name);
        if (index >= 0) found.splice(index, 1);
        found.push(candidate.name);
      }
      found.splice(0, Math.max(found.length - capacity, 0));
      return {
        content: [
          {
            type: "text",
            text: `These tools can be called from your next step:\n${matches
              .map(
                ({ candidate }) =>
                  `- ${candidate.name}: ${candidate.description.replace(/\s+/g, " ").slice(0, 300)}`,
              )
              .join("\n")}`,
          },
        ],
        details: undefined,
      };
    },
  };
  /** The tools a model request carries: all but the deferred tools not found yet. */
  const offered = (tools: Tool[]) =>
    tools.filter(
      (candidate) =>
        !deferredNames.has(candidate.name) || found.includes(candidate.name),
    );
  return { tool, offered };
}
