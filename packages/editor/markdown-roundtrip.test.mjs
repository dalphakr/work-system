import assert from "node:assert/strict";
import test from "node:test";
import { history, redo, undo } from "@tiptap/pm/history";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { readMarkdownPicture } from "@work-system/markdown/picture";
import {
  backspaceCallout,
  blockAction,
  blockAtCursor,
  changeCallout,
} from "./src/block-actions.ts";
import {
  bindSource,
  readDocument,
  serializeBlock,
  writeDocument,
} from "./src/document.ts";

const tableCellAttrs = {
  align: { default: null },
  colspan: { default: 1 },
  rowspan: { default: 1 },
  dataWidth: { default: null },
  htmlWidth: { default: null },
  htmlStyle: { default: null },
};

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraphChildren: {
      group: "block",
      content: "paragraph block+",
      attrs: {
        sourceBlock: { default: null },
        paragraphColor: { default: null },
        paragraphColorRole: { default: null },
        paragraphColorOpen: { default: null },
        paragraphColorClose: { default: null },
        paragraphColorOpenSuffix: { default: null },
        paragraphColorClosePrefix: { default: null },
      },
    },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: {
        sourceBlock: { default: null },
        paragraphColor: { default: null },
        paragraphColorRole: { default: null },
        paragraphColorOpen: { default: null },
        paragraphColorClose: { default: null },
        paragraphColorOpenSuffix: { default: null },
        paragraphColorClosePrefix: { default: null },
      },
    },
    heading: {
      group: "block",
      content: "inline*",
      attrs: { level: { default: 1 }, sourceBlock: { default: null } },
    },
    callout: {
      group: "block",
      content: "calloutTitle block+",
      attrs: {
        sourceBlock: { default: null },
        name: { default: "note" },
        fold: { default: "" },
      },
    },
    calloutTitle: { content: "inline*", attrs: { name: { default: "note" } } },
    blockquote: {
      group: "block",
      content: "block+",
      attrs: { sourceBlock: { default: null }, htmlQuote: { default: false } },
    },
    horizontalRule: {
      group: "block",
      attrs: { sourceBlock: { default: null } },
    },
    codeBlock: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      attrs: {
        language: { default: null },
        meta: { default: null },
        sourceBlock: { default: null },
      },
    },
    propertiesBlock: {
      group: "block",
      atom: true,
      attrs: { raw: { default: "" }, sourceBlock: { default: null } },
    },
    rawBlock: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      attrs: { sourceBlock: { default: null } },
    },
    mathBlock: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      attrs: { sourceBlock: { default: null } },
    },
    mermaidBlock: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      attrs: { sourceBlock: { default: null } },
    },
    bulletList: {
      group: "block",
      content: "listItem+",
      attrs: {
        sourceSpread: { default: null },
        start: { default: 1 },
        ordered: { default: false },
        sourceBlock: { default: null },
      },
    },
    orderedList: {
      group: "block",
      content: "listItem+",
      attrs: {
        type: { default: null },
        hangul: { default: false },
        htmlOrdered: { default: false },
        explicitStart: { default: false },
        orderedDelimiter: { default: "." },
        sourceSpread: { default: null },
        start: { default: 1 },
        ordered: { default: true },
        sourceBlock: { default: null },
      },
    },
    taskList: {
      group: "block",
      content: "taskItem+",
      attrs: {
        start: { default: 1 },
        ordered: { default: false },
        sourceSpread: { default: null },
        sourceBlock: { default: null },
      },
    },
    listItem: {
      content: "block+",
      attrs: {
        checked: { default: null },
        sourceSpread: { default: null },
        sourceNumber: { default: null },
      },
    },
    taskItem: {
      content: "block+",
      attrs: {
        checked: { default: false },
        sourceNumber: { default: null },
        taskMarker: { default: null },
        sourceSpread: { default: null },
      },
    },
    evidenceAccordion: {
      group: "block",
      content: "details+",
      attrs: {
        evidenceOpening: { default: null },
        evidenceClosing: { default: null },
        sourceBlock: { default: null },
      },
    },
    details: {
      group: "block",
      content: "detailsSummary detailsContent",
      attrs: { open: { default: false }, sourceBlock: { default: null } },
    },
    detailsSummary: {
      content: "inline*",
      attrs: {
        level: { default: null },
        evidenceOpening: { default: null },
        evidenceClosing: { default: null },
      },
    },
    detailsContent: { content: "block+" },
    table: {
      group: "block",
      content: "tableRow+",
      attrs: { sourceBlock: { default: null }, htmlTable: { default: false } },
    },
    tableRow: {
      content: "(tableCell | tableHeader)*",
      attrs: { htmlSection: { default: null } },
    },
    tableCell: { content: "block+", attrs: tableCellAttrs },
    tableHeader: {
      content: "block+",
      attrs: { ...tableCellAttrs, scope: { default: null } },
    },
    text: { group: "inline" },
    hardBreak: { group: "inline", inline: true },
    image: {
      group: "inline",
      inline: true,
      attrs: {
        src: {},
        alt: { default: "" },
        title: { default: null },
        sourceImage: { default: null },
      },
    },
    composerSkill: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { harness: { default: null }, name: { default: null } },
    },
    rawInline: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        raw: { default: "" },
        label: { default: "" },
        image: { default: false },
        picture: { default: false },
        anchor: { default: null },
        path: { default: "" },
        alias: { default: null },
        wiki: { default: false },
        selectedFile: { default: null },
        sourceOffset: { default: null },
      },
    },
  },
  marks: {
    bold: {},
    italic: {},
    strike: {},
    code: {},
    underline: {
      attrs: {
        open: { default: "<u>" },
        close: { default: "</u>" },
        offset: { default: null },
        depth: { default: 0 },
      },
      excludes: "",
    },
    ...Object.fromEntries(
      [
        ["superscript", "sup"],
        ["subscript", "sub"],
        ["kbd", "kbd"],
      ].map(([name, tag]) => [
        name,
        {
          attrs: {
            open: { default: `<${tag}>` },
            close: { default: `</${tag}>` },
            offset: { default: null },
            depth: { default: 0 },
          },
          excludes: "",
        },
      ]),
    ),
    highlight: {
      attrs: {
        color: { default: null },
        open: { default: null },
        close: { default: null },
        offset: { default: null },
        depth: { default: 0 },
      },
      excludes: "",
    },
    inlineColor: {
      attrs: {
        color: { default: null },
        role: { default: "text" },
        open: { default: null },
        close: { default: null },
        offset: { default: null },
        depth: { default: 0 },
      },
      excludes: "",
    },
    link: { attrs: { href: {}, title: { default: null } } },
    mention: {
      attrs: { href: {}, title: { default: null } },
      inclusive: false,
      excludes: "mention link preservedAddress",
    },
    preservedAddress: {
      attrs: { href: {}, title: { default: null } },
      inclusive: false,
      excludes: "preservedAddress link mention",
    },
  },
});

function openDoc(markdown) {
  const source = readDocument(markdown);
  const doc = schema.nodeFromJSON(source.content);
  bindSource(source, doc);
  return { source, doc };
}

function editFirstParagraph(doc, nextText) {
  const first = doc.child(0);
  const updated = schema.node("paragraph", first.attrs, schema.text(nextText));
  return schema.node("doc", null, [updated, ...doc.children.slice(1)]);
}

function editLastParagraph(doc, nextText) {
  const last = doc.child(doc.childCount - 1);
  const updated = schema.node("paragraph", last.attrs, schema.text(nextText));
  return schema.node("doc", null, [...doc.children.slice(0, -1), updated]);
}

function editParagraphWithPrefixAndSuffix(doc, blockIndex, prefix, suffix) {
  const target = doc.child(blockIndex);
  assert.equal(target.type.name, "paragraph");
  const nextContent = target.content
    .addToStart(schema.text(prefix))
    .addToEnd(schema.text(suffix));
  const updated = target.copy(nextContent);
  return schema.node("doc", null, [
    ...doc.children.slice(0, blockIndex),
    updated,
    ...doc.children.slice(blockIndex + 1),
  ]);
}

