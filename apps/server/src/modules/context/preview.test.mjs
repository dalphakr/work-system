import assert from "node:assert/strict";
import test from "node:test";
import { contextCommands } from "@work-system/protocol/context";
import { z } from "zod";
import { Registry } from "../../registry.ts";
import { evidencePreview } from "./evidence-text.ts";
import { project } from "./grounded-memory.ts";
import { register } from "./index.ts";

const id = "20000000-0000-4000-b001-000000000011";
const at = "2026-01-02T03:04:05.000Z";
const literal = `**Check** [${id}] [${id} @ ${at}] and \`</thread>\``;
const discussion = { id, at, kind: "Discussion", quote: literal };
const decision = { id, at, kind: "Decision", quote: "Use the **east** pier." };
const render = (result, more = {}) =>
  evidencePreview({ ...result, ids: [id], ...more });

test("the member preview opt-in does not change the delegated tool schema", () => {
  const { getThread } = contextCommands;
  const input = { threadId: id, parts: ["body"] };
  assert.deepEqual(getThread.input.parse(input), input);
  assert.equal(
    getThread.input.parse({ ...input, preview: true }).preview,
    true,
  );
  assert.equal(
    getThread.input.safeParse({ ...input, preview: "true" }).success,
    false,
  );
  const registry = new Registry();
  register(registry);
  const toSchema = (schema) =>
    z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  const server = registry.commands.get(getThread.name).definition.input;
  assert.deepEqual(
    toSchema(server),
    toSchema(
      getThread.input.omit({
        preview: true,
        summariesOnly: true,
        excludePrivateThreads: true,
      }),
    ),
  );
  assert.equal(server.parse({ ...input, preview: true }).preview, true);
});

test("compact and dated selections preserve literal Markdown and order without adding category labels", () => {
  const compact = project([discussion], 2000);
  assert.equal(compact.text, `- [${id}] ${literal}`);
  assert.equal(render(compact), `- ${literal}`);
  const full = project([decision, discussion], 2000);
  assert.equal(
    full.text,
    `- Decision [${id} @ ${at}] ${decision.quote}\n- Discussion [${id} @ ${at}] ${literal}`,
  );
  assert.equal(render(full), `- ${decision.quote}\n- ${literal}`);
  const dated = {
    facts: [discussion],
    text: `- Discussion [${id} @ ${at}] ${literal}`,
  };
  assert.equal(render(dated), `- ${literal}`);
  assert.equal(
    render(compact, { manual: "Inactive old edit" }),
    `- ${literal}`,
  );
  assert.equal(render(compact, { ids: [] }), "");
  assert.equal(render(compact, { facts: [decision] }), "");
});

test("only generated rows after an active edit lose their citations", () => {
  const manual = `- Decision [${id} @ ${at}] ${literal}\n\n[policy](https://example.test)`;
  const mixed = project([decision], 3000, new Set(), manual);
  assert.equal(
    render(mixed, { edited: true, manual }),
    `${manual}\n- ${decision.quote}`,
  );
  assert.equal(render(mixed, { edited: true, manual: "Old text" }), "");
  assert.equal(render({ text: manual, facts: [] }, { edited: true }), manual);
  const linked = { ...decision, quote: `See [private label](thread://${id}).` };
  assert.equal(
    render({
      facts: [linked],
      text: `- Decision [${id} @ ${at}] ${linked.quote}`,
    }),
    "- See Private conversation.",
  );
});

test("generated categories do not change meaning or remove identical author words", () => {
  const rows = [
    {
      id,
      at,
      kind: "Open",
      quote: "The survey passed. Final clearance remains pending.",
    },
    { id, at, kind: "Result", quote: "Two checks passed." },
    { id, at, kind: "Open", quote: "Open the rear entrance." },
    { id, at, kind: "Result", quote: "Result **confirmed** by the team." },
  ];
  const wire = project(rows, 2000);
  assert.deepEqual(new Set(wire.facts), new Set(rows));
  for (const { kind, quote } of rows)
    assert.ok(wire.text.includes(`- ${kind} [${id} @ ${at}] ${quote}`));
  assert.equal(render(wire), wire.facts.map((f) => `- ${f.quote}`).join("\n"));
});
