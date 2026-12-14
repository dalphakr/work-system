import type { Meta, StoryObj } from "@storybook/react-vite";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { markdownPlugin } from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { showAttachmentReadOnlyNotice } from "@work-system/ui/patterns/plugin/plugin-attachment-tab";
import { showPluginImageNotice } from "@work-system/ui/patterns/plugin/plugin-image-notice";
import { PluginView } from "@work-system/ui/patterns/plugin/plugin-view";
import { PluginStoryFrame } from "@work-system/ui/screens/plugin/plugin-frame.fixtures";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  homeMenu,
  pinnedApps,
  StoryWindow,
  specFileTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { useEffect, useRef, useState } from "react";
import { expect, fireEvent, fn, waitFor, within } from "storybook/test";

const attachmentTab: ShellTab = {
  ...specFileTab,
  id: "attachment-guide",
  title: "안내.md",
};

function FileFrame({ file, onRetry }: { file: ShellTab; onRetry: () => void }) {
  const [manager] = useState(() => createToastManager());
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const attachment = file.id === attachmentTab.id;
  function reportImageInput(event: { preventDefault(): void }) {
    event.preventDefault();
    if (attachment) {
      showAttachmentReadOnlyNotice(manager);
    } else if (lifetime.current) {
      showPluginImageNotice(
        {
          code: "save_failed",
          retry: {
            signal: lifetime.current.signal,
            canRetryOriginal: () => true,
            onRetry,
          },
        },
        manager,
      );
    }
  }
  return (
    <TabFrame toaster={<Toaster toastManager={manager} timeout={0} />}>
      <TabHeader
        layout="wide"
        path={["Project A", attachment ? "general" : "docs"]}
        current={{ label: file.title, icon: file.icon }}
      />
      <PluginView plugin={markdownPlugin} content={{ state: "ready" }}>
        <PluginStoryFrame title={file.title}>
          <article className="mx-auto flex w-full max-w-200 flex-col gap-3 px-6 py-6">
            <h1 className="text-3xl font-semibold tracking-tight">
              Dashboard redesign spec
            </h1>
            <Textarea
              aria-label={file.title}
              readOnly={attachment}
              defaultValue="The client asked for a dashboard that works on phones first."
              className="min-h-28 resize-none border-0 p-0 text-sm shadow-none"
              onPaste={reportImageInput}
              onDragOver={(event) => event.preventDefault()}
              onDrop={reportImageInput}
            />
          </article>
        </PluginStoryFrame>
      </PluginView>
    </TabFrame>
  );
}

function SplitFiles({ onRetry }: { onRetry: () => void }) {
  const [files, setFiles] = useState([specFileTab, attachmentTab]);
  const [first, second] = files;
  return (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            account={account}
            workspace={workspace}
            pinnedApps={pinnedApps}
            selectedAppId="home"
          >
            <HomeMenu {...homeMenu} />
          </Sidebar>
        }
        tabs={first ? [{ ...first, split: second }] : []}
        activeTabId={first?.id}
        floatingTabs={[]}
        onCloseTab={(_, pane) =>
          setFiles((current) =>
            current.filter((_, index) => index !== (pane === "first" ? 0 : 1)),
          )
        }
      >
        {files.map((file) => (
          <FileFrame key={file.id} file={file} onRetry={onRetry} />
        ))}
      </AppShell>
    </StoryWindow>
  );
}

const meta = {
  title: "Shell/Tab Frame",
  component: SplitFiles,
  args: { onRetry: fn() },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SplitFiles>;
export default meta;
type Story = StoryObj<typeof meta>;

async function pasteInFile(canvas: HTMLElement, title: string) {
  const iframe = canvas.querySelector<HTMLIFrameElement>(
    `iframe[title="${title}"]`,
  );
  const frame = iframe?.closest<HTMLElement>('[data-slot="tab-frame"]');
  if (!iframe || !frame) throw new Error(`Missing file tab for ${title}`);
  const input = await waitFor(() => {
    const input = iframe.contentDocument?.querySelector("textarea");
    if (!input) throw new Error(`Waiting for ${title}`);
    return input;
  });
  fireEvent.paste(input);
  return within(frame);
}

/** PB-17. The editable file and read-only attachment each receive their own bridge notification. */
export const SplitTabToasts: Story = {
  play: async ({ canvasElement, userEvent, args }) => {
    const left = await pasteInFile(canvasElement, specFileTab.title);
    const right = await pasteInFile(canvasElement, attachmentTab.title);
    const retry = await left.findByRole("button", { name: "Try again" });
    await expect(right.queryByRole("button", { name: "Try again" })).toBeNull();
    await expect(
      await right.findByText("Attachments can't be edited."),
    ).toBeVisible();
    await userEvent.click(retry);
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(left.queryByText("Couldn't add the image.")).toBeNull(),
    );
    await pasteInFile(canvasElement, specFileTab.title);
    await expect(
      await left.findByText("Couldn't add the image."),
    ).toBeVisible();
    await expect(left.queryByText("Attachments can't be edited.")).toBeNull();
  },
};