test("mention chips keep their ids and labels through Markdown edits", () => {
  const member = "[@한글](member://member-1)";
  const agent = "[@Dot](agent://00000000-0000-4000-8000-000000000001)";
  const link = "[website](https://example.com)";
  const address = '[Other chat](chatgpt-conversation://chat-1 "source")';
  const markdown = [member, agent, "@acme/release", link, address].join(" ");
  const { source, doc } = openDoc(markdown);
  const spans = [];
  doc.firstChild.forEach((node) => {
    if (node.marks.length) spans.push([node.text, node.marks[0].type.name]);
  });
  assert.deepEqual(spans, [
    ["@한글", "mention"],
    ["@Dot", "mention"],
    ["website", "link"],
    ["Other chat", "preservedAddress"],
  ]);
  assert.equal(writeDocument(source, doc), markdown);
  const state = EditorState.create({ doc });
  const edited = state.tr.insertText("안녕 ", 1).doc;
  assert.equal(writeDocument(source, edited), `안녕 ${markdown}`);
  const backspaced = state.tr.delete(1, 1 + "@한글".length).doc;
  assert.equal(backspaced.textContent.includes("@한글"), false);
  assert.match(writeDocument(source, backspaced), /agent:\/\//);
});

/**
 * Block syntax cases (FM-03, M-01, M-04, M-10).
 * Checks:
 * (a) Opening and saving unchanged is byte-identical.
 * (b) Editing another paragraph preserves the block verbatim with no escapes.
 * (c) The block parses to its expected protected block type, and editing it
 *     directly (or editing a sibling paragraph) does not inject escapes.
 */
const blockCases = [
  {
    name: "YAML frontmatter (M-10 stage 2)",
    markdown: "---\ntitle: 배포 계획\ntags:\n  - release\n  - ops\n---",
    atStart: true,
    expectedType: "propertiesBlock",
  },
  {
    name: "block math $$...$$ (M-10 stage 4)",
    markdown: "$$\nE = mc^2\n$$",
    expectedType: "mathBlock",
  },
  {
    name: "single-line display math $$...$$ (M-10 stage 4)",
    markdown: "$$x^2 + y^2 = z^2$$",
    expectedType: "mathBlock",
  },
  {
    name: "fenced math code block (M-10 stage 4)",
    markdown: "```math\n\\int_0^1 x^2\\,dx\n```",
    expectedType: "mathBlock",
  },
  {
    name: "LaTeX bracket display math \\[...\\] (M-10 stage 4)",
    markdown: "\\[\nx^2 + y^2 = r^2\n\\]",
    expectedType: "mathBlock",
  },
  {
    name: "mermaid code block (M-10 stage 4)",
    markdown: "```mermaid\ngraph TD\n  A[Start] --> B[End]\n```",
    expectedType: "mermaidBlock",
  },
  {
    name: "geojson code block (M-10 stage 4)",
    markdown: '```geojson\n{"type":"Point","coordinates":[126.97,37.56]}\n```',
    expectedType: "mermaidBlock",
  },
  {
    name: "topojson code block (M-10 stage 4)",
    markdown: '```topojson\n{"type":"Topology","objects":{}}\n```',
    expectedType: "mermaidBlock",
  },
  {
    name: "stl code block (M-10 stage 4)",
    markdown: "```stl\nsolid cube\nendsolid cube\n```",
    expectedType: "mermaidBlock",
  },
  {
    name: "query code block (M-10 stage 4)",
    markdown: "```query\ntag:#ops\n```",
    expectedType: "mermaidBlock",
  },
  {
    name: "base code block (M-10 stage 4)",
    markdown: "```base\nfilters:\n  and:\n    - status == 'open'\n```",
    expectedType: "mermaidBlock",
  },
  {
    name: "named SQL query code block (Evidence / flow 5)",
    markdown:
      "```sql sales connection=warehouse\nselect category, total_sales\nfrom demo.daily_orders\n[[ and category = {{ category_filter }} ]]\n```",
    expectedType: "codeBlock",
  },
  {
    name: "callout block with type and fold marker (M-10 stage 2)",
    markdown: "> [!tip]+ 배포 전 점검\n> 롤백 절차를 확인한다.",
    expectedType: "callout",
  },
  {
    name: "callout block with unknown type (M-10 stage 2)",
    markdown: "> [!custom-alert]- 사용자 정의\n> 원문을 그대로 보존한다.",
    expectedType: "callout",
  },
  {
    name: "footnote definition block (M-10 stage 3)",
    markdown: "[^검토]: 2026-12-01 검토 기록 [링크](https://example.com/a_b)",
    expectedType: "rawBlock",
  },
  {
    name: "Obsidian block comment %%...%% (M-10 stage 3)",
    markdown: "%% 숨김 주석 _강조 아님_ [대괄호] %%",
    expectedType: "rawBlock",
  },
  {
    name: "HTML comment block (M-10 stage 3)",
    markdown: "<!-- 숨김 주석 -->",
    expectedType: "rawBlock",
  },
  {
    name: "HTML merged table block (M-10 stage 3)",
    markdown:
      '<table><tr><td colspan="2" data-width="120">병합 셀</td></tr></table>',
    expectedType: "table",
  },
  {
    name: "HTML ordered list with format and start (M-10 stage 2)",
    markdown:
      '<ol data-format="hangul" start="2"><li>검토</li><li>승인</li></ol>',
    expectedType: "orderedList",
  },
  {
    name: "unknown HTML block with custom attributes (FM-03)",
    markdown:
      '<div data-unknown="a_b" x-flag="true">\n사용자 정의 블록\n</div>',
    expectedType: "rawBlock",
  },
  {
    name: "raw script tag preserved without execution (FM-08)",
    markdown: "<script>window.__ws = 1;</script>",
    expectedType: "rawBlock",
  },
  {
    name: "Codex app directive block (M-10 stage 4)",
    markdown: '::code-comment{id="1" path="src/my_app.ts" lines="12-18"}',
    expectedType: "rawBlock",
  },
  {
    name: "unknown app directive block (FM-03)",
    markdown: '::unknown-directive{foo="bar_baz" list="[1,2]"}',
    expectedType: "rawBlock",
  },
  {
    name: "ws_widget block (FM-10, M-04)",
    markdown:
      '{% ws_widget plugin="crm" resource="ui://crm/company-card" result="01989e59-289d-732e-a844-ef3e5e57af97" /%}',
    expectedType: "rawBlock",
  },
  {
    name: "ws_widget block with restricted plugin and special chars (FM-03, FM-10)",
    markdown:
      '{% ws_widget plugin="restricted_crm" resource="ui://restricted/_card" result="01989e59-289d-732e-a844-ef3e5e57af97" filter=["a"] /%}',
    expectedType: "rawBlock",
  },
  {
    name: "unknown self-closing {% tag /%} block with underscores and arrays (FM-03)",
    markdown:
      '{% bar_chart data="sales" x="category" y="sum(total_sales)" series=["a", "b"] /%}',
    expectedType: "rawBlock",
  },
  {
    name: "iframe {% tag /%} block with URL (FM-03, M-10 stage 4)",
    markdown: '{% iframe src="https://example.com/embed?a=1&b=2" /%}',
    expectedType: "rawBlock",
  },
  {
    name: "paired {% tag %}...{% /tag %} block (FM-03)",
    markdown:
      '{% custom_box title="a_b" %}\n내부 *원문* [값]\n{% /custom_box %}',
    expectedType: "rawBlock",
  },
  {
    name: "standalone opening {% details %} tag block (Evidence)",
    markdown: '{% details title="상품군별_매출" open=true %}',
    expectedType: "rawBlock",
  },
  {
    name: "standalone closing {% /details %} tag block (Evidence)",
    markdown: "{% /details %}",
    expectedType: "rawBlock",
  },
  {
    name: "multiline {% tag %} block (FM-03)",
    markdown:
      '{% custom_chart\n  data="sales"\n  url="https://example.com/a_b"\n  series=["x", "y"]\n/%}',
    expectedType: "rawBlock",
  },
];

for (const item of blockCases) {
  test(`block roundtrip preserves ${item.name}`, () => {
    const full = item.atStart
      ? `${item.markdown}\n\n첫 문단\n\n끝 문단\n`
      : `첫 문단\n\n${item.markdown}\n\n끝 문단\n`;

    // (a) Open and save without changes -> byte-for-byte identical
    const { source, doc } = openDoc(full);
    assert.equal(writeDocument(source, doc), full);

    const targetIndex = item.atStart ? 0 : 1;
    assert.equal(doc.child(targetIndex).type.name, item.expectedType);

    // (b) Edit another paragraph -> target block stays verbatim with no escapes
    const editedOther = item.atStart
      ? editLastParagraph(doc, "고친 끝 문단")
      : editFirstParagraph(doc, "고친 첫 문단");
    const savedOther = writeDocument(source, editedOther);
    const expectedOther = item.atStart
      ? `${item.markdown}\n\n첫 문단\n\n고친 끝 문단\n`
      : `고친 첫 문단\n\n${item.markdown}\n\n끝 문단\n`;
    assert.equal(savedOther, expectedOther);

    // (c) Re-serializing the block itself (e.g. after editing inside a rawBlock)
    //     never adds Markdown backslash escapes.
    if (item.expectedType === "rawBlock") {
      const node = doc.child(targetIndex);
      const editedRaw = schema.node(
        "rawBlock",
        node.attrs,
        schema.text(`${node.textContent}\n`),
      );
      const editedDoc = schema.node("doc", null, [
        ...doc.children.slice(0, targetIndex),
        editedRaw,
        ...doc.children.slice(targetIndex + 1),
      ]);
      const savedEdited = writeDocument(source, editedDoc);
      assert.ok(
        savedEdited.includes(item.markdown),
        `expected raw block text to stay unescaped, got: ${JSON.stringify(savedEdited)}`,
      );
    }
  });
}

/**
 * Inline syntax cases inside a paragraph (FM-03, M-01, M-04, M-10).
 * Checks:
 * (a) Opening and saving unchanged is byte-identical.
 * (b) Editing another paragraph preserves the syntax verbatim.
 * (c) Editing other text in the SAME paragraph preserves the syntax verbatim
 *     with no added escapes or conversions.
 */
const inlineCases = [
  {
    name: "inline {% ws_widget ... /%} tag",
    token: '{% ws_widget plugin="crm" resource="ui://crm/_card" /%}',
  },
  {
    name: "inline unknown {% tag /%} with arrays, stars, underscores",
    token:
      '{% chart series=["a", "b"] expr="2 * 3" flag="_v_" col="total_sales" /%}',
  },
  {
    name: "inline {% tag /%} containing URL (no GFM autolink mangling)",
    token: '{% link_tag url="https://example.com/a_b?x=1&y=2" /%}',
  },
  {
    name: "inline {% tag /%} containing inline-code, wiki, and highlight chars",
    token: '{% query fmt="`x`" filter="[[a]]" cond="a==b==c" /%}',
  },
  {
    name: "inline paired {% badge %}...{% /badge %} tags",
    token: '{% badge color="red_bg" %}주의{% /badge %}',
  },
  {
    name: "multiple inline {% tag /%} in one paragraph",
    token: '{% a_tag x="[1]" /%} 그리고 {% b_tag url="https://example.com" /%}',
  },
  {
    name: "inline Evidence variables {{ ... }}",
    token: '{{ $company.name | "default_val" }} 및 {{ items[0] }}',
  },
  {
    name: "inline math $...$ (M-10 stage 4)",
    token: "$x^2 + y_1$",
  },
  {
    name: "inline GitHub math $`...`$ (M-10 stage 4)",
    token: "$`x^2 + 1`$",
  },
  {
    name: "inline LaTeX math \\(...\\) (M-10 stage 4)",
    token: "\\(x^2 + 1\\)",
  },
  {
    name: "inline LaTeX math \\[...\\] and inline $$...$$ (M-10 stage 4)",
    token: "\\[a + b\\] 및 $$x^2$$",
  },
  {
    name: "two skill links in one paragraph stay links (M-10 stage 4)",
    token:
      "[$fluent-korean](/Users/me/.codex/skills/fluent-korean/SKILL.md) [$CRM](app://crm)",
  },
  {
    name: "dollar amounts stay text (M-10 stage 4)",
    token: "$5 and $10, US$3",
  },
  {
    name: "footnote reference [^검토] (M-10 stage 3)",
    token: "[^검토]",
  },
  {
    name: "Obsidian inline footnote ^[... ] (M-10 stage 3)",
    token: "^[짧은 설명 _기울임 아님_ [대괄호]]",
  },
  {
    name: "Obsidian inline footnote with a bracket in code and a named reference",
    token: "^[**인라인 설명**과 `]`] 그리고 [^검토]",
  },
  {
    name: "Obsidian inline comment %%...%% (M-10 stage 3)",
    token: "%% _secret_ [note] %%",
  },
  {
    name: "inline HTML comment <!-- ... --> (M-10 stage 3)",
    token: "<!-- 인라인 주석 -->",
  },
  {
    name: "wiki link variants (heading, block, alias, embed size, PDF page, custom file)",
    token:
      "[[배포 절차#장애 대응#되돌리기]], [[#장애 대응]], [[배포 절차#^release-check]], ![[배포 절차#^release-check]], ![[화면.png|320x180]], ![[안내.pdf#page=3]], ![[거래처/한빛.company]]",
  },
  {
    name: "escaped wiki link literal",
    token: "\\[[literal]]",
  },
  {
    name: "highlight ==강조== and colored highlight (M-10 stage 3)",
    token: "==강조== 및 ==🔴중요==",
  },
  {
    name: "inline HTML formatting and color attributes (M-10 stage 3)",
    token:
      '<u>밑줄</u> <sup>2</sup> <sub>i</sub> <kbd>⌘K</kbd> <span color="red">보류</span> <span color="yellow_bg">검토 중</span> <a name="rollback"></a>',
  },
  {
    name: "unknown custom HTML tag and attributes (FM-03)",
    token: '<custom-widget data-unknown="a_b">값</custom-widget>',
  },
  {
    name: "inline HTML event attribute preserved verbatim (FM-08)",
    token: '<img src="x" onerror="alert(1)">',
  },
  {
    name: "Codex line citation with bracketed path (M-10 stage 4)",
    token: "【F:src/routes/[id]/page.tsx†L12-L18】",
  },
  {
    name: "team mention @org/team (M-10 stage 4)",
    token: "@acme/platform 및 @my_org/my_team",
  },
  {
    name: "emoji shortcodes, tags, and issue references (M-10 stage 3)",
    token: ":+1: :rocket: #운영/배포 #26 GH-26 PRA-003",
  },
  {
    name: "escaped and nested tags beside code (FM-02 stage 3)",
    token: "x#운영/배포 \\#운영/배포 &num;운영/배포 #운영/배포 `#운영/배포`",
  },
  {
    name: "unauthorized thread reference link (FM-03, FV-11)",
    token:
      "[Private conversation](thread://00000000-0000-4000-8000-000000000001)",
  },
  {
    name: "unauthorized thread reference preserving original text (FM-03)",
    token: "[비밀 스레드](thread://00000000-0000-4000-8000-000000000001)",
  },
  {
    name: "unauthorized plugin link and embed (FM-03, FM-10)",
    token:
      "[고객 카드](plugin://crm/company/42) 및 ![고객 카드](plugin://crm/company/42)",
  },
  {
    name: "unauthorized private wiki link and embed (FM-03)",
    token: "[[secret/private-doc]] 및 ![[secret/private-doc]]",
  },
  {
    name: "app, obsidian, and mcp-resource links (M-10 stage 4)",
    token:
      "[$CRM](app://crm) [노트](obsidian://open?vault=work) [리소스](mcp-resource://crm/item/1)",
  },
  {
    name: "escaped {% tag %} literal",
    token: "\\{% not_a_tag /%}",
  },
  {
    name: "inline code containing {% ws_widget %} stays code (M-03)",
    token: '`{% ws_widget plugin="crm" resource="ui://crm/card" /%}`',
  },
];

for (const item of inlineCases) {
  test(`inline roundtrip preserves ${item.name}`, () => {
    const line = `앞 ${item.token} 뒤`;
    const full = `첫 문단\n\n${line}\n\n끝 문단\n`;

    // (a) Open and save without changes -> byte-for-byte identical
    const { source, doc } = openDoc(full);
    assert.equal(writeDocument(source, doc), full);

    // (b) Edit another paragraph -> target paragraph stays byte-for-byte identical
    const editedOther = editFirstParagraph(doc, "고친 첫 문단");
    assert.equal(
      writeDocument(source, editedOther),
      `고친 첫 문단\n\n${line}\n\n끝 문단\n`,
    );

    // (c) Edit other text in the SAME paragraph -> token stays verbatim without escapes
    const editedSame = editParagraphWithPrefixAndSuffix(
      doc,
      1,
      "수정 ",
      " 완료",
    );
    assert.equal(
      writeDocument(source, editedSame),
      `첫 문단\n\n수정 ${line} 완료\n\n끝 문단\n`,
    );
  });
}

test("Evidence single accordions keep distinct groups, authored open flags and child order after editing", () => {
  const first = [
    "{% accordion single=true %}",
    '{% accordion_item title="첫 패널" open=true %}',
    "첫 본문",
    "{% /accordion_item %}",
    '{% accordion_item title="둘째 패널" open=true %}',
    "둘째 본문",
    "{% /accordion_item %}",
    "{% /accordion %}",
  ].join("\n\n");
  const second = [
    "{% accordion single=true %}",
    '    {% accordion_item title="별도 패널" icon="settings" %}',
    "        별도 본문",
    "    {% /accordion_item %}",
    "{% /accordion %}",
  ].join("\n");
  const original =
    [first, "경계 문단", second].join("\n\n").replaceAll("\n", "\r\n") + "\r\n";
  const { source, doc } = openDoc(original);
  const [one, boundary, two] = doc.children;
  assert.equal(one.type.name, "evidenceAccordion");
  assert.equal(two.type.name, "evidenceAccordion");
  assert.equal(boundary.textContent, "경계 문단");
  assert.deepEqual(
    one.children.map((node) => [node.firstChild.textContent, node.attrs.open]),
    [
      ["첫 패널", true],
      ["둘째 패널", true],
    ],
  );
  assert.equal(two.firstChild.lastChild.textContent, "별도 본문");
  assert.equal(writeDocument(source, doc), original);
  const tr = EditorState.create({ doc }).tr;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "둘째 본문")
      tr.insertText("새 둘째 본문", pos, pos + node.nodeSize);
  });
  const saved = writeDocument(source, tr.doc);
  assert.equal(saved, original.replace("둘째 본문", "새 둘째 본문"));
  assert.equal(
    openDoc(saved).doc.firstChild.lastChild.lastChild.textContent,
    "새 둘째 본문",
  );
});

