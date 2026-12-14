import assert from "node:assert/strict";
import test from "node:test";
import { normalizeLocalMarkdownLinks } from "@work-system/markdown/local-links";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { readTagAttributes } from "./src/app-directive-syntax.ts";
import { readEvidenceDisclosureOpening } from "./src/evidence-details.ts";
import { firstLine, previewText } from "./src/first-line.ts";
import { tableCellStyle } from "./src/html-table.ts";
import {
  attachmentId,
  attachmentReference,
  fileReference,
  groupRawInlines,
  hideBlockIds,
  inlineFootnoteContent,
  inlineMathFormula,
  inlineParts,
  isHiddenCommentBlock,
  isHiddenInlineComment,
  isRawBlock,
  isTagBlock,
  isWidgetBlock,
  mapInlineHtmlMarks,
  markdownProjectIssues,
  matchWikiPath,
  pickerWikiPath,
  readHtmlInlineColors,
  resolveFile,
  resolveWikiFile,
  visibleMarkdownBlocks,
} from "./src/syntax.ts";
import { readMarkdownToggle } from "./src/toggle.ts";

const files = [
  "docs/안내.md",
  "README.md",
  "docs/assets/flow.png",
  "docs/안내서.pdf",
];
const documentPath = files[0];

test("product issue identifiers keep GitHub numbers, URLs and escaped text literal", () => {
  const text =
    "PRA-003 (pra-004를) #26 GH-026 owner/PRA-005 https://test/PRA-006 PRA-007x";
  assert.deepEqual(
    [...markdownProjectIssues(text)].map(([token]) => token),
    ["PRA-003", "pra-004"],
  );

  const source = "PRA\\-003 다음 PRA-003";
  const [paragraph] = fromMarkdown(source).children;
  assert.deepEqual(inlineParts(paragraph.children[0], source), [
    "",
    { kind: "literal", text: "PRA-003", raw: "PRA\\-003" },
    " 다음 ",
    { kind: "projectIssue", text: "PRA-003", identifier: "PRA-003" },
    "",
  ]);
});

test("Wiki targets use actual project paths independently of the source folder", () => {
  const context = { files, documentPath };
  assert.equal(resolveWikiFile("README", context)?.path, "README.md");
  assert.deepEqual(resolveWikiFile("docs/안내서.pdf#page=3", context), {
    path: "docs/안내서.pdf",
    page: 3,
  });
  assert.deepEqual(resolveWikiFile("docs/안내서.pdf", context), {
    path: "docs/안내서.pdf",
  });
  assert.equal(
    matchWikiPath("ASSETS/FLOW", files, documentPath),
    "docs/assets/flow.png",
  );
  assert.equal(matchWikiPath("docs/README", files, documentPath), undefined);
  assert.equal(
    matchWikiPath("assets/flow.jpg", files, documentPath),
    undefined,
  );
  assert.equal(
    matchWikiPath("file.png", ["file.png.md"], documentPath),
    undefined,
  );
});

test("ambiguous Wiki names prefer the source folder, shorter path, then lexical order", () => {
  const paths = ["z/spec.md", "x/sub/spec.md", "a/SPEC.txt"];
  assert.equal(matchWikiPath("SPEC", paths, "x/sub/page.md"), "x/sub/spec.md");
  assert.equal(matchWikiPath("spec", paths, documentPath), "z/spec.md");
  assert.equal(matchWikiPath("spec", ["z/Spec.md", "a/spec.md"]), "a/spec.md");
});

test("picked Markdown names still select the intended file after extensionless matching", () => {
  const files = [
    "docs/plan.md",
    "docs/plan.js",
    "guide/plan.md",
    "release.v1.md",
  ];
  for (const path of files) {
    const target = pickerWikiPath(path, files);
    assert.equal(matchWikiPath(target, files, "docs/page.md"), path);
  }
  assert.equal(pickerWikiPath("guide/plan.md", files), "guide/plan");
  assert.equal(pickerWikiPath("diagram.png", ["diagram.png"]), "diagram.png");
});

test("attachment identity stays bound to the original while each embed selects its own page", () => {
  const id = "d65dc702-68ab-4b07-ba46-111413f52572";
  const uri = `attachment://${id.toUpperCase()}`;
  for (const page of [1, 3]) {
    assert.equal(attachmentId(`${uri}#page=${page}`), id);
    assert.deepEqual(attachmentReference(`${uri}#page=${page}`), { id, page });
  }
  assert.deepEqual(attachmentReference(uri), { id });
  for (const suffix of [
    "#page=0",
    "#page=-2",
    "#page=2.5",
    "#page=9007199254740992",
    "#page=2&file=x",
    "#page=1#page=3",
    "?page=3",
    "/other",
  ]) {
    assert.equal(attachmentReference(uri + suffix), undefined);
  }
});

test("file mention ordinals and source ranges match the authored Markdown", async () => {
  const { fileMentionTokens } = await import("./src/file-mentions.ts");
  const origin = "https://work.example.test";
  const references = [
    "[[same|First]]",
    "【F:src/a.ts†L9-L11】",
    "![[same]]",
    "[code](/projects/P/files/src/a.ts#L12)",
  ];
  const body = [
    "`[[ignored]]`",
    "\\[[same]]",
    "[outside](https://external.test/projects/P/files/no.md)",
    "![upload](attachment://00000000-0000-4000-8000-000000000001#page=3)",
    ...references,
  ].join(" ");
  const parsed = fileMentionTokens(body, origin);
  assert.deepEqual(
    parsed.map((t) => body.slice(t.start, t.end)),
    references,
  );
  assert.deepEqual(
    parsed.map((t) => [t.path, t.line, t.project]),
    [
      ["same", undefined, undefined],
      ["src/a.ts", 9, undefined],
      ["same", undefined, undefined],
      ["src/a.ts", 12, "P"],
    ],
  );
});

test("agent links retain line targets and leave outside references verbatim", () => {
  const local = '[코드](</tmp/project A/src/한 글.ts:12> "제목")';
  const definition = "[doc]: /tmp/project%20A/docs/readme.md#L17";
  const outside = '[원본 **표시**](</tmp/project AB/src/a.ts:4>  "그대로")';
  const escaped = "[별칭](</tmp/project A/../other/a.ts:5>)";
  const code = "`[literal](</tmp/project A/src/a.ts:1>)`";
  const lines = [local, "", definition, "", outside, escaped, code, ""];
  assert.equal(
    normalizeLocalMarkdownLinks(lines.join("\r\n"), "/tmp/project A/"),
    [
      '[코드](<src/한 글.ts:12> "제목")',
      "",
      "[doc]: docs/readme.md#L17",
      "",
      outside,
      escaped,
      code,
      "",
    ].join("\r\n"),
  );
});

test("local roots ignore only trailing slashes and retain the directory boundary", () => {
  const slashes = "/".repeat(16384);
  const localRoot = `/repo${slashes}`;
  assert.deepEqual(resolveFile("/repo/문서.md#L4", { localRoot }), {
    path: "문서.md",
    line: 4,
  });
  assert.equal(resolveFile("/repo2/file", { localRoot }), undefined);
  assert.equal(resolveFile("/repo/../file", { localRoot }), undefined);
  assert.equal(resolveFile("/file", { localRoot: slashes }), undefined);
  assert.equal(
    resolveFile("/repo/file", { localRoot: `${localRoot}a` }),
    undefined,
  );
});

