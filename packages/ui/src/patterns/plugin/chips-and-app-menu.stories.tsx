import type { Meta, StoryObj } from "@storybook/react-vite";
import { fileNameOf } from "@work-system/ui/patterns/files/file-format";
import { FileMentionChip } from "@work-system/ui/patterns/files/file-picker";
import { ShareRowExample } from "@work-system/ui/patterns/thread/share.fixtures";
import { anna } from "@work-system/ui/patterns/thread/thread.fixtures";
import type { OpenMenuTarget } from "@work-system/ui/shell/open-menu-items";
import { DrawerTab, TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { BriefcaseBusinessIcon, Building2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { expect, fireEvent, fn, waitFor, within } from "storybook/test";
import { AppChip, FileEmbedChip } from "./app-chip";
import { AppMenu, type AppMenuApp, type AppMenuContent } from "./app-menu";
import {
  calendarPlugin,
  companyIcon,
  crmPlugin,
  finderTagsPlugin,
  PluginContentStandIn,
  slidesPlugin,
} from "./plugin.fixtures";
import type { PluginIdentity } from "./plugin-types";
import { PluginView } from "./plugin-view";
import { ScreenContextChips } from "./screen-context-chips";

// 07 앱 칩과 앱 메뉴, 화면 Context 칩, and the chip of a file embed whose
// plugin has no Preview (P-060).

const meta = {
  title: "Patterns/Plugin/Chips and app menu",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Post({
  body,
  frame = "main",
  children,
}: {
  body: string;
  frame?: "main" | "drawer";
  children: ReactNode;
}) {
  return (
    <div className="w-full max-w-200 bg-background">
      <ShareRowExample
        original={{
          author: anna,
          timestamp: "2:14 PM",
          location: "Project A > # general",
          body,
        }}
        size={frame === "drawer" ? "floating" : "standard"}
        menu={{ frame }}
      >
        {children}
      </ShareRowExample>
    </div>
  );
}

/** An app mention and an item link (PW-01). Hover shows the display name and the internal path. */
export const AppChips: Story = {
  render: () => (
    <Post body="Let's track the renewal in CRM. The account is 한빛 and the kickoff is on Renewal kickoff.">
      <p>
        Let's track the renewal in <AppChip plugin={crmPlugin} frame="main" />.
        The account is{" "}
        <AppChip
          plugin={crmPlugin}
          label="한빛"
          path="/company/hanbit"
          frame="main"
        />{" "}
        and the kickoff is on{" "}
        <AppChip
          plugin={calendarPlugin}
          label="Renewal kickoff"
          path="/events/1127"
          frame="main"
        />
        .
      </p>
    </Post>
  ),
  play: async ({ canvasElement }) => {
    const chip = await within(canvasElement).findByText("한빛");
    fireEvent.pointerEnter(chip);
    fireEvent.mouseEnter(chip);
    fireEvent.focus(chip);
  },
};

const appOpen = fn();

/** The public AppChip still reports its original opening targets, with the S-91 menu. */
export const AppChipMenu: Story = {
  render: () => (
    <Post body="The account is 한빛.">
      <p>
        The account is{" "}
        <AppChip
          plugin={crmPlugin}
          label="한빛"
          path="/company/hanbit"
          frame="main"
          onOpen={appOpen}
        />
        .
      </p>
    </Post>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    appOpen.mockClear();
    const chip = canvas.getByRole("button", { name: "한빛" });
    await userEvent.click(chip);
    await userEvent.pointer({ keys: "[MouseLeft>]", target: chip });
    await waitFor(() => expect(appOpen).toHaveBeenLastCalledWith("drawer"), {
      timeout: 2500,
    });
    await userEvent.pointer({ keys: "[/MouseLeft]", target: chip });
    await userEvent.pointer({ keys: "[MouseMiddle]", target: chip });
    await expect(appOpen.mock.calls).toEqual([
      ["default"],
      ["drawer"],
      ["background"],
    ]);
    await userEvent.pointer({ keys: "[MouseRight]", target: chip });
    const menu = within(
      await within(canvasElement.ownerDocument.body).findByRole("menu"),
    );
    await waitFor(() =>
      expect(menu.getByRole("menuitem", { name: "Copy link" })).toBeVisible(),
    );
    await expect(menu.queryByRole("menuitem", { name: /^Share\b/ })).toBeNull();
  },
};

/** PW-05: the plugin is gone, so only the link text shows, muted. */
export const UnavailableAppChip: Story = {
  render: () => (
    <Post body="The account is 한빛.">
      <p>
        The account is{" "}
        <AppChip
          plugin={crmPlugin}
          label="한빛"
          path="/company/hanbit"
          frame="main"
          unavailable
        />
        .
      </p>
    </Post>
  ),
};

/**
 * P-060: a file embed whose plugin has no Preview shows the file mention chip
 * of 06 with the file type's icon.
 */
export const FileEmbedWithoutPreview: Story = {
  render: () => (
    <Post body={"Notes from the visit:\n한빛.company\n다온.company"}>
      <p>Notes from the visit:</p>
      <p>
        <FileMentionChip path="거래처/한빛.company" icon={companyIcon} />
      </p>
      <p>
        <FileMentionChip path="거래처/다온.company" icon={<Building2Icon />} />
      </p>
    </Post>
  ),
};

type NoPreviewExample = {
  plugin: PluginIdentity;
  projectPath: string;
  name: string;
  uri: `attachment://${string}`;
};

const pixel: NoPreviewExample = {
  plugin: { name: "pixel", displayName: "Pixel" },
  projectPath: "docs/logo.png",
  name: "screen.png",
  uri: "attachment://screen",
};
const paper: NoPreviewExample = {
  plugin: { name: "paper", displayName: "Paper" },
  projectPath: "docs/안내서.pdf",
  name: "안내서.pdf",
  uri: "attachment://guide",
};

type OpenTarget = OpenMenuTarget | "background";
type FileRequest = {
  location: string;
  access: "writable" | "read-only";
  installation: string;
  target: OpenTarget;
};
type ChipFile = Omit<FileRequest, "target">;
const copyLink = fn();
const download = fn();
const projectAction = fn();

/** The same default installation resolves a project embed and an original-post attachment. */
function NoPreviewSources({
  sample,
  frame,
  open,
  onLongPress = (file) => open({ ...file, target: "drawer" }),
}: {
  sample: NoPreviewExample;
  frame: "main" | "drawer";
  open: (request: FileRequest) => void;
  onLongPress?: (file: ChipFile) => void;
}) {
  const project: ChipFile = {
    location: sample.projectPath,
    access: "writable",
    installation: sample.plugin.name,
  };
  const attachment = (uri: NoPreviewExample["uri"]): ChipFile => ({
    location: uri,
    access: "read-only",
    installation: sample.plugin.name,
  });
  return (
    <>
      <article
        aria-label="Project document"
        className="mx-auto w-full max-w-200 space-y-2 px-6 py-4"
      >
        <h2 className="text-heading-4 font-medium">안내</h2>
        <FileEmbedChip
          resource="project"
          path={sample.projectPath}
          frame={frame}
          onOpen={(target) => open({ ...project, target })}
          onLongPress={() => onLongPress(project)}
          onAction={(action) => {
            projectAction(sample.projectPath, action);
            if (action === "open-in-drawer")
              open({ ...project, target: "drawer" });
          }}
        />
      </article>
      <section aria-label="Post attachment">
        <Post body={sample.name} frame={frame}>
          <FileEmbedChip
            resource="attachment"
            state="ready"
            name={sample.name}
            uri={sample.uri}
            frame={frame}
            onOpen={(uri, target) => open({ ...attachment(uri), target })}
            onLongPress={(uri) => onLongPress(attachment(uri))}
            onCopyLink={copyLink}
            onDownload={download}
          />
        </Post>
      </section>
    </>
  );
}

function NoPreviewFiles({
  sample,
  onOpen,
  onLongPress,
}: {
  sample: NoPreviewExample;
  onOpen: (request: FileRequest) => void;
  onLongPress?: (file: ChipFile) => void;
}) {
  const [split, setSplit] = useState<FileRequest>();
  const [drawer, setDrawer] = useState<FileRequest>();
  function title(file: FileRequest) {
    return file.access === "read-only"
      ? sample.name
      : fileNameOf(file.location);
  }
  function header(file: FileRequest, layout: "wide" | "drawer") {
    return (
      <TabHeader
        layout={layout}
        path={file.access === "read-only" ? ["general"] : ["Project A", "docs"]}
        current={{ label: title(file) }}
      />
    );
  }
  const body = (
    <PluginView plugin={sample.plugin} content={{ state: "ready" }}>
      <PluginContentStandIn
        label={`${sample.plugin.displayName} File screen`}
      />
    </PluginView>
  );
  return (
    <div className="flex h-96 gap-1">
      <TabFrame>
        <NoPreviewSources
          sample={sample}
          frame="main"
          onLongPress={onLongPress}
          open={(request) => {
            onOpen(request);
            if (request.target === "drawer") setDrawer(request);
            if (request.target === "default" || request.target === "split")
              setSplit(request);
          }}
        />
        {drawer && (
          <DrawerTab
            title={title(drawer)}
            header={header(drawer, "drawer")}
            onClose={() => setDrawer(undefined)}
            onExpand={() => {
              setSplit(drawer);
              setDrawer(undefined);
            }}
          >
            {body}
          </DrawerTab>
        )}
      </TabFrame>
      {split && (
        <TabFrame>
          {header(split, "wide")}
          {body}
        </TabFrame>
      )}
    </div>
  );
}

function noPreviewStory(sample: NoPreviewExample): Story {
  const open = fn<(request: FileRequest) => void>();
  return {
    render: () => <NoPreviewFiles sample={sample} onOpen={open} />,
    play: async ({ canvas, canvasElement, userEvent }) => {
      open.mockClear();
      const document = within(
        canvas.getByRole("article", { name: "Project document" }),
      );
      const post = within(
        canvas.getByRole("region", { name: "Post attachment" }),
      );
      const project = document.getByRole("button", {
        name: fileNameOf(sample.projectPath),
      });
      const attachment = post.getByRole("button", { name: sample.name });
      for (const chip of [project, attachment]) {
        await expect(
          chip.querySelector(
            sample === pixel ? ".lucide-file-image" : ".lucide-file-text",
          ),
        ).toBeVisible();
      }
      await expect(
        canvasElement.querySelector(
          'iframe, [data-slot="plugin-widget"], article[aria-label="Project document"] img, [data-slot="thread-body"] img',
        ),
      ).toBeNull();
      const projectFile = {
        location: sample.projectPath,
        access: "writable",
        installation: sample.plugin.name,
      };
      const attachmentFile = {
        location: sample.uri,
        access: "read-only",
        installation: sample.plugin.name,
      };
      for (const [chip, file] of [
        [project, projectFile],
        [attachment, attachmentFile],
      ] as const) {
        await userEvent.click(chip);
        await expect(open).toHaveBeenLastCalledWith({
          ...file,
          target: "default",
        });
        await canvas.findByText(`${sample.plugin.displayName} File screen`);
        open.mockClear();
        const { x, y } = chip.getBoundingClientRect();
        await userEvent.pointer({
          keys: "[MouseLeft>]",
          target: chip,
          coords: { x, y },
        });
        await userEvent.pointer({ target: chip, coords: { x: x + 8, y } });
        const drawer = await canvas.findByRole("dialog", {}, { timeout: 2500 });
        await userEvent.pointer({ keys: "[/MouseLeft]", target: chip });
        await expect(open.mock.calls).toEqual([
          [{ ...file, target: "drawer" }],
        ]);
        await expect(
          within(drawer).getByText(`${sample.plugin.displayName} File screen`),
        ).toBeVisible();
        await userEvent.click(
          within(drawer).getByRole("button", { name: "Close" }),
        );
      }
      const page = within(canvasElement.ownerDocument.body);
      await userEvent.pointer({ keys: "[MouseRight]", target: project });
      const projectMenu = within(await page.findByRole("menu"));
      await waitFor(() =>
        expect(
          projectMenu.getByRole("menuitem", { name: "Open comments" }),
        ).toBeVisible(),
      );
      await userEvent.click(
        projectMenu.getByRole("menuitem", { name: "Copy path" }),
      );
      await expect(projectAction).toHaveBeenLastCalledWith(
        sample.projectPath,
        "copy-path",
      );
      await waitFor(() => expect(page.queryByRole("menu")).toBeNull());
      await userEvent.pointer({ keys: "[MouseRight]", target: attachment });
      const menu = within(await page.findByRole("menu"));
      await expect(
        menu.getAllByRole("menuitem").map((item) => item.textContent),
      ).toEqual(["Open", "Open in", "Copy link", "Download"]);
      await userEvent.click(menu.getByRole("menuitem", { name: "Download" }));
      await expect(download).toHaveBeenLastCalledWith(sample.uri);
    },
  };
}

export const PixelWithoutPreview = noPreviewStory(pixel);
export const PaperWithoutPreview = noPreviewStory(paper);

const ignoreHold = fn<(file: ChipFile) => void>();
const explicitOpen = fn<(file: FileRequest) => void>();

/** S-64 is set to Do nothing. Choosing Open in drawer in S-91 still opens the file. */
export const LongPressDoesNothing: Story = {
  render: () => (
    <NoPreviewFiles
      sample={pixel}
      onOpen={explicitOpen}
      onLongPress={ignoreHold}
    />
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    for (const file of pixelFiles) {
      ignoreHold.mockClear();
      explicitOpen.mockClear();
      const chip = canvas.getByRole("button", { name: file.name });
      await userEvent.pointer({ keys: "[MouseLeft>]", target: chip });
      await waitFor(
        () => expect(ignoreHold).toHaveBeenCalledWith(file.source),
        { timeout: 2500 },
      );
      await userEvent.pointer({ keys: "[/MouseLeft]", target: chip });
      await expect(canvas.queryByRole("dialog")).toBeNull();
      await expect(explicitOpen).not.toHaveBeenCalled();
      await userEvent.pointer({ keys: "[MouseRight]", target: chip });
      (await page.findByRole("menuitem", { name: /^Open in$/ })).focus();
      await userEvent.keyboard("{ArrowRight}");
      await userEvent.click(
        await page.findByRole("menuitem", { name: /^Drawer$/ }),
      );
      const drawer = await canvas.findByRole("dialog", { name: file.name });
      await expect(explicitOpen.mock.calls).toEqual([
        [{ ...file.source, target: "drawer" }],
      ]);
      await expect(ignoreHold).toHaveBeenCalledTimes(1);
      await userEvent.click(
        within(drawer).getByRole("button", { name: "Close" }),
      );
    }
  },
};

const pixelFiles: { name: string; source: ChipFile }[] = [
  {
    name: fileNameOf(pixel.projectPath),
    source: {
      location: pixel.projectPath,
      access: "writable",
      installation: pixel.plugin.name,
    },
  },
  {
    name: pixel.name,
    source: {
      location: pixel.uri,
      access: "read-only",
      installation: pixel.plugin.name,
    },
  },
];
const gestureOpen = fn<(file: FileRequest) => void>();
const gestureHold = fn<(file: ChipFile) => void>();
const waitPastHold = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 550));

/** Check the whole press/release, including the click the browser dispatches after release. */
export const FileChipPointerGestures: Story = {
  render: () => (
    <NoPreviewSources
      sample={pixel}
      frame="main"
      open={gestureOpen}
      onLongPress={gestureHold}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    for (const file of pixelFiles) {
      gestureOpen.mockClear();
      gestureHold.mockClear();
      const chip = canvas.getByRole("button", { name: file.name });
      const { x, y } = chip.getBoundingClientRect();
      await userEvent.pointer({
        keys: "[MouseLeft>]",
        target: chip,
        coords: { x, y },
      });
      await userEvent.pointer({ target: chip, coords: { x: x + 12, y } });
      await waitPastHold();
      await userEvent.pointer({ keys: "[/MouseLeft]", target: chip });
      await expect(gestureOpen).not.toHaveBeenCalled();
      await expect(gestureHold).not.toHaveBeenCalled();

      await userEvent.keyboard("{Meta>}");
      await userEvent.pointer({ keys: "[MouseLeft>]", target: chip });
      await waitPastHold();
      await expect(gestureOpen).not.toHaveBeenCalled();
      await userEvent.pointer({ keys: "[/MouseLeft]", target: chip });
      await userEvent.keyboard("{/Meta}");
      await userEvent.keyboard("{Control>}");
      await userEvent.click(chip);
      await userEvent.keyboard("{/Control}");
      await userEvent.pointer({ keys: "[MouseMiddle]", target: chip });
      const background = { ...file.source, target: "background" };
      await expect(gestureOpen.mock.calls).toEqual([
        [background],
        [background],
        [background],
      ]);
      await expect(gestureHold).not.toHaveBeenCalled();
    }
  },
};

const canceledActivation = fn();
function cancelSources() {
  return (
    <NoPreviewSources
      sample={pixel}
      frame="main"
      open={canceledActivation}
      onLongPress={canceledActivation}
    />
  );
}

export const FileChipCanceledPresses: Story = {
  render: cancelSources,
  play: async ({ mount, canvasElement, userEvent }) => {
    canceledActivation.mockClear();
    for (const file of pixelFiles) {
      const canvas = await mount(cancelSources());
      const chip = canvas.getByRole("button", { name: file.name });
      await userEvent.pointer({ keys: "[MouseLeft>]", target: chip });
      fireEvent.pointerCancel(chip, { pointerType: "mouse", pointerId: 1 });
      await waitPastHold();
      await userEvent.pointer({ keys: "[/MouseLeft]", target: chip });
      await expect(canceledActivation).not.toHaveBeenCalled();
      await userEvent.pointer({ keys: "[MouseLeft>]", target: chip });
      await mount(<FileEmbedChip resource="attachment" state="unavailable" />);
      await userEvent.pointer({ keys: "[/MouseLeft]", target: canvasElement });
      await waitPastHold();
      await expect(canceledActivation).not.toHaveBeenCalled();
    }
  },
};

const openFromDrawer = fn<(request: FileRequest) => void>();

/** A completed hold in a Drawer also consumes the ensuing pointer click (S-61). */
export const FileChipsInDrawer: Story = {
  render: () => (
    <div className="relative h-96">
      <DrawerTab
        title="general"
        header={
          <TabHeader
            layout="drawer"
            path={["Project A"]}
            current={{ label: "general" }}
          />
        }
      >
        <NoPreviewSources sample={pixel} frame="drawer" open={openFromDrawer} />
      </DrawerTab>
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    openFromDrawer.mockClear();
    const drawer = within(canvas.getByRole("dialog"));
    for (const name of [fileNameOf(pixel.projectPath), pixel.name]) {
      const chip = drawer.getByRole("button", { name });
      await userEvent.pointer({ keys: "[MouseLeft>]", target: chip });
      await waitPastHold();
      await userEvent.pointer({ keys: "[/MouseLeft]", target: chip });
    }
    await expect(openFromDrawer).not.toHaveBeenCalled();
    const chip = drawer.getByRole("button", { name: pixel.name });
    chip.focus();
    await userEvent.keyboard("{Enter}");
    await expect(openFromDrawer).toHaveBeenCalledWith({
      location: pixel.uri,
      access: "read-only",
      installation: "pixel",
      target: "default",
    });
  },
};

/** The original post's access check fails while opening the chip (01 T-63). */
function RevokedAttachment() {
  const [authorized, setAuthorized] = useState(true);
  if (!authorized)
    return <FileEmbedChip resource="attachment" state="unavailable" />;
  return (
    <Post body={paper.name}>
      <FileEmbedChip
        resource="attachment"
        state="ready"
        uri={paper.uri}
        name={paper.name}
        frame="main"
        onOpen={() => setAuthorized(false)}
        onLongPress={() => setAuthorized(false)}
        onCopyLink={copyLink}
        onDownload={download}
      />
    </Post>
  );
}

export const AttachmentChipAccessRevoked: Story = {
  render: () => <RevokedAttachment />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const chip = canvas.getByRole("button", { name: paper.name });
    await userEvent.pointer({ keys: "[MouseRight]", target: chip });
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole("menuitem", { name: "Open" }));
    await canvas.findByText("You don't have access to this file.");
    await waitFor(() => expect(page.queryByRole("menu")).toBeNull());
    await expect(page.queryByText(paper.name)).toBeNull();
    await expect(canvas.queryByRole("button", { name: paper.name })).toBeNull();
    await expect(canvasElement.innerHTML).not.toContain(paper.name);
    await expect(canvasElement.innerHTML).not.toContain(paper.uri);
  },
};

