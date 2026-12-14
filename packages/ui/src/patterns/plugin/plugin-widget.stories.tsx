import type { Meta, StoryObj } from "@storybook/react-vite";
import { diagramSrc } from "@work-system/ui/patterns/files/files.fixtures";
import { ShareRowExample } from "@work-system/ui/patterns/thread/share.fixtures";
import { anna } from "@work-system/ui/patterns/thread/thread.fixtures";
import { expect, fireEvent, fn, waitFor, within } from "storybook/test";
import { AppChip } from "./app-chip";
import { CrmCompanyPreview } from "./crm-example";
import {
  companyIcon,
  crmPlugin,
  finderTagsPlugin,
  hanbit,
  mediaPlugin,
  PluginContentStandIn,
} from "./plugin.fixtures";
import {
  openPluginWidgetContextMenu,
  PluginWidget,
  type PluginWidgetContent,
  type PluginWidgetProps,
} from "./plugin-widget";

// 07 위젯 in a thread body (PW-01, PW-02). The thread row comes from the
// thread patterns; the widget is a block of the rendered Markdown body.

const meta = {
  title: "Patterns/Plugin/Widget",
  component: PluginWidget,
  args: { plugin: crmPlugin, frame: "main", content: { state: "ready" } },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof PluginWidget>;

export default meta;
type Story = StoryObj<typeof meta>;

const postText = "한빛 moved to Active after the call. Details are in";
const attachmentText = "Here is the latest dashboard layout.";

function WidgetInThread({
  width = "wide",
  frame = width === "wide" ? "main" : "floating",
  ...props
}: Partial<PluginWidgetProps> & { width?: "wide" | "narrow" }) {
  return (
    <div
      className={
        width === "wide"
          ? "w-full max-w-356 bg-background"
          : "w-full max-w-120 bg-background"
      }
    >
      <ShareRowExample
        size={width === "wide" ? "standard" : "floating"}
        original={{
          author: anna,
          timestamp: "2:14 PM",
          location: "Project A > # 논의",
          body: `${postText} 한빛.`,
        }}
        menu={{ frame }}
      >
        <div className="flex flex-col gap-3">
          <p>
            {postText}{" "}
            <AppChip
              plugin={crmPlugin}
              label="한빛"
              path="/company/hanbit"
              frame={frame}
            />
            .
          </p>
          <PluginWidget
            plugin={crmPlugin}
            frame={frame}
            content={{ state: "ready", height: 200 }}
            {...props}
          >
            {props.children ?? (
              <PluginContentStandIn label="CRM company card" />
            )}
          </PluginWidget>
        </div>
      </ShareRowExample>
    </div>
  );
}

/** An item preview of CRM, at the height the view reported. */
export const Ready: Story = {
  render: () => <WidgetInThread />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const row = canvas.getByRole("article");
    await userEvent.click(
      within(row).getByRole("button", { name: "Share, 0 shares" }),
    );
    const fromCount = await page.findByRole("dialog", { name: "Share thread" });
    await expect(fromCount).toHaveTextContent(`${postText} 한빛.`);
    await userEvent.click(
      within(fromCount).getByRole("button", { name: "Close" }),
    );
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    await userEvent.pointer({
      keys: "[MouseRight]",
      target: within(row).getByText(anna.name),
    });
    await userEvent.click(
      await page.findByRole("menuitem", { name: /^Share\b/ }),
    );
    const fromMenu = await page.findByRole("dialog", { name: "Share thread" });
    await expect(fromMenu).toHaveTextContent(`${postText} 한빛.`);
    await userEvent.click(
      within(fromMenu).getByRole("button", { name: "Close" }),
    );
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
  },
};

/**
 * A file embed of `거래처/한빛.company` shows the file name, which opens the
 * file. The view is CRM's Preview of the example plugin.
 */
