import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { createToastManager } from "@work-system/ui/components/ui/toast";
import { FileTabHeader } from "@work-system/ui/patterns/files/file-tab-header";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { useState } from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";
import {
  PluginFrameToaster,
  type PluginImageFailure,
  showPluginImageNotice,
} from "./plugin-image-notice";

const meta = {
  title: "Patterns/Plugin/Image insertion notices",
  component: FileTab,
  args: { failure: { code: "save_failed" } },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof FileTab>;
export default meta;
type Story = StoryObj<typeof meta>;
const guide = "docs/안내.md";
const spec = "docs/spec.md";

/** The host has already classified the input. These stories never read the clipboard or files. */
function FileTab({
  failure,
  path = guide,
  split = false,
}: {
  failure: PluginImageFailure;
  path?: string;
  split?: boolean;
}) {
  const [manager] = useState(() => createToastManager());
  function report(event: { preventDefault(): void }) {
    event.preventDefault();
    showPluginImageNotice(failure, manager);
  }
  return (
    <section
      aria-label={path}
      className={
        split
          ? "flex h-full min-h-0 min-w-0 flex-col"
          : "flex h-screen min-w-0 flex-col"
      }
    >
      <TabFrame>
        <FileTabHeader
          layout="wide"
          projectName="Project A"
          path={path}
          source="local"
          client="desktop"
          branch="pra-7-dashboard"
          hasCurrentIssue
          commentCount={2}
        />
        <div className="mx-auto flex w-full max-w-200 flex-col gap-3 px-6 py-6">
          <h1 className="text-3xl font-semibold tracking-tight">
            Dashboard redesign spec
          </h1>
          <Textarea
            aria-label={path}
            defaultValue="The client asked for a dashboard that works on phones first."
            className="min-h-28 resize-none border-0 p-0 text-sm shadow-none"
            onPaste={report}
            onDragOver={(event) => event.preventDefault()}
            onDrop={report}
          />
        </div>
        <PluginFrameToaster manager={manager} timeout={0} />
      </TabFrame>
    </section>
  );
}

async function inputIn(tab: HTMLElement, gesture: "paste" | "drop") {
  const frame = within(tab);
  const notices = await frame.findByRole("region", { name: "Notifications" });
  fireEvent[gesture](frame.getByRole("textbox"));
  return within(notices);
}

function failureStory(
  failure: PluginImageFailure,
  gesture: "paste" | "drop",
  title: string,
): Story {
  return {
    render: () => <FileTab failure={failure} />,
    play: async ({ canvas }) => {
      const notices = await inputIn(
        canvas.getByRole("region", { name: guide }),
        gesture,
      );
      await expect(await notices.findByText(title)).toBeVisible();
      await expect(
        notices.queryByRole("button", { name: "Try again" }),
      ).toBeNull();
    },
  };
}

export const UnsupportedFormat = failureStory(
  { code: "invalid_input" },
  "paste",
  "Unsupported image format.",
);
export const TooLarge = failureStory(
  { code: "too_large" },
  "drop",
  "This image is too large.",
);
export const RateLimited = failureStory(
  { code: "rate_limited" },
  "paste",
  "Too many images. Try again in a minute.",
);
export const SourceChanged = failureStory(
  { code: "conflict" },
  "drop",
  "The document changed. Paste or drop the image again.",
);
export const SaveFailed = failureStory(
  { code: "save_failed" },
  "drop",
  "Couldn't add the image.",
);

export const RetrySave: Story = {
  play: async ({ mount }) => {
    const onRetry = fn();
    const canRetryOriginal = fn(() => true);
    const retry = {
      signal: new AbortController().signal,
      canRetryOriginal,
      onRetry,
    };
    const canvas = await mount(
      <FileTab failure={{ code: "save_failed", retry }} />,
    );
    const tab = canvas.getByRole("region", { name: guide });
    const notices = await inputIn(tab, "paste");
    await expect(
      await notices.findByText("Couldn't add the image."),
    ).toBeVisible();
    const button = await notices.findByRole("button", { name: "Try again" });
    await userEvent.click(button);
    fireEvent.click(button);
    await expect(canRetryOriginal).toHaveBeenCalledTimes(2);
    await expect(onRetry).toHaveBeenCalledTimes(1);
    await inputIn(tab, "drop");
    await notices.findByRole("button", { name: "Try again" });
  },
};

export const RetryEligibilityChanges: Story = {
  play: async ({ mount }) => {
    const originalSource = "Project A/main";
    let source = originalSource;
    let writable = false;
    const scope = new AbortController();
    const onRetry = fn();
    const retry = {
      signal: scope.signal,
      canRetryOriginal: () => source === originalSource && writable,
      onRetry,
    };
    const canvas = await mount(
      <FileTab failure={{ code: "save_failed", retry }} />,
    );
    const tab = canvas.getByRole("region", { name: guide });
    const notices = await inputIn(tab, "paste");
    const action = { name: "Try again" };
    await notices.findByText("Couldn't add the image.");
    await expect(notices.queryByRole("button", action)).toBeNull();

    // A click can arrive before the tab has delivered its invalidation event.
    writable = true;
    await inputIn(tab, "drop");
    const afterSourceChange = await notices.findByRole("button", action);
    source = "Project A/release";
    await userEvent.click(afterSourceChange);
    await expect(notices.queryByRole("button", action)).toBeNull();

    source = originalSource;
    await inputIn(tab, "paste");
    const afterPermissionChange = await notices.findByRole("button", action);
    writable = false;
    await userEvent.click(afterPermissionChange);
    await expect(notices.queryByRole("button", action)).toBeNull();

    writable = true;
    await inputIn(tab, "drop");
    await notices.findByRole("button", action);
    scope.abort();
    await waitFor(() =>
      expect(notices.queryByRole("button", action)).toBeNull(),
    );
    await expect(onRetry).not.toHaveBeenCalled();
  },
};

function SplitFiles() {
  const [swapped, setSwapped] = useState(false);
  const guideTab = (
    <FileTab key={guide} path={guide} failure={{ code: "too_large" }} split />
  );
  const specTab = (
    <FileTab key={spec} path={spec} failure={{ code: "conflict" }} split />
  );
  return (
    <div className="flex h-screen flex-col">
      <div className="flex justify-end border-b px-2 py-1">
        <Button variant="ghost" size="sm" onClick={() => setSwapped(!swapped)}>
          Swap sides
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-1">
        {swapped ? [specTab, guideTab] : [guideTab, specTab]}
      </div>
    </div>
  );
}

async function expectInsideTab(tab: HTMLElement, title: HTMLElement) {
  const frame = tab.querySelector('[data-slot="tab-frame"]');
  const toast = title.closest('[data-slot="toast"]');
  if (!frame || !toast) throw new Error("Expected a TabFrame and its toast");
  await expect(frame.contains(toast)).toBe(true);
  await waitFor(() => {
    const bounds = frame.getBoundingClientRect();
    const box = toast.getBoundingClientRect();
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    expect(box.left).toBeGreaterThanOrEqual(bounds.left);
    expect(box.top).toBeGreaterThanOrEqual(bounds.top);
    expect(box.right).toBeLessThanOrEqual(bounds.right);
    expect(box.bottom).toBeLessThanOrEqual(bounds.bottom);
  });
}

export const SplitTabs: Story = {
  render: () => <SplitFiles />,
  play: async ({ canvas }) => {
    const left = canvas.getByRole("region", { name: guide });
    const right = canvas.getByRole("region", { name: spec });
    const leftNotices = await inputIn(left, "paste");
    const leftTitle = await leftNotices.findByText("This image is too large.");
    const rightNotices = await inputIn(right, "drop");
    const rightTitle = await rightNotices.findByText(
      "The document changed. Paste or drop the image again.",
    );
    await expect(
      rightNotices.queryByText("This image is too large."),
    ).toBeNull();
    await expect(
      leftNotices.queryByText(
        "The document changed. Paste or drop the image again.",
      ),
    ).toBeNull();
    await expectInsideTab(left, leftTitle);
    await expectInsideTab(right, rightTitle);
    await expect(left.getBoundingClientRect().left).toBeLessThan(
      right.getBoundingClientRect().left,
    );

    await userEvent.click(canvas.getByRole("button", { name: "Swap sides" }));
    await expect(left.getBoundingClientRect().left).toBeGreaterThan(
      right.getBoundingClientRect().left,
    );
    await expectInsideTab(left, leftTitle);
    await expectInsideTab(right, rightTitle);
  },
};
