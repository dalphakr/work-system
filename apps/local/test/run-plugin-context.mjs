import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  formatPluginScreenContext,
  RunPluginContexts,
} from "../src/run-plugin-context.ts";

const screen = {
  id: "frame",
  plugin: "crm",
  title: 'The "CRM" <view>',
  resource: "ui://crm/file",
  entrypoint: "file",
  file: "CRM:Clients/Maple.company",
};

test("15-3 formats text and JSON before truncating the combined context by character", () => {
  const context = formatPluginScreenContext({
    ...screen,
    content: [{ type: "text", text: "</plugin_context>" }],
    structuredContent: { stage: "Open" },
  });
  assert.match(context, /title="The &quot;CRM&quot; &lt;view&gt;"/);
  assert.match(context, /file="CRM:Clients\/Maple.company"/);
  assert.match(
    context,
    /\n&lt;\/plugin_context>\n\{"stage":"Open"\}\n<\/plugin_context>$/,
  );
  const long = formatPluginScreenContext({
    ...screen,
    content: [{ type: "text", text: "😀".repeat(20_001) }],
    structuredContent: { stage: "Open" },
  });
  assert.equal(long.split("\n")[1], "😀".repeat(20_000));
  assert.equal(long.split("\n")[2], "<omitted>18</omitted>");
});

test("15-3 sends only changed screens when continuing the same native session", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const contexts = new RunPluginContexts(db);
    const before = {
      ...screen,
      structuredContent: { label: "Maple", stage: "Open" },
    };
    const after = { ...screen, structuredContent: { stage: "Closed" } };
    contexts.remember("first", [before]);
    const first = contexts.forRun("first", "conversation");
    assert.match(first.text(), /"Open"/);
    first.sent("native-session");
    contexts.remember("reordered", [
      { ...before, structuredContent: { stage: "Open", label: "Maple" } },
    ]);
    assert.equal(
      contexts.forRun("reordered", "conversation").text("native-session"),
      "",
    );
    contexts.copy("retry", "first");
    const retry = contexts.forRun("retry", "conversation");
    assert.equal(retry.text("native-session"), "");
    assert.match(retry.text("new-native-session"), /"Open"/);
    assert.match(
      contexts.forRun("retry", "side").text("native-session"),
      /"Open"/,
    );
    contexts.remember("next", [after]);
    const next = contexts.forRun("next", "conversation");
    assert.match(next.text("native-session"), /"Closed"/);
    assert.doesNotMatch(next.text("native-session"), /"Open"/);
    next.sent("native-session");
    assert.equal(next.text("native-session"), "");
    assert.equal(contexts.forRun("legacy-run", "conversation").text(), "");
  } finally {
    db.close();
  }
});