test("posted file selections bind each ordinal to its original source occurrence", async () => {
  const { postedFileScope } = await import("./src/posted-files.ts");
  const source =
    "한글 `[[spec]]` [[spec]] / [[spec|답글]] [파일](docs/spec.md:4)";
  const first = { projectId: "PRA", path: "drafts/spec.md", line: 12 };
  const second = { projectId: "PRA", path: "docs/spec.md", line: 4 };
  const { files } = postedFileScope(source, [
    { ordinal: 1, ...second },
    { ordinal: 0, ...first },
    { ordinal: 2, ...second, line: 12 },
  ]);
  assert.deepEqual(
    [...files.values()],
    [{ ...first, selectedOrdinal: 0 }, { ...second, selectedOrdinal: 1 }, null],
  );
  assert.equal(files.get(source.indexOf("[[spec]]")), undefined);
  assert.equal(files.get(source.lastIndexOf("[[spec]]")).selectedOrdinal, 0);
  assert.equal(
    postedFileScope(source, []).files.get(source.indexOf("[[spec|")),
    null,
  );
});

test("posted aliases use only the saved selection for each readable occurrence", async () => {
  const { postedFileScope } = await import("./src/posted-files.ts");
  const alias = "[[배포|운영 지침]]";
  const source = [
    alias,
    alias,
    alias,
    "[[./배포]]",
    "[[docs/배포]]",
    "[[배포.md]]",
    "[[배포#L9]]",
    "[[그림]]",
    "[외부 문서](docs/배포.md)",
    "[[ship]]",
  ].join(" ");
  const stored = { projectId: "PRA", path: "docs/ship.md", line: 12 };
  // The middle occurrence is absent from this reader's response.
  const choices = [0, 2, 3, 4, 5, 6, 7, 8, 9].map((ordinal) => ({
    ...stored,
    ordinal,
    ...(ordinal === 2 && { path: "draft/other.markdown" }),
    ...(ordinal === 7 && { path: "docs/ship.png" }),
  }));
  const { files } = postedFileScope(source, choices);
  assert.deepEqual(
    [...files.values()],
    [
      { ...stored, selectedOrdinal: 0 },
      null,
      { ...stored, path: "draft/other.markdown", selectedOrdinal: 2 },
      null,
      null,
      null,
      null,
      null,
      null,
      { ...stored, selectedOrdinal: 9 },
    ],
  );
});

test("identical posted chips retain their own selected ordinal", async () => {
  const { postedFileScope } = await import("./src/posted-files.ts");
  const target = { projectId: "PRA", path: "docs/spec.md", line: 4 };
  const source = "[[spec]] / [[spec]] / [[spec]]";
  const { files } = postedFileScope(source, [
    { ...target, ordinal: 2 },
    { ...target, ordinal: 0 },
  ]);
  assert.deepEqual(
    [...files.values()],
    [
      { ...target, selectedOrdinal: 0 },
      null,
      { ...target, selectedOrdinal: 2 },
    ],
  );
});

test("Markdown embeds preserve the heading or block on the resolved file", () => {
  const path = "docs/일정.md";
  const files = [path];
  assert.deepEqual(fileReference(`${path}#%ED%9A%8C%EC%9D%98`), {
    path,
    heading: "회의",
  });
  assert.deepEqual(resolveWikiFile("일정#회의", { files }), {
    path,
    heading: "회의",
  });
  assert.deepEqual(resolveWikiFile("일정#%5Edecision", { files }), {
    path,
    block: "decision",
  });
  assert.deepEqual(resolveWikiFile("일정#L9-L10", { files }), {
    path,
    line: 9,
    endLine: 10,
  });
  assert.deepEqual(fileReference(`${path}#L10-L9`), { path });
  assert.deepEqual(resolveWikiFile("일정", { files }), { path });
  assert.deepEqual(fileReference("docs/icon.svg#logo"), {
    path: "docs/icon.svg",
  });
  assert.deepEqual(fileReference(`${path}#%ZZ`), { path });
});

test("DM previews show the words a reader sees (05 DM-25)", () => {
  const fileId = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
  const file = (id) =>
    id === fileId ? { name: "plan.pdf", preview: false } : undefined;
  assert.equal(previewText("See [[docs/plan.md]] now"), "See plan.md now");
  assert.equal(previewText("See [[docs/plan.md|the plan]]"), "See the plan");
  assert.equal(
    previewText(`[plan.pdf][a]\n\n[a]: attachment://${fileId}`, file),
    "plan.pdf",
  );
  assert.equal(previewText("> ![[docs/flow.png]]"), "Embed");
  assert.equal(previewText("- ![[docs/flow.png]]"), "Embed");
  assert.equal(
    previewText(
      '{% ws_widget plugin="crm" resource="ui://crm/card" result="01989e59-289d-732e-a844-ef3e5e57af97" /%}',
    ),
    "Widget",
  );
  assert.equal(
    previewText(
      '앞 문단\n\n{% ws_widget plugin="crm" resource="ui://crm/card" /%}',
    ),
    "앞 문단",
  );
  // CommonMark 4.7: first definition wins, and definitions inside blockquotes
  // are skipped when picking the first line.
  assert.equal(
    previewText(
      `[plan.pdf][a]\n\nReal words\n\n[a]: attachment://${fileId}\n[a]: https://example.com/later`,
      file,
    ),
    "Real words",
  );
  assert.equal(
    firstLine("> [a]: https://example.com\n>\n> Quoted [a]"),
    "Quoted a",
  );
});

test("directive attributes preserve escapes and adjacent quoted fields without skipping bad input", () => {
  assert.deepEqual(
    readTagAttributes(String.raw` title="a\"b\\c"next-key="" _x=y=z `),
    { title: 'a"b\\c', "next-key": "", _x: "y=z" },
  );
  const gap = " ".repeat(16384);
  assert.deepEqual(readTagAttributes(`${"a=x ".repeat(2048)}a=y${gap}`), {
    a: "y",
  });
  for (const raw of [`${gap}! a=x`, "a= x", 'a="x\\\ny"', 'a="unfinished\\'])
    assert.equal(readTagAttributes(raw), undefined);
});

test("tag and widget block predicates share one rule across view, preview, and editor (01 M-04, 06 FM-03)", () => {
  const widget =
    '{% ws_widget plugin="crm" resource="ui://crm/card" result="01989e59-289d-732e-a844-ef3e5e57af97" /%}';
  assert.equal(isWidgetBlock(widget), true);
  assert.equal(isTagBlock(widget), true);
  assert.equal(isWidgetBlock(`  ${widget}  `), true);

  // Two tags or trailing prose must not match as a single widget/tag block.
  assert.equal(isWidgetBlock(`${widget} ${widget}`), false);
  assert.equal(isTagBlock(`${widget} ${widget}`), false);
  assert.equal(isWidgetBlock(`${widget} extra {% other /%}`), false);
  assert.equal(isTagBlock(`${widget} trailing`), false);
  assert.equal(isWidgetBlock("{% /ws_widget %}"), false);
  assert.equal(isWidgetBlock("{% ws_widget_extra /%}"), false);

  // Unknown single, closing, and paired tags are raw tag blocks.
  for (const block of [
    '{% bar_chart data="sales" x="category" /%}',
    '{% details title="점검" %}',
    "{% /details %}",
    '{% custom_box title="a_b" %}\n내용\n{% /custom_box %}',
    '{% iframe src="https://example.com/embed?a=1&b=2" /%}',
  ]) {
    assert.equal(isWidgetBlock(block), false, block);
    assert.equal(isTagBlock(block), true, block);
    const tree = fromMarkdown(block, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    });
    assert.equal(isRawBlock(tree.children[0], block), true, block);
  }

  // Paired tag followed by prose and another tag is inline, not a single block.
  assert.equal(
    isTagBlock(
      "{% badge %}주의{% /badge %} 그리고 {% badge %}완료{% /badge %}",
    ),
    false,
  );
});