test("Evidence details keep the desktop and mobile attributes after title and content edits", () => {
  const original = [
    "{% details",
    "    open_mobile=false",
    "    title='점검'",
    "    open=true",
    "%}",
    "",
    "접힌 내용",
    "",
    "{%  /details %}",
    "",
    "바깥 문단",
    "",
  ].join("\r\n");
  const { source, doc } = openDoc(original);
  const details = doc.firstChild;
  assert.equal(details.type.name, "details");
  assert.equal(details.attrs.open, true);
  assert.equal(details.firstChild.textContent, "점검");
  assert.equal(details.lastChild.firstChild.textContent, "접힌 내용");
  assert.equal(writeDocument(source, doc), original);
  const tr = EditorState.create({ doc }).tr;
  function replaceText(before, after) {
    tr.doc.descendants((node, pos) => {
      if (node.isText && node.text === before)
        tr.insertText(after, pos, pos + node.nodeSize);
    });
  }
  replaceText("접힌 내용", "수정한 내용");
  replaceText("점검", '정기 "점검"');
  const saved = writeDocument(source, tr.doc);
  assert.equal(
    saved,
    original
      .replace("접힌 내용", "수정한 내용")
      .replace("'점검'", '"정기 \\"점검\\""'),
  );
  const reopened = openDoc(saved).doc.firstChild;
  assert.equal(reopened.firstChild.textContent, '정기 "점검"');
  assert.equal(reopened.lastChild.textContent, "수정한 내용");
});

test("Evidence details ignore a closing tag in a code fence", () => {
  const original =
    '{% details title="점검" %}\n\n~~~liquid\n{% /details %}\n~~~\n\n다음 내용\n\n{% /details %}\n';
  const { source, doc } = openDoc(original);
  const body = doc.firstChild.lastChild;
  assert.deepEqual(
    body.children.map((node) => node.type.name),
    ["codeBlock", "paragraph"],
  );
  assert.equal(body.firstChild.textContent, "{% /details %}");
  assert.equal(writeDocument(source, doc), original);
});

test("Notion toggles preserve heading levels, child order and untouched source", () => {
  const level = (n) =>
    `<toggle heading="h${n}">\n제목 ${n}\n\n자식 ${n}\n</toggle>`;
  const nested = [
    "<toggle>\n일반 **토글**",
    "먼저 오는 문단",
    level(2),
    "```html\n</toggle>\n```",
    "- 뒤의 목록\n</toggle>",
  ].join("\n\n");
  const original = [nested, level(1), level(3), level(4), "바깥 문단\n"]
    .join("\n\n")
    .replaceAll("\n", "\r\n");
  const { source, doc } = openDoc(original);
  const [outer, h1, h3, h4, following] = doc.children;
  assert.deepEqual(
    [outer, h1, h3, h4].map((node) => node.firstChild.attrs.level),
    [null, 1, 3, 4],
  );
  assert.equal(outer.attrs.open, false);
  assert.equal(outer.firstChild.lastChild.marks[0].type.name, "bold");
  assert.deepEqual(
    outer.lastChild.children.map((node) => node.type.name),
    ["paragraph", "details", "codeBlock", "bulletList"],
  );
  assert.equal(outer.lastChild.child(1).firstChild.attrs.level, 2);
  assert.equal(outer.lastChild.child(2).textContent, "</toggle>");
  assert.equal(following.textContent, "바깥 문단");
  assert.equal(writeDocument(source, doc), original);
  assert.equal(
    writeDocument(source, editLastParagraph(doc, "수정한 바깥 문단")),
    original.replace("바깥 문단", "수정한 바깥 문단"),
  );
});

test("unpaired or unsupported Notion toggles keep their source", () => {
  for (const sample of [
    "<toggle>\n미완성\n\n뒤의 문단\n",
    '<toggle heading="h5">\n지원하지 않는 단계\n</toggle>\n',
  ]) {
    const { source, doc } = openDoc(sample);
    assert.equal(doc.firstChild.type.name, "rawBlock");
    assert.equal(writeDocument(source, doc), sample);
  }
});

test("unclosed HTML toggle falls back cleanly without breaking following paragraphs (FM-03)", () => {
  const full = "<details>\n<summary>미완성</summary>\n\n정상 문단\n";
  const { source, doc } = openDoc(full);
  assert.equal(writeDocument(source, doc), full);
  assert.equal(doc.child(0).type.name, "rawBlock");
  assert.equal(doc.child(1).type.name, "paragraph");
  const edited = editLastParagraph(doc, "고친 정상 문단");
  assert.equal(
    writeDocument(source, edited),
    "<details>\n<summary>미완성</summary>\n\n고친 정상 문단\n",
  );
});

test("CRLF line endings and UTF-8 BOM are preserved across roundtrip and edits (FE-08)", () => {
  const widget = '{% ws_widget plugin="crm" resource="ui://crm/card" /%}';
  const full = `\uFEFF첫 문단\r\n\r\n${widget}\r\n\r\n끝 문단\r\n`;
  const { source, doc } = openDoc(full);
  assert.equal(writeDocument(source, doc), full);
  assert.equal(doc.child(1).type.name, "rawBlock");
  const edited = editLastParagraph(doc, "고친 끝 문단");
  assert.equal(
    writeDocument(source, edited),
    `\uFEFF첫 문단\r\n\r\n${widget}\r\n\r\n고친 끝 문단\r\n`,
  );
});

test("inline code containing {% ... %} stays inlineCode rather than rawInline (M-03)", () => {
  const md = '코드 `{% ws_widget plugin="crm" /%}` 뒤';
  const { doc } = openDoc(md);
  const children = doc.firstChild.children;
  const codeNode = children.find((node) =>
    node.marks.some((mark) => mark.type.name === "code"),
  );
  assert.ok(codeNode, "expected inlineCode text node");
  assert.equal(codeNode.text, '{% ws_widget plugin="crm" /%}');
  assert.equal(
    children.some((node) => node.type.name === "rawInline"),
    false,
  );
});

test("inline {% tag %} inside emphasis or strong stays protected when edited", () => {
  const full = '앞 **굵은 {% tag attr="_v_" /%} 글자** 뒤\n';
  const { source, doc } = openDoc(full);
  assert.equal(writeDocument(source, doc), full);
  const edited = editParagraphWithPrefixAndSuffix(doc, 0, "수정 ", " 끝");
  assert.equal(
    writeDocument(source, edited),
    '수정 앞 **굵은 {% tag attr="_v_" /%} 글자** 뒤 끝\n',
  );
});

