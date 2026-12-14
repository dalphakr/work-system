import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import { fileNameOf } from "@work-system/ui/patterns/files/file-format";
import { FileTabBody } from "@work-system/ui/patterns/files/file-tab-body";
import { FileTabHeader } from "@work-system/ui/patterns/files/file-tab-header";
import { projectA } from "@work-system/ui/patterns/files/files.fixtures";
import {
  mediaPlugin,
  pdfPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { AttachmentTabHeader } from "@work-system/ui/patterns/plugin/plugin-attachment-tab";
import { PluginView } from "@work-system/ui/patterns/plugin/plugin-view";
import { PluginWidget } from "@work-system/ui/patterns/plugin/plugin-widget";
import type { OpenMenuTarget } from "@work-system/ui/shell/open-menu-items";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { HashIcon } from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { expect, fireEvent, fn, waitFor, within } from "storybook/test";
import {
  PluginViewerBody,
  type PluginViewerBodyProps,
  type ViewerResource,
} from "./builtin-file-views";
import { viewerSamples } from "./builtin-views.fixtures";
import { PluginStoryFrame } from "./plugin-frame.fixtures";

const revision = "4825c0231c8248b5c83b8f37416d9241507989d7";
const attachmentUris = {
  pdf: "attachment://99cfdfa5-b799-4141-bc08-0cc4f5e6df07",
  audio: "attachment://97b65c98-a770-4235-872f-bd41808efeb5",
  image: "attachment://2ce58985-4369-41f0-91d5-adf2d04e2c85",
  video: "attachment://968dd60b-d4a5-4a57-b96c-2213af538b78",
};
type OpenResource = { resourceUri: string; page?: number; ref?: string };
type ViewerStoryProps = {
  format: keyof typeof viewerSamples;
  entry: "file" | "preview";
  narrow: boolean;
  state: "ready" | "loading" | "error";
  page?: number;
  commit?: string;
  attachment?: boolean;
  installationName?: string;
  /** Story-only grant changes while the same package frame stays mounted. */
  playback?: { path: string; version: number } | null;
  readUrl?: string;
  onReadError?: PluginViewerBodyProps["onReadError"];
  onOpen: (destination: OpenMenuTarget, resource: OpenResource) => void;
  onRetry: () => void;
  onDownload?: (resourceUri: string) => void;
};

function ViewerStory({
  format,
  entry,
  narrow,
  state,
  page,
  commit,
  attachment,
  installationName,
  playback,
  readUrl,
  onReadError,
  onOpen,
  onRetry,
  onDownload,
}: ViewerStoryProps) {
  const sample = viewerSamples[format];
  const path = playback === null ? "" : (playback?.path ?? sample.path);
  const name = fileNameOf(path);
  // The server identifies the official package. Its installed address may be work-system-pdf (PA-16).
  const { officialKind } = sample;
  const identity = officialKind === "pdf" ? pdfPlugin : mediaPlugin;
  const plugin = installationName
    ? { ...identity, name: installationName }
    : identity;
  const resourceUri = attachment
    ? attachmentUris[format]
    : `ws-file://${projectA.key}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const fileSource = commit ? "remote" : projectA.source;
  const sourceId = JSON.stringify([
    resourceUri,
    attachment ? "attachment" : fileSource,
    attachment ? null : (commit ?? null),
  ]);
  let resource: ViewerResource | null = sample.resource;
  if (playback === null) resource = null;
  else if (resource.kind === "pdf") {
    resource = {
      ...resource,
      sourceId,
      page,
      pages: playback ? [...resource.pages] : resource.pages,
    };
  } else {
    const url = new URL(readUrl ?? resource.src);
    if (playback) {
      url.searchParams.set("storyGrant", String(playback.version));
      // The two sample files share bytes, but the grants identify different paths.
      url.searchParams.set("storyFile", playback.path);
    }
    resource = { ...resource, sourceId, src: url.href };
  }
  function open(destination: OpenMenuTarget) {
    if (!resource) return;
    onOpen(destination, {
      resourceUri,
      ...(page && { page }),
      ...(commit && !attachment && { ref: commit }),
    });
  }
  function download() {
    if (!resource) return;
    if (onDownload) return onDownload(resourceUri);
    const link = document.createElement("a");
    link.href = sample.src;
    link.download = name;
    link.click();
  }
  const status = state === "error" ? { state, onRetry } : { state };
  const frame = (
    <PluginStoryFrame title={`${plugin.displayName} · ${name}`}>
      <main
        data-slot="viewer-surface"
        className="flex size-full min-h-0 flex-col overflow-hidden"
      >
        <PluginViewerBody
          entry={entry}
          resource={resource}
          onReadError={onReadError}
          imageActions={{ onClick: () => open("default") }}
        />
      </main>
    </PluginStoryFrame>
  );
  const layout = narrow ? "narrow" : "wide";
  const header =
    entry === "file" && attachment ? (
      <AttachmentTabHeader
        layout={layout}
        path={[projectA.name, "general"]}
        name={name}
        onDownload={download}
        onAddToProject={fn()}
        onOpenThread={fn()}
        onCopyLink={fn()}
      />
    ) : entry === "file" ? (
      <FileTabHeader
        layout={layout}
        projectName={projectA.name}
        path={path}
        source={fileSource}
        branch={commit?.slice(0, 7) ?? projectA.branch}
        client="desktop"
        hasCurrentIssue
        commentCount={0}
      />
    ) : (
      <TabHeader
        layout={layout}
        path={[projectA.name]}
        current={{ label: "general", icon: <HashIcon /> }}
      />
    );
  const sizes = {
    image: { width: 2400, height: 1350 },
    video: { width: 480, height: 270 },
    pdf: { height: 360 },
    audio: { height: 104 },
  };
  const body =
    entry === "file" ? (
      <FileTabBody
        path={path}
        source={attachment ? "remote" : fileSource}
        narrow={narrow}
        content={{
          kind: "plugin",
          view: (
            <PluginView plugin={plugin} content={status}>
              {frame}
            </PluginView>
          ),
        }}
      />
    ) : (
      <article
        className={
          narrow
            ? "mx-auto w-full max-w-200 p-4"
            : "mx-auto w-full max-w-200 p-6"
        }
      >
        <p className="mb-3 text-sm">검토할 자료를 공유합니다.</p>
        <PluginWidget
          plugin={plugin}
          header={officialKind === "pdf"}
          content={status}
          frame={narrow ? "floating" : "main"}
          file={{ name, onOpen: () => open("default") }}
          size={sizes[format]}
          onOpen={open}
          onExpand={() => open("split")}
          onDownload={resource ? download : undefined}
        >
          {frame}
        </PluginWidget>
      </article>
    );
  if (narrow)
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted">
        <FloatingTabDialog
          title={entry === "file" ? name : "general"}
          header={header}
        >
          {body}
        </FloatingTabDialog>
      </div>
    );
  return (
    <div className="mx-auto h-screen w-full max-w-356">
      <TabFrame>
        {header}
        {body}
      </TabFrame>
    </div>
  );
}

const meta = {
  title: "Screens/Plugin/File viewers",
  component: ViewerStory,
  parameters: { layout: "fullscreen" },
  loaders: [
    async ({ args }) => {
      if (args.format !== "audio" && args.format !== "video") return {};
      const sample = viewerSamples[args.format];
      const response = await fetch(sample.src);
      if (!response.ok)
        throw new Error(
          `Couldn't load ${sample.path} (HTTP ${response.status})`,
        );
      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength)
        throw new Error(`Empty media fixture: ${sample.path}`);
      return {};
    },
  ],
  args: {
    format: "pdf",
    entry: "file",
    narrow: false,
    state: "ready",
    onOpen: fn(),
    onRetry: fn(),
  },
} satisfies Meta<typeof ViewerStory>;
export default meta;
type Story = StoryObj<typeof meta>;

