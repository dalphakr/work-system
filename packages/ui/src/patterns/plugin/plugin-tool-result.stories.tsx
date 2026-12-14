import type { Meta, StoryObj } from "@storybook/react-vite";
import { ShareRowExample } from "@work-system/ui/patterns/thread/share.fixtures";
import { agent } from "@work-system/ui/patterns/thread/thread.fixtures";
import { type ReactNode, useSyncExternalStore } from "react";
import { expect, waitFor } from "storybook/test";
import { PluginContentStandIn, slidesPlugin } from "./plugin.fixtures";
import { PluginToolResultWidget } from "./plugin-widget";

const meta = {
  title: "Patterns/Plugin/Tool result",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const reply = "I selected the title and content layout.";
const result = "Title and content";
const markup =
  '{% ws_widget plugin="slides" resource="ui://slides/layout" result="01989e59-289d-732e-a844-ef3e5e57af97" /%}';

function Reply({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-356 bg-background">
      {/* The parent AI thread was made public with Thread only (07, acceptance 11.5). */}
      <ShareRowExample
        context="thread"
        isPrivate
        original={{
          author: agent,
          timestamp: "2:14 PM",
          location: "Project A > # 논의",
          body: reply,
        }}
      >
        <div className="flex flex-col gap-3">
          <p>{reply}</p>
          {children}
        </div>
      </ShareRowExample>
    </div>
  );
}

// The host clears its current verification or in-memory device result before the next render.
function ResultReply({
  device = false,
  invalidated,
}: {
  device?: boolean;
  invalidated?: AbortSignal;
}) {
  const lost = useSyncExternalStore(
    (notify) => {
      invalidated?.addEventListener("abort", notify);
      return () => invalidated?.removeEventListener("abort", notify);
    },
    () => invalidated?.aborted ?? false,
    () => false,
  );
  return (
    <Reply>
      {lost ? (
        <PluginToolResultWidget state={device ? "hidden" : "checking"} />
      ) : (
        <PluginToolResultWidget
          state="verified"
          scope={device ? "device" : "saved"}
          instanceKey="slides-layout-current"
          plugin={slidesPlugin}
          content={{ state: "ready", height: 120 }}
          frame="main"
        >
          <PluginContentStandIn label={result} />
        </PluginToolResultWidget>
      )}
    </Reply>
  );
}

export const DevOnThisDevice: Story = {
  render: () => <ResultReply device />,
  play: async ({ canvas, userEvent }) => {
    const share = canvas.getByRole("button", { name: "Share, 0 shares" });
    await expect(share).toHaveAttribute("aria-disabled", "true");
    share.focus();
    await userEvent.keyboard("{Enter}");
    await expect(
      share.ownerDocument.querySelector('[role="dialog"]'),
    ).toBeNull();
    share.blur();
    await expect(canvas.getByText("Dev")).toBeVisible();
    await expect(
      canvas.getByText("Only visible to you on this device."),
    ).toBeVisible();
    await expect(canvas.getByText(result)).toBeVisible();
  },
};

export const DevUnloaded: Story = {
  render: () => <ResultReply device />,
  play: async ({ mount }) => {
    const active = new AbortController();
    const canvas = await mount(
      <ResultReply device invalidated={active.signal} />,
    );
    await expect(canvas.getByText("Dev")).toBeVisible();
    active.abort();
    await waitFor(() => expect(canvas.queryByText(result)).toBeNull());
    await expect(canvas.queryByText("Dev")).toBeNull();
    await expect(canvas.queryByRole("region", { name: "Slides" })).toBeNull();
    await expect(canvas.getByText(reply)).toBeVisible();
  },
};

export const Saved: Story = {
  render: () => <ResultReply />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(result)).toBeVisible();
    await expect(canvas.queryByText("Dev")).toBeNull();
  },
};

export const RecheckingSavedResult: Story = {
  render: () => <ResultReply />,
  play: async ({ mount, canvasElement }) => {
    const grant = new AbortController();
    const canvas = await mount(<ResultReply invalidated={grant.signal} />);
    await expect(canvas.getByText(result)).toBeVisible();
    grant.abort();
    await waitFor(() => expect(canvas.queryByText(result)).toBeNull());
    await expect(
      canvasElement.querySelector('[aria-busy="true"]'),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Open" })).toBeNull();
  },
};

export const Unavailable: Story = {
  render: () => (
    <Reply>
      <PluginToolResultWidget
        state="unavailable"
        frame="main"
        plugin={slidesPlugin}
        source={markup}
      />
    </Reply>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Slides isn't available")).toBeVisible();
    await expect(canvas.getByText(markup)).toBeVisible();
    await expect(canvas.queryByText(result)).toBeNull();
    await expect(canvas.queryByRole("button", { name: "More" })).toBeNull();
  },
};
