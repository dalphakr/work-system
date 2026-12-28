import assert from "node:assert/strict";
import test from "node:test";
import {
  compileDocumentQuery,
  compileDocumentQueryWithFiles,
  documentDropdownDefaults,
  parseDocumentMetricBigValues,
  parseDocumentQueries,
  readDocumentMetricBigValue,
  readDocumentQueryBarChart,
  readDocumentQueryBigValue,
  readDocumentQueryChart,
  readDocumentQueryInlineValue,
  readDocumentQueryTable,
} from "./src/document-queries.ts";

test("filter labels use only unambiguous, typed defaults from live query tokens", () => {
  const read = (...queries) =>
    parseDocumentQueries(
      [
        '{% dropdown id="market" data="sales.orders" value_column="region" /%}',
        ...queries.map((sql, i) =>
          ["```sql orders" + i, sql, "```"].join("\n"),
        ),
      ].join("\n\n"),
    );
  const one = "select {{ market | 'Seoul' }}";
  const doc = read(
    one,
    "select * from {{ orders0 }} /* {{ market | 'Osaka' }} */",
    "select '{{ market }}' -- {{ market | 'Busan' }}",
  );
  assert.deepEqual([...documentDropdownDefaults(doc)], [["market", "Seoul"]]);
  assert.equal(compileDocumentQuery(doc, "orders0").sql, "select 'Seoul'");
  assert.equal(
    compileDocumentQuery(doc, "orders0", { market: "Busan" }).sql,
    "select 'Busan'",
  );
  for (const value of [0, false, "O'Brien"]) {
    const literal = typeof value === "string" ? "'O''Brien'" : String(value);
    assert.equal(
      documentDropdownDefaults(read(`select {{ market | ${literal} }}`)).get(
        "market",
      ),
      value,
    );
  }
  for (const query of [
    "select {{ market }}",
    "select {{ market | 'Busan' }}",
    "select {{ market | 0 }}, {{ market | 'Seoul' }}",
    "select {{ market | 'Seoul' }}, {{ market | null }}",
  ])
    assert.equal(documentDropdownDefaults(read(one, query)).size, 0);
});

test("a Metric big value has its own attributes, separate from a named result", () => {
  assert.deepEqual(
    readDocumentMetricBigValue(
      '{% big_value title="Revenue" metric=net_revenue /%}',
    ),
    { metric: "net_revenue", title: "Revenue" },
  );
  assert.equal(
    readDocumentQueryBigValue('{% big_value metric="revenue" /%}'),
    undefined,
  );
  for (const raw of [
    "{% big_value data=sales value=total /%}",
    "{% big_value metric=revenue data=sales value=total /%}",
    "{% big_value metric=revenue value=total /%}",
    "{% big_value metric=revenue metric=other /%}",
    '{% big_value metric="sales.revenue" /%}',
    "{% big_value metric=revenue %}",
  ])
    assert.equal(readDocumentMetricBigValue(raw), undefined);
});

test("only standalone Metric declarations outside examples and hidden content are supplied", () => {
  const display = (name) => `{% big_value metric="${name}" /%}`;
  const markdown = [
    "---",
    display("frontmatter"),
    "---",
    "",
    display("revenue"),
    "",
    '{% big_value data="sales" value="total" /%}',
    "",
    `Example: \`${display("inline")}\``,
    "",
    `Example: ${display("prose")}`,
    "",
    `\\${display("escaped")}`,
    "",
    `    ${display("indented")}`,
    "",
    "```md",
    display("fenced"),
    "```",
    "",
    "$$",
    display("math"),
    "$$",
    "",
    "<!--",
    display("html_hidden"),
    "-->",
    "",
    "%%",
    "",
    display("obsidian_hidden"),
    "",
    "%%",
    "",
    `> ${display("quoted")}`,
    "",
    '{% details title="Revenue" %}',
    "",
    display("inside_details"),
    "",
    "{% /details %}",
  ].join("\r\n");

  assert.deepEqual(parseDocumentMetricBigValues(markdown), [
    { metric: "revenue" },
    { metric: "quoted" },
    { metric: "inside_details" },
  ]);
});