async function viewerSurface(root: HTMLElement) {
  return waitFor(
    async () => {
      const frame = root.querySelector<HTMLIFrameElement>(
        "iframe[data-slot=plugin-story-iframe]",
      );
      const surface = frame?.contentDocument?.querySelector<HTMLElement>(
        "[data-slot=viewer-surface]",
      );
      if (!frame || !surface) throw new Error("Waiting for the package iframe");
      await expect(
        surface.ownerDocument.defaultView?.getComputedStyle(surface).display,
      ).toBe("flex");
      await expect(surface.clientHeight).toBeGreaterThan(0);
      await expect(
        Math.abs(surface.clientHeight - frame.clientHeight),
      ).toBeLessThanOrEqual(1);
      await expect(
        Math.abs(surface.clientWidth - frame.clientWidth),
      ).toBeLessThanOrEqual(1);
      return surface;
    },
    { timeout: 5000 },
  );
}

// Dark pixels in each page's section-heading crop, measured from the original PDF.
const headingInk = [1829, 1333, 1765];
async function paintedPage(surface: HTMLElement, page: number) {
  const image = await waitFor(
    () => {
      const img = surface.querySelector<HTMLImageElement>(
        `img[alt="안내서.pdf · Page ${page}"]`,
      );
      if (
        !img?.complete ||
        img.naturalWidth !== 889 ||
        img.naturalHeight !== 1100
      )
        throw new Error(`Waiting for the JPEG on PDF page ${page}`);
      return img;
    },
    { timeout: 5000 },
  );
  await image.decode();
  await expect(image).toBeVisible();
  const patch = surface.ownerDocument.createElement("canvas");
  patch.width = 327;
  patch.height = 46;
  const context = patch.getContext("2d");
  if (!context) throw new Error("Missing pixel readback context");
  context.drawImage(
    image,
    62,
    285,
    patch.width,
    patch.height,
    0,
    0,
    patch.width,
    patch.height,
  );
  const pixels = context.getImageData(0, 0, patch.width, patch.height).data;
  let dark = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if ((pixels[offset] ?? 255) < 144 && pixels[offset + 3] === 255) dark++;
  }
  // JPEG decoder rounding may affect a few near-threshold pixels.
  await expect(Math.abs(dark - (headingInk[page - 1] ?? 0))).toBeLessThan(30);
  return image;
}