test("groupRawInlines preserves inline {% %} tags across GFM links and emphasis without touching inline code", () => {
  const source =
    '앞 {% link_tag url="https://example.com/a_b" flag="_v_" /%} 및 `{% code_tag /%}` 뒤';
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const paragraph = tree.children[0];
  assert.equal(paragraph.type, "paragraph");
  const grouped = groupRawInlines(paragraph.children, source);
  const rawTokens = grouped.filter((item) => "kind" in item);
  assert.deepEqual(rawTokens, [
    {
      kind: "raw",
      raw: '{% link_tag url="https://example.com/a_b" flag="_v_" /%}',
      label: '{% link_tag url="https://example.com/a_b" flag="_v_" /%}',
    },
  ]);
  assert.ok(
    grouped.some(
      (item) =>
        !("kind" in item) &&
        item.type === "inlineCode" &&
        item.value === "{% code_tag /%}",
    ),
  );
});

test("groupRawInlines re-parses following inline Markdown when a raw token ends inside a GFM autolink", () => {
  const source = "앞 {% link_tag url=https://example.com/a_b%}*강조* 뒤";
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const paragraph = tree.children[0];
  assert.equal(paragraph.type, "paragraph");
  const grouped = groupRawInlines(paragraph.children, source);
  assert.deepEqual(
    grouped.map((item) =>
      "kind" in item
        ? { kind: item.kind, raw: item.raw }
        : {
            type: item.type,
            slice: source.slice(
              item.position?.start.offset,
              item.position?.end.offset,
            ),
          },
    ),
    [
      { type: "text", slice: "앞 " },
      { kind: "raw", raw: "{% link_tag url=https://example.com/a_b%}" },
      { type: "emphasis", slice: "*강조*" },
      { type: "text", slice: " 뒤" },
    ],
  );
});

test("FM-07 resolves document aliases only in the supplied tree and revision", async () => {
  const { readWikiAliases } = await import("@work-system/markdown/frontmatter");
  const source =
    "---\r\ntitle: Other\r\naliases: [Deploy, 배포, 42, false]\r\n---\r\n# Body";
  assert.deepEqual(readWikiAliases(source), ["Deploy", "배포"]);
  assert.deepEqual(readWikiAliases("---\naliases: 'First Release'\n---"), [
    "First Release",
  ]);
  assert.deepEqual(readWikiAliases("---\naliases:\n  - 배포\n  - 배포\n---"), [
    "배포",
  ]);
  for (const raw of [
    "# body\n---\naliases: Deploy\n---",
    "---\naliases: Deploy",
    "---\naliases: [broken\n---",
  ])
    assert.deepEqual(readWikiAliases(raw), []);
  const paths = [
    "z/ship.md",
    "a/ship.md",
    "docs/long-name.md",
    "root-guide.md",
    "other.txt",
  ];
  const aliasesByPath = new Map(
    [...paths, "hidden.md"].map((path) => [path, readWikiAliases(source)]),
  );
  assert.equal(
    matchWikiPath("dEpLoY", paths, "docs/host.md", aliasesByPath),
    "docs/long-name.md",
  );
  assert.equal(
    matchWikiPath("배포", paths, undefined, aliasesByPath),
    "a/ship.md",
  );
  assert.equal(
    matchWikiPath("Deploy", ["other.txt"], undefined, aliasesByPath),
    undefined,
  );
  assert.equal(
    matchWikiPath("docs/Deploy", paths, undefined, aliasesByPath),
    undefined,
  );
  assert.equal(
    matchWikiPath("Deploy.pdf", paths, undefined, aliasesByPath),
    undefined,
  );
  const pinned = { files: paths, documentPath: "docs/host.md", aliasesByPath };
  assert.deepEqual(resolveWikiFile("배포#회의", pinned), {
    path: "docs/long-name.md",
    heading: "회의",
  });
  assert.equal(
    resolveWikiFile("배포", { ...pinned, aliasesByPath: new Map() }),
    undefined,
  );
  assert.equal(
    pickerWikiPath("Deploy.md", ["Deploy.md", ...paths], aliasesByPath),
    "Deploy.md",
  );
});

test("a thread skips the source-folder rule and Wiki display text is never a lookup name", async () => {
  const { wikiParts } = await import("./src/syntax.ts");
  const paths = ["long-root-guide.md", "x/a.md", "x/unrelated.md"];
  const aliases = new Map([
    [paths[0], ["배송"]],
    [paths[1], ["배송"]],
    [paths[2], ["표시"]],
  ]);
  const source = "[[배송|표시]]";
  const node = fromMarkdown(source).children[0].children[0];
  const part = wikiParts(node, source).find((item) => item.kind === "wiki");
  assert.equal(part.alias, "표시");
  assert.equal(matchWikiPath(part.path, paths, undefined, aliases), "x/a.md");
  assert.equal(
    matchWikiPath(part.path, paths, "page.md", aliases),
    "long-root-guide.md",
  );
  assert.equal(
    matchWikiPath(part.path, [paths[2]], undefined, aliases),
    undefined,
  );
});

test("Evidence titles retain their quoted source range and reject duplicate or invalid fields", () => {
  const title = String.raw`'보고서 \'A\''`;
  const opening = `{% details open_mobile=false title = ${title} open=true%}`;
  assert.deepEqual(readEvidenceDisclosureOpening(`${opening}\r\n본문`), {
    kind: "details",
    source: opening,
    title: "보고서 'A'",
    titleStart: opening.indexOf(title),
    titleEnd: opening.indexOf(title) + title.length,
    open: true,
    openMobile: false,
  });
  const gap = " ".repeat(16384);
  for (const extra of ["title='b'", "icon='x'", "! open=true", "open="])
    assert.equal(
      readEvidenceDisclosureOpening(`{% details title="a"${gap}${extra} %}`),
      undefined,
    );
});

test("HTML toggles preserve heading and nested body offsets through CRLF and padding", () => {
  const body = "<details><summary>안쪽</summary>글</details>\r\n ";
  const start =
    " <DETAILS open='open'>\r\n<summary> <h2>목록</h2> </summary>\t\r\n";
  const raw = `${start}${body}</DETAILS> \r\n`;
  assert.deepEqual(readMarkdownToggle(raw), {
    open: true,
    level: 2,
    summary: "목록",
    summaryOffset: raw.indexOf("목록"),
    body,
    bodyOffset: start.length,
  });
  const gap = " ".repeat(16384);
  assert.equal(
    readMarkdownToggle(`${start}${gap}</details>`)?.bodyOffset,
    start.length + gap.length,
  );
  assert.equal(
    readMarkdownToggle(start + gap + "</summary>".repeat(2048)),
    undefined,
  );
});