export const FileEmbed: Story = {
  render: () => (
    <WidgetInThread
      file={{ name: "한빛.company" }}
      onDownload={fn()}
      plugin={{ ...crmPlugin, icon: companyIcon }}
      content={{ state: "ready", height: 80 }}
    >
      <CrmCompanyPreview company={hanbit} />
    </WidgetInThread>
  ),
};

/** The header buttons show on hover. The more menu is open. */
export const MoreMenu: Story = {
  render: () => <WidgetInThread />,
  play: ({ canvasElement }) => {
    const button = canvasElement.querySelector<HTMLElement>(
      "[data-slot=plugin-widget] button[aria-label=More]",
    );
    if (button) fireEvent.click(button);
  },
};

export const Loading: Story = {
  render: () => <WidgetInThread content={{ state: "loading" }} />,
};

export const LoadError: Story = {
  render: () => <WidgetInThread content={{ state: "error", onRetry: fn() }} />,
  play: async ({ canvas, canvasElement }) => {
    const retry = canvas.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await expect(retry.getBoundingClientRect().right).toBeLessThanOrEqual(
      canvasElement.getBoundingClientRect().right + 1,
    );
  },
};

export const Connect: Story = {
  render: () => <WidgetInThread content={{ state: "connect" }} />,
};

/** A device plugin not yet allowed here. Review opens the Allow Dialog (PX-14). */
export const AllowToRun: Story = {
  render: () => (
    <WidgetInThread plugin={finderTagsPlugin} content={{ state: "allow" }} />
  ),
};

export const SetUp: Story = {
  render: () => (
    <WidgetInThread plugin={finderTagsPlugin} content={{ state: "setup" }} />
  ),
};

export const RuntimeDisconnected: Story = {
  render: () => (
    <WidgetInThread
      plugin={finderTagsPlugin}
      content={{ state: "runtime-disconnected" }}
    />
  ),
};

/** The view's release is out of date: Reload stays in the header (PX-18). */
export const OutOfDate: Story = {
  render: () => <WidgetInThread outOfDate />,
};

/** PW-05: the header, one line, and the original address. */
export const Unavailable: Story = {
  render: () => (
    <WidgetInThread
      content={{
        state: "unavailable",
        source: "![고객 카드](plugin://crm/company/hanbit)",
      }}
    />
  ),
};

/** In a floating tab (480). */
export const Narrow: Story = {
  render: () => <WidgetInThread width="narrow" />,
};

// The script-free story fixture uses same-origin access to stand in for the plugin bridge.
const imageDocument = `<!doctype html><html lang="en"><meta charset="utf-8">
<style>
html,body{margin:0;height:100%}
button{display:flex;align-items:start;width:100%;height:100%;border:0;padding:0;background:transparent}
img{max-width:100%;max-height:100%;object-fit:contain}
</style>
<button type="button"><img src="${diagramSrc}" alt="Project flow diagram"></button></html>`;

function MediaEmbed(props: PluginWidgetProps) {
  return (
    <PluginWidget {...props}>
      <iframe
        title={props.file?.name ?? props.plugin.displayName}
        sandbox="allow-same-origin"
        srcDoc={imageDocument}
        onLoad={({ currentTarget: iframe }) => {
          const image = iframe.contentDocument?.querySelector("button");
          if (!image) return;
          image.onclick = () => props.onOpen?.("default");
          image.oncontextmenu = (event) => {
            event.preventDefault();
            const { left, top } = iframe.getBoundingClientRect();
            openPluginWidgetContextMenu(iframe, {
              clientX: left + event.clientX,
              clientY: top + event.clientY,
            });
          };
        }}
      />
    </PluginWidget>
  );
}

async function previewImage(canvasElement: HTMLElement) {
  return waitFor(() => {
    const button = canvasElement
      .querySelector("iframe")
      ?.contentDocument?.querySelector("button");
    if (!button) throw new Error("Waiting for the preview image");
    return button;
  });
}