async function pdfPreview(root: HTMLElement, page: number) {
  const surface = await viewerSurface(root);
  const image = await paintedPage(surface, page);
  await expect(within(surface).getAllByRole("img")).toHaveLength(1);
  await expect(image.getBoundingClientRect().height).toBeLessThanOrEqual(
    surface.clientHeight + 1,
  );
}

export const PdfFile: Story = {
  play: async ({ canvasElement }) => {
    const surface = await viewerSurface(canvasElement);
    const pages = surface.querySelectorAll<HTMLElement>("[data-pdf-page]");
    await expect(pages).toHaveLength(3);
    for (const page of [1, 2, 3]) await paintedPage(surface, page);
    const scroller = pages[0]?.parentElement;
    if (!scroller) throw new Error("Missing PDF scroller");
    scroller.scrollTop = scroller.scrollHeight;
    await expect(await within(surface).findByText("3 / 3")).toBeVisible();
    scroller.scrollTop = 0;
    await expect(await within(surface).findByText("1 / 3")).toBeVisible();
  },
};
export const PdfFileNarrow: Story = {
  args: { narrow: true, page: 3, commit: revision },
  play: async ({ canvasElement }) => {
    const surface = await viewerSurface(canvasElement);
    await paintedPage(surface, 3);
    await expect(await within(surface).findByText("3 / 3")).toBeVisible();
  },
};
export const PdfPreview: Story = {
  args: { entry: "preview" },
  play: ({ canvasElement }) => pdfPreview(canvasElement, 1),
};
export const PdfPreviewNarrow: Story = {
  args: {
    entry: "preview",
    narrow: true,
    page: 3,
    commit: revision,
    installationName: "work-system-pdf",
  },
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    await pdfPreview(canvasElement, 3);
    const widget = canvas.getByRole("region", { name: "안내서.pdf" });
    await expect(widget).toHaveAttribute("data-header", "true");
    const more = within(widget).getByRole("button", { name: "More" });
    more.focus();
    await expect(more).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const host = within(canvasElement.ownerDocument.body);
    await expect(
      await host.findByRole("menuitem", { name: "Download" }),
    ).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    const open = within(widget).getByRole("button", { name: "Open" });
    open.focus();
    await expect(open).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onOpen).toHaveBeenLastCalledWith("split", {
      resourceUri: `ws-file://PRA/docs/${encodeURIComponent("안내서.pdf")}`,
      page: 3,
      ref: revision,
    });
  },
};
export const PdfAttachmentPreview: Story = {
  args: { entry: "preview", attachment: true },
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    await pdfPreview(canvasElement, 1);
    await userEvent.click(canvas.getByRole("button", { name: "안내서.pdf" }));
    await expect(args.onOpen).toHaveBeenLastCalledWith("default", {
      resourceUri: attachmentUris.pdf,
    });
  },
};

