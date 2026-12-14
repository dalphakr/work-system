import type { Meta, StoryObj } from "@storybook/react-vite";
import type * as React from "react";
import { dashboardFiles } from "./thread.fixtures";
import { ThreadFileList } from "./thread-file-list";

// The Files section of a thread tab (P-043, v0.1 06 스레드 상세의 Files 구획).

const meta = {
  title: "Patterns/Thread/Thread File List",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const widths = {
  standard: "w-356",
  compact: "w-177.5",
  floating: "w-120",
};

function Frame({
  size = "standard",
  children,
}: {
  size?: keyof typeof widths;
  children: React.ReactNode;
}) {
  return <div className={`${widths[size]} bg-background`}>{children}</div>;
}

/** Files mentioned in the thread and its replies, one row per project and path. */
export const Default: Story = {
  render: () => (
    <Frame>
      <ThreadFileList
        status="ready"
        files={dashboardFiles}
        onOpenFile={() => {}}
      />
    </Frame>
  ),
};

/** Thread tab beside a channel (710). */
export const Compact: Story = {
  render: () => (
    <Frame size="compact">
      <ThreadFileList
        size="compact"
        status="ready"
        files={dashboardFiles}
        onOpenFile={() => {}}
      />
    </Frame>
  ),
};

/** Floating tab (480). Long folders are cut at the end of the line. */
export const Floating: Story = {
  render: () => (
    <Frame size="floating">
      <ThreadFileList
        size="floating"
        status="ready"
        files={dashboardFiles}
        onOpenFile={() => {}}
      />
    </Frame>
  ),
};

/** Skeleton rows while `thread.listFiles` runs. */
export const Loading: Story = {
  render: () => (
    <Frame>
      <ThreadFileList status="loading" />
    </Frame>
  ),
};

/** No post in the thread mentions a project file. */
export const Empty: Story = {
  render: () => (
    <Frame>
      <ThreadFileList status="ready" files={[]} />
    </Frame>
  ),
};

export const LoadFailed: Story = {
  render: () => (
    <Frame>
      <ThreadFileList status="error" onRetry={() => {}} />
    </Frame>
  ),
};
