import assert from "node:assert/strict";
import test from "node:test";
import { memberReference } from "./src/syntax.ts";
import { findTaskCheckboxes, toggleTaskCheckbox } from "./src/task-checkbox.ts";

test("Notion toggle children keep their absolute checkbox and heading locations", async () => {
  const { markdownSection } = await import("./src/position.ts");
  const source = [
    '<toggle heading="h2">',
    "릴리스",
    "",
    "<toggle>",
    "점검",
    "",
    "- [ ] 내용 확인",
    "</toggle>",
    "</toggle>",
    "",
    "- [ ] 바깥 확인",
  ].join("\n");
  assert.deepEqual(markdownSection(source, { heading: "릴리스" }), {
    start: 1,
    end: 9,
  });
  assert.deepEqual(
    findTaskCheckboxes(source).map((box) => box.line),
    [7, 11],
  );
  assert.equal(
    toggleTaskCheckbox(source, { index: 0 }),
    source.replace("[ ] 내용", "[x] 내용"),
  );
});

test("chained heading links resolve repeated titles within their parent section", async () => {
  const { markdownSection } = await import("./src/position.ts");
  const source = [
    "## 일반 절차",
    "### 되돌리기",
    "일반 기록",
    "## 장애 대응",
    "### 되돌리기",
    "장애 대응 기록",
    "### 되돌리기",
    "다른 장애 대응 기록",
    "## 종료",
  ].join("\r\n");
  for (const [heading, start, end] of [
    ["되돌리기", 2, 3],
    ["되돌리기-1", 5, 6],
    ["장애 대응#되돌리기", 5, 6],
    ["장애 대응#되돌리기-2", 7, 8],
  ]) {
    assert.deepEqual(
      markdownSection(source, { heading }),
      { start, end },
      heading,
    );
  }
  assert.equal(
    markdownSection(source, { heading: "종료#되돌리기" }),
    undefined,
  );
});

test("M-06: memberReference parses member:// URIs and rejects invalid targets", () => {
  assert.deepEqual(memberReference("member://user-1"), { id: "user-1" });
  assert.deepEqual(
    memberReference("MEMBER://d65dc702-68ab-4b07-ba46-111413f52572"),
    { id: "d65dc702-68ab-4b07-ba46-111413f52572" },
  );
  assert.deepEqual(memberReference("member://team%20member"), {
    id: "team member",
  });
  for (const invalid of [
    undefined,
    "",
    "member://",
    "member://a/b",
    "member://a?x=1",
    "member://a#frag",
    "member://%ZZ",
    "member://%20",
    "member://a%0Ab",
    "https://example.com/member",
    "thread://d65dc702-68ab-4b07-ba46-111413f52572",
  ]) {
    assert.equal(memberReference(invalid), undefined, String(invalid));
  }
});

test("M-07: toggleTaskCheckbox changes only the targeted [ ] / [x] character in nested lists, quotes, code blocks, and same-line tokens", () => {
  const source = [
    "- [ ] parent [ ] and [x] literal",
    "  - [x] child one",
    "  * [X] child uppercase",
    "  + [ ] child plus",
    "1. [ ] ordered task",
    "> - [ ] quoted task",
    "",
    "```markdown",
    "- [ ] inside fenced code",
    "- [x] also inside fenced code",
    "```",
    "",
    "- plain bullet [ ] not a checkbox",
    "Inline ` - [ ] ` is not a checkbox",
  ].join("\n");

  const boxes = findTaskCheckboxes(source);
  assert.equal(boxes.length, 6);
  assert.deepEqual(
    boxes.map((box) => box.checked),
    [false, true, true, false, false, false],
  );

  // Toggling parent touches only its own [ ], leaving same-line [ ] and [x] intact.
  const toggledParent = toggleTaskCheckbox(source, { offset: boxes[0].offset });
  assert.equal(
    toggledParent,
    source.replace(
      "- [ ] parent [ ] and [x] literal",
      "- [x] parent [ ] and [x] literal",
    ),
  );
  // Single-character diff guarantee.
  let diffs = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] !== toggledParent?.[i]) diffs++;
  }
  assert.equal(diffs, 1);

  // Toggling nested uppercase [X] to unchecked leaves indentation and `*` marker intact.
  const toggledUpper = toggleTaskCheckbox(source, { offset: boxes[2].offset });
  assert.equal(
    toggledUpper,
    source.replace("  * [X] child uppercase", "  * [ ] child uppercase"),
  );

  // Toggling ordered and quoted items preserves exact markers and code blocks.
  const toggledOrdered = toggleTaskCheckbox(source, { index: 4 }, true);
  assert.equal(
    toggledOrdered,
    source.replace("1. [ ] ordered task", "1. [x] ordered task"),
  );
  const toggledQuoted = toggleTaskCheckbox(source, { index: 5 }, true);
  assert.equal(
    toggledQuoted,
    source.replace("> - [ ] quoted task", "> - [x] quoted task"),
  );

  // Offset inside fenced code block or plain bullet is rejected (returns undefined).
  const codeBoxOffset = source.indexOf("- [ ] inside fenced code") + 3;
  assert.equal(
    toggleTaskCheckbox(source, { offset: codeBoxOffset }),
    undefined,
  );
  const plainBulletOffset = source.indexOf("plain bullet [ ]") + 14;
  assert.equal(
    toggleTaskCheckbox(source, { offset: plainBulletOffset }),
    undefined,
  );
});

test("M-07: toggleTaskCheckbox preserves CRLF line endings, tab checkmarks, and tasks inside <details> toggles", () => {
  const crlf = [
    "- [\t] tab item",
    "",
    "<details>",
    "<summary>Checklist</summary>",
    "",
    "- [ ] inside toggle",
    "  - [x] nested inside toggle",
    "",
    "</details>",
    "",
    "<details><summary>Compact</summary>\r\n- [ ] compact toggle\r\n</details>",
  ].join("\r\n");

  const boxes = findTaskCheckboxes(crlf);
  assert.equal(boxes.length, 4);
  assert.deepEqual(
    boxes.map((box) => box.checked),
    [false, false, true, false],
  );

  const nextTab = toggleTaskCheckbox(crlf, { offset: boxes[0].offset }, true);
  assert.equal(nextTab, crlf.replace("- [\t] tab item", "- [x] tab item"));

  const nextToggle = toggleTaskCheckbox(
    crlf,
    { offset: boxes[1].offset },
    true,
  );
  assert.equal(
    nextToggle,
    crlf.replace("- [ ] inside toggle", "- [x] inside toggle"),
  );

  const nextCompact = toggleTaskCheckbox(
    crlf,
    { offset: boxes[3].offset },
    true,
  );
  assert.equal(
    nextCompact,
    crlf.replace("- [ ] compact toggle", "- [x] compact toggle"),
  );
});

test("custom task statuses do not consume standard checkbox offsets or indexes", () => {
  const source =
    "- [?] Consider\n- [ ] Open\n- [-] Paused\n- [x] Done\n- [X] Also done";
  assert.deepEqual(
    findTaskCheckboxes(source).map((box) => [box.line, box.checked]),
    [
      [2, false],
      [4, true],
      [5, true],
    ],
  );
  assert.equal(
    toggleTaskCheckbox(source, { index: 0 }, true),
    source.replace("[ ]", "[x]"),
  );
  assert.equal(
    toggleTaskCheckbox(source, { offset: source.indexOf("?") }, true),
    undefined,
  );
  assert.equal(
    toggleTaskCheckbox(source, { offset: source.indexOf("[-]") + 1 }, true),
    undefined,
  );
});