test("inline raw token ending inside a GFM autolink or emphasis preserves following Markdown without escapes", () => {
  const cases = [
    '앞 {% link_tag url="https://example.com/a_b" %} 뒤 문단 *강조*',
    "앞 {% link_tag url=https://example.com/a_b%}뒤",
    "앞 {% link_tag url=https://example.com/a_b%}*강조* 뒤",
    "앞 {% link_tag url=https://example.com/a_b%}**굵게** 뒤",
    "앞 {% link_tag url=https://example.com/a_b%}[링크](https://example.com) 뒤",
    "앞 {% link_tag url=https://example.com/a_b%}[[doc]] 뒤",
    "앞 {% link_tag url=https://example.com/a_b%}`code` 뒤",
    "앞 {% link_tag url=https://example.com/a_b%}a\\*b 뒤",
    "앞 {{ https://example.com/a_b}}*강조* 뒤",
    "앞 {% link_tag url=https://example.com/a_b%}{% other url=https://example.com/c%}*강조* 뒤",
    '앞 {% tag a=" *foo" %}x*강조* 뒤',
  ];
  for (const line of cases) {
    const full = `${line}\n`;
    const { source, doc } = openDoc(full);
    assert.equal(writeDocument(source, doc), full, line);
    const edited = editParagraphWithPrefixAndSuffix(doc, 0, "수정 ", " 끝");
    assert.equal(writeDocument(source, edited), `수정 ${line} 끝\n`, line);
  }
});

test("inline raw token ending inside a GFM autolink on line 1 of a blockquote preserves following lines", () => {
  const full =
    "> 앞 {% link_tag url=https://example.com/a_b%}*강조*\n> 다음 줄\n";
  const { source, doc } = openDoc(full);
  assert.equal(writeDocument(source, doc), full);
  const quote = doc.child(0);
  const para = quote.child(0);
  const updatedPara = para.copy(
    para.content.addToStart(schema.text("수정 ")).addToEnd(schema.text(" 끝")),
  );
  const edited = schema.node("doc", null, [
    schema.node("blockquote", quote.attrs, [updatedPara]),
  ]);
  assert.equal(
    writeDocument(source, edited),
    "> 수정 앞 {% link_tag url=https://example.com/a_b%}*강조*\n> 다음 줄 끝\n",
  );
});

test("Properties edits only the chosen YAML value when a file is saved and reopened", async (t) => {
  const { mkdtemp, readFile, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { markdownProperties, editProperty } = await import(
    "@work-system/markdown/frontmatter"
  );
  const root = await mkdtemp(join(tmpdir(), "markdown-properties-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "일정.md");
  const original = [
    "---",
    "# release order",
    "title: '초안'  # keep",
    "aliases: [계획, 일정]",
    "tags:",
    "  - release",
    "revision: 2",
    "published: false",
    "---",
    "",
    "# 회의",
    "",
    "월요일 회의",
    "",
  ].join("\r\n");
  await writeFile(path, original);
  const { source, doc } = openDoc(await readFile(path, "utf8"));
  const first = doc.firstChild;
  const raw = first.attrs.raw;
  const rows = markdownProperties(raw);
  assert.equal(rows.length, 5);
  assert.equal(editProperty(raw, rows, rows[0], "new\nextra: 2"), undefined);
  const updated = editProperty(raw, rows, rows[0], "'게시'");
  const block = first.type.create({ ...first.attrs, raw: updated });
  const edited = schema.node("doc", null, [block, ...doc.children.slice(1)]);
  await writeFile(path, writeDocument(source, edited));
  const saved = await readFile(path, "utf8");
  assert.equal(saved, original.replace("'초안'", "'게시'"));
  const reopened = openDoc(saved);
  assert.equal(
    markdownProperties(reopened.doc.firstChild.attrs.raw)[0].value,
    "'게시'",
  );
  assert.equal(writeDocument(reopened.source, reopened.doc), saved);
});

test("callouts keep the original marker, nested body and CRLF after an edit and reopen", () => {
  const raw =
    "> [!My.Type]- **제목**\r\n> 본문 [[notes|문서]]\r\n>\r\n> > [!IMPORTANT]+ 중첩\r\n> > 내용\r\n\r\n보통 문단\r\n";
  const { source, doc } = openDoc(raw);
  const callout = doc.firstChild;
  assert.equal(callout.type.name, "callout");
  assert.equal(callout.attrs.name, "My.Type");
  assert.equal(callout.firstChild.textContent, "제목");
  assert.equal(callout.firstChild.firstChild.marks[0].type.name, "bold");
  assert.equal(callout.lastChild.attrs.name, "IMPORTANT");
  assert.equal(writeDocument(source, doc), raw);
  const next = callout.copy(
    callout.content.replaceChild(
      0,
      schema.node(
        "calloutTitle",
        callout.firstChild.attrs,
        schema.text("수정"),
      ),
    ),
  );
  const saved = writeDocument(
    source,
    doc.copy(doc.content.replaceChild(0, next)),
  );
  assert.equal(saved, raw.replace("**제목**", "수정"));
  const reopened = openDoc(saved).doc.firstChild;
  assert.equal(reopened.attrs.fold, "-");
  assert.equal(reopened.lastChild.attrs.fold, "+");
  assert.equal(reopened.firstChild.textContent, "수정");
});
test("callouts require the literal marker on the first quote line", () => {
  const raw =
    "> 보통 인용\n> [!warning] 뒤쪽\n\n> \\[!tip] 이스케이프\n\n```md\n> [!tip] 코드\n```";
  const { doc, source } = openDoc(raw);
  assert.deepEqual(
    doc.children.map((n) => n.type.name),
    ["blockquote", "blockquote", "codeBlock"],
  );
  assert.equal(writeDocument(source, doc), raw);
});

test("nested ordered lists keep the starting number, repeated markers and original delimiters when editing text", () => {
  const raw =
    "08) 상위\r\n\r\n    3. 하위\r\n       1) 세 번째\r\n          1. 네 번째\r\n    1. 하위 다음\r\n01) 끝\r\n";
  const { doc, source } = openDoc(raw);
  assert.equal(doc.firstChild.attrs.start, 8);
  const last = doc.firstChild.lastChild;
  const paragraph = last.firstChild;
  const updated = last.copy(
    last.content.replaceChild(
      0,
      paragraph.copy(paragraph.content.addToEnd(schema.text(" 수정"))),
    ),
  );
  const list = doc.firstChild.copy(
    doc.firstChild.content.replaceChild(1, updated),
  );
  const output = writeDocument(
    source,
    doc.copy(doc.content.replaceChild(0, list)),
  );
  assert.equal(output, raw.replace("끝", "끝 수정"));
  assert.equal(openDoc(output).doc.firstChild.attrs.start, 8);
});

test("explicit ordered formats keep source and start on text edits, across nesting", () => {
  for (const attr of [
    'type="1"',
    'type="a"',
    'type="A"',
    'type="i"',
    'type="I"',
    'data-format="hangul"',
  ]) {
    const raw =
      "<ol start='14' " +
      attr +
      ">\r\n  <li>검토</li>\r\n  <li>승인</li>\r\n</ol>";
    const { source, doc } = openDoc(raw);
    assert.equal(doc.firstChild.attrs.start, 14);
    const tr = EditorState.create({ doc }).tr.insertText(" & 추가", 5);
    const saved = writeDocument(source, tr.doc);
    assert.equal(saved, raw.replace("검토", "검토 &amp; 추가"));
    assert.equal(openDoc(saved).doc.textContent, "검토 & 추가승인");
    const nested = openDoc("1. 상위\n\n   " + raw.replaceAll("\r\n", "\n   "))
      .doc.firstChild.lastChild.lastChild;
    assert.equal(nested.type.name, "orderedList");
    assert.equal(nested.attrs.start, 14);
    assert.equal(nested.attrs.type, doc.firstChild.attrs.type);
    assert.equal(nested.attrs.hangul, doc.firstChild.attrs.hangul);
  }
  assert.equal(openDoc("가. 계약 조건").doc.firstChild.type.name, "paragraph");
  for (const body of [
    '<li onclick="run()">x</li>',
    "<li><script>run()</script></li>",
    '<li><a href="javascript:run()">x</a></li>',
  ]) {
    assert.equal(
      openDoc('<ol type="i">' + body + "</ol>").doc.firstChild.type.name,
      "rawBlock",
    );
  }
});

test("GFM cell edits keep the source of all other cells and rows (FE-06)", () => {
  for (const newline of ["\n", "\r\n"]) {
    const input = [
      "# 한글 문서",
      "",
      "| 제목 | 일자 |",
      "| :--- | ---: |",
      "| 서울 | 12 |",
      "| 제주 | 13 |",
      "| A \\| B  | `x\\|y` |",
      "",
      "```js",
      "const total = 1;",
      "```",
      "",
      "[다음](../next.md#chapter)",
      "",
      "마무리",
    ].join(newline);
    const { source, doc } = openDoc(input);
    const tr = EditorState.create({ doc }).tr;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === "서울")
        tr.insertText(" 추가", pos + node.nodeSize);
    });
    const saved = writeDocument(source, tr.doc);
    assert.equal(saved, input.replace("서울", "서울 추가"));
    const reopened = openDoc(saved);
    const table = reopened.doc.child(1);
    assert.equal(table.child(0).firstChild.attrs.align, "left");
    assert.equal(table.child(1).lastChild.attrs.align, "right");
    assert.equal(table.child(3).firstChild.textContent, "A | B");
    assert.equal(table.child(3).lastChild.textContent, "x|y");
    assert.equal(writeDocument(reopened.source, reopened.doc), saved);
  }
});

test("GFM edits preserve unpadded delimiters, escaped pipes and empty cells", () => {
  const input = "제목|메모|기타\n:----|:---:|----:\n서울| a\\|b |31\n제주||42";
  const { source, doc } = openDoc(input);
  const tr = EditorState.create({ doc }).tr;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "서울")
      tr.insertText(" | 추가", tr.mapping.map(pos + node.nodeSize));
    if (node.type.name === "paragraph" && !node.content.size)
      tr.insertText("새 값", tr.mapping.map(pos + 1));
  });
  const saved = writeDocument(source, tr.doc);
  assert.equal(
    saved,
    input.replace("서울", "서울 \\| 추가").replace("제주||", "제주|새 값|"),
  );
  const { doc: again } = openDoc(saved);
  assert.equal(again.firstChild.child(1).firstChild.textContent, "서울 | 추가");
  assert.equal(again.firstChild.child(2).child(1).textContent, "새 값");
});

test("clearing a GFM edge cell does not remove its column or reset alignment", () => {
  const input =
    "도시 | 메모 | 수량\n:--- | :---: | ---:\n서울 | `a\\|b` | 12\n제주 | **메모** | 14";
  const { source, doc } = openDoc(input);
  const tr = EditorState.create({ doc }).tr;
  doc.descendants((node, pos) => {
    if (node.isText && (node.text === "서울" || node.text === "12"))
      tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + node.nodeSize));
  });
  const saved = writeDocument(source, tr.doc);
  const { doc: again } = openDoc(saved);
  assert.equal(saved, input.replace("서울", "|").replace("12", "|"));
  assert.deepEqual(
    again.firstChild.child(1).children.map((cell) => cell.textContent),
    ["", "a|b", ""],
  );
  assert.deepEqual(
    again.firstChild.child(1).children.map((cell) => cell.attrs.align),
    ["left", "center", "right"],
  );
});