test("heading targets include toggle summaries and limit nested sections to their container", async () => {
  const { markdownSection } = await import("./src/position.ts");
  const source = [
    "## 릴리스",
    "",
    "> <details>",
    "> <summary><h2>릴리스</h2></summary>",
    ">",
    "> ### 세부",
    "> 본문",
    ">",
    "> </details>",
    "",
    "외부 본문",
  ].join("\n");
  assert.deepEqual(markdownSection(source, { heading: "릴리스" }), {
    start: 1,
    end: 11,
  });
  assert.deepEqual(markdownSection(source, { heading: "릴리스-1" }), {
    start: 3,
    end: 9,
  });
  assert.deepEqual(markdownSection(source, { heading: "릴리스-1#세부" }), {
    start: 6,
    end: 8,
  });
});

test("callout aliases share their named style while unknown types retain their original label", async () => {
  const { calloutStyle, calloutLabel } = await import("./src/callout.ts");
  for (const family of [
    ["note"],
    ["abstract", "summary", "tldr"],
    ["info"],
    ["todo"],
    ["tip", "hint", "important"],
    ["success", "check", "done"],
    ["question", "help", "faq"],
    ["warning", "caution", "attention"],
    ["failure", "fail", "missing"],
    ["danger", "error"],
    ["bug"],
    ["example"],
    ["quote", "cite"],
  ])
    for (const name of family)
      assert.equal(calloutStyle(name.toUpperCase()), family[0]);
  assert.equal(calloutStyle("My-Review"), "note");
  assert.equal(calloutLabel("My-Review"), "My-Review");
  assert.equal(calloutLabel("WARNing"), "Warning");
});

test("block IDs consume only adjacent horizontal space or the preceding line break", () => {
  const gap = " \t".repeat(8192);
  assert.equal(hideBlockIds(`^id\r\n글${gap}^a-1\r\n^b\n끝`), "\r\n글\n끝");
  const literal = `글^id\n글${gap}^bad_id\n뒤 ^id `;
  assert.equal(hideBlockIds(literal), literal);
});

test("a block ID on its own line selects the preceding content, including lazy list and quote continuations", async () => {
  const { markdownSection } = await import("./src/position.ts");
  for (const content of ["- 첫 항목\n- 둘째 항목", "> 첫 문장\n> 둘째 문장"]) {
    for (const gap of ["\n", "\n\n"]) {
      const source =
        `앞 문단\n\n${content}${gap}^release-2\n\n뒤 문단`.replaceAll(
          "\n",
          "\r\n",
        );
      assert.deepEqual(markdownSection(source, { block: "release-2" }), {
        start: 3,
        end: 4,
      });
    }
  }
  const source = [
    "앞",
    "",
    "```md",
    "^decision",
    "```",
    "",
    "실제 결정 ^decision",
    "",
    "뒤",
  ].join("\n");
  assert.deepEqual(markdownSection(source, { block: "decision" }), {
    start: 7,
    end: 7,
  });
  assert.equal(markdownSection("^orphan", { block: "orphan" }), undefined);
  assert.equal(markdownSection("예시 ^bad_id", { block: "bad_id" }), undefined);
  assert.equal(
    markdownSection("다음\n\n\u0060여러 줄\n^demo\n예시\u0060", {
      block: "demo",
    }),
    undefined,
  );
});

test("explicit anchor destinations require an empty name-only declaration outside code", async () => {
  const { markdownSection } = await import("./src/position.ts");
  assert.deepEqual(
    markdownSection('## 안내 <a name="guide"></a>', { heading: "안내" }),
    { start: 1, end: 1 },
  );
  const source = [
    '`<a name="rollback"></a>`',
    "",
    '<a name="rollback" href="#elsewhere"></a>',
    "",
    'Before <A NAME="rollback"></A> after',
    "",
    '<a name="rollback"></a>',
    "",
    '<a name="not-empty">text</a>',
    "",
    '<a name="event" onclick="return false"></a>',
    "",
    "<details>",
    "<summary>More</summary>",
    "",
    '<a name="inside"></a>',
    "",
    "</details>",
  ].join("\r\n");
  assert.deepEqual(markdownSection(source, { heading: "rollback" }), {
    start: 5,
    end: 5,
  });
  assert.deepEqual(markdownSection(source, { heading: "inside" }), {
    start: 16,
    end: 16,
  });
  for (const heading of ["ROLLBACK", "not-empty", "event"])
    assert.equal(markdownSection(source, { heading }), undefined);
});

test("block transfer maps only Markdown destinations inside real blocks", async () => {
  const { markdownBlockDestinations, rewriteMarkdownBlockLinks } = await import(
    "@work-system/markdown/block-links"
  );
  const example = "`![](assets/flow.png)`";
  const source = [
    "\uFEFF<p>",
    "Runbook",
    "",
    '- [*image*](<assets/flow.png> "assets/flow.png")',
    "  - ![flow](assets/flow.png)",
    "",
    "</p>",
    "",
    example,
    "",
    "~~~md",
    "![](assets/flow.png)",
    "~~~",
    "",
    "[ref]: assets/flow.png 'ref'",
  ].join("\r\n");
  assert.deepEqual(markdownBlockDestinations(source), ["assets/flow.png"]);
  for (const target of [
    "../docs/assets/flow.png",
    "/projects/CRM/files/docs/assets/flow.png?ref=abc123",
  ]) {
    const written = rewriteMarkdownBlockLinks(
      source,
      new Map([["assets/flow.png", target]]),
    );
    assert.equal(
      written,
      source
        .replace("<assets/flow.png>", `<${target}>`)
        .replace("![flow](assets/flow.png)", `![flow](${target})`)
        .replace("[ref]: assets/flow.png", `[ref]: ${target}`),
    );
  }
  assert.equal(rewriteMarkdownBlockLinks(source, new Map()), source);
});

test("private block links mask stored inline and reference labels without touching code or public links", async () => {
  const { markdownBlockDestinations, maskPrivateBlockLinks } = await import(
    "@work-system/markdown/block-links"
  );
  const url = "thread://private";
  const masked = `[Private conversation](${url})`;
  const source = [
    "\uFEFF[**비밀**](thread://private '비밀')",
    "[별칭][비밀] [비밀][] [비밀] <thread://private>",
    "",
    "[비밀]: thread://private '숨긴 제목'",
    "",
    "[공개](thread://public) `[원문](thread://private)`",
  ].join("\r\n");
  assert.deepEqual(markdownBlockDestinations(source), [url, "thread://public"]);
  assert.equal(
    maskPrivateBlockLinks(source, new Set([url])),
    [
      "\uFEFF" + masked,
      Array(4).fill(masked).join(" "),
      "",
      "",
      "",
      "[공개](thread://public) `[원문](thread://private)`",
    ].join("\r\n"),
  );
});

