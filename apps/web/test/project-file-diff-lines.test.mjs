import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
});
test.after(() => vite.close());

const { ChangedFiles } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/pr/changed-files",
);
const { DiffFile, DiffSection } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/pr/diff",
);

const binary = {
  path: "docs/assets/intro.ogg",
  additions: 0,
  deletions: 0,
  lineCountsAvailable: false,
};
const emptyText = { path: "docs/empty.txt", additions: 0, deletions: 0 };
const counts = /data-slot="line-changes"/g;

test("the changed files list omits text counts only for files without line counts", () => {
  const html = renderToStaticMarkup(
    createElement(ChangedFiles, { files: [binary, emptyText] }),
  );
  assert.match(html, /intro\.ogg/);
  assert.match(html, /empty\.txt/);
  assert.equal(html.match(counts)?.length, 1);
  assert.match(html, />\+0</);
  assert.match(html, />-0</);
});

test("a confirmed binary diff keeps its byte sizes and GitHub action in place of line counts", () => {
  const html = renderToStaticMarkup(
    createElement(DiffFile, {
      file: { path: binary.path, additions: 0, deletions: 0 },
      isBinary: true,
      byteSize: { before: 18_432, after: 24_576 },
      githubUrl: "https://github.com/acme/project/pull/1/files",
    }),
  );
  assert.doesNotMatch(html, counts);
  assert.match(html, /Binary file changed · 18 KB → 24 KB/);
  assert.match(html, /Open in GitHub/);
});

test("diff totals count every file and use only the files with line counts", () => {
  const html = renderToStaticMarkup(
    createElement(DiffSection, {
      files: [
        { ...binary, additions: 10, deletions: 20 },
        { ...emptyText, additions: 7, deletions: 2 },
      ],
    }),
  );
  assert.match(html, /2 files changed/);
  assert.match(html, />\+7</);
  assert.match(html, />-2</);

  const binaryOnly = renderToStaticMarkup(
    createElement(DiffSection, { files: [binary] }),
  );
  assert.match(binaryOnly, /1 file changed/);
  assert.doesNotMatch(binaryOnly, counts);

  const textOnly = renderToStaticMarkup(
    createElement(DiffSection, { files: [emptyText] }),
  );
  assert.match(textOnly, />\+0</);
  assert.match(textOnly, />-0</);
});
