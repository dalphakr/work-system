import type { Meta, StoryObj } from "@storybook/react-vite";
import { FileTabBody } from "@work-system/ui/patterns/files/file-tab-body";
import {
  FileTabHeader,
  type FileTabHeaderProps,
  fileTabWindowHeader,
} from "@work-system/ui/patterns/files/file-tab-header";
import { projectA } from "@work-system/ui/patterns/files/files.fixtures";
import { PluginFileMenuItems } from "@work-system/ui/patterns/plugin/open-with-menu";
import {
  pdfPlugin,
  slidesPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginView } from "@work-system/ui/patterns/plugin/plugin-view";
import { PluginViewerBody } from "@work-system/ui/screens/plugin/builtin-file-views";
import { viewerSamples } from "@work-system/ui/screens/plugin/builtin-views.fixtures";
import { PluginStoryFrame } from "@work-system/ui/screens/plugin/plugin-frame.fixtures";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { expect, fn, waitFor, within } from "storybook/test";

const commit = "4825c0231c8248b5c83b8f37416d9241507989d7";
const pdf = viewerSamples.pdf;

function RevisionTab({
  layout,
  commitSha,
  onOpenWith,
  onReload,
  onAction,
}: {
  layout: FileTabHeaderProps["layout"];
  commitSha: string;
  onOpenWith: (id: string) => void;
  onReload: () => void;
  onAction: NonNullable<FileTabHeaderProps["onAction"]>;
}) {
  const header: FileTabHeaderProps = {
    layout,
    projectName: projectA.name,
    path: pdf.path,
    source: "local",
    branch: projectA.branch,
    commitSha,
    client: "desktop",
    hasCurrentIssue: false,
    commentCount: 2,
    onAction,
    menuItems: (
      <PluginFileMenuItems
        onReload={onReload}
        openWith={{
          views: [
            { kind: "plugin", id: "pdf", plugin: pdfPlugin },
            { kind: "plugin", id: "slides", plugin: slidesPlugin },
          ],
          currentViewId: "pdf",
          onOpenWith,
        }}
      />
    ),
  };
  const body = (
    <FileTabBody
      path={pdf.path}
      source="remote"
      narrow={layout !== "wide"}
      content={{
        kind: "plugin",
        view: (
          <PluginView plugin={pdfPlugin} content={{ state: "ready" }}>
            <PluginStoryFrame title="PDF · 안내서.pdf">
              <PluginViewerBody
                entry="file"
                resource={{
                  ...pdf.resource,
                  sourceId: `${pdf.path}@${commitSha}`,
                  page: 3,
                }}
              />
            </PluginStoryFrame>
          </PluginView>
        ),
      }}
    />
  );
  if (layout === "narrow")
    return (
      <FloatingTabDialog
        title="안내서.pdf"
        {...fileTabWindowHeader({ ...header, layout })}
      >
        {body}
      </FloatingTabDialog>
    );
  return (
    <div className="flex h-dvh">
      <TabFrame>
        {layout === "drawer" ? (
          <DrawerTab
            title="안내서.pdf"
            {...fileTabWindowHeader({ ...header, layout })}
          >
            {body}
          </DrawerTab>
        ) : (
          <>
            <FileTabHeader {...header} />
            {body}
          </>
        )}
      </TabFrame>
    </div>
  );
}