test("registered emoji shortcodes keep their source and skip code, URLs and Wiki targets", () => {
  const source =
    "확인 :+1: :thumbsup: :woman_technologist: :unknown_shortcode: :constructor: \\:+1: :+1\\: `:+1:` [[docs/:cat:.md|파일]] docs://host/:cat:";
  const [paragraph] = fromMarkdown(source).children;
  const output = mapInlineHtmlMarks(
    groupRawInlines(paragraph.children, source),
    (item) => [item],
    (_mark, children) => children,
    source,
  );
  assert.deepEqual(
    output
      .filter((item) => item.kind === "raw")
      .map((item) => [item.raw, item.label]),
    [
      [":+1:", "👍"],
      [":thumbsup:", "👍"],
      [":woman_technologist:", "👩‍💻"],
      ["\\:+1:", ":+1:"],
      [":+1\\:", ":+1:"],
    ],
  );
  assert.equal(
    output.filter((item) => item.type === "inlineCode")[0].value,
    ":+1:",
  );
  assert.match(
    output
      .filter((item) => item.type === "text")
      .map((item) => item.value)
      .join(""),
    /:unknown_shortcode: :constructor:.*\[\[docs\/:cat:\.md\|파일\]\] docs:\/\/host\/:cat:/,
  );
});

test("hidden comments retain raw source and contribute no visible title or preview text", () => {
  const source = [
    "<!-- HTML block -->",
    "",
    "%%Obsidian block%%",
    "",
    "앞<!-- HTML inline -->뒤 %%Obsidian _inline_%% 끝",
    "",
    "예제 `%%literal%%`와 `<!-- literal -->`",
    "",
    "\\%%escaped\\%% 및 %%미완",
  ].join("\r\n");
  const blocks = fromMarkdown(source).children;
  assert.deepEqual(
    blocks.map((node) => isHiddenCommentBlock(node, source)),
    [true, true, false, false, false],
  );
  const grouped = groupRawInlines(blocks[2].children, source);
  assert.deepEqual(
    grouped.filter(isHiddenInlineComment).map((node) => node.raw ?? node.value),
    ["<!-- HTML inline -->", "%%Obsidian _inline_%%"],
  );
  assert.equal(firstLine(source), "앞뒤  끝");
  assert.equal(
    previewText(source),
    "앞뒤 끝 예제 %%literal%%와 <!-- literal --> %%escaped%% 및 %%미완",
  );
});

test("inline math pairs the longest backtick fences while retaining a nonempty formula", () => {
  const fence = "`".repeat(8192);
  assert.equal(inlineMathFormula(`$${fence} x ${fence}$`), "x");
  assert.equal(inlineMathFormula(`$${fence}x`), undefined);
  assert.equal(inlineMathFormula("$``x`$"), "`x");
  assert.equal(inlineMathFormula("$````$"), "``");
  assert.equal(inlineMathFormula("$` `$"), undefined);
  assert.equal(inlineMathFormula("$$ x $$"), "x");
  assert.equal(inlineMathFormula("\\[ y \\]"), "y");
});

test("inline footnote spans keep raw brackets and ignore closing brackets in inline code", () => {
  const source =
    "앞 ^[**설명** [대괄호]와 `]`] 뒤 \\^[그대로] `^[예시]` ^[미완";
  const [paragraph] = fromMarkdown(source).children;
  const grouped = groupRawInlines(paragraph.children, source);
  const notes = grouped.filter((node) => node.inlineFootnote);
  assert.equal(notes.length, 1);
  const [note] = notes;
  assert.equal(note.raw, "^[**설명** [대괄호]와 `]`]");
  const contents = inlineFootnoteContent(source, note.inlineFootnote);
  assert.deepEqual(
    contents.map((node) => node.type),
    ["strong", "text", "inlineCode"],
  );
  assert.equal(contents[0].children[0].value, "설명");
  assert.equal(contents[2].value, "]");
  assert.equal(contents[2].position.start.offset, source.indexOf("`]`"));
});

test("standalone Obsidian comment delimiters span blank lines without treating code markers as delimiters", () => {
  const source = [
    "%%",
    "",
    "첫 문단",
    "",
    "```text",
    "%%",
    "```",
    "",
    "마지막 문단",
    "",
    "%%",
    "",
    "읽는 문장",
    "",
    "%%",
    "",
    "짝이 없는 주석 예시",
  ].join("\r\n");
  const nodes = visibleMarkdownBlocks(fromMarkdown(source).children, source);
  assert.deepEqual(
    nodes.map((node) => node.children[0].value),
    ["읽는 문장", "%%", "짝이 없는 주석 예시"],
  );
  assert.equal(firstLine(source), "읽는 문장");
  assert.equal(previewText(source), "읽는 문장 %% 짝이 없는 주석 예시");
});

test("mapInlineHtmlMarks pairs attribute-free kbd tags while keeping code and invalid tags literal", () => {
  const source =
    '단축키 <kbd>⌘K</kbd>, <KBD >**Enter**</KBD>, <kbd><kbd>Shift</kbd>+<kbd>Tab</kbd></kbd>, `<kbd>코드</kbd>`, <kbd class="x">원문</kbd>, <kbd></kbd>, <kbd>미완';
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const paragraph = tree.children[0];
  assert.equal(paragraph.type, "paragraph");
  const seen = [];
  const render = (item) => {
    if ("kind" in item) return [item.label];
    if (item.type === "text" || item.type === "html") return [item.value];
    if (item.type === "inlineCode") return [`\`${item.value}\``];
    if ("children" in item) return item.children.flatMap(render);
    return [];
  };
  const output = mapInlineHtmlMarks(
    groupRawInlines(paragraph.children, source),
    render,
    ({ tag, open, close }, children) => {
      seen.push({ tag, open, close, text: children.join("") });
      return [`[${tag}:${children.join("")}]`];
    },
  );
  assert.deepEqual(seen, [
    { tag: "kbd", open: "<kbd>", close: "</kbd>", text: "⌘K" },
    { tag: "kbd", open: "<KBD >", close: "</KBD>", text: "Enter" },
    { tag: "kbd", open: "<kbd>", close: "</kbd>", text: "Shift" },
    { tag: "kbd", open: "<kbd>", close: "</kbd>", text: "Tab" },
    {
      tag: "kbd",
      open: "<kbd>",
      close: "</kbd>",
      text: "[kbd:Shift]+[kbd:Tab]",
    },
  ]);
  assert.equal(
    output.join(""),
    '단축키 [kbd:⌘K], [kbd:Enter], [kbd:[kbd:Shift]+[kbd:Tab]], `<kbd>코드</kbd>`, <kbd class="x">원문</kbd>, <kbd></kbd>, <kbd>미완',
  );
});