async function readyPlayer(
  surface: HTMLElement,
  format: "audio" | "video",
  oldUrl?: string,
) {
  return waitFor(
    () => {
      const player = surface.querySelector(format);
      if (!player || player.error)
        throw new Error(
          `Couldn't read ${format} metadata: ${player?.error?.message ?? "no player"}`,
        );
      const { seekable, duration } = player;
      if (
        player.readyState < player.HAVE_METADATA ||
        player.currentSrc !== player.src ||
        player.currentSrc === oldUrl ||
        !Number.isFinite(duration) ||
        duration <= 0 ||
        player.seeking ||
        !seekable.length ||
        !Number.isFinite(seekable.end(0)) ||
        seekable.end(0) <= seekable.start(0)
      ) {
        throw new Error(`Waiting for a finite, seekable ${format} source`);
      }
      return player;
    },
    { timeout: 8000 },
  );
}

function seekPosition(player: HTMLMediaElement) {
  const start = player.seekable.start(0);
  return (
    start + (Math.min(player.seekable.end(0), player.duration) - start) / 3
  );
}

async function expectReleasedPlayer(player: HTMLMediaElement) {
  await expect(player.isConnected).toBe(false);
  await expect(player).not.toHaveAttribute("src");
  // currentSrc can retain the last selected URL after the decoder has been unloaded.
  await waitFor(() =>
    expect({
      paused: player.paused,
      readyState: player.readyState,
      bufferedRanges: player.buffered.length,
    }).toEqual({
      paused: true,
      readyState: player.HAVE_NOTHING,
      bufferedRanges: 0,
    }),
  );
}