test("inline Evidence value names an existing query and one output column", () => {
  assert.deepEqual(
    readDocumentQueryInlineValue("{% value value='total' data=sales /%}"),
    {
      data: "sales",
      value: "total",
    },
  );
  for (const raw of [
    "prefix {% value data=sales value=total /%}",
    "{% value data=sales value=total value=other /%}",
    "{% value data=demo.sales value=total /%}",
    '{% value data=sales value="sum(total)" /%}',
    "{% value data=sales value=total %}",
  ])
    assert.equal(readDocumentQueryInlineValue(raw), undefined);
});

test("display fields keep quoted delimiters and require a complete tag and field separators", () => {
  const gap = " \t".repeat(8192);
  assert.deepEqual(
    readDocumentQueryBigValue(
      `{%big_value${gap}data = 'sales' title="매출 /%} " value=total${gap}/%}`,
    ),
    { data: "sales", value: "total", title: "매출 /%} " },
  );
  for (const raw of [
    `{% value data=sales value=total${gap}%}`,
    `{% value data=sales${gap}! value=total /%}`,
    '{% value data="sales"value=total /%}',
    "{% value data=sales value='total /%}",
  ])
    assert.equal(readDocumentQueryInlineValue(raw), undefined);
});

const source = [
  "---",
  "company:",
  "  name: Acme",
  "---",
  "",
  '{% dropdown id="region" data="demo.orders" value_column="category" /%}',
  "",
  "````markdown",
  "```sql example",
  "select 1",
  "```",
  "````",
  "",
  "```sql connection=display",
  "select 2",
  "```",
  "",
  "```sql orders connection=warehouse",
  "select * from orders where true",
  "[[ and region={{ region }} ]]",
  "and company={{ $company.name }}",
  "```",
  "",
  "```sql summary",
  "select * from {{ orders }}",
  "```",
  "",
].join("\r\n");

test("only named SQL fences declare queries, with original CRLF source positions", () => {
  const doc = parseDocumentQueries(source);
  assert.deepEqual(
    doc.blocks.map((q) => q.name),
    ["orders", "summary"],
  );
  assert.equal(doc.blocks[0].start, source.indexOf("```sql orders"));
  assert.equal(doc.blocks[0].connection, "warehouse");
  const result = compileDocumentQuery(doc, "summary", { region: "O'Brien" });
  assert.match(result.sql, /region='O''Brien'/);
  assert.match(result.sql, /company='Acme'/);
  assert.deepEqual(result.dependencies, ["region"]);
  assert.equal(result.requiresCompilation, true);
  assert.doesNotMatch(compileDocumentQuery(doc, "orders").sql, /and region=/);
});
test("quoted SQL and comments remain literal", () => {
  const sql =
    "select '{{ unknown }}', $q$ {{ missing }} $q$ /* outer /* {{ nested }} */ ok */ -- [[";
  const doc = parseDocumentQueries(["```sql literal", sql, "```"].join("\n"));
  assert.equal(compileDocumentQuery(doc, "literal").sql, sql);
  assert.equal(compileDocumentQuery(doc, "literal").requiresCompilation, false);
});
test("nested/duplicate declarations, cycles and undeclared inputs report definition errors", () => {
  const doc = parseDocumentQueries(
    [
      '{% details title="Q" %}',
      "",
      "```sql inside",
      "select 1",
      "```",
      "",
      "{% /details %}",
      "",
      "- list",
      "",
      "  ```sql item",
      "  select 1",
      "  ```",
      "",
      "```sql dup",
      "select 1",
      "```",
      "",
      "```sql dup",
      "select 2",
      "```",
      "",
      "```sql first",
      "select * from {{ other }}",
      "```",
      "",
      "```sql other",
      "select * from {{ first }}",
      "```",
      "",
      "```sql missing",
      "select {{ no_input }}",
      "```",
    ].join("\n"),
  );
  for (const name of ["inside", "item"])
    assert.throws(() => compileDocumentQuery(doc, name), /document root/);
  assert.throws(() => compileDocumentQuery(doc, "dup"), /Duplicate/);
  assert.throws(
    () => compileDocumentQuery(doc, "first"),
    /first → other → first/,
  );
  assert.throws(
    () => compileDocumentQuery(doc, "missing", { no_input: 1 }),
    /Unknown query input/,
  );
});
test("conditions retain zero and defaults without re-interpolating values", () => {
  const doc = parseDocumentQueries(
    source.replace("region={{ region }}", "region={{ region | '생활' }}"),
  );
  for (const [value, expected] of [
    [0, "0"],
    [false, "FALSE"],
    [null, "'생활'"],
    ["{{ orders }}", "'{{ orders }}'"],
  ]) {
    assert.ok(
      compileDocumentQuery(doc, "orders", { region: value }).sql.includes(
        `region=${expected}`,
      ),
    );
  }
});