test("mapInlineHtmlMarks pairs inline color and background spans while keeping unknown and code spans literal", () => {
  const source = [
    '<span color="gray">회</span>',
    '<span color="brown">갈</span>',
    '<span color="orange">주</span>',
    '<span color="yellow">노</span>',
    '<span color="green">초</span>',
    '<span color="blue">파</span>',
    '<span color="purple">보</span>',
    '<span color="pink">분</span>',
    '<span color="red">빨</span>',
    '<span color="yellow_bg">검토 중</span>',
    "<SPAN color='BLUE_BG' >**강조**</SPAN >",
    "<span color=green_bg>약식</span>",
    '<span color="red">바깥 <span color="blue">안쪽</span> 끝</span>',
    '<span color="yellow_bg">바깥 <span color="green_bg">안쪽</span> 끝</span>',
    '<span color="yellow_bg"><span color="red">조합</span></span>',
    '<span><span color="pink">중첩</span></span>',
    '`<span color="red">코드</span>`',
    '<span color="cyan">미지원</span>',
    '<span color="red" class="x">추가속성</span>',
    '<span color="red" onclick="alert(1)">이벤트</span>',
    '<span style="font-weight: bold">스타일</span>',
    '<span color="red"/>',
    '<span color="red"></span>',
    '<span color="red">미완',
  ].join(" ");
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const paragraph = tree.children[0];
  assert.equal(paragraph.type, "paragraph");
  const seen = [];
  const render = (item) => {
    if ("kind" in item) return [item.label];
    if (item.type === "text" || item.type === "html") return [item.value];
    if (item.type === "inlineCode") return [`\`${item.value}\``];
    if ("children" in item) return item.children.flatMap(render);
    return [];
  };
  const output = mapInlineHtmlMarks(
    groupRawInlines(paragraph.children, source),
    render,
    ({ tag, open, close, color }, children) => {
      seen.push({ tag, open, close, color, text: children.join("") });
      const label = color
        ? `${color.role === "background" ? `${color.color}_bg` : color.color}`
        : tag;
      return [`[${label}:${children.join("")}]`];
    },
  );
  assert.equal(seen.length, 19);
  assert.deepEqual(seen[0], {
    tag: "span",
    open: '<span color="gray">',
    close: "</span>",
    color: { color: "gray", role: "text" },
    text: "회",
  });
  assert.deepEqual(seen[9], {
    tag: "span",
    open: '<span color="yellow_bg">',
    close: "</span>",
    color: { color: "yellow", role: "background" },
    text: "검토 중",
  });
  assert.deepEqual(seen[10], {
    tag: "span",
    open: "<SPAN color='BLUE_BG' >",
    close: "</SPAN >",
    color: { color: "blue", role: "background" },
    text: "강조",
  });
  assert.deepEqual(seen[11], {
    tag: "span",
    open: "<span color=green_bg>",
    close: "</span>",
    color: { color: "green", role: "background" },
    text: "약식",
  });
  assert.equal(
    output.join(""),
    [
      "[gray:회]",
      "[brown:갈]",
      "[orange:주]",
      "[yellow:노]",
      "[green:초]",
      "[blue:파]",
      "[purple:보]",
      "[pink:분]",
      "[red:빨]",
      "[yellow_bg:검토 중]",
      "[blue_bg:강조]",
      "[green_bg:약식]",
      "[red:바깥 [blue:안쪽] 끝]",
      "[yellow_bg:바깥 [green_bg:안쪽] 끝]",
      "[yellow_bg:[red:조합]]",
      "<span>[pink:중첩]</span>",
      '`<span color="red">코드</span>`',
      '<span color="cyan">미지원</span>',
      '<span color="red" class="x">추가속성</span>',
      '<span color="red" onclick="alert(1)">이벤트</span>',
      '<span style="font-weight: bold">스타일</span>',
      '<span color="red"/>',
      '<span color="red"></span>',
      '<span color="red">미완',
    ].join(" "),
  );
});

test("table widths and inline colors allow spacing around the colon only for valid values", () => {
  const gap = " \t".repeat(8192);
  assert.equal(
    tableCellStyle(
      `Color :\n${gap}red; WIDTH${gap}:\r\n.5em; background-color: #abc`,
    ),
    "width: .5em; color: red; background-color: #abc",
  );
  assert.equal(tableCellStyle(`width:${gap}1\npx; color: red`), undefined);
  assert.equal(readHtmlInlineColors(`color:${gap}re\nd`), undefined);
  assert.equal(
    readHtmlInlineColors("color: red; background-color:"),
    undefined,
  );
});

test("HTML inline styles render only color declarations and keep code and other styles literal", () => {
  const source = [
    '<SPAN STYLE="Color: red; background-color: rgb(255 224 102 / 80%)">색</SPAN>',
    '<span style="background-color: #ffe066">배경</span>',
    '`<span style="color: red">코드</span>`',
    '<span style="color: red; position: fixed">위치</span>',
    '<span style="color: url(https://example.invalid)">주소</span>',
    '<span style="color: red" onclick="alert(1)">추가 속성</span>',
  ].join(" ");
  const [paragraph] = fromMarkdown(source).children;
  const styles = [];
  const literal = (item) => [
    item.type === "inlineCode" ? `\`${item.value}\`` : item.value,
  ];
  const output = mapInlineHtmlMarks(
    paragraph.children,
    literal,
    ({ styleColors }, children) => {
      styles.push(styleColors);
      return children;
    },
  );
  assert.deepEqual(styles, [
    { color: "red", backgroundColor: "rgb(255 224 102 / 80%)" },
    { backgroundColor: "#ffe066" },
  ]);
  assert.equal(
    output.join(""),
    source
      .replace(/<SPAN[^>]+>색<\/SPAN>/u, "색")
      .replace('<span style="background-color: #ffe066">배경</span>', "배경"),
  );
});

