import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  FileMentionChip,
  type FilePickerFile,
  FilePickerMenu,
} from "@work-system/ui/patterns/files/file-picker";
import { anna } from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { Building2Icon } from "lucide-react";
import { useState } from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";

// 06 파일 선택 메뉴와 파일 언급 칩.

const meta = {
  title: "Patterns/Files/File Picker and Mentions",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const recentFiles: FilePickerFile[] = [
  { path: "docs/spec.md" },
  { path: "README.md" },
  { path: "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx" },
  { path: "docs/img/diagram.png" },
  { path: "docs/guide.pdf" },
];

const specMatches: FilePickerFile[] = [
  { path: "docs/spec.md" },
  { path: "docs/notes/spec-review.md" },
  { path: "apps/web/src/dashboard/dashboard-page.spec.tsx" },
];

function Picker({
  files,
  state = "ready",
}: {
  files: FilePickerFile[];
  state?: "ready" | "loading" | "error";
}) {
  const [highlighted, setHighlighted] = useState(files[0]);
  const [retried, setRetried] = useState(false);
  return (
    <FilePickerMenu
      state={retried ? "ready" : state}
      onRetry={() => setRetried(true)}
      files={files}
      highlighted={highlighted}
      onHighlightedChange={setHighlighted}
    />
  );
}

/** Before typing: files opened recently on this device. */
export const Recent: Story = {
  render: () => <Picker files={recentFiles} />,
};

/** After `[[spec`: files whose name matches come first. */
export const Results: Story = {
  render: () => <Picker files={specMatches} />,
};

/** Outside a project (FN-04): the project name goes before the folder. */
export const AllProjects: Story = {
  render: () => (
    <Picker
      files={[
        { path: "docs/spec.md", project: "Project A" },
        { path: "docs/notification-settings.md", project: "Project B" },
        { path: "README.md", project: "Project B" },
      ]}
    />
  ),
};

export const NoResults: Story = {
  render: () => <Picker files={[]} />,
};

export const Loading: Story = {
  render: () => <Picker files={[]} state="loading" />,
};

export const LoadError: Story = {
  render: () => <Picker files={recentFiles} state="error" />,
};

/** Chips in a thread body (FN-05). The Tooltip shows the path. */
export const MentionChips: Story = {
  render: () => (
    <div className="w-180">
      <ThreadRow author={anna} timestamp="2 hours ago">
        <ThreadBody>
          <p>
            I updated <FileMentionChip path="docs/spec.md" /> with the mobile
            layout. The flow is in{" "}
            <FileMentionChip path="docs/img/diagram.png" />, and the widget
            change is in{" "}
            <FileMentionChip
              path="apps/web/src/dashboard/analytics/daily-metrics-widget.tsx"
              label="the daily widget"
            />
            . The client profile is{" "}
            <FileMentionChip
              path="거래처/한빛.company"
              icon={<Building2Icon />}
            />
            .
          </p>
        </ThreadBody>
      </ThreadRow>
    </div>
  ),
  play: async ({ canvasElement }) => {
    await userEvent.hover(await within(canvasElement).findByText("spec.md"));
  },
};

/** S-50/S-63/S-64: the frame can ignore a hold and still open its explicit Drawer menu item. */
export const MentionChipGestures: Story = {
  play: async ({ mount, canvasElement, userEvent }) => {
    const onOpen = fn();
    const onLongPress = fn();
    const onAction = fn();
    const example = (
      <ThreadRow author={anna} timestamp="2 hours ago">
        <ThreadBody>
          <p>
            I updated{" "}
            <FileMentionChip
              path="docs/spec.md"
              openInDrawer
              onOpen={onOpen}
              onLongPress={onLongPress}
              onAction={onAction}
            />{" "}
            with the mobile layout.
          </p>
        </ThreadBody>
      </ThreadRow>
    );
    const canvas = await mount(example);
    const chip = canvas.getByRole("button", { name: "spec.md" });
    const pastHold = () =>
      new Promise<void>((resolve) => setTimeout(resolve, 550));
    const down = { keys: "[MouseLeft>]", target: chip };
    const up = { keys: "[/MouseLeft]", target: chip };
    const { x, y } = chip.getBoundingClientRect();

    await userEvent.pointer({ ...down, coords: { x, y } });
    await userEvent.pointer({ target: chip, coords: { x: x + 8, y } });
    await waitFor(() => expect(onLongPress).toHaveBeenCalledTimes(1));
    await userEvent.pointer(up);
    await expect(onOpen).not.toHaveBeenCalled();
    await userEvent.pointer({ keys: "[MouseRight]", target: chip });
    const page = within(canvasElement.ownerDocument.body);
    (await page.findByRole("menuitem", { name: /^Open in$/ })).focus();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.click(
      await page.findByRole("menuitem", { name: /^Drawer$/ }),
    );
    await expect(onAction.mock.calls).toEqual([["open-in-drawer"]]);

    await userEvent.pointer({ ...down, coords: { x, y } });
    await userEvent.pointer({ target: chip, coords: { x: x + 12, y } });
    await pastHold();
    await userEvent.pointer(up);
    await expect(onOpen).not.toHaveBeenCalled();

    await userEvent.keyboard("{Meta>}");
    await userEvent.pointer(down);
    await pastHold();
    await userEvent.pointer(up);
    await userEvent.keyboard("{/Meta}");
    await userEvent.keyboard("{Control>}");
    await userEvent.click(chip);
    await userEvent.keyboard("{/Control}");
    await userEvent.pointer({ keys: "[MouseMiddle]", target: chip });
    chip.focus();
    await userEvent.keyboard("{Enter}");
    await expect(onOpen.mock.calls).toEqual([
      ["background"],
      ["background"],
      ["background"],
      ["default"],
    ]);

    await userEvent.pointer(down);
    fireEvent.pointerCancel(chip, { pointerId: 1, pointerType: "mouse" });
    await pastHold();
    await userEvent.pointer(up);
    await userEvent.pointer(down);
    await mount(<span />);
    await pastHold();
    await expect(onLongPress).toHaveBeenCalledTimes(1);
    await expect(onOpen).toHaveBeenCalledTimes(4);
    await mount(example);
  },
};