function ResourceGrantStory(props: ViewerStoryProps) {
  const initialPath = viewerSamples[props.format].path;
  const [commit, setCommit] = useState(props.commit);
  const [grant, setGrant] = useState<ViewerStoryProps["playback"]>({
    path: initialPath,
    version: 0,
  });
  const version = useRef(0);
  function issue(path: string) {
    setGrant({ path, version: ++version.current });
  }
  return (
    <div
      className={
        props.narrow ? "mx-auto w-full max-w-120" : "mx-auto w-full max-w-177.5"
      }
    >
      <div className="flex flex-wrap gap-2 p-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!grant}
          onClick={() => grant && issue(grant.path)}
        >
          {props.format === "pdf" ? "Refresh pages" : "Renew URL"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!grant}
          onClick={() =>
            issue(
              grant?.path === initialPath
                ? `archive/${initialPath}`
                : initialPath,
            )
          }
        >
          Switch file
        </Button>
        {props.format === "pdf" && (
          <Button
            size="sm"
            variant="outline"
            disabled={!grant}
            onClick={() => setCommit(commit ? undefined : revision)}
          >
            Switch revision
          </Button>
        )}
        {grant ? (
          <Button size="sm" variant="outline" onClick={() => setGrant(null)}>
            Revoke access
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => issue(initialPath)}
          >
            Restore access
          </Button>
        )}
        {grant && (
          <output className="my-auto text-xs text-muted-foreground">
            URL version {grant.version}
          </output>
        )}
      </div>
      <div hidden={!grant} inert={!grant}>
        <ViewerStory {...props} playback={grant} commit={commit} />
      </div>
      {!grant && (
        <p role="status" className="p-6 text-sm text-muted-foreground">
          Not found
        </p>
      )}
    </div>
  );
}

export const PdfSourceChanges: Story = {
  args: { format: "pdf", entry: "file", narrow: true, page: 2 },
  render: (args) => <ResourceGrantStory {...args} />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const surface = await viewerSurface(canvasElement);
    const pdf = within(surface);
    function scroller() {
      const element = surface.querySelector("[data-pdf-page]")?.parentElement;
      if (!element) throw new Error("Missing PDF scroller");
      return element;
    }
    async function scrollToLastPage() {
      const element = scroller();
      fireEvent.wheel(element, { deltaY: element.scrollHeight });
      element.scrollTop = element.scrollHeight;
      await expect(await pdf.findByText("3 / 3")).toBeVisible();
      return element.scrollTop;
    }
    await expect(await pdf.findByText("2 / 3")).toBeVisible();
    const position = await scrollToLastPage();
    await userEvent.click(
      canvas.getByRole("button", { name: "Refresh pages" }),
    );
    await expect(pdf.getByText("3 / 3")).toBeVisible();
    await expect(scroller().scrollTop).toBe(position);
    await userEvent.click(canvas.getByRole("button", { name: "Switch file" }));
    await expect(await pdf.findByText("2 / 3")).toBeVisible();
    await scrollToLastPage();
    await userEvent.click(
      canvas.getByRole("button", { name: "Switch revision" }),
    );
    await expect(await pdf.findByText("2 / 3")).toBeVisible();
  },
};

