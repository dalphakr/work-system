/// <reference types="vite/client" />
import type { Meta, StoryObj } from "@storybook/react-vite";
import { DrawerTab, FloatingTabDialog } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import * as React from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
// packages/editor depends on packages/ui, so this story reads the editor source directly
// instead of adding a dependency back. It is the editor apps/web puts in the composer.
import { MarkdownEditor } from "../../../../editor/src";
import { Composer, type ComposerSize } from "./composer";
import sampleSketchUrl from "./sample-sketch.svg";
import { channelPlaceholder, currentIssue } from "./story-data";

// The composer's body is a slot. These stories put the block editor of packages/editor in it,
// as apps/web does, to check its blocks at the composer's widths and at the bottom of a tab.

const fence = "```";

const richContent = [
  "## Dashboard redesign",
  "",
  "Client requested a **mobile-first** layout. See the [brief](https://example.com/brief).",
  "",
  "- New analytics widgets for daily and weekly metrics",
  "- Simplified navigation menu",
  "",
  "- [x] Collect feedback from Anna",
  "- [ ] Share the draft with James",
  "",
  "> Keep the current colors until the dark mode work starts.",
  "",
  `${fence}ts`,
  "export function formatRunDuration(seconds: number) {",
  '  return seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m";',
  "}",
  fence,
  "",
  "| Widget | Owner | Due |",
  "| --- | --- | --- |",
  "| Daily metrics | Anna | Nov 20 |",
  "| Weekly metrics | James | Nov 27 |",
  "",
  // An absolute address: the editor reads a root-relative path as a project file.
  `![Dashboard sketch](${new URL(sampleSketchUrl, window.location.href).href})`,
].join("\n");

function ComposerWithEditor({
  size,
  initialValue = "",
}: {
  size: ComposerSize;
  initialValue?: string;
}) {
  const [value, setValue] = React.useState(initialValue);
  return (
    <Composer
      size={size}
      state="focus"
      placeholder={channelPlaceholder}
      contextBar={{ context: "channel", currentIssue }}
      editor={
        <MarkdownEditor
          value={value}
          onChange={setValue}
          placeholder={channelPlaceholder}
          ariaLabel={channelPlaceholder}
          layout="message"
        />
      }
    />
  );
}

const frames: ReadonlyArray<{ width: number; size: ComposerSize }> = [
  { width: 1424, size: "standard" },
  { width: 710, size: "compact" },
  { width: 480, size: "floating" },
];

// Each frame is a tab of the given width with the composer at its bottom, as in a channel.
function Frames({
  height,
  initialValue,
}: {
  height: number;
  initialValue?: string;
}) {
  return (
    <div className="flex w-max items-end gap-4 bg-muted p-4">
      {frames.map(({ width, size }) => (
        <div
          key={width}
          data-frame={size}
          className="flex shrink-0 flex-col justify-end overflow-hidden bg-background"
          style={{ width, height }}
        >
          <ComposerWithEditor size={size} initialValue={initialValue} />
        </div>
      ))}
    </div>
  );
}

async function focusEditors(canvasElement: HTMLElement) {
  const editors = await within(canvasElement).findAllByRole("textbox");
  return editors;
}

const shortContent = [
  "## Dashboard redesign",
  "",
  "Client requested a **mobile-first** layout.",
  "",
  "- New analytics widgets",
  "- Simplified navigation menu",
].join("\n");

// A floating tab or a Drawer tab with the composer in its footer. Both frames clip their content.
function NarrowTab({ drawer }: { drawer?: boolean }) {
  const title = "Dashboard redesign";
  const content = {
    title,
    header: (
      <TabHeader
        layout={drawer ? "drawer" : "narrow"}
        path={["Project A"]}
        current={{ label: title }}
      />
    ),
    footer: <ComposerWithEditor size="floating" initialValue={shortContent} />,
    children: <div className="min-h-0 flex-1" />,
  };
  return drawer ? (
    <div data-frame="drawer" className="relative h-180 w-120">
      <DrawerTab {...content} />
    </div>
  ) : (
    <div data-frame="floating-tab">
      <FloatingTabDialog {...content} />
    </div>
  );
}

const meta = {
  title: "Patterns/Composer/Composer with Editor",
  component: Composer,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

const noArgs = {
  placeholder: channelPlaceholder,
  contextBar: { context: "channel" },
} satisfies React.ComponentProps<typeof Composer>;

/** The empty editor in the slot: its placeholder and caret take the place of the Figma field. */
export const Empty: Story = {
  args: noArgs,
  render: () => <Frames height={360} />,
  play: async ({ canvasElement }) => {
    const [editor] = await focusEditors(canvasElement);
    if (editor) await userEvent.click(editor);
  },
};

/** Heading, list, to-do list, quote, code block, table, and image at each width. Past half of the tab the field scrolls. */
export const Blocks: Story = {
  args: noArgs,
  render: () => <Frames height={1040} initialValue={richContent} />,
};

/** `/` opens the block menu. The composer sits at the bottom of the tab. */
export const SlashMenu: Story = {
  args: noArgs,
  render: () => <Frames height={420} />,
  play: async ({ canvasElement }) => {
    for (const editor of await focusEditors(canvasElement)) {
      await userEvent.click(editor);
      await userEvent.keyboard("/");
    }
  },
};

/** The floating tab and the Drawer tab. The block handle stays inside the frames, which clip their content. */
export const FloatingAndDrawer: Story = {
  args: noArgs,
  render: () => (
    <div className="flex w-max items-start gap-4 bg-sidebar p-4">
      <NarrowTab />
      <NarrowTab drawer />
    </div>
  ),
};

/** The cursor in a table shows the table tools above the content. */
export const TableTools: Story = {
  args: noArgs,
  render: () => (
    <Frames
      height={520}
      initialValue={richContent.slice(richContent.indexOf("| Widget"))}
    />
  ),
  play: async ({ canvasElement }) => {
    const frame = canvasElement.querySelector<HTMLElement>(
      "[data-frame=standard]",
    );
    if (!frame) throw new Error("Missing composer frame");
    const cell = await within(frame).findByText("Daily metrics");
    await userEvent.click(cell);
    const mode = within(frame).getByRole("tab", { name: "Write with AI" });
    const doc = canvasElement.ownerDocument;
    await waitFor(async () => {
      const select = within(doc.body).getByRole("combobox", {
        name: "Column alignment",
      });
      const tools = select.closest(".work-markdown-picker");
      if (!tools) throw new Error("Missing table tools");
      const bar = mode.getBoundingClientRect();
      const popup = tools.getBoundingClientRect();
      await expect(popup.height).toBeGreaterThan(0);
      await expect(popup.bottom).toBeLessThanOrEqual(bar.top);
      await expect(
        mode.contains(
          doc.elementFromPoint(
            bar.left + bar.width / 2,
            bar.top + bar.height / 2,
          ),
        ),
      ).toBe(true);
    });
  },
};