test("parseParagraphChildren parses 9-color paragraph and child blocks with exact offsets while keeping invalid and code tags literal", async () => {
  const { parseParagraphChildren } = await import(
    "./src/paragraph-children.ts"
  );
  const { fileMentionTokens } = await import("./src/file-mentions.ts");
  const parse = (text) =>
    fromMarkdown(text, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    });
  const colors = [
    "gray",
    "brown",
    "orange",
    "yellow",
    "green",
    "blue",
    "purple",
    "pink",
    "red",
  ];
  const paletteBlocks = [
    ...colors.map((c) => `<p color="${c}">글자-${c}</p>`),
    ...colors.map((c) => `<p color="${c}_bg">배경-${c}</p>`),
  ];
  const paletteSource = paletteBlocks.join("\r\n\r\n");
  const paletteTree = parseParagraphChildren(paletteSource, parse, true);
  assert.equal(paletteTree.children.length, 18);
  for (let i = 0; i < colors.length; i++) {
    const textNode = paletteTree.children[i];
    assert.equal(textNode.type, "paragraph");
    assert.deepEqual(textNode.data?.paragraphColor, {
      color: colors[i],
      role: "text",
      open: `<p color="${colors[i]}">`,
      close: "</p>",
      openSuffix: "",
      closePrefix: "",
    });
    assert.deepEqual(textNode.data?.hProperties, {
      dataMarkdownColor: colors[i],
    });
    const bgNode = paletteTree.children[colors.length + i];
    assert.equal(bgNode.type, "paragraph");
    assert.deepEqual(bgNode.data?.paragraphColor, {
      color: colors[i],
      role: "background",
      open: `<p color="${colors[i]}_bg">`,
      close: "</p>",
      openSuffix: "",
      closePrefix: "",
    });
    assert.deepEqual(bgNode.data?.hProperties, {
      dataMarkdownBg: colors[i],
    });
  }

  const richSource = [
    "앞 일반 문단",
    '<P COLOR=\'BLUE_BG\' >안내 **필수** <span color="red">보류</span> [[docs/안내]] `<p color="red">코드</p>`</P >',
    "바로 뒤 일반 문단",
    "",
    "<p color=green_bg>첫 줄",
    "둘째 줄</p>",
    "",
    '<p color="purple">',
    "분리 첫 줄",
    "분리 둘째 줄",
    "</p>",
    "",
    '> <p color="orange_bg">인용 첫 줄',
    "> 인용 둘째 줄</p>",
    "",
    '- <p color="pink">목록 문단</p>',
    "",
    "<P color='blue_bg' >",
    "배포 대상",
    "",
    "- 웹 앱",
    "- 관리자 콘솔",
    "</P >",
    "",
    '<p color="blue_bg">',
    "바깥 부모",
    "",
    '<p color="yellow_bg">안쪽 자식</p>',
    "</p>",
    "",
    "```html",
    '<p color="blue_bg">코드블록</p>',
    "```",
    "",
    '`<p color="blue_bg">인라인코드</p>`',
  ].join("\r\n");

  const richTree = parseParagraphChildren(richSource, parse, true);
  assert.deepEqual(
    richTree.children.map((n) => n.type),
    [
      "paragraph",
      "paragraph",
      "paragraph",
      "paragraph",
      "paragraph",
      "blockquote",
      "list",
      "blockquote",
      "blockquote",
      "code",
      "paragraph",
    ],
  );
  const styled = richTree.children[1];
  assert.equal(
    richSource.slice(styled.position.start.offset, styled.position.end.offset),
    '<P COLOR=\'BLUE_BG\' >안내 **필수** <span color="red">보류</span> [[docs/안내]] `<p color="red">코드</p>`</P >',
  );
  assert.deepEqual(styled.data?.paragraphColor, {
    color: "blue",
    role: "background",
    open: "<P COLOR='BLUE_BG' >",
    close: "</P >",
    openSuffix: "",
    closePrefix: "",
  });
  const mentions = fileMentionTokens(richSource);
  assert.equal(mentions.length, 1);
  assert.equal(
    richSource.slice(mentions[0].start, mentions[0].end),
    "[[docs/안내]]",
  );

  const multilineTags = richTree.children[4];
  assert.deepEqual(multilineTags.data?.paragraphColor, {
    color: "purple",
    role: "text",
    open: '<p color="purple">',
    close: "</p>",
    openSuffix: "\r\n",
    closePrefix: "\r\n",
  });

  const quotedPara = richTree.children[5].children[0];
  assert.equal(quotedPara.type, "paragraph");
  assert.equal(quotedPara.data?.paragraphColor?.color, "orange");
  assert.equal(quotedPara.data?.paragraphColor?.role, "background");

  const listPara = richTree.children[6].children[0].children[0];
  assert.equal(listPara.type, "paragraph");
  assert.equal(listPara.data?.paragraphColor?.color, "pink");

  const coloredGroup = richTree.children[7];
  assert.equal(coloredGroup.data?.paragraphChildren, true);
  assert.deepEqual(coloredGroup.data?.paragraphColor, {
    color: "blue",
    role: "background",
    open: "<P color='blue_bg' >",
    close: "</P >",
  });
  assert.deepEqual(coloredGroup.data?.hProperties, {
    dataParagraphChildren: true,
    dataMarkdownBg: "blue",
  });

  const nestedGroup = richTree.children[8];
  assert.equal(nestedGroup.data?.paragraphChildren, true);
  assert.equal(nestedGroup.data?.paragraphColor?.color, "blue");
  assert.equal(nestedGroup.children[1].type, "paragraph");
  assert.equal(nestedGroup.children[1].data?.paragraphColor?.color, "yellow");

  assert.equal(
    firstLine(
      '<p color="blue_bg">공지 **필수** <span color="red">보류</span></p>',
    ),
    "공지 필수 보류",
  );
  assert.equal(
    previewText('<p color="blue_bg">공지 내용</p>\r\n\r\n다음 문단'),
    "공지 내용 다음 문단",
  );
  assert.equal(
    firstLine('<p color="blue_bg">\r\n배포 대상\r\n\r\n- 웹 앱\r\n</p>'),
    "배포 대상",
  );

  const cssParagraph =
    '<P STYLE="color: #123456; BACKGROUND-COLOR: #ffe066" >본문 **강조**</P>';
  const [styledParagraph] = parseParagraphChildren(
    cssParagraph,
    parse,
    true,
  ).children;
  assert.equal(styledParagraph.type, "paragraph");
  assert.equal(
    styledParagraph.data?.hProperties?.style,
    "color: #123456; background-color: #ffe066",
  );
  assert.equal(firstLine(cssParagraph), "본문 강조");
  const cssGroup =
    '<p style="background-color: #fae0c2">\r\n배포 대상\r\n\r\n- 웹 앱\r\n</p>';
  const [styledGroup] = parseParagraphChildren(cssGroup, parse, true).children;
  assert.deepEqual(styledGroup.data?.hProperties, {
    dataParagraphChildren: true,
    style: "background-color: #fae0c2",
  });

  for (const invalid of [
    '<p color="cyan">미지원</p>',
    '<p color="blue_bg" class="x">추가속성</p>',
    '<p color="blue_bg" onclick="alert(1)">이벤트</p>',
    '<p style="color: blue; position: fixed">스타일</p>',
    '<p style="background-color: url(https://example.invalid)">배경스타일</p>',
    '<p color="blue_bg"/>',
    '<p color="blue_bg"></p>',
    '<p color="blue_bg">   </p>',
    '<p color="blue_bg">미완',
    '<p color="blue_bg">하나</p> 뒤텍스트',
    '<p color="blue_bg">하나</p><p color="red">둘</p>',
    '<p class="legacy">원문</p>',
    '<div>\n<p color="blue_bg">안쪽</p>\n</div>',
    '<p color="blue_bg"># 제목</p>',
  ]) {
    const parsed = parseParagraphChildren(invalid, parse, true);
    assert.equal(
      parsed.children[0]?.type,
      "html",
      `expected literal html for: ${invalid}`,
    );
  }
});