async function exercisePlaybackGrant({
  args,
  canvas,
  canvasElement,
}: Parameters<NonNullable<Story["play"]>>[0]) {
  const format = args.format;
  if (format !== "audio" && format !== "video")
    throw new Error("Expected a playable resource");
  const surface = await viewerSurface(canvasElement);
  const player = await readyPlayer(surface, format);
  const renew = canvas.getByRole("button", { name: "Renew URL" });
  const revoke = canvas.getByRole("button", { name: "Revoke access" });
  const initialVolume = player.volume;
  const initialMute = player.muted;
  const position = seekPosition(player);
  const initialUrl = player.currentSrc;
  const unexpectedPlay = fn();
  function measurePlayer() {
    const frame = surface.getBoundingClientRect();
    const { left, top, width, height } = player.getBoundingClientRect();
    return {
      centerOffsetX: left - frame.left + (width - frame.width) / 2,
      centerOffsetY: top - frame.top + (height - frame.height) / 2,
      width,
      height,
    };
  }
  // Commit both renewals before metadata arrives; the second one must keep the original playhead.
  const trigger = (button: HTMLElement) =>
    flushSync(() => {
      fireEvent.click(button);
    });
  try {
    await expect(player.paused).toBe(true);
    player.muted = true;
    player.volume = 0.35;
    player.playbackRate = 0.5;
    player.currentTime = position;
    await waitFor(() => expect(player.seeking).toBe(false));
    const beforeRenewal = measurePlayer();
    trigger(renew);
    trigger(renew);
    await expect(await readyPlayer(surface, format, initialUrl)).toBe(player);
    await expect(player.currentTime).toBeCloseTo(position, 1);
    await expect(player.paused).toBe(true);
    await expect(player.volume).toBeCloseTo(0.35);
    await expect(player.muted).toBe(true);
    await expect(player.playbackRate).toBe(0.5);
    const afterRenewal = measurePlayer();
    await expect(afterRenewal.centerOffsetX).toBeCloseTo(
      beforeRenewal.centerOffsetX,
      1,
    );
    await expect(afterRenewal.centerOffsetY).toBeCloseTo(
      beforeRenewal.centerOffsetY,
      1,
    );
    await expect(afterRenewal.width).toBe(beforeRenewal.width);
    await expect(afterRenewal.height).toBe(beforeRenewal.height);

    // A late event from the previous URL must never restart a revoked or switched resource.
    const lastSelectedUrl = player.currentSrc;
    trigger(renew);
    const revokedUrl = player.src;
    trigger(revoke);
    await expect(surface.querySelector(format)).toBeNull();
    player.addEventListener("play", unexpectedPlay);
    fireEvent.loadedMetadata(player);
    await expectReleasedPlayer(player);
    trigger(canvas.getByRole("button", { name: "Restore access" }));
    const restored = await readyPlayer(surface, format, revokedUrl);
    await expect(restored).not.toBe(player);
    await expect(restored.currentSrc).not.toBe(lastSelectedUrl);
    const path = viewerSamples[format].path;
    await expect(
      new URL(restored.currentSrc).searchParams.get("storyFile"),
    ).toBe(path);
    await expect(restored.paused).toBe(true);
    await expect(restored.currentTime).toBe(0);
    await expect(restored.volume).toBe(initialVolume);
    await expect(restored.muted).toBe(initialMute);
    restored.muted = true;
    restored.volume = 0.35;
    restored.currentTime = position;
    const restoredUrl = restored.currentSrc;
    await waitFor(() => expect(restored.seeking).toBe(false));
    trigger(canvas.getByRole("button", { name: "Switch file" }));
    fireEvent.loadedMetadata(restored);
    const next = await readyPlayer(surface, format, restoredUrl);
    await expectReleasedPlayer(restored);
    await expect(unexpectedPlay).not.toHaveBeenCalled();
    await expect(next).not.toBe(restored);
    await expect(new URL(next.currentSrc).searchParams.get("storyFile")).toBe(
      `archive/${path}`,
    );
    await expect(next.paused).toBe(true);
    await expect(next.currentTime).toBe(0);
    await expect(next.volume).toBe(initialVolume);
    await expect(next.muted).toBe(initialMute);
    // Leave the original file at rest for a reviewer to play using its native controls.
    const nextUrl = next.currentSrc;
    trigger(canvas.getByRole("button", { name: "Switch file" }));
    await readyPlayer(surface, format, nextUrl);
  } finally {
    player.removeEventListener("play", unexpectedPlay);
    surface.querySelector(format)?.pause();
  }
}

async function checkPlayer(root: HTMLElement, format: "audio" | "video") {
  const surface = await viewerSurface(root);
  const player = await readyPlayer(surface, format);
  await expect(player.controls).toBe(true);
  await expect(player.autoplay).toBe(false);
  await expect(player.paused).toBe(true);
  await expect(player.clientWidth).toBeGreaterThan(0);
  await expect(player.clientWidth).toBeLessThanOrEqual(surface.clientWidth);
  const { volume } = player;
  try {
    player.volume = 0.5;
    await expect(player.volume).toBe(0.5);
    const position = seekPosition(player);
    player.currentTime = position;
    await waitFor(() => expect(player.seeking).toBe(false), { timeout: 5000 });
    await expect(player.currentTime).toBeCloseTo(position, 1);
    await expect(player.paused).toBe(true);
  } finally {
    player.currentTime = 0;
    player.volume = volume;
  }
}