test("HTML tables keep row headers, Markdown in cells and the surrounding CRLF source", () => {
  const input = [
    "앞 일반 문단",
    "",
    "<table>",
    "  <thead><tr><th>항목</th><th>상태</th></tr></thead>",
    "  <tbody>",
    "    <tr><th scope='row'>**검수**</th><td align='right'>대기<br>기록 &amp; 자료</td></tr>",
    "  </tbody>",
    "</table>",
    "",
    "뒤 일반 문단",
    "",
  ].join("\r\n");
  function verify(doc) {
    const table = doc.child(1);
    assert.equal(table.type.name, "table");
    assert.equal(table.attrs.htmlTable, true);
    const row = table.child(1);
    assert.equal(row.firstChild.type.name, "tableHeader");
    assert.equal(row.firstChild.attrs.scope, "row");
    assert.equal(
      row.firstChild.firstChild.firstChild.marks[0].type.name,
      "bold",
    );
    assert.equal(row.lastChild.attrs.align, "right");
    assert.equal(row.lastChild.firstChild.child(1).type.name, "hardBreak");
  }
  const { source, doc } = openDoc(input);
  verify(doc);
  assert.equal(writeDocument(source, doc), input);
  const tr = EditorState.create({ doc }).tr;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "대기")
      tr.insertText("검수 완료", pos, pos + node.nodeSize);
  });
  const saved = writeDocument(source, tr.doc);
  assert.equal(saved, input.replace("대기<br>", "검수 완료<br>"));
  const reopened = openDoc(saved);
  verify(reopened.doc);
  assert.equal(writeDocument(reopened.source, reopened.doc), saved);
});

test("invalid merged geometry retains the original HTML block", () => {
  for (const rows of [
    "<tr><td colspan='0'>셀</td></tr>",
    "<tr><td rowspan='2'>셀</td></tr>",
    "<tr><td>A</td><td rowspan='2'>B</td></tr><tr><td colspan='2'>C</td></tr>",
    "<tr><td colspan='2'>셀</td></tr><tr><td>누락</td></tr>",
  ]) {
    const input = `<table>${rows}</table>\r\n`;
    const { source, doc } = openDoc(input);
    assert.equal(doc.firstChild.type.name, "rawBlock");
    assert.equal(writeDocument(source, doc), input);
  }
});

test("HTML merged tables retain their grid and attributes after editing a cell", () => {
  const input = [
    "앞 문단",
    "",
    "<table>",
    "  <thead><tr><th colspan='3'>배포 검수</th></tr></thead>",
    "  <tbody>",
    "    <tr><th scope='row' rowspan='02' width='88'>서울</th><td data-width='120' style='width: 170px; COLOR: #123456; background-color: #ffe066' colspan='2'>**대기**<br>기록</td></tr>",
    "    <tr><td>파일</td><td align='right'>게시</td></tr>",
    "  </tbody>",
    "</table>",
    "",
    "뒤 문단",
    "",
  ].join("\r\n");
  function verify(doc) {
    const table = doc.child(1);
    assert.equal(table.type.name, "table");
    assert.equal(table.child(0).firstChild.attrs.colspan, 3);
    const [heading, merged] = table.child(1).children;
    assert.equal(heading.attrs.rowspan, 2);
    assert.equal(heading.attrs.scope, "row");
    assert.equal(heading.attrs.htmlWidth, "88");
    assert.equal(merged.attrs.colspan, 2);
    assert.equal(merged.attrs.dataWidth, 120);
    assert.equal(
      merged.attrs.htmlStyle,
      "width: 170px; color: #123456; background-color: #ffe066",
    );
    assert.equal(merged.firstChild.firstChild.marks[0].type.name, "bold");
    assert.equal(table.child(2).childCount, 2);
    assert.equal(table.child(2).lastChild.attrs.align, "right");
  }
  const { source, doc } = openDoc(input);
  verify(doc);
  assert.equal(writeDocument(source, doc), input);
  const tr = EditorState.create({ doc }).tr;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "대기")
      tr.insertText("완료", pos, pos + node.nodeSize);
  });
  const saved = writeDocument(source, tr.doc);
  assert.equal(saved, input.replace("**대기**", "**완료**"));
  const reopened = openDoc(saved);
  verify(reopened.doc);
  assert.equal(writeDocument(reopened.source, reopened.doc), saved);
  const serialized = serializeBlock(reopened.doc.child(1), "\n");
  verify(openDoc(`앞 문단\n\n${serialized}\n`).doc);
});

test("pictures keep standalone and inline declarations after editing surrounding text", () => {
  const picture = [
    "<picture>",
    "  <source media='(min-width: 600px)' srcset='https://example.test/large,1.png 1x, https://example.test/large-2.png 2x'>",
    "  <img alt='배포 &amp; 검수' src='https://example.test/default.png' width='18'>",
    "</picture>",
  ].join("\r\n");
  const inline = `<picture><img src='https://example.test/inline.png' alt='기록'></picture>`;
  assert.deepEqual(readMarkdownPicture(picture)?.sources, [
    {
      srcSet:
        "https://example.test/large,1.png 1x, https://example.test/large-2.png 2x",
      media: "(min-width: 600px)",
      sizes: undefined,
      type: undefined,
    },
  ]);
  assert.equal(readMarkdownPicture(picture)?.image.alt, "배포 & 검수");
  const original = [
    "첫 문단",
    picture,
    `중간 ${inline} 끝 문장`,
    "뒤 문단\r\n",
  ].join("\r\n\r\n");
  const { source, doc } = openDoc(original);
  assert.equal(doc.child(1).firstChild.attrs.picture, true);
  const inlineNode = doc.child(2).child(1);
  assert.equal(inlineNode.attrs.picture, true);
  assert.equal(inlineNode.attrs.raw, inline);
  assert.equal(writeDocument(source, doc), original);
  const tr = EditorState.create({ doc }).tr;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === " 끝 문장")
      tr.insertText(" 끝 문장 수정", pos, pos + node.nodeSize);
  });
  const saved = writeDocument(source, tr.doc);
  assert.equal(saved, original.replace("끝 문장", "끝 문장 수정"));
  assert.equal(openDoc(saved).doc.child(2).child(1).attrs.raw, inline);
});

test("pictures with unchecked project paths or active attributes preserve their raw source", () => {
  for (const inside of [
    "<source srcset='assets/private.png'><img src='https://example.test/fallback.png'>",
    "<source srcset='https://example.test/public.png 1x, //example.test/private.png 2x'><img src='https://example.test/fallback.png'>",
    "<img src='attachment://id'>",
    "<img src='https://example.test/fallback.png' onerror='ignored()'>",
    "<img src='https://user:password@example.test/fallback.png'>",
  ]) {
    const raw = `<picture>\r\n${inside}\r\n</picture>\r\n`;
    assert.equal(readMarkdownPicture(raw), undefined);
    const { source, doc } = openDoc(raw);
    assert.equal(doc.firstChild.type.name, "rawBlock");
    assert.equal(writeDocument(source, doc), raw);
  }
});

test("HTML table with an event attribute keeps the raw fallback", () => {
  const raw = '<table><tr><td onclick="ignored()">셀</td></tr></table>\r\n';
  const { source, doc } = openDoc(raw);
  assert.equal(doc.firstChild.type.name, "rawBlock");
  assert.equal(writeDocument(source, doc), raw);
});

test("custom and standard task markers survive editing and Markdown reparse", () => {
  const raw = [
    "- [?] 검토 [[문서]]",
    "  - [-] 제외",
    "- [ ] 대기",
    "- [x] 완료",
    "- [X] 기존 완료",
    "- [?]",
    "",
  ].join("\r\n");
  const { source, doc } = openDoc(raw);
  const rows = doc.firstChild.children;
  assert.deepEqual(
    rows.map((row) => [row.attrs.taskMarker, row.attrs.checked]),
    [
      ["?", false],
      [null, false],
      [null, true],
      ["X", true],
      ["?", false],
    ],
  );
  assert.equal(rows[0].lastChild.firstChild.attrs.taskMarker, "-");
  assert.equal(rows[0].firstChild.lastChild.attrs.raw, "[[문서]]");
  assert.equal(writeDocument(source, doc), raw);
  const tr = EditorState.create({ doc }).tr;
  const edits = [];
  doc.descendants((node, pos) => {
    if (node.isText && /^(검토|제외|기존 완료)/u.test(node.text))
      edits.push(pos + node.nodeSize);
  });
  for (const end of edits.reverse()) tr.insertText(" 수정", end);
  const saved = writeDocument(source, tr.doc);
  assert.equal(
    saved,
    raw
      .replace("검토 ", "검토  수정")
      .replace("제외", "제외 수정")
      .replace("기존 완료", "기존 완료 수정"),
  );
  assert.ok(openDoc(saved).doc.firstChild.eq(tr.doc.firstChild));
  for (const literal of [
    "[?] 본문",
    "- \\[?] 본문",
    "- `[?]` 본문",
    "- [?]본문",
  ]) {
    assert.notEqual(openDoc(literal).doc.firstChild.type.name, "taskList");
  }
});

test("paragraph children keep the deployment list, nested structure, and sibling source boundaries", () => {
  const group = "<p>\r\n배포 대상\r\n\r\n- 웹 앱\r\n- 관리자 콘솔\r\n</p>";
  const raw =
    group +
    "\r\n\r\n배포 일정은 별도 문서에서 관리한다.\r\n\r\n    const standalone = true;\r\n";
  const { doc, source } = openDoc(raw);
  assert.deepEqual(
    doc.children.map((n) => n.type.name),
    ["paragraphChildren", "paragraph", "codeBlock"],
  );
  assert.equal(doc.firstChild.firstChild.textContent, "배포 대상");
  assert.equal(doc.firstChild.lastChild.type.name, "bulletList");
  assert.equal(writeDocument(source, doc), raw);
  const tr = EditorState.create({ doc }).tr.insertText(
    " 수정",
    2 + "배포 대상".length,
  );
  const saved = writeDocument(source, tr.doc);
  assert.equal(saved, raw.replace("배포 대상", "배포 대상 수정"));
  assert.ok(openDoc(saved).doc.eq(tr.doc));
  const nested = openDoc("<p>\n부모\n\n" + group + "\n</p>").doc;
  assert.equal(nested.firstChild.lastChild.type.name, "paragraphChildren");
  assert.equal(openDoc("부모\n    이어지는 줄").doc.childCount, 1);
  assert.equal(
    openDoc("부모\n\n    자식 아님").doc.lastChild.type.name,
    "codeBlock",
  );
  assert.equal(
    openDoc("<p class='legacy'>내용</p>").doc.firstChild.type.name,
    "rawBlock",
  );
  assert.equal(
    openDoc("<p>\n부모\n\n" + "```\n</p>\n```" + "\n</p>").doc.firstChild
      .lastChild.textContent,
    "</p>",
  );
});

test("quote containers preserve child order, legacy spelling, and original source", () => {
  const raw =
    "<quote>\r\n릴리스 검토\r\n\r\n자식 문단 **강조**\r\n\r\n- 웹 앱\r\n- 관리자 콘솔\r\n</quote>\r\n\r\n다음 형제\r\n";
  const { doc, source } = openDoc(raw);
  assert.deepEqual(
    doc.firstChild.children.map((n) => n.type.name),
    ["paragraph", "paragraph", "bulletList"],
  );
  assert.equal(doc.firstChild.attrs.htmlQuote, true);
  assert.equal(writeDocument(source, doc), raw);
  const tr = EditorState.create({ doc }).tr.insertText(
    " 추가",
    2 + "릴리스 검토".length,
  );
  const saved = writeDocument(source, tr.doc);
  assert.equal(saved, raw.replace("릴리스 검토", "릴리스 검토 추가"));
  assert.ok(openDoc(saved).doc.eq(tr.doc));
  const legacy = "> 기존 인용\n>\n> 자식 문단\n>\n> - 목록";
  assert.equal(openDoc(legacy).doc.firstChild.attrs.htmlQuote, false);
  const callout = openDoc("> [!Tip]- 점검 항목\n> 본문");
  assert.equal(callout.doc.firstChild.attrs.fold, "-");
  assert.equal(callout.doc.firstChild.firstChild.textContent, "점검 항목");
  assert.equal(
    writeDocument(callout.source, callout.doc),
    "> [!Tip]- 점검 항목\n> 본문",
  );
  assert.equal(
    openDoc("<quote onclick='alert(1)'>\n본문\n\n- 목록\n</quote>").doc
      .firstChild.type.name,
    "rawBlock",
  );
});