test("mapInlineHtmlMarks parses 6 Obsidian color highlights, nesting, and literal edge cases", () => {
  const source = [
    "==강조==",
    "==🔴중요==",
    "==🟠후속==",
    "==🟡기억==",
    "==🟢완료==",
    "==🔵참고==",
    "==🟣아이디어==",
    "==🔴 공백중요==",
    "==🔴**굵은중요**==",
    "==🔵 **공백굵은**==",
    "==🔴<u>밑줄</u>==",
    "<u>==🟢안쪽밑줄==</u>",
    '==🔴<span color="blue">파란글자</span>==',
    '<span color="blue_bg">바깥 ==🔴안쪽== 끝</span>',
    '==🔴바깥 <span color="green_bg">안쪽</span> 끝==',
    "==🔴코드 `x == 1` 끝==",
    "<mark>🔴태그이모지</mark>",
    "==🔴==",
    "==🔴 ==",
    "== 🔴앞공백==",
    "==🔥기타이모지==",
    "`==🔴코드예시==`",
    "===🔴삼중===",
    "==🔴미완",
  ].join(" ");
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const paragraph = tree.children[0];
  assert.equal(paragraph.type, "paragraph");
  const seen = [];
  const render = (item) => {
    if ("kind" in item) return [item.label];
    if (item.type === "text" || item.type === "html") return [item.value];
    if (item.type === "inlineCode") return [`\`${item.value}\``];
    if ("children" in item)
      return mapInlineHtmlMarks(
        groupRawInlines(item.children, source),
        render,
        wrap,
        source,
      );
    return [];
  };
  const wrap = (mark, children) => {
    seen.push({
      tag: mark.tag,
      open: mark.open,
      close: mark.close,
      color: mark.color,
      highlightColor: mark.highlightColor,
      text: children.join(""),
    });
    const label = mark.highlightColor
      ? `hl:${mark.highlightColor}`
      : mark.color
        ? `${mark.color.role === "background" ? `${mark.color.color}_bg` : mark.color.color}`
        : mark.tag;
    return [`[${label}:${children.join("")}]`];
  };
  const output = mapInlineHtmlMarks(
    groupRawInlines(paragraph.children, source),
    render,
    wrap,
    source,
  );
  assert.equal(
    output.join(""),
    [
      "[mark:강조]",
      "[hl:red:중요]",
      "[hl:orange:후속]",
      "[hl:yellow:기억]",
      "[hl:green:완료]",
      "[hl:blue:참고]",
      "[hl:purple:아이디어]",
      "[hl:red:공백중요]",
      "[hl:red:굵은중요]",
      "[hl:blue:공백굵은]",
      "[hl:red:[u:밑줄]]",
      "[u:[hl:green:안쪽밑줄]]",
      "[hl:red:[blue:파란글자]]",
      "[blue_bg:바깥 [hl:red:안쪽] 끝]",
      "[hl:red:바깥 [green_bg:안쪽] 끝]",
      "[hl:red:코드 `x == 1` 끝]",
      "[mark:🔴태그이모지]",
      "[mark:🔴]",
      "[mark:🔴 ]",
      "[mark: 🔴앞공백]",
      "[mark:🔥기타이모지]",
      "`==🔴코드예시==`",
      "===🔴삼중===",
      "==🔴미완",
    ].join(" "),
  );
  const escapedSource = "앞 \\==🔴이스케이프== 뒤";
  const escapedPara = fromMarkdown(escapedSource).children[0];
  const escapedSeen = [];
  const escapedOut = mapInlineHtmlMarks(
    groupRawInlines(escapedPara.children, escapedSource),
    (item) =>
      "kind" in item ? [item.label] : "value" in item ? [item.value] : [],
    (mark, children) => {
      escapedSeen.push(mark);
      return children;
    },
    escapedSource,
  );
  assert.equal(escapedSeen.length, 0);
  assert.equal(escapedOut.join(""), "앞 ==🔴이스케이프== 뒤");
  const spaced = seen.find((item) => item.text === "공백중요");
  assert.equal(spaced?.open, "==🔴 ");
  assert.equal(spaced?.close, "==");
  assert.equal(spaced?.highlightColor, "red");

  const multiline = "==🔴첫줄\n둘째줄==";
  const multilinePara = fromMarkdown(multiline).children[0];
  const multilineSeen = [];
  mapInlineHtmlMarks(
    groupRawInlines(multilinePara.children, multiline),
    (item) => ("value" in item ? [item.value] : []),
    (mark, children) => {
      multilineSeen.push(mark);
      return children;
    },
    multiline,
  );
  assert.equal(multilineSeen.length, 0);

  assert.equal(firstLine("==🔴중요== 배포 일정"), "중요 배포 일정");
  assert.equal(firstLine("==🔴 **굵은 중요**== 배포"), "굵은 중요 배포");
  assert.equal(previewText("==강조==와 ==🔵 참고=="), "강조와 참고");
  assert.equal(firstLine("==🔴=="), "🔴");
  assert.equal(firstLine("\\==🔴중요=="), "==🔴중요==");
});

test("firstLine keeps inline and reference image alt text in titles while preserving leading Image, previews, and highlight stripping (01 M-09, 05 DM-25)", () => {
  // Inline and reference images in the middle of a title keep their alt text,
  // while DM previewText omits images and collapses whitespace.
  assert.equal(
    firstLine("Deploy ![staging](stage.png) today"),
    "Deploy staging today",
  );
  assert.equal(
    previewText("Deploy ![staging](stage.png) today"),
    "Deploy today",
  );
  assert.equal(
    firstLine("Deploy ![staging][stage] today\n\n[stage]: stage.png"),
    "Deploy staging today",
  );
  assert.equal(
    previewText("Deploy ![staging][stage] today\n\n[stage]: stage.png"),
    "Deploy today",
  );
  assert.equal(
    firstLine("Deploy ![staging][] today\n\n[staging]: stage.png"),
    "Deploy staging today",
  );
  assert.equal(
    firstLine("Deploy ![staging] today\n\n[staging]: stage.png"),
    "Deploy staging today",
  );
  assert.equal(firstLine("Deploy ![](stage.png) today"), "Deploy  today");
  assert.equal(previewText("Deploy ![](stage.png) today"), "Deploy today");

  // Images nested in links, emphasis, Obsidian highlights, headings, colored paragraphs, and tables.
  assert.equal(
    firstLine("Deploy [![staging](stage.png)](https://example.com) today"),
    "Deploy staging today",
  );
  assert.equal(
    firstLine("Deploy **![staging](stage.png)** today"),
    "Deploy staging today",
  );
  assert.equal(
    firstLine("Deploy ==🔴![staging](stage.png)== today"),
    "Deploy staging today",
  );
  assert.equal(
    previewText("Deploy ==🔴![staging](stage.png)== today"),
    "Deploy today",
  );
  assert.equal(
    firstLine("==🔴중요== ![staging](stage.png) 배포"),
    "중요 staging 배포",
  );
  assert.equal(
    previewText("==🔴중요== ![staging](stage.png) 배포"),
    "중요 배포",
  );
  assert.equal(
    firstLine("# Deploy ![staging](stage.png) ==🔵note=="),
    "Deploy staging note",
  );
  assert.equal(
    firstLine('<p color="blue_bg">Deploy ![staging](stage.png) today</p>'),
    "Deploy staging today",
  );
  assert.equal(
    firstLine(
      "| ==🔴중요== ![staging](stage.png) | 상태 |\n| --- | --- |\n| 본문 | 완료 |",
    ),
    "중요 staging상태본문완료",
  );

  // Leading images (inline, reference, wrapped in links/quotes/lists, or standalone) still resolve to "Image".
  assert.equal(firstLine("![staging](stage.png) today"), "Image");
  assert.equal(
    firstLine("![staging][stage] today\n\n[stage]: stage.png"),
    "Image",
  );
  assert.equal(
    firstLine("[![staging](stage.png)](https://example.com) today"),
    "Image",
  );
  assert.equal(firstLine("> ![staging](stage.png) today"), "Image");
  assert.equal(firstLine("- ![staging](stage.png) today"), "Image");
  assert.equal(previewText("![staging](stage.png)"), "Image");
  assert.equal(previewText("![staging][stage]\n\n[stage]: stage.png"), "Image");
  assert.equal(previewText("![staging](stage.png) ==🔴중요=="), "중요");
});
