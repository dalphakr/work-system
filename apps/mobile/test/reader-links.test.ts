import assert from "node:assert/strict";
import test from "node:test";
import {
  glyphPositions,
  pageMatches,
  pdfSearchTerm,
} from "../src/files/find.ts";
import { readerAddress } from "../src/links.ts";

const origin = "https://workspace.example.test";
const parse = (path: string) => readerAddress(path, origin);

test("a report link keeps its compound key and issue even when commas and slashes are part of the key", () => {
  const result = parse(
    "/data/warehouse/schemas/:../tables/daily%2Forders?branch=OPS-012&row=North%2CEast,a%2Fb",
  );
  assert.deepEqual(result, {
    kind: "table",
    database: "warehouse",
    schema: "..",
    table: "daily/orders",
    branch: "OPS-012",
    row: ["North,East", "a/b"],
    entityLink: undefined,
  });
  assert.deepEqual(
    parse("/data/warehouse/entities/orders/keys/B%2CC,:.,:..?branch=OPS-012"),
    {
      kind: "entity",
      database: "warehouse",
      name: "orders",
      branch: "OPS-012",
      key: ["B,C", ".", ".."],
    },
  );
  assert.deepEqual(parse("/data/warehouse/metrics/Monthly%20revenue"), {
    kind: "metric",
    database: "warehouse",
    name: "Monthly revenue",
    branch: undefined,
  });
});

test("ambiguous links never fall back to an unfiltered or unpinned destination", () => {
  const path = "/data/warehouse/schemas/sales/tables/orders";
  for (const raw of [
    `${path}?branch=&row=1`,
    `${path}?branch=OPS-001&branch=OPS-002`,
    `${path}?row=1&row=2`,
    `${path}?row=1&entityLink=bad`,
    `${path}?entityLink=%7B%7D`,
    `${path}?row=%`,
    `${path}?sql=invalid`,
    `//stranger.example.test${path}`,
    `https://other@workspace.example.test${path}`,
    "/projects/OPS/files/src%2Fa.ts",
    "/projects/OPS/files/a.ts?pullId=1",
    "/projects/OPS/files/a.ts?ref=main",
    "/projects/OPS/files/a.ts#L9-L2",
    "/projects/OPS/files/.git/config",
  ])
    assert.equal(parse(raw), undefined, raw);
});

test("a file link preserves revision origin separately from a line range or PDF page", () => {
  const ref = "a".repeat(40);
  assert.deepEqual(
    parse(
      `${origin}/projects/OPS/files/Folder/Read%20me.mdx?ref=${ref}&pullId=pr1#L2-L20`,
    ),
    {
      kind: "file",
      identifier: "OPS",
      file: {
        path: "Folder/Read me.mdx",
        line: 2,
        endLine: 20,
        ref,
        refOrigin: { kind: "pull", pullId: "pr1" },
      },
    },
  );
  assert.deepEqual(parse(`/projects/OPS/files/Guide.pdf?ref=${ref}#page=4`), {
    kind: "file",
    identifier: "OPS",
    file: { path: "Guide.pdf", page: 4, ref, refOrigin: { kind: "project" } },
  });
});

test("a continuing IME word, correction and committed space keep source offsets on each page", () => {
  const page = "İ 😀 한 budget BUDGET [b]+";
  for (const value of ["ㅎ", "하", "한", "하", "한", "한 "])
    assert.equal(
      pageMatches(page, pdfSearchTerm(value), 1).length,
      value.trim() === "한" ? 1 : 0,
    );
  const hits = pageMatches(page, pdfSearchTerm("budget"), 2);
  assert.deepEqual(hits, [
    { page: 2, offset: 7, length: 6 },
    { page: 2, offset: 14, length: 6 },
  ]);
  assert.deepEqual(pageMatches(page, pdfSearchTerm("Budget "), 2), hits);
  assert.equal(pageMatches(page, "[b]+", 2).length, 1);
  assert.equal(pageMatches(page, "", 2).length, 0);
});

test("PDF highlights use the document advances through Hangul, spaces and kerning", () => {
  const text = glyphPositions([
    ...Array.from("승인한", (unicode) => ({ unicode, width: 1000 })),
    { unicode: " ", width: 320 },
    -20,
    { unicode: "A", width: 620 },
    { unicode: "😀", width: 1000 },
  ]);
  assert.equal(text?.text, "승인한 A😀");
  assert.deepEqual(
    text?.offsets,
    [0, 1000, 2000, 3000, 3340, 3960, 4460, 4960],
  );
  assert.equal(text?.width, 4960);
  assert.equal(glyphPositions([null]), undefined);
  assert.equal(glyphPositions([{ unicode: "a", width: 620 }, 800]), undefined);
  assert.equal(
    glyphPositions([{ unicode: "語", width: 980, isRotated: true }]),
    undefined,
  );
});