test("only host-enabled documents group project pictures into an inline node", () => {
  const picture = "<picture><img src='fallback.png' alt='시료'></picture>";
  const document = readDocument(picture, undefined, true);
  assert.equal(document.content.content[0].content[0].attrs.picture, true);
  assert.equal(
    readDocument(picture).content.content[0].content?.some(
      (node) => node.attrs?.picture,
    ),
    false,
  );
});

test("named anchors keep their exact Markdown while editing surrounding text", () => {
  const source = "복귀 <A NAME='rollback'></A> 위치\r\n\r\n다음 문단\r\n";
  const opened = openDoc(source);
  const node = opened.doc.firstChild.child(1);
  assert.equal(node.attrs.anchor, "rollback");
  assert.equal(node.attrs.label, "");
  const change = EditorState.create({ doc: opened.doc }).tr.insertText(
    "바로 ",
    1,
  );
  const saved = writeDocument(opened.source, change.doc);
  assert.equal(saved, "바로 " + source);
  assert.equal(openDoc(saved).doc.firstChild.child(1).attrs.anchor, "rollback");
});

test("a block transfer copies the parent and descendants with their original Markdown", async () => {
  const { selectedBlockText } = await import("./src/block-transfer.ts");
  const { NodeSelection } = await import("@tiptap/pm/state");
  const parent = [
    "<p>",
    "배포 대상",
    "",
    "- ![flow](assets/flow.png)",
    "</p>",
  ].join("\r\n");
  const { source, doc } = openDoc(parent + "\r\n\r\nOther");
  const select = (selection) =>
    selectedBlockText(
      { schema, state: EditorState.create({ doc, selection }) },
      source,
      selection.content(),
    );
  assert.equal(select(NodeSelection.create(doc, 0)), parent);
  assert.equal(select(TextSelection.create(doc, 2, 3)), undefined);
});

test("underlined Markdown stays editable and keeps its original tags after a File save", () => {
  const text = "본문 <u>확인</u>과 <ins>기록</ins>. `<u>코드</u>`";
  const markdown = "# 문서\r\n\r\n" + text + "\r\n";
  const { source, doc } = openDoc(markdown);
  const labels = (doc) => {
    const values = [];
    doc.descendants((node) => {
      const mark = node.marks.find((m) => m.type.name === "underline");
      if (mark && node.isText)
        values.push([node.text, mark.attrs.open, mark.attrs.close]);
    });
    return values;
  };
  assert.deepEqual(labels(doc), [
    ["확인", "<u>", "</u>"],
    ["기록", "<ins>", "</ins>"],
  ]);
  let pos;
  doc.descendants((node, p) => {
    if (node.text === "기록") pos = p + 1;
  });
  const edited = EditorState.create({ doc }).tr.insertText("초안", pos).doc;
  const saved = writeDocument(source, edited);
  assert.equal(saved, markdown.replace("기록", "기초안록"));
  assert.deepEqual(labels(openDoc(saved).doc)[1], [
    "기초안록",
    "<ins>",
    "</ins>",
  ]);
  const literal = openDoc('앞 <u class="x">원문</u>과 <ins>미완');
  assert.deepEqual(labels(literal.doc), []);
  for (const source of [
    "앞 <U>처음 **강조** 끝</U>",
    "앞 **처음 <ins>중간</ins> 끝**",
    "앞 <u>처음 <ins>중간</ins> 끝</u>",
    '앞 <u>처음 <u class="x">중간</u> 끝</u>',
  ]) {
    const { doc, source: parsed } = openDoc(source);
    const changed = EditorState.create({ doc }).tr.insertText("뒤", 1, 2).doc;
    assert.equal(writeDocument(parsed, changed), source.replace("앞", "뒤"));
  }
});

test("HTML highlight edits retain tag spelling, nesting, code examples and CRLF", () => {
  for (const markup of [
    "<mark>기록</mark>",
    "<MARK >**기록**</MARK>",
    "**처음 <mark>기록</mark> 끝**",
    "<mark><ins>기록</ins></mark>",
  ]) {
    const markdown = `# 문서\r\n\r\n배포 ${markup}. \`<mark>예시</mark>\`\r\n`;
    const { source, doc } = openDoc(markdown);
    let pos;
    doc.descendants((node, at) => {
      if (node.text !== "기록") return;
      assert.ok(node.marks.some((mark) => mark.type.name === "highlight"));
      pos = at + 1;
    });
    assert.ok(Number.isInteger(pos));
    const edited = EditorState.create({ doc }).tr.insertText("초안", pos).doc;
    const saved = writeDocument(source, edited);
    assert.equal(saved, markdown.replace("기록", "기초안록"));
    assert.ok(openDoc(saved).doc.eq(edited));
  }
});

test("superscript and subscript text edits preserve their source, nesting and code examples", () => {
  for (const [mark, body] of [
    ["superscript", "x<SUP >**12**</SUP>"],
    ["subscript", "H<sub>12</sub>O"],
    ["subscript", "<sup>차수 <sub>12</sub></sup>"],
  ]) {
    const markdown = `# 첨자\r\n\r\n배포 ${body}. 예시 \`<sup>12</sup> <sub>12</sub>\`\r\n`;
    const { source, doc } = openDoc(markdown);
    let pos;
    doc.descendants((node, at) => {
      if (node.text !== "12") return;
      assert.ok(node.marks.some((m) => m.type.name === mark));
      pos = at + 1;
    });
    assert.ok(Number.isInteger(pos));
    const edited = EditorState.create({ doc }).tr.insertText("0", pos).doc;
    const saved = writeDocument(source, edited);
    assert.equal(saved, markdown.replace("12", "102"));
    assert.ok(openDoc(saved).doc.eq(edited));
  }
});

test("kbd key name edits preserve source tags, nesting, code examples and CRLF", () => {
  for (const body of [
    "<kbd>⌘K</kbd>",
    "<KBD >**⌘K**</KBD>",
    "**단축키 <kbd>⌘K</kbd> 실행**",
    "<kbd><kbd>Shift</kbd>+<kbd>⌘K</kbd></kbd>",
    "<u><kbd>⌘K</kbd></u>",
  ]) {
    const markdown = `# 단축키\r\n\r\n입력 ${body}. 예시 \`<kbd>⌘K</kbd>\`\r\n`;
    const { source, doc } = openDoc(markdown);
    let pos;
    doc.descendants((node, at) => {
      if (node.text !== "⌘K") return;
      assert.ok(node.marks.some((m) => m.type.name === "kbd"));
      pos = at + 1;
    });
    assert.ok(Number.isInteger(pos));
    const edited = EditorState.create({ doc }).tr.insertText("⇧", pos).doc;
    const saved = writeDocument(source, edited);
    assert.equal(saved, markdown.replace("⌘K", "⌘⇧K"));
    assert.ok(openDoc(saved).doc.eq(edited));
  }
  const literal = openDoc(
    '기타 <kbd class="x">Esc</kbd>, <kbd></kbd>, <kbd>미완',
  );
  literal.doc.descendants((node) => {
    assert.equal(
      node.marks.some((m) => m.type.name === "kbd"),
      false,
    );
  });
});

test("inline color and background span edits preserve nesting, source attributes, code examples and CRLF", () => {
  const cases = [
    {
      body: '<span color="red">보류</span>',
      target: "보류",
      expectedMarks: [["red", "text"]],
    },
    {
      body: '<span color="yellow_bg">검토 중</span>',
      target: "검토 중",
      expectedMarks: [["yellow", "background"]],
    },
    {
      body: "<SPAN color='BLUE' >**진행**</SPAN >",
      target: "진행",
      expectedMarks: [["blue", "text"]],
    },
    {
      body: '<span color="red">바깥 <span color="blue">안쪽</span> 끝</span>',
      target: "안쪽",
      expectedMarks: [
        ["red", "text"],
        ["blue", "text"],
      ],
    },
    {
      body: '<span color="yellow_bg">배경 <span color="green_bg">안쪽</span> 끝</span>',
      target: "안쪽",
      expectedMarks: [
        ["yellow", "background"],
        ["green", "background"],
      ],
    },
    {
      body: '<span color="yellow_bg">배경 <span color="red">조합</span> 끝</span>',
      target: "조합",
      expectedMarks: [
        ["yellow", "background"],
        ["red", "text"],
      ],
    },
    {
      body: '<span color="red">글자 <span color="yellow_bg">조합</span> 끝</span>',
      target: "조합",
      expectedMarks: [
        ["red", "text"],
        ["yellow", "background"],
      ],
    },
    {
      body: '**<span color="purple">보라</span>** 및 <u><span color=brown_bg>갈색</span></u>',
      target: "갈색",
      expectedMarks: [["brown", "background"]],
    },
  ];
  for (const { body, target, expectedMarks } of cases) {
    const markdown = `# 색 시료\r\n\r\n안팎 ${body} 끝. 예시 \`<span color="red">${target}</span>\`\r\n`;
    const { source, doc } = openDoc(markdown);
    let pos;
    doc.descendants((node, at) => {
      if (node.text !== target) return;
      const colors = node.marks
        .filter((m) => m.type.name === "inlineColor")
        .map((m) => [m.attrs.color, m.attrs.role]);
      assert.deepEqual(colors, expectedMarks);
      pos = at + 1;
    });
    assert.ok(Number.isInteger(pos));
    const edited = EditorState.create({ doc }).tr.insertText("!", pos).doc;
    const saved = writeDocument(source, edited);
    const updatedTarget = `${target.slice(0, 1)}!${target.slice(1)}`;
    assert.equal(saved, markdown.replace(target, updatedTarget));
    assert.ok(openDoc(saved).doc.eq(edited));
  }

  // Pasted nested color marks without source offsets preserve outer-to-inner order.
  const pasted = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "중첩",
            marks: [
              {
                type: "inlineColor",
                attrs: {
                  color: "red",
                  role: "text",
                  open: '<span color="red">',
                  close: "</span>",
                  offset: null,
                  depth: 0,
                },
              },
              {
                type: "inlineColor",
                attrs: {
                  color: "blue",
                  role: "text",
                  open: '<span color="blue">',
                  close: "</span>",
                  offset: null,
                  depth: 0,
                },
              },
            ],
          },
        ],
      },
    ],
  });
  const pastedSaved = writeDocument(readDocument(""), pasted);
  assert.equal(
    pastedSaved,
    '<span color="red"><span color="blue">중첩</span></span>',
  );

  const literal = openDoc(
    '기타 <span color="cyan">미지원</span>, <span color="red" class="x">속성</span>, <span color="red" onclick="alert(1)">이벤트</span>, <span style="font-weight: bold">스타일</span>, <span color="red"></span>, <span color="red">미완',
  );
  literal.doc.descendants((node) => {
    assert.equal(
      node.marks.some((m) => m.type.name === "inlineColor"),
      false,
    );
  });
});

