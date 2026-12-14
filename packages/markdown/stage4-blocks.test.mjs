import assert from "node:assert/strict";
import test from "node:test";
import { readProjectDocument } from "./src/document-index.ts";
import { projectResultLink } from "./src/syntax.ts";
import { parseSearch, searchDocuments } from "./src/vault-search.ts";

const documents = [
  readProjectDocument(
    "ops/Deploy.md",
    "---\nstatus: open\ntags: [ops/release]\n---\n# Rollback\n\nRun the rollback script.\n\n- [ ] Check logs\n- [x] Notify #team\n",
  ),
  readProjectDocument(
    "notes/Meeting.md",
    "Discussed #26 and the deploy plan.\n\n```\n#not-a-tag\n```\n",
  ),
  readProjectDocument("Archive.md", "Old rollback notes"),
];

function paths(query) {
  return searchDocuments(parseSearch(query), documents).map(
    (result) => result.document.path,
  );
}

test("query blocks read Obsidian search terms, phrases, OR and exclusion", () => {
  assert.deepEqual(paths("rollback"), ["Archive.md", "ops/Deploy.md"]);
  assert.deepEqual(paths('"rollback script"'), ["ops/Deploy.md"]);
  assert.deepEqual(paths("rollback -old"), ["ops/Deploy.md"]);
  assert.deepEqual(paths("plan OR notes"), ["Archive.md", "notes/Meeting.md"]);
  assert.deepEqual(paths("/roll(back)? script/"), ["ops/Deploy.md"]);
});

test("query operators narrow where a term matches", () => {
  assert.deepEqual(paths("file:meeting"), ["notes/Meeting.md"]);
  assert.deepEqual(paths("path:ops/"), ["ops/Deploy.md"]);
  assert.deepEqual(paths("tag:#ops"), ["ops/Deploy.md"]);
  assert.deepEqual(paths("tag:team"), ["ops/Deploy.md"]);
  assert.deepEqual(paths("tag:not-a-tag"), []);
  assert.deepEqual(paths("task-todo:logs"), ["ops/Deploy.md"]);
  assert.deepEqual(paths("task-done:logs"), []);
  assert.deepEqual(paths("line:(rollback script)"), ["ops/Deploy.md"]);
  assert.deepEqual(paths("[status:open]"), ["ops/Deploy.md"]);
  assert.deepEqual(paths("[status]"), ["ops/Deploy.md"]);
  assert.deepEqual(paths("match-case:Rollback"), ["ops/Deploy.md"]);
});

test("query results highlight content matches outside exclusions", () => {
  const [result] = searchDocuments(
    parseSearch("script -meeting"),
    documents.slice(0, 1),
  );
  assert.ok(result);
  const text = result.document.text;
  assert.deepEqual(
    result.matches.map(({ start, end }) => text.slice(start, end)),
    ["script"],
  );
});

test("a numeric hash is a GitHub reference, not a tag", () => {
  assert.deepEqual(documents[1]?.tags, []);
  assert.deepEqual(documents[0]?.tags, ["#team"]);
});

test("query syntax errors are reported for the block", () => {
  assert.throws(() => parseSearch('"open'), /Close the quoted phrase/);
  assert.throws(() => parseSearch("(a OR b"), /Close the parenthesis/);
  assert.throws(() => parseSearch("  "), /Write a search query/);
});

test("a result link opens only a Markdown document of a query or base block", () => {
  const source = "# Notes\n\n```query\ntag:#ops\n```\n";
  assert.equal(
    projectResultLink(source, "[[notes/Deploy.md]]"),
    "notes/Deploy.md",
  );
  assert.equal(projectResultLink(source, "[[board.canvas]]"), undefined);
  assert.equal(projectResultLink(source, "[[Deploy.md#Rollback]]"), undefined);
  assert.equal(projectResultLink(source, "![[Deploy.md]]"), undefined);
  assert.equal(
    projectResultLink("No blocks here.", "[[notes/Deploy.md]]"),
    undefined,
  );
  assert.equal(
    projectResultLink("> ```base\n> views: []\n> ```", "[[a.md]]"),
    "a.md",
  );
});