const apps: AppMenuApp[] = [
  {
    ...calendarPlugin,
    description: "Your meetings and free time from your calendar.",
  },
  {
    ...crmPlugin,
    description: "Companies, deals, and notes kept as .company files.",
    searchable: true,
  },
  {
    ...finderTagsPlugin,
    description: "Reads Finder tags of files on your Mac.",
  },
  {
    ...slidesPlugin,
    description: "Presents Markdown and PDF files as slides.",
  },
];

function Menu({
  content,
  highlighted,
}: {
  content: AppMenuContent;
  highlighted?: string;
}) {
  return <AppMenu content={content} highlighted={highlighted} />;
}

/** `$` before anything is typed: the apps in use by display name. */
export const AppMenuApps: Story = {
  render: () => (
    <Menu
      content={{ kind: "apps", state: "ready", apps }}
      highlighted={crmPlugin.name}
    />
  ),
};

export const AppMenuNoApps: Story = {
  render: () => <Menu content={{ kind: "apps", state: "ready", apps: [] }} />,
};

export const AppMenuLoading: Story = {
  render: () => <Menu content={{ kind: "apps", state: "loading", apps: [] }} />,
};

const crmApp = apps[1] ?? { ...crmPlugin, description: "" };

/** CRM's mention search for `han`. */
export const AppMenuItems: Story = {
  render: () => (
    <Menu
      content={{
        kind: "items",
        app: crmApp,
        state: "ready",
        items: [
          {
            id: "hanbit",
            title: "한빛",
            description: "Active · Jinsu Choi",
            icon: companyIcon,
          },
          {
            id: "hanul",
            title: "한울",
            description: "Lead · Anna",
            icon: companyIcon,
          },
          {
            id: "hanbit-renewal",
            title: "한빛 renewal",
            description: "Deal · ₩48,000,000",
            icon: <BriefcaseBusinessIcon />,
          },
        ],
      }}
      highlighted="hanbit"
    />
  ),
};