const meta = {
  title: "Patterns/Files/File Tab Header",
  component: RevisionTab,
  args: {
    layout: "wide",
    commitSha: commit,
    onOpenWith: fn(),
    onReload: fn(),
    onAction: fn(),
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof RevisionTab>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PinnedCommit: Story = {
  play: async ({ mount, args, userEvent, canvasElement }) => {
    const canvas = await mount(<RevisionTab {...args} />);
    await expect(canvas.getByText(commit.slice(0, 7))).toBeVisible();
    const next = "73d00b58eabe6c300e4a9aeb39fdf6b9cfd6bfc4";
    await mount(<RevisionTab {...args} commitSha={next} />);
    await expect(canvas.getByText(next.slice(0, 7))).toBeVisible();
    await expect(canvas.queryByText(commit.slice(0, 7))).toBeNull();
    await userEvent.hover(canvas.getByText("Read only"));
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole("tooltip"),
    ).toHaveTextContent(`Viewing commit ${next}`);
  },
};

const openWith: Story["play"] = async ({
  canvas,
  canvasElement,
  userEvent,
  args,
}) => {
  const page = within(canvasElement.ownerDocument.body);
  await expect(canvas.getByText(args.commitSha.slice(0, 7))).toBeVisible();
  const more = canvas.getByRole("button", { name: "More" });
  if (args.layout !== "wide") {
    const name = canvas.getByText("안내서.pdf");
    await expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
    const actions = more.closest('[data-slot="header-actions"]');
    await expect(actions).toContainElement(more);
    const expand = canvas.getByRole("button", { name: "Open in split view" });
    const close = canvas.getByRole("button", { name: "Close" });
    await expect(actions).toContainElement(expand);
    await expect(actions).toContainElement(close);
    await expect(more.getBoundingClientRect().right).toBeLessThanOrEqual(
      expand.getBoundingClientRect().left,
    );
    await expect(expand.getBoundingClientRect().right).toBeLessThanOrEqual(
      close.getBoundingClientRect().left,
    );
  }
  await expect(canvas.getByText("Read only")).toBeVisible();
  more.focus();
  await userEvent.keyboard("{Enter}");
  const submenu = await page.findByRole("menuitem", { name: "Open with" });
  await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(
    page.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual([
    "Open with",
    "Reload⌘R",
    "Open",
    "Open in",
    "Copy link",
    "Open comments",
    "Copy path",
    "Rename",
    "Open on GitHub",
    "Delete…",
  ]);
  submenu.focus();
  await userEvent.keyboard("{ArrowRight}");
  const slides = await page.findByRole("menuitem", { name: "Slides" });
  slides.focus();
  await userEvent.keyboard("{Enter}");
  await expect(args.onOpenWith).toHaveBeenCalledWith("slides");
  more.focus();
  await userEvent.keyboard("{Enter}");
  await userEvent.click(await page.findByRole("menuitem", { name: /Reload/ }));
  await expect(args.onReload).toHaveBeenCalledTimes(1);
  more.focus();
  await userEvent.keyboard("{Enter}");
  await userEvent.click(
    await page.findByRole("menuitem", { name: "Copy path" }),
  );
  await expect(args.onAction).toHaveBeenCalledWith("copy-path", {
    kind: "file",
    path: pdf.path,
  });
  more.focus();
  await userEvent.keyboard("{Enter}");
  (await page.findByRole("menuitem", { name: "Open with" })).focus();
  await userEvent.keyboard("{ArrowRight}");
  const slidesAgain = await page.findByRole("menuitem", { name: "Slides" });
  // The submenu fades in from opacity 0, so wait until it has shown.
  await waitFor(() => expect(slidesAgain).toBeVisible());
};

export const WideOpenWith: Story = {
  play: openWith,
};

export const FloatingOpenWith: Story = {
  args: { layout: "narrow" },
  play: openWith,
};
export const DrawerOpenWith: Story = {
  args: { layout: "drawer" },
  play: openWith,
};

export const UnknownCount: Story = {
  render: ({ onAction }) => (
    <FileTabHeader
      layout="wide"
      projectName={projectA.name}
      path="docs/notes.md"
      source="local"
      branch="main"
      client="desktop"
      hasCurrentIssue={false}
      commentCount={null}
      onAction={onAction}
    />
  ),
  play: async ({ canvas, userEvent, args }) => {
    const comments = canvas.getByRole("button", { name: "Comments" });
    await expect(comments).not.toHaveTextContent("0");
    await userEvent.click(comments);
    await expect(args.onAction).toHaveBeenCalledWith("open-comments", {
      kind: "file",
      path: "docs/notes.md",
    });
  },
};