const mediaFile = {
  plugin: mediaPlugin,
  header: false,
  file: { name: "flow.png" },
  frame: "main",
  size: { width: 960, height: 540 },
  content: { state: "ready" },
  onExpand: fn(),
  onOpen: fn(),
  onCopyLink: fn(),
  onReload: fn(),
  onDownload: fn(),
} satisfies PluginWidgetProps;

/** A file embed between paragraphs of a Markdown document (PK-09, PE-01). */
export const HeaderlessFile: Story = {
  args: mediaFile,
  render: (args) => (
    <article className="mx-auto flex w-full max-w-240 flex-col gap-3 px-6 py-4 text-sm text-foreground">
      <h2 className="text-2xl font-semibold tracking-tight">Layout</h2>
      <p>Cards stack in one column below 640px.</p>
      <MediaEmbed {...args} />
      <p>Keep the navigation in a bottom bar on phones.</p>
    </article>
  ),
};

/** In a narrow thread, the attachment follows the surrounding text at the available width. */
export const HeaderlessAttachment: Story = {
  args: { ...mediaFile, file: { name: "screen.png" }, frame: "drawer" },
  render: (args) => (
    <div className="w-full max-w-120">
      <ShareRowExample
        size="floating"
        menu={{ frame: "drawer" }}
        original={{
          author: anna,
          timestamp: "2:14 PM",
          location: "Project A > # 논의",
          body: attachmentText,
        }}
      >
        <p>{attachmentText}</p>
        <MediaEmbed {...args} />
      </ShareRowExample>
    </div>
  ),
};