test("editing text inside nested CSS colors preserves both original tag spellings and CRLF", () => {
  const markdown = [
    "앞 문단",
    "",
    "<SPAN STYLE=\"Color: red; background-color: #ffe066\">바깥 <span style='color: #123456'>안쪽</span> 끝</SPAN>",
    "",
    '`<span style="color: red">코드</span>`',
    "",
  ].join("\r\n");
  const { source, doc } = openDoc(markdown);
  let pos;
  doc.descendants((node, at) => {
    if (node.text !== "안쪽") return;
    assert.deepEqual(
      node.marks
        .filter((mark) => mark.type.name === "inlineColor")
        .map((mark) => mark.attrs.open),
      [
        '<SPAN STYLE="Color: red; background-color: #ffe066">',
        "<span style='color: #123456'>",
      ],
    );
    pos = at + 1;
  });
  assert.ok(Number.isInteger(pos));
  const edited = EditorState.create({ doc }).tr.insertText("0", pos).doc;
  const saved = writeDocument(source, edited);
  assert.equal(saved, markdown.replace("안쪽", "안0쪽"));
  assert.ok(openDoc(saved).doc.eq(edited));
});

test("paragraph color and background edits preserve source attributes, inline colors, children, surrounding paragraphs, code examples, and CRLF", () => {
  const raw = [
    "앞 일반 문단",
    "",
    '<p color="blue_bg">파란 배경 안내 <span color="yellow_bg">노란 강조</span>와 <span color="red">빨간 경고</span></p>',
    "",
    '<P COLOR=\'RED\' >빨간 문단 안의 <span color="blue">파란 글자</span>와 **굵게** `<p color="green_bg">코드예시</p>`</P >',
    "",
    "<p color=green_bg>첫 줄",
    "둘째 줄</p>",
    "",
    '<p color="purple">',
    "분리 첫 줄",
    "분리 둘째 줄",
    "</p>",
    "",
    "<P color='blue_bg' >",
    "배포 대상",
    "",
    "- 웹 앱",
    "- 관리자 콘솔",
    "</P >",
    "",
    '<p color="orange_bg">',
    "바깥 부모",
    "",
    '<p color="yellow_bg">안쪽 문단</p>',
    "</p>",
    "",
    "```html",
    '<p color="blue_bg">코드블록</p>',
    "```",
    "",
    "뒤 일반 문단",
    "",
  ].join("\r\n");

  const { source, doc } = openDoc(raw);
  assert.deepEqual(
    doc.children.map((n) => [
      n.type.name,
      n.attrs.paragraphColor ?? null,
      n.attrs.paragraphColorRole ?? null,
    ]),
    [
      ["paragraph", null, null],
      ["paragraph", "blue", "background"],
      ["paragraph", "red", "text"],
      ["paragraph", "green", "background"],
      ["paragraph", "purple", "text"],
      ["paragraphChildren", "blue", "background"],
      ["paragraphChildren", "orange", "background"],
      ["codeBlock", null, null],
      ["paragraph", null, null],
    ],
  );
  assert.equal(writeDocument(source, doc), raw);

  // Edit text inside colored paragraphs and colored paragraphChildren, keeping all tags/attributes/CRLF intact.
  const edits = [];
  const targets = [
    "파란 배경 안내 ",
    "빨간 문단 안의 ",
    "첫 줄",
    "분리 첫 줄",
    "배포 대상",
    "안쪽 문단",
  ];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    if (targets.includes(node.text)) edits.push(pos + 1);
  });
  assert.equal(edits.length, targets.length);
  let tr = EditorState.create({ doc }).tr;
  for (const pos of edits.reverse()) tr = tr.insertText("0", pos);
  const saved = writeDocument(source, tr.doc);
  assert.equal(
    saved,
    raw
      .replace("파란 배경 안내", "파0란 배경 안내")
      .replace("빨간 문단 안의", "빨0간 문단 안의")
      .replace("첫 줄", "첫0 줄")
      .replace("분리 첫 줄", "분0리 첫 줄")
      .replace("배포 대상", "배0포 대상")
      .replace("안쪽 문단", "안0쪽 문단"),
  );
  const reopened = openDoc(saved);
  assert.equal(writeDocument(reopened.source, reopened.doc), saved);
  assert.equal(reopened.doc.textContent, tr.doc.textContent);
  for (const index of [0, 3, 4, 5, 6, 7, 8]) {
    assert.ok(reopened.doc.child(index).eq(tr.doc.child(index)));
  }
  const reopenedInlineColors = [];
  reopened.doc.descendants((node) => {
    if (!node.isText) return;
    const colors = node.marks
      .filter((m) => m.type.name === "inlineColor")
      .map((m) => [m.attrs.color, m.attrs.role, m.attrs.open, m.attrs.close]);
    if (colors.length) reopenedInlineColors.push([node.text, colors]);
  });
  assert.deepEqual(reopenedInlineColors, [
    [
      "노란 강조",
      [["yellow", "background", '<span color="yellow_bg">', "</span>"]],
    ],
    ["빨간 경고", [["red", "text", '<span color="red">', "</span>"]]],
    ["파란 글자", [["blue", "text", '<span color="blue">', "</span>"]]],
  ]);

  // Pasted colored paragraph without source open/close attrs serializes with default <p color="...">.
  const pasted = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { paragraphColor: "blue", paragraphColorRole: "background" },
        content: [{ type: "text", text: "붙여넣기 문단" }],
      },
      {
        type: "paragraph",
        attrs: { paragraphColor: "red", paragraphColorRole: "text" },
        content: [{ type: "text", text: "빨간 문단" }],
      },
    ],
  });
  assert.equal(
    writeDocument(readDocument(""), pasted),
    '<p color="blue_bg">붙여넣기 문단</p>\n\n<p color="red">빨간 문단</p>',
  );

  // Surrounding plain paragraphs without blank lines stay separated and editable.
  const tight = '앞 문단\r\n<p color="blue_bg">가운데</p>\r\n뒤 문단\r\n';
  const tightOpened = openDoc(tight);
  assert.deepEqual(
    tightOpened.doc.children.map((n) => [n.type.name, n.attrs.paragraphColor]),
    [
      ["paragraph", null],
      ["paragraph", "blue"],
      ["paragraph", null],
    ],
  );
  assert.equal(writeDocument(tightOpened.source, tightOpened.doc), tight);

  // Invalid, event, inline-style, empty, and unclosed <p> stay rawBlock.
  for (const invalid of [
    '<p color="cyan">미지원</p>',
    '<p color="blue_bg" class="x">추가속성</p>',
    '<p color="blue_bg" onclick="alert(1)">이벤트</p>',
    '<p style="color: blue; position: fixed">스타일</p>',
    '<p color="blue_bg"></p>',
    '<p color="blue_bg">미완',
    '<p class="legacy">내용</p>',
  ]) {
    assert.equal(openDoc(invalid).doc.firstChild.type.name, "rawBlock");
  }
});

test("HTML CSS paragraph colors keep authored attributes, child order, code and CRLF on edit", () => {
  const input = [
    "앞 문단",
    "",
    '<P STYLE="color: #123456; BACKGROUND-COLOR: #ffe066" >편집 대상 **안쪽**</P>',
    "",
    "<p style='background-color: #fae0c2'>",
    "자식 문단 묶음",
    "",
    "- 유지할 자식",
    "</p>",
    "",
    '`<p style="color: red">예시</p>`',
    "",
  ].join("\r\n");
  const { source, doc } = openDoc(input);
  assert.equal(doc.child(1).type.name, "paragraph");
  assert.equal(
    doc.child(1).attrs.paragraphColorOpen,
    '<P STYLE="color: #123456; BACKGROUND-COLOR: #ffe066" >',
  );
  const group = doc.child(2);
  assert.equal(group.type.name, "paragraphChildren");
  assert.equal(
    group.attrs.paragraphColorOpen,
    "<p style='background-color: #fae0c2'>",
  );
  assert.deepEqual(
    group.children.map((node) => node.type.name),
    ["paragraph", "bulletList"],
  );
  let at;
  doc.descendants((node, pos) => {
    if (node.isText && node.text?.startsWith("편집 대상 ")) at = pos;
  });
  assert.ok(Number.isInteger(at));
  const changed = EditorState.create({ doc }).tr.insertText(
    " 수정",
    at + 5,
  ).doc;
  const saved = writeDocument(source, changed);
  assert.equal(saved, input.replace("편집 대상 ", "편집 대상 수정 "));
  const reopened = openDoc(saved);
  assert.equal(writeDocument(reopened.source, reopened.doc), saved);
});

