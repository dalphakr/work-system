import type { ContextFact } from "@work-system/db/schema/context";
import { neutralMarkdown } from "./conversation-content.ts";

// The same serializers price a row for selection and verify the exact
// representation of a cached selection. The caller owns all selection.
export const compactFact = (f: ContextFact) => `- [${f.id}] ${f.quote}`;
export const datedFact = (f: ContextFact) =>
  `- ${f.kind} [${f.id} @ ${f.at}] ${f.quote}`;

type Evidence = {
  text: string;
  ids: readonly string[];
  facts?: readonly ContextFact[];
  edited?: boolean;
  manual?: string;
};

// A preview is another rendering of the selected facts, never a cleanup
// pass over Markdown. A manual prefix can itself look like an evidence row.
// Do not use dormant edits, or quotes absent from the authorized selection.
export function evidencePreview({
  text,
  ids,
  facts,
  edited,
  manual,
}: Evidence) {
  if (!facts?.length) return edited ? text : "";
  const covered = new Set(ids);
  if (facts.some((fact) => !covered.has(fact.id))) return "";
  const prefix = edited ? manual : undefined;
  if (edited && !prefix) return "";
  const compact =
    !prefix &&
    facts.every((f) => f.kind === "Discussion") &&
    facts.map(compactFact).join("\n") === text;
  const lines = prefix ? [prefix] : [];
  // A filtered list can contain just Discussion facts even if the original
  // selection needed dated rows. Confirm the full serialization either way.
  if (!compact && [...lines, ...facts.map(datedFact)].join("\n") !== text)
    return "";
  // Retrieval categories describe the selection, never the author's words.
  for (const fact of facts) lines.push(`- ${neutralMarkdown(fact.quote)}`);
  return lines.join("\n");
}