/** Focus in the iframe exposes the host controls. Enter opens the file or its menu. */
export const HeaderlessKeyboardMenu: Story = {
  ...HeaderlessFile,
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    const region = within(canvas.getByRole("region", { name: "flow.png" }));
    const image = await previewImage(canvasElement);
    await userEvent.click(image);
    await expect(args.onOpen).toHaveBeenCalledWith("default");
    await expect(canvasElement.ownerDocument.activeElement).toBe(
      region.getByTitle("flow.png"),
    );
    const open = region.getByRole("button", { name: "Open" });
    await waitFor(() => expect(open).toBeVisible());
    const { left, top, width, height } = open.getBoundingClientRect();
    const hit = canvasElement.ownerDocument.elementFromPoint(
      left + width / 2,
      top + height / 2,
    );
    await expect(open.contains(hit)).toBe(true);
    open.focus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onExpand).toHaveBeenCalled();
    await userEvent.tab();
    await expect(region.getByRole("button", { name: "More" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const menu = within(
      await within(canvasElement.ownerDocument.body).findByRole("menu"),
    );
    // The menu fades in from opacity 0, so wait until it has shown.
    await waitFor(() =>
      expect(menu.getByRole("group", { name: "Media" })).toBeVisible(),
    );
    await expect(
      menu.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Open", "Open in", "Copy link", "Reload", "Download"]);
  },
};

/** A PB-11 context-menu request forwarded at the iframe's host coordinates (S-91). */
export const HeaderlessAttachmentMenu: Story = {
  ...HeaderlessAttachment,
  play: async ({ args, canvasElement, userEvent }) => {
    const image = await previewImage(canvasElement);
    const rightClickImage = () =>
      fireEvent.contextMenu(image, { clientX: 16, clientY: 16 });
    rightClickImage();
    const page = within(canvasElement.ownerDocument.body);
    const menu = within(await page.findByRole("menu"));
    (await menu.findByRole("menuitem", { name: /^Open in$/ })).focus();
    await userEvent.keyboard("{ArrowRight}");
    await page.findByRole("menuitem", { name: /^Split view$/ });
    await expect(page.queryByRole("menuitem", { name: /^Drawer$/ })).toBeNull();
    await userEvent.keyboard("{ArrowLeft}");
    await userEvent.click(menu.getByRole("menuitem", { name: "Download" }));
    await expect(args.onDownload).toHaveBeenCalled();
    await waitFor(() => expect(page.queryByRole("menu")).toBeNull());
    rightClickImage();
    await page.findByRole("menu");
  },
};

/** Any plugin can opt in. This preview has no downloadable file and reports only 64px. */
export const HeaderlessPluginPreview: Story = {
  args: { header: false, content: { state: "ready", height: 64 } },
  render: (args) => (
    <div className="w-full max-w-120 p-4">
      <PluginWidget {...args}>
        <CrmCompanyPreview company={hanbit} />
      </PluginWidget>
    </div>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const preview = canvas.getByRole("region", { name: "CRM" });
    await expect(preview.getBoundingClientRect().height).toBe(64);
    const more = canvas.getByRole("button", { name: "More" });
    more.focus();
    await userEvent.keyboard("{Enter}");
    const menu = within(
      await within(canvasElement.ownerDocument.body).findByRole("menu"),
    );
    // The menu fades in from opacity 0, so wait until it has shown.
    await waitFor(() =>
      expect(menu.getByRole("group", { name: "CRM" })).toBeVisible(),
    );
    await expect(menu.queryByRole("menuitem", { name: "Download" })).toBeNull();
  },
};

const previewSizes = [
  {
    label: "Markup size",
    content: { state: "loading" },
    size: { width: 640, height: 360 },
  },
  {
    label: "Last reported height",
    size: { width: 640, height: 360 },
    content: { state: "loading" },
    lastReportedHeight: 96,
  },
  { label: "Default height", content: { state: "loading" } },
  {
    label: "Current report",
    content: { state: "ready", height: 540 },
    size: { width: 160, height: 90 },
    lastReportedHeight: 96,
  },
] satisfies (Pick<
  PluginWidgetProps,
  "content" | "size" | "lastReportedHeight"
> & { label: string })[];

export const HeaderlessHeights: Story = {
  render: () => (
    <div className="flex w-full max-w-120 flex-col gap-4 p-4">
      {previewSizes.map(({ label, ...measurements }) => (
        <figure key={label} aria-label={label} className="flex flex-col gap-2">
          <figcaption className="text-sm font-medium">{label}</figcaption>
          <MediaEmbed {...mediaFile} size={undefined} {...measurements} />
        </figure>
      ))}
    </div>
  ),
  play: async ({ canvas }) => {
    function bounds(label: string) {
      const example = within(canvas.getByRole("figure", { name: label }));
      return example.getByRole("region").getBoundingClientRect();
    }
    const markup = bounds("Markup size");
    await expect(markup.height).toBeCloseTo(
      Math.min((markup.width * 360) / 640, 360),
      1,
    );
    await expect(bounds("Last reported height").height).toBe(96);
    await expect(bounds("Default height").height).toBe(120);
    await expect(bounds("Current report").height).toBe(540);
  },
};

const boxedStates: PluginWidgetContent[] = [
  { state: "error", onRetry: fn() },
  { state: "connect", onConnect: fn() },
  { state: "allow", onReview: fn() },
  { state: "setup", onSetUp: fn() },
  { state: "runtime-disconnected" },
  { state: "unavailable", source: "![Tags](plugin://finder-tags/tags)" },
];

export const HeaderlessStates: Story = {
  render: () => (
    <div className="flex w-full max-w-120 flex-col gap-3 p-4">
      {boxedStates.map((content) => (
        <PluginWidget
          key={content.state}
          header={false}
          plugin={finderTagsPlugin}
          frame="floating"
          content={content}
        />
      ))}
      <MediaEmbed {...mediaFile} outOfDate />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const unavailable = canvasElement.querySelector<HTMLElement>(
      '[data-slot="plugin-widget"][data-state="unavailable"]',
    );
    if (!unavailable) throw new Error("Missing unavailable widget");
    await expect(unavailable.querySelector("header")).toHaveTextContent(
      finderTagsPlugin.displayName,
    );
    await expect(
      within(unavailable).getByText("![Tags](plugin://finder-tags/tags)"),
    ).toBeVisible();
    await expect(within(unavailable).queryByRole("button")).toBeNull();
    await expect(unavailable.querySelector("iframe")).toBeNull();
  },
};
