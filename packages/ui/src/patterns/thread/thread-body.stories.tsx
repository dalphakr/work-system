import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  EvidenceDataTable,
  EvidenceDropdown,
} from "@work-system/ui/patterns/structured-data/evidence-components";
import {
  QueryBlock,
  QueryBlockEditor,
} from "@work-system/ui/patterns/structured-data/query-block";
import {
  customersColumns,
  customersRows,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import { Fragment, useState } from "react";
import { expect } from "storybook/test";
import { ThreadBody, type ThreadBodyProps } from "./thread-body";

const sql =
  "select id, name, status, segment\nfrom public.customers\norder by id limit 3";
const columns = customersColumns.slice(0, 4);
const rows = customersRows.slice(0, 3);
const result = {
  state: "ready",
  columns,
  rows,
  rowCount: rows.length,
  truncated: false,
} as const;

function CustomerWidgets({
  individualPosts = false,
}: {
  individualPosts?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const [draft, setDraft] = useState(sql);
  const [status, setStatus] = useState("all");
  const Post = individualPosts ? ThreadBody : Fragment;
  return (
    <>
      <Post>
        <QueryBlock
          name="customers"
          sql={sql}
          result={result}
          expanded={expanded}
          onExpandedChange={setExpanded}
        />
      </Post>
      <Post>
        <QueryBlockEditor
          name="customers"
          code={{ value: draft, onChange: setDraft }}
          result={result}
        />
      </Post>
      <Post>
        <EvidenceDropdown
          title="Status"
          value={status}
          onValueChange={setStatus}
          options={[
            { value: "all", label: "All customers" },
            { value: "active", label: "Active" },
          ]}
        />
      </Post>
      <Post>
        <EvidenceDataTable
          status={{ state: "ready" }}
          columns={columns}
          rows={
            status === "all"
              ? rows
              : rows.filter((row) => row.values.status === status)
          }
        />
      </Post>
    </>
  );
}

function CustomerPost() {
  return (
    <>
      <h2>Customer review</h2>
      <p>
        We sampled three records from <code>public.customers</code>.
      </p>
      <ul>
        <li>Review the account names.</li>
        <li>Filter the result by status.</li>
      </ul>
      <CustomerWidgets />
      <table aria-label="Status definitions">
        <thead>
          <tr>
            <th>Status</th>
            <th>Meaning</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Active</td>
            <td>Current customer</td>
          </tr>
        </tbody>
      </table>
      <pre>
        <code>select distinct status from public.customers;</code>
      </pre>
    </>
  );
}

type Placement = "direct" | "wrapped" | "individual";

function Example({
  placement,
  children,
  ...body
}: ThreadBodyProps & { placement: Placement }) {
  return (
    <div
      data-testid="frame"
      className={placement === "wrapped" ? "w-120 p-4" : "w-full max-w-356 p-4"}
    >
      <div className="relative">
        <div data-testid="posts" className="space-y-4">
          {placement === "individual" ? (
            <CustomerWidgets individualPosts />
          ) : (
            <ThreadBody {...body}>
              {placement === "wrapped" ? <div>{children}</div> : children}
            </ThreadBody>
          )}
        </div>
        {/* A laid-out, same-width control for the computed-style comparisons. */}
        <div
          data-testid="standalone"
          aria-hidden="true"
          inert
          className="invisible absolute inset-x-0 top-0 text-paragraph-small wrap-break-word text-foreground"
        >
          <CustomerWidgets />
        </div>
      </div>
    </div>
  );
}

function element(root: Element, selector: string) {
  const found = root.querySelector(selector);
  if (!found) throw new Error(`Missing ${selector} in ${root.tagName}`);
  return found;
}

function styles(root: Element, selector: string, properties: string[]) {
  const style = getComputedStyle(element(root, selector));
  return Object.fromEntries(
    properties.map((property) => [property, style.getPropertyValue(property)]),
  );
}

const cellProperties = [
  "padding",
  "height",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-right-style",
  "border-right-color",
];
const gridSlots = ["query-block", "query-block-editor", "evidence-component"];

function widgetStyles(root: Element) {
  const grids = gridSlots.map((slot) => {
    const grid = element(root, `[data-slot="${slot}"] [data-slot="data-grid"]`);
    return [
      slot,
      {
        table: styles(grid, "table", [
          "border-collapse",
          "border-spacing",
          "max-width",
        ]),
        header: styles(grid, "th:has(> button)", [
          ...cellProperties,
          "position",
          "top",
          "z-index",
          "background-color",
        ]),
        cell: styles(grid, '[data-slot="data-cell"]', cellProperties),
      },
    ];
  });
  const editor = element(root, '[data-slot="sql-code-input"]');
  const margins = [...gridSlots, "evidence-input"].map((slot) => {
    const widget = element(root, `[data-slot="${slot}"]`);
    return [
      slot,
      Array.from(widget.children, (child) => getComputedStyle(child).marginTop),
    ];
  });
  return {
    grids: Object.fromEntries(grids),
    margins: Object.fromEntries(margins),
    code: styles(editor, "pre", [
      "padding",
      "border",
      "border-radius",
      "overflow-x",
      "font-family",
      "font-size",
      "line-height",
      "white-space",
    ]),
    textarea: styles(editor, "textarea", [
      "padding",
      "font-family",
      "line-height",
      "white-space",
    ]),
    input: styles(
      root,
      '[data-slot="evidence-input"] [data-slot="select-trigger"]',
      ["padding", "height", "border", "margin-top"],
    ),
  };
}

async function compareWidgets(canvas: HTMLElement) {
  const posts = element(canvas, '[data-testid="posts"]');
  const standalone = element(canvas, '[data-testid="standalone"]');
  await expect(widgetStyles(posts)).toEqual(widgetStyles(standalone));
  await expect(
    styles(posts, '[data-slot="data-grid"] table', ["border-collapse"]),
  ).toEqual({ "border-collapse": "separate" });
  await expect(
    styles(posts, '[data-slot="data-grid"] th:has(> button)', [
      "position",
      "padding",
    ]),
  ).toEqual({ position: "sticky", padding: "0px" });
  await expect(posts.scrollWidth).toBeLessThanOrEqual(posts.clientWidth);
  return posts;
}

async function checkMixedBlocks({
  canvasElement,
}: {
  canvasElement: HTMLElement;
}) {
  const post = await compareWidgets(canvasElement);
  await expect(styles(post, "h2", ["font-size", "font-weight"])).toEqual({
    "font-size": "18px",
    "font-weight": "500",
  });
  await expect(
    styles(post, "h2 + p", ["margin-top", "font-size", "line-height"]),
  ).toEqual({
    "margin-top": "14px",
    "font-size": "14px",
    "line-height": "20px",
  });
  await expect(
    styles(post, "ul", ["list-style-type", "padding-inline-start"]),
  ).toEqual({ "list-style-type": "disc", "padding-inline-start": "21px" });
  await expect(
    styles(post, 'table[aria-label="Status definitions"] td', [
      "padding",
      "border-left-width",
    ]),
  ).toEqual({ padding: "4px 8px", "border-left-width": "1px" });
  await expect(
    styles(post, "table + pre", ["padding", "font-size", "border-top-width"]),
  ).toEqual({
    padding: "10px",
    "font-size": "12px",
    "border-top-width": "1px",
  });
  await expect(
    getComputedStyle(element(post, "p > code")).fontFamily,
  ).toContain("Geist Mono");
}

const meta = {
  title: "Patterns/Thread/Thread Body",
  component: ThreadBody,
  args: { children: <CustomerPost /> },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ThreadBody>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Markdown and live query/Evidence widgets as sibling blocks in a post. */
export const MixedBlocks: Story = {
  render: (args) => <Example {...args} placement="direct" />,
  play: checkMixedBlocks,
};

/** The same post inside a single Markdown wrapper in a 480px floating tab. */
export const Floating: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: (args) => <Example {...args} placement="wrapped" />,
  play: async (context) => {
    await expect(
      element(
        context.canvasElement,
        '[data-testid="frame"]',
      ).getBoundingClientRect().width,
    ).toBe(480);
    await checkMixedBlocks(context);
  },
};

/** With one widget per reply, block spacing must stop at the widget root. */
export const WidgetOnlyReplies: Story = {
  render: (args) => <Example {...args} placement="individual" />,
  play: async ({ canvasElement }) => {
    await compareWidgets(canvasElement);
  },
};