export const AudioFile: Story = {
  args: { format: "audio" },
  play: ({ canvasElement }) => checkPlayer(canvasElement, "audio"),
};
export const AudioFileNarrow: Story = {
  ...AudioFile,
  args: { format: "audio", narrow: true },
};
export const AudioPreview: Story = {
  args: { format: "audio", entry: "preview" },
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    await checkPlayer(canvasElement, "audio");
    const widget = canvas.getByRole("region", { name: "설명.ogg" });
    await expect(widget).toHaveAttribute("data-header", "false");
    const more = within(widget).getByRole("button", { name: "More" });
    more.focus();
    await expect(more).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const host = within(canvasElement.ownerDocument.body);
    const menu = await host.findByRole("menu");
    await expect(within(menu).getByText("Media")).toBeVisible();
    await expect(
      within(menu).getByRole("menuitem", { name: "Download" }),
    ).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    const open = within(widget).getByRole("button", { name: "Open" });
    open.focus();
    await expect(open).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onOpen).toHaveBeenLastCalledWith("split", {
      resourceUri: `ws-file://PRA/docs/assets/${encodeURIComponent("설명.ogg")}`,
    });
  },
};
export const AudioPreviewNarrow: Story = {
  ...AudioPreview,
  args: { ...AudioPreview.args, narrow: true },
};
export const ImageFile: Story = { args: { format: "image" } };
export const ImagePreview: Story = {
  args: { format: "image", entry: "preview" },
};
export const VideoFile: Story = {
  args: { format: "video" },
  play: ({ canvasElement }) => checkPlayer(canvasElement, "video"),
};
export const VideoPreview: Story = {
  ...VideoFile,
  args: { format: "video", entry: "preview" },
};
export const AudioRenewal480: Story = {
  args: { format: "audio", entry: "preview", narrow: true },
  render: (args) => <ResourceGrantStory {...args} />,
  play: exercisePlaybackGrant,
};
export const VideoRenewal710: Story = {
  ...AudioRenewal480,
  args: { format: "video", entry: "file" },
};
function attachmentFile(format: "pdf" | "audio"): Story {
  return {
    args: {
      format,
      entry: "file",
      attachment: true,
      narrow: true,
      onDownload: fn(),
    },
    play: async ({ args, canvas, canvasElement, userEvent }) => {
      const surface = await viewerSurface(canvasElement);
      if (format === "pdf") await paintedPage(surface, 1);
      else
        await expect((await readyPlayer(surface, "audio")).paused).toBe(true);
      await expect(
        canvas.queryByRole("button", { name: /Comments|Connect/ }),
      ).toBeNull();
      const nav = canvas.getByRole("navigation", { name: "Breadcrumb" });
      const project = within(nav)
        .getByText(projectA.name)
        .getBoundingClientRect();
      const channel = within(nav).getByText("general").getBoundingClientRect();
      const first = nav.querySelector(":scope > svg");
      if (!first) throw new Error("Missing attachment path separator");
      const separator = first.getBoundingClientRect();
      await expect(separator.left - project.right).toBeCloseTo(
        channel.left - separator.right,
        0,
      );
      await expect(
        canvas.getByRole("button", { name: "Download" }),
      ).toBeVisible();
      await userEvent.click(canvas.getByRole("button", { name: "More" }));
      const menu = within(
        await within(canvasElement.ownerDocument.body).findByRole("menu"),
      );
      await expect(
        menu.getByRole("menuitem", { name: "Add to project…" }),
      ).toBeVisible();
      await expect(
        menu.getByRole("menuitem", { name: "Open thread" }),
      ).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await userEvent.click(canvas.getByRole("button", { name: "Download" }));
      await expect(args.onDownload).toHaveBeenCalledWith(
        attachmentUris[format],
      );
    },
  };
}

export const PdfAttachmentFile = attachmentFile("pdf");
export const AudioAttachmentFile = attachmentFile("audio");