export const AppMenuNoItems: Story = {
  render: () => (
    <Menu content={{ kind: "items", app: crmApp, state: "ready", items: [] }} />
  ),
};

export const AppMenuItemsLoading: Story = {
  render: () => (
    <Menu
      content={{ kind: "items", app: crmApp, state: "loading", items: [] }}
    />
  ),
};

export const AppMenuItemsError: Story = {
  render: function Render() {
    const [failed, setFailed] = useState(true);
    return (
      <AppMenu
        content={{
          kind: "items",
          app: crmApp,
          state: failed ? "error" : "ready",
          items: failed ? [] : [{ id: "hanbit", title: "한빛" }],
        }}
        onRetry={() => setFailed(false)}
      />
    );
  },
};

const contexts = [
  {
    id: "crm-hanbit",
    plugin: { ...crmPlugin, icon: companyIcon },
    text: "한빛 · Active · Owner Jinsu Choi · 3 open deals",
  },
  { id: "calendar", plugin: calendarPlugin, text: "Renewal kickoff, Dec 2" },
  { id: "slides", plugin: slidesPlugin },
  {
    id: "finder-tags",
    plugin: finderTagsPlugin,
    text: "3 files tagged Hanbit",
  },
];

/** One view's screen Context in Write with AI (AG-05). */
export const ScreenContextChip: Story = {
  render: () => (
    <div className="w-200">
      <ScreenContextChips contexts={contexts.slice(0, 1)} />
    </div>
  ),
};

/** Chips that don't fit fold into +{n}, here at a floating tab's width. */
export const ScreenContextOverflow: Story = {
  render: () => (
    <div className="w-104">
      <ScreenContextChips contexts={contexts} />
    </div>
  ),
};

/** +{n} expands every chip. */
export const ScreenContextExpanded: Story = {
  render: () => (
    <div className="w-104">
      <ScreenContextChips contexts={contexts} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const more = await within(canvasElement).findByRole("button", {
      name: /^\+\d+$/,
    });
    fireEvent.click(more);
  },
};