test("shared SQL is read only from the caller's source on each compilation", async () => {
  const source = [
    "%%",
    "",
    "```sql hidden",
    'from {{ "/private/hidden" }}',
    "```",
    "",
    "%%",
    "",
    "```sql base",
    'select * from {{ "/조회/월 매출" }}',
    "```",
    "",
    "```sql detail",
    'select * from {{ base }} union all select * from {{ "/조회/월 매출" }}',
    "```",
    "",
    "```sql unrelated",
    'select * from {{ "/unused" }}',
    "```",
  ].join("\r\n");
  const doc = parseDocumentQueries(source);
  assert.equal(doc.byName.has("hidden"), false);
  // In memory, without the files, the references stay as written (EV-05).
  assert.equal(
    compileDocumentQuery(doc, "detail").sql,
    'select * from (select * from {{ "/조회/월 매출" }}\n) union all select * from {{ "/조회/월 매출" }}',
  );
  assert.throws(
    () => compileDocumentQuery(doc, "detail", {}, new Map()),
    /Shared query not found/,
  );
  for (const revision of ["working", "pinned"]) {
    const calls = [];
    const result = await compileDocumentQueryWithFiles(
      doc,
      "detail",
      {},
      async (path) => {
        calls.push(path);
        return `select '${revision}'`;
      },
    );
    assert.deepEqual(calls, ["조회/월 매출.sql"]);
    assert.equal(result.sql.split(`select '${revision}'`).length, 3);
  }
  await assert.rejects(
    compileDocumentQueryWithFiles(doc, "detail", {}, async () => undefined),
    /Shared query not found/,
  );
  await assert.rejects(
    compileDocumentQueryWithFiles(doc, "detail", {}),
    /available in project channels/,
  );
  await assert.rejects(
    compileDocumentQueryWithFiles(
      doc,
      "detail",
      {},
      async () => "select {{ region }}",
    ),
    /can't use page variables/,
  );
  for (const path of [
    "/../outside",
    "/.git/config",
    "/queries/",
    "/queries/sales.sql",
  ]) {
    const bad = parseDocumentQueries(source.replaceAll("/조회/월 매출", path));
    await assert.rejects(
      compileDocumentQueryWithFiles(bad, "detail", {}, async () =>
        assert.fail("unexpected read"),
      ),
      /Invalid shared query path/,
    );
  }
});

test("a declaration in an HTML or Notion toggle cannot be executed by reference", () => {
  for (const [start, end] of [
    ["<details><summary>Sales</summary>", "</details>"],
    ["<toggle>\nSales", "</toggle>"],
  ]) {
    const doc = parseDocumentQueries(
      [
        start,
        "",
        "```sql inside",
        "select 1",
        "```",
        "",
        end,
        "",
        "```sql outside",
        "select * from {{ inside }}",
        "```",
      ].join("\n"),
    );
    assert.throws(() => compileDocumentQuery(doc, "outside"), /document root/);
  }
});

test("adjacent input tags retain distinct IDs and quoted labels cannot declare an input", () => {
  const doc = parseDocumentQueries(
    [
      "{% dropdown id=first /%}",
      "{% text_input title='label id=ghost here' id=second /%}",
      "",
      "```sql values",
      "select {{ first }}, {{ second }}",
      "```",
    ].join("\n"),
  );
  assert.deepEqual([...doc.inputs], ["first", "second"]);
  assert.equal(
    compileDocumentQuery(doc, "values", { first: 1, second: "둘" }).sql,
    "select 1, '둘'",
  );
});