export const FileError: Story = {
  args: { state: "error" },
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    await expect(canvas.getByText("Couldn't open PDF")).toBeVisible();
    await expect(canvasElement.querySelector("iframe")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(args.onRetry).toHaveBeenCalled();
  },
};
export const PreviewError: Story = {
  args: { format: "audio", entry: "preview", state: "error" },
};

function ReadErrorStory(props: ViewerStoryProps) {
  const [stage, setStage] = useState<
    "ready" | "unreadable" | "checking" | "error"
  >("ready");
  // Use real, same-origin bytes of the wrong format to exercise the native decoder.
  const brokenUrl =
    props.format === "image" ? viewerSamples.audio.src : viewerSamples.pdf.src;
  const readUrl =
    stage === "ready" ? viewerSamples[props.format].src : brokenUrl;
  return (
    <>
      <div className="flex flex-wrap gap-2 p-2">
        <Button
          size="sm"
          variant="outline"
          disabled={stage !== "ready"}
          onClick={() => setStage("unreadable")}
        >
          Use unreadable URL
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={stage !== "checking"}
          onClick={() => setStage("error")}
        >
          Confirm read error
        </Button>
      </div>
      <ViewerStory
        {...props}
        state={stage === "error" ? "error" : "ready"}
        readUrl={readUrl}
        onReadError={(failure) => {
          props.onReadError?.(failure);
          if (failure.src === readUrl)
            setStage((current) =>
              current === "unreadable" ? "checking" : current,
            );
        }}
        onRetry={() => {
          props.onRetry();
          setStage("ready");
        }}
      />
    </>
  );
}

export const FileReadError: Story = {
  args: { format: "audio", entry: "file", onReadError: fn() },
  render: (args) => <ReadErrorStory {...args} />,
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    const surface = await viewerSurface(canvasElement);
    const element =
      args.format === "image"
        ? surface.querySelector("img")
        : await readyPlayer(surface, "audio");
    if (!element) throw new Error("Missing the package's image");
    if ("decode" in element) await element.decode();
    const widget = args.entry === "preview";
    const host = canvasElement.querySelector(
      widget ? '[data-slot="plugin-widget"]' : '[data-slot="plugin-view"]',
    );
    const confirm = canvas.getByRole("button", { name: "Confirm read error" });
    // A queued error event for an earlier URL must not turn a healthy resource into a host error.
    fireEvent.error(element);
    await expect(args.onReadError).not.toHaveBeenCalled();
    await expect(confirm).toBeDisabled();
    await userEvent.click(
      canvas.getByRole("button", { name: "Use unreadable URL" }),
    );
    await waitFor(() => expect(confirm).toBeEnabled(), { timeout: 8000 });
    if ("naturalWidth" in element) await expect(element.naturalWidth).toBe(0);
    else await expect(element.error).not.toBeNull();
    const path = viewerSamples[args.format].path
      .split("/")
      .map(encodeURIComponent)
      .join("/");
    await expect(args.onReadError).toHaveBeenCalledWith({
      sourceId: JSON.stringify([
        `ws-file://${projectA.key}/${path}`,
        projectA.source,
        null,
      ]),
      src: element.src,
    });
    await expect(host).toHaveAttribute("data-state", "ready");
    await userEvent.click(confirm);
    await expect(
      await canvas.findByText(
        widget ? "Couldn't load Media." : "Couldn't open Media",
      ),
    ).toBeVisible();
    await expect(
      canvasElement.querySelector('[data-slot="plugin-story-iframe"]'),
    ).toBeNull();
    await expect(
      canvas.getByRole("button", { name: "Try again" }),
    ).toBeEnabled();
    await expect(args.onReadError).toHaveBeenCalledTimes(1);
  },
};
export const PreviewReadError: Story = {
  ...FileReadError,
  args: { format: "image", entry: "preview", narrow: true, onReadError: fn() },
};