test("Obsidian color highlight edits preserve emoji, spacing, nesting, code examples and CRLF", () => {
  const cases = [
    {
      body: "==강조==",
      target: "강조",
      color: null,
      open: "==",
    },
    {
      body: "==🔴중요==",
      target: "중요",
      color: "red",
      open: "==🔴",
    },
    {
      body: "==🟠후속==",
      target: "후속",
      color: "orange",
      open: "==🟠",
    },
    {
      body: "==🟡기억==",
      target: "기억",
      color: "yellow",
      open: "==🟡",
    },
    {
      body: "==🟢완료==",
      target: "완료",
      color: "green",
      open: "==🟢",
    },
    {
      body: "==🔵참고==",
      target: "참고",
      color: "blue",
      open: "==🔵",
    },
    {
      body: "==🟣아이디어==",
      target: "아이디어",
      color: "purple",
      open: "==🟣",
    },
    {
      body: "==🔴 공백중요==",
      target: "공백중요",
      color: "red",
      open: "==🔴 ",
    },
    {
      body: "==🔴**굵은중요**==",
      target: "굵은중요",
      color: "red",
      open: "==🔴",
      extraMarks: ["bold"],
    },
    {
      body: "==🔵 **공백굵은**==",
      target: "공백굵은",
      color: "blue",
      open: "==🔵 ",
      extraMarks: ["bold"],
    },
    {
      body: "**==🟢안쪽굵은==**",
      target: "안쪽굵은",
      color: "green",
      open: "==🟢",
      extraMarks: ["bold"],
    },
    {
      body: "==🟣<u>밑줄아이디어</u>==",
      target: "밑줄아이디어",
      color: "purple",
      open: "==🟣",
      extraMarks: ["underline"],
    },
    {
      body: "<u>==🟠밑줄후속==</u>",
      target: "밑줄후속",
      color: "orange",
      open: "==🟠",
      extraMarks: ["underline"],
    },
    {
      body: '==🔴<span color="blue">파란글자</span>==',
      target: "파란글자",
      color: "red",
      open: "==🔴",
      extraMarks: ["inlineColor"],
    },
    {
      body: '<span color="blue_bg">바깥 ==🔴안쪽== 끝</span>',
      target: "안쪽",
      color: "red",
      open: "==🔴",
      extraMarks: ["inlineColor"],
    },
    {
      body: '==🔴바깥 <span color="green_bg">안쪽배경</span> 끝==',
      target: "안쪽배경",
      color: "red",
      open: "==🔴",
      extraMarks: ["inlineColor"],
    },
    {
      body: "[링크 ==🔵참고링크==](https://example.com)",
      target: "참고링크",
      color: "blue",
      open: "==🔵",
      extraMarks: ["link"],
    },
  ];

  for (const item of cases) {
    const markdown = `# 문서 시료\r\n\r\n안팎 ${item.body} 끝. 예시 \`==🔴${item.target}==\`\r\n\r\n\`\`\`markdown\r\n==🔴${item.target}==\r\n\`\`\`\r\n`;
    const { source, doc } = openDoc(markdown);
    let pos;
    doc.descendants((node, at) => {
      if (node.text !== item.target) return;
      const hl = node.marks.find((m) => m.type.name === "highlight");
      assert.ok(hl, `expected highlight mark for ${item.body}`);
      assert.equal(hl.attrs.color, item.color, `color for ${item.body}`);
      assert.equal(hl.attrs.open, item.open, `open for ${item.body}`);
      assert.equal(hl.attrs.close, "==", `close for ${item.body}`);
      for (const extra of item.extraMarks ?? []) {
        assert.ok(
          node.marks.some((m) => m.type.name === extra),
          `expected ${extra} mark for ${item.body}`,
        );
      }
      pos = at + 1;
    });
    assert.ok(Number.isInteger(pos), `target not found for ${item.body}`);
    const edited = EditorState.create({ doc }).tr.insertText("0", pos).doc;
    const saved = writeDocument(source, edited);
    const updatedTarget = `${item.target.slice(0, 1)}0${item.target.slice(1)}`;
    assert.equal(saved, markdown.replace(item.target, updatedTarget));
    assert.ok(openDoc(saved).doc.eq(edited));
  }

  // Colored highlight inside colored paragraph preserves both on edit.
  const inPara = '<p color="blue_bg">문단 ==🔴안쪽== 끝</p>\r\n';
  const openedPara = openDoc(inPara);
  let paraPos;
  openedPara.doc.descendants((node, at) => {
    if (node.text === "안쪽") {
      const hl = node.marks.find((m) => m.type.name === "highlight");
      assert.equal(hl?.attrs.color, "red");
      paraPos = at + 1;
    }
  });
  assert.ok(Number.isInteger(paraPos));
  const editedPara = EditorState.create({ doc: openedPara.doc }).tr.insertText(
    "0",
    paraPos,
  ).doc;
  assert.equal(
    writeDocument(openedPara.source, editedPara),
    '<p color="blue_bg">문단 ==🔴안0쪽== 끝</p>\r\n',
  );

  // Escaped highlight delimiter stays escaped when editing the same paragraph.
  const escaped = "앞 \\==🔴예시== 뒤\r\n";
  const openedEscaped = openDoc(escaped);
  const editedEscaped = EditorState.create({
    doc: openedEscaped.doc,
  }).tr.insertText("!", openedEscaped.doc.content.size - 1).doc;
  assert.equal(
    writeDocument(openedEscaped.source, editedEscaped),
    "앞 \\==🔴예시== 뒤!\r\n",
  );

  // Non-color edge cases keep visible emoji or literal delimiters.
  const literal =
    "==🔴== ==🔴 == == 🔴앞공백== ==🔥기타== <mark>🔴태그</mark> ===🔴삼중=== ==🔴미완\r\n";
  const openedLiteral = openDoc(literal);
  openedLiteral.doc.descendants((node) => {
    const hl = node.marks.find((m) => m.type.name === "highlight");
    if (hl) assert.equal(hl.attrs.color, null);
  });
  const editedLiteral = EditorState.create({
    doc: openedLiteral.doc,
  }).tr.insertText("!", openedLiteral.doc.content.size - 1).doc;
  assert.equal(
    writeDocument(openedLiteral.source, editedLiteral),
    "==🔴== ==🔴 == == 🔴앞공백== ==🔥기타== <mark>🔴태그</mark> ===🔴삼중=== ==🔴미완!\r\n",
  );

  // Pasted colored highlight without source open/close uses default ==🔴...==.
  const pasted = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "붙여넣기",
            marks: [{ type: "highlight", attrs: { color: "purple" } }],
          },
        ],
      },
    ],
  });
  assert.equal(writeDocument(readDocument(""), pasted), "==🟣붙여넣기==");
});

test("a checkbox click changes only its marker and keeps the list's bullets (06 FE-07)", () => {
  const raw = ["* [ ] First task", "* [x]  Done task", "", "Text", ""].join(
    "\r\n",
  );
  const { source, doc } = openDoc(raw);
  const tr = EditorState.create({ doc }).tr;
  doc.descendants((node, pos) => {
    if (node.type.name === "taskItem" && !node.attrs.checked)
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: true });
  });
  assert.equal(
    writeDocument(source, tr.doc),
    raw.replace("* [ ] First", "* [x] First"),
  );
});

test("editing one list item keeps the other items and the bullet character (06 FE-06)", () => {
  const raw = "+   First\n+ Second\n\n+ Third\n";
  const { source, doc } = openDoc(raw);
  const tr = EditorState.create({ doc }).tr;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "Second")
      tr.insertText(" edited", pos + node.nodeSize);
  });
  assert.equal(
    writeDocument(source, tr.doc),
    raw.replace("Second", "Second edited"),
  );
});

test("an added list item follows the list's bullet and leaves existing items untouched (06 FE-07)", () => {
  const raw = "*   First\n*   Second\n";
  const { source, doc } = openDoc(raw);
  const list = doc.firstChild;
  const paragraph = list.lastChild.firstChild;
  const added = list.lastChild.copy(
    list.lastChild.content.replaceChild(
      0,
      paragraph.type.create(paragraph.attrs, schema.text("Third")),
    ),
  );
  const next = doc.copy(
    doc.content.replaceChild(0, list.copy(list.content.addToEnd(added))),
  );
  assert.equal(writeDocument(source, next), `${raw}*   Third\n`);
});

test("A Work System skill chip is sent as its skill link", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "composerSkill",
            attrs: { harness: "work-system", name: "release-notes" },
          },
          { type: "text", text: " for v0.1" },
        ],
      },
    ],
  });
  assert.equal(
    writeDocument(readDocument(""), doc),
    "[/release-notes](skill://work-system/release-notes) for v0.1",
  );
});

test("{% html %} blocks with HTML and blank lines stay one raw block and keep their source (FM-02)", () => {
  for (const block of [
    '{% html %}\n<div id="chart"></div>\n<script>\ndocument.body.append("x");\n</script>\n\n<p>after a blank line</p>\n{% /html %}',
    "{% html %}\r\n<b>bold</b>\r\n\r\nplain text\r\n{% /html %}",
  ]) {
    const newline = block.includes("\r\n") ? "\r\n" : "\n";
    const full = `첫 문단${newline}${newline}${block}${newline}${newline}끝 문단${newline}`;
    const { source, doc } = openDoc(full);
    assert.equal(doc.childCount, 3);
    assert.equal(doc.child(1).type.name, "rawBlock");
    assert.equal(writeDocument(source, doc), full);
    assert.equal(
      writeDocument(source, editLastParagraph(doc, "고친 끝 문단")),
      full.replace("끝 문단", "고친 끝 문단"),
    );
  }
});

test("changing the exact nested callout preserves title, fold, siblings, undo and redo", () => {
  const raw =
    "앞\n\n> [!tip]+ 제목\n> 본문\n>\n> > [!IMPORTANT]- 안쪽\n> > **강조**\n\n뒤";
  const { doc, source } = openDoc(raw);
  let state = EditorState.create({ doc, plugins: [history()] });
  const apply = (tr) => {
    state = state.apply(tr);
    state.doc.check();
  };
  const outer = doc.firstChild.nodeSize;
  const callout = doc.child(1);
  const inner = outer + callout.nodeSize - 1 - callout.lastChild.nodeSize;
  assert.equal(blockAtCursor(doc.resolve(inner + 2)), inner);
  apply(changeCallout(state, inner, "bug"));
  assert.equal(state.doc.nodeAt(inner).firstChild.attrs.name, "bug");
  assert.equal(
    writeDocument(source, state.doc),
    raw.replace("IMPORTANT", "bug"),
  );
  assert.ok(undo(state, apply));
  assert.equal(writeDocument(source, state.doc), raw);
  assert.ok(redo(state, apply));
  apply(blockAction(state, inner, "delete"));
  assert.equal(state.doc.child(1).childCount, 2);
  assert.equal(state.doc.child(1).textContent, "제목본문");
  assert.equal(state.doc.lastChild.textContent, "뒤");
  assert.ok(undo(state, apply));
  assert.equal(
    writeDocument(source, state.doc),
    raw.replace("IMPORTANT", "bug"),
  );
});

test("a duplicate has distinct drag handle targets including nested callouts", () => {
  const { doc } = openDoc(
    "> [!tip]+ 제목\n> 본문\n>\n> > [!warning]- 안쪽\n> > **내용**",
  );
  const state = EditorState.create({ doc });
  const copy = state.apply(blockAction(state, 0, "duplicate")).doc;
  copy.check();
  assert.equal(copy.childCount, 2);
  const source = copy.child(0);
  const duplicate = copy.child(1);
  assert.ok(source.eq(duplicate));
  assert.equal(source.lastChild.type.name, "callout");
  assert.notEqual(source, duplicate);
  assert.notEqual(source.lastChild, duplicate.lastChild);
});

test("removing the callout wrapper retains content and marks, deleting removes the entire block", () => {
  const { doc } = openDoc("앞\n\n> [!warning] **제목**\n> 내용\n\n뒤");
  const pos = doc.firstChild.nodeSize;
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, pos + 2),
  });
  const unwrapped = state.apply(backspaceCallout(state)).doc;
  unwrapped.check();
  assert.equal(unwrapped.textContent, "앞제목내용뒤");
  assert.equal(unwrapped.child(1).firstChild.marks[0].type.name, "bold");
  const removed = state.apply(blockAction(state, pos, "delete")).doc;
  assert.equal(removed.textContent, "앞뒤");
  const copy = state.apply(blockAction(state, pos, "duplicate")).doc;
  assert.equal(copy.textContent, "앞제목내용제목내용뒤");
  assert.equal(
    backspaceCallout(
      EditorState.create({
        doc,
        selection: TextSelection.create(doc, pos + 3),
      }),
    ),
    undefined,
  );
});

test("empty callout title and body can each exit into a writable paragraph; deleting the last block stays editable", () => {
  const { doc } = openDoc("> [!note]");
  for (const pos of [2, 4]) {
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, pos),
    });
    for (const tr of [
      backspaceCallout(state),
      blockAction(state, 0, "delete"),
    ]) {
      const next = state.apply(tr);
      next.doc.check();
      assert.equal(next.doc.childCount, 1);
      assert.equal(next.selection.$from.parent.type.name, "paragraph");
      assert.equal(
        next.apply(next.tr.insertText("다음")).doc.textContent,
        "다음",
      );
    }
  }
});

test("an icon-only edit changes only the marker, even for a folded alias and a table", () => {
  const raw =
    "\uFEFF>  [!IMPORTANT]-   **요약**\r\n>\r\n> | 도시 | 값 |\r\n> | :----- | --: |\r\n> | 서울 | 1 |\r\n\r\n뒤\r\n";
  const { doc, source } = openDoc(raw);
  const start = EditorState.create({ doc });
  const edited = start.apply(changeCallout(start, 0, "question"));
  assert.equal(
    writeDocument(source, edited.doc),
    raw.replace("IMPORTANT", "question"),
  );
});
