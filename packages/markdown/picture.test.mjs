import assert from "node:assert/strict";
import test from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import {
  declaredPictureCandidates,
  readPictureCandidate,
  readProjectPicture,
} from "./src/picture.ts";

test("project picture selection exposes only inert URLs and grants only declared candidates at that revision", () => {
  const picture =
    "<picture><source media='(min-width: 1px)' srcset='assets/local.png 1x, https://example.test/public.png 2x'><img src='fallback.png' alt='시료'></picture>";
  const parsed = readProjectPicture(picture);
  assert.ok(parsed);
  const [fallback, local, external] = parsed.candidates;
  assert.equal(parsed.picture.image.src, fallback.token);
  assert.match(fallback.token, /^data:image\/gif;base64,/);
  assert.equal(
    parsed.picture.sources[0].srcSet,
    `${local.token} 1x, ${external.token} 2x`,
  );
  assert.deepEqual(
    parsed.candidates.map((item) => item.target),
    ["fallback.png", "assets/local.png", "https://example.test/public.png"],
  );
  assert.equal(external.markdown, undefined);
  assert.equal(readPictureCandidate(local.markdown), "assets/local.png");
  const source = "문단 " + picture + " 끝";
  const declarations = (text) =>
    declaredPictureCandidates(fromMarkdown(text), text);
  assert.deepEqual(
    [...declarations(source).values()],
    ["fallback.png", "assets/local.png"],
  );
  for (const other of [
    source.replace("local.png", "fixed.png"),
    "```html\n" + picture + "\n```",
    "`" + picture + "`",
  ])
    assert.equal(declarations(other).has(local.markdown), false);
  assert.equal(
    readPictureCandidate(local.markdown.replace(/^picture:1/, "picture:9")),
    undefined,
  );
  for (const target of [
    "/assets/private.png",
    "//host.test/a.png",
    "data:image/png,a",
    "attachment://photo.png",
    "a.png:2",
    "index.html",
  ])
    assert.equal(
      readProjectPicture(picture.replace("assets/local.png", target)),
      undefined,
    );
});