test("dropdown options bind to the declared data and columns outside code", () => {
  const tag =
    '{% dropdown id="region" data="demo.orders" value_column="code" label_column="name" title="Sales region" /%}';
  const source = ["```md", tag, "```", "", tag, ""].join("\r\n");
  assert.deepEqual(parseDocumentQueries(source).dropdowns, [
    {
      id: "region",
      data: "demo.orders",
      valueColumn: "code",
      labelColumn: "name",
      title: "Sales region",
      start: source.lastIndexOf(tag),
      end: source.lastIndexOf(tag) + tag.length,
    },
  ]);
  assert.deepEqual(parseDocumentQueries(source + "\r\n" + tag).dropdowns, []);
  const doc = parseDocumentQueries(
    source + "\r\n```sql total\r\nselect {{ region }}\r\n```",
  );
  const selected = compileDocumentQuery(doc, "total", { region: "O'Brien" });
  assert.equal(selected.sql, "select 'O''Brien'");
  assert.deepEqual(selected.dependencies, ["region"]);
});

test("standalone table binds a document query name and preserves other syntax", () => {
  for (const ref of ['"sales"', "'sales'", "sales"])
    assert.equal(readDocumentQueryTable(`{% table data=${ref} /%}`), "sales");
  for (const raw of [
    "`{% table data=sales /%}`",
    "{% table data=demo.orders /%}",
    "{% table data=sales /%} after",
    "{% table data=sales extra=true /%}",
    "{% table data=sales %}\n{% /table %}",
  ])
    assert.equal(readDocumentQueryTable(raw), undefined);
});

test("a big value selects one column from a named result and preserves unsupported modes", () => {
  assert.deepEqual(
    readDocumentQueryBigValue(
      `{% big_value\r\n title="매출 합계" value=total data='sales' /%}`,
    ),
    { data: "sales", value: "total", title: "매출 합계" },
  );
  for (const raw of [
    "{% big_value data=sales data=other value=total /%}",
    '{% big_value data=sales value="sum(amount)" /%}',
    '{% big_value metric="revenue" /%}',
    "{% big_value data=sales value=total fmt=usd /%}",
    "{% big_value data=sales value=total %}",
    "{% big_value data=sales value=total /%} suffix",
  ])
    assert.equal(readDocumentQueryBigValue(raw), undefined);
});

test("bar charts use a named result with a numeric column or its sum", () => {
  assert.deepEqual(
    readDocumentQueryBarChart(
      '{% bar_chart data="sales" x="category" y="sum(total_sales)" /%}',
    ),
    { data: "sales", x: "category", y: "sum(total_sales)" },
  );
  assert.deepEqual(
    readDocumentQueryBarChart(
      "{% bar_chart data=sales x=category y=total_sales title='Monthly sales' /%}",
    ),
    { data: "sales", x: "category", y: "total_sales", title: "Monthly sales" },
  );
  for (const raw of [
    "{% bar_chart data=demo.orders x=category y=total_sales /%}",
    '{% bar_chart data=sales x=category y="sum(1 + total_sales)" /%}',
    "{% bar_chart data=sales x=category y=total_sales color=blue /%}",
  ])
    assert.equal(readDocumentQueryBarChart(raw), undefined);
});

test("all query charts share the declaration fields and keep their plot type", () => {
  for (const type of ["bar", "line", "area"]) {
    const tag = (fields) => `{% ${type}_chart ${fields} /%}`;
    assert.deepEqual(
      readDocumentQueryChart(
        tag('data=sales x=category y="sum(total)" title="Sales"'),
      ),
      { type, data: "sales", x: "category", y: "sum(total)", title: "Sales" },
    );
    for (const fields of [
      "data=sales x=category",
      "data=sales x=category y=total color=blue",
      "metric=revenue",
    ])
      assert.equal(readDocumentQueryChart(tag(fields)), undefined);
  }
  assert.equal(
    readDocumentQueryBarChart(
      "{% line_chart data=sales x=category y=total /%}",
    ),
    undefined,
  );
});
