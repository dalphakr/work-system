import type { Meta, StoryObj } from "@storybook/react-vite";
import { fileExtensionOf } from "@work-system/ui/patterns/files/file-format";
import {
  diagramSrc,
  projectA,
  projectB,
} from "@work-system/ui/patterns/files/files.fixtures";
import {
  markdownPlugin,
  mediaPlugin,
  pdfPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginTabHeader } from "@work-system/ui/patterns/plugin/plugin-tab-header";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { FileSpreadsheetIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { expect, fireEvent, fn, waitFor, within } from "storybook/test";
import sketchSrc from "../../patterns/composer/sample-sketch.svg";
import { viewerSamples } from "./builtin-views.fixtures";
import {
  createPluginListFile,
  createProjectSourceGrant,
} from "./plugin-files.fixtures";
import {
  type PluginFileSource,
  type PluginFilesContent,
  type PluginFilesQuery,
  type PluginFilesQueryResult,
  PluginFilesScreen,
  type PluginFilesScreenProps,
  type PluginListFile,
} from "./plugin-files-screen";

function staticThumbnail(
  url: string,
): NonNullable<PluginListFile["thumbnail"]> {
  return { url, renew: async () => null };
}

const visibleSources = [
  createProjectSourceGrant(projectA),
  createProjectSourceGrant(projectB),
];
function ready(
  files: readonly PluginListFile[],
  sources: readonly PluginFileSource[] = visibleSources,
): Extract<PluginFilesContent, { state: "ready" }> {
  const byExtension = new Map<string, PluginListFile[]>();
  for (const row of files) {
    const extension = fileExtensionOf(row.path);
    const items = byExtension.get(extension) ?? [];
    items.push(row);
    byExtension.set(extension, items);
  }
  return {
    state: "ready",
    queries: Array.from(byExtension, ([extension, items]) => ({
      extension,
      sources,
      state: "ready",
      items,
    })),
  };
}

const formatDocument = createPluginListFile(
  projectA,
  "docs/형식.md",
  "2026-11-26T04:15:00Z",
);
const markdownFiles = [
  createPluginListFile(projectA, "docs/일정.md", "2026-11-26T03:00:00Z"),
  createPluginListFile(projectB, "README.md", "2026-11-27T06:00:00Z"),
  createPluginListFile(projectB, "docs/안내.md", "2026-11-26T09:40:00Z"),
  formatDocument,
  createPluginListFile(projectA, "docs/안내.md", "2026-11-27T09:40:00Z"),
];

const logoSrc = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path d="M8 8h10v10H8zM22 8h10v10H22zM8 22h10v10H8z"/><circle cx="27" cy="27" r="5"/></svg>',
)}`;
const introVideo = createPluginListFile(
  projectA,
  viewerSamples.video.path,
  "2026-11-25T04:10:00Z",
);
const recording = createPluginListFile(
  projectA,
  viewerSamples.audio.path,
  "2026-11-26T05:15:00Z",
);
const flow = createPluginListFile(
  projectA,
  viewerSamples.image.path,
  "2026-11-27T08:30:00Z",
  staticThumbnail(viewerSamples.image.src),
);
const otherFlow = createPluginListFile(
  projectB,
  flow.path,
  flow.modifiedAt,
  staticThumbnail(sketchSrc),
);
const mediaFiles = [
  introVideo,
  recording,
  flow,
  otherFlow,
  createPluginListFile(
    projectA,
    "docs/assets/logo.svg",
    "2026-11-26T10:00:00Z",
    staticThumbnail(logoSrc),
  ),
  createPluginListFile(
    projectA,
    "docs/assets/small.png",
    "2026-11-26T10:05:00Z",
    staticThumbnail(sketchSrc),
  ),
];
const guide = createPluginListFile(
  projectA,
  viewerSamples.pdf.path,
  "2026-11-27T10:15:00Z",
);
const pdfFiles = [
  createPluginListFile(projectA, "docs/변경 내역.pdf", "2026-11-25T03:15:00Z"),
  createPluginListFile(projectB, "자료/검토 기록.pdf", "2026-11-26T07:30:00Z"),
  guide,
  createPluginListFile(projectB, guide.path, "2026-11-26T10:15:00Z"),
];
const plugins = {
  markdown: markdownPlugin,
  media: mediaPlugin,
  pdf: pdfPlugin,
  document: {
    name: "gridcraft",
    displayName: "GridCraft",
    icon: <FileSpreadsheetIcon />,
  } satisfies PluginIdentity,
};

const openCustomApps = fn();

function FilesPreview(props: PluginFilesScreenProps) {
  const [query, setQuery] = useState(props.query);
  const [pinned, setPinned] = useState(false);
  const plugin = plugins[props.kind];
  const header = (
    <PluginTabHeader
      layout={props.narrow ? "narrow" : "wide"}
      plugin={plugin}
      onOpenParent={openCustomApps}
      pinned={pinned}
      onPinnedChange={setPinned}
    />
  );
  const screen = (
    <PluginFilesScreen
      {...props}
      header={props.narrow ? undefined : header}
      query={query}
      onQueryChange={(value) => {
        setQuery(value);
        props.onQueryChange(value);
      }}
    />
  );
  if (props.narrow) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted">
        <FloatingTabDialog title={plugin.displayName} header={header}>
          {screen}
        </FloatingTabDialog>
      </div>
    );
  }
  return (
    <div className="mx-auto h-screen w-full max-w-356">
      <TabFrame>{screen}</TabFrame>
    </div>
  );
}

const meta = {
  title: "Screens/Plugin/Plugin files",
  component: PluginFilesScreen,
  parameters: { layout: "fullscreen" },
  args: {
    kind: "markdown",
    narrow: false,
    content: ready(markdownFiles),
    query: "",
    onQueryChange: fn(),
    onOpenFile: fn(),
    onFileContextMenu: fn(),
  },
  render: (args) => <FilesPreview key={args.query} {...args} />,
} satisfies Meta<typeof PluginFilesScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Acceptance 1.16: A sees both projects and opens 형식.md by its name. */
export const MarkdownWide: Story = {
  play: async ({ args, canvas, userEvent }) => {
    const project = canvas.getByRole("region", { name: "Project A" });
    await expect(
      within(project)
        .getAllByRole("link")
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual(["안내.md", "형식.md", "일정.md"]);
    await expect(
      canvas.getByRole("heading", { name: "Project B" }),
    ).toBeVisible();
    const input = canvas.getByRole("searchbox", { name: "Search by name" });
    await userEvent.type(input, "형식");
    await expect(canvas.getAllByRole("link")).toHaveLength(1);
    await expect(
      canvas.queryByRole("heading", { name: "Project B" }),
    ).not.toBeInTheDocument();
    const link = canvas.getByRole("link", { name: "형식.md" });
    await userEvent.click(link);
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      target: formatDocument.location,
      element: "fileRow",
      gesture: "click",
    });
    fireEvent.contextMenu(link, { clientX: 80, clientY: 96 });
    await expect(args.onFileContextMenu).toHaveBeenLastCalledWith({
      target: formatDocument.location,
      element: "fileRow",
      x: 80,
      y: 96,
    });
    await userEvent.clear(input);
  },
};

/** C's CF-19 response excludes Project B, including its name. */
export const MarkdownNarrow: Story = {
  args: {
    narrow: true,
    content: ready(markdownFiles, [createProjectSourceGrant(projectA)]),
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.queryByText("Project B")).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Custom Apps" }));
    await expect(openCustomApps).toHaveBeenCalled();
    const more = canvas.getByRole("button", { name: "More" });
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(more);
    await userEvent.click(
      await page.findByRole("menuitem", { name: "Pin to app list" }),
    );
    await userEvent.click(more);
    await userEvent.click(
      await page.findByRole("menuitem", { name: "Unpin from app list" }),
    );
    await userEvent.click(more);
    await waitFor(() =>
      expect(
        page.getByRole("menuitem", { name: "Pin to app list" }),
      ).toBeVisible(),
    );
    await userEvent.keyboard("{Escape}");
    const input = canvas.getByRole("searchbox");
    await userEvent.type(input, "docs");
    await expect(canvas.getByText('No files match "docs"')).toBeVisible();
    await userEvent.clear(input);
  },
};

export const MediaWide: Story = {
  args: { kind: "media", content: ready([...mediaFiles, guide]) },
  play: async ({ args, canvas, userEvent }) => {
    const project = within(canvas.getByRole("region", { name: "Project A" }));
    await expect(
      project.getAllByRole("link").map((row) => row.getAttribute("aria-label")),
    ).toEqual([
      flow.name,
      "small.png",
      "logo.svg",
      recording.name,
      introVideo.name,
    ]);
    const thumbnail = within(
      project.getByRole("link", { name: "flow.png" }),
    ).getByRole("presentation");
    await expect(thumbnail).toHaveStyle({ width: "40px", height: "40px" });
    await userEvent.click(project.getByRole("link", { name: flow.name }));
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      target: flow.location,
      element: "fileRow",
      gesture: "click",
    });
    const remote = within(canvas.getByRole("region", { name: projectB.name }));
    await userEvent.click(remote.getByRole("link", { name: otherFlow.name }));
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      target: otherFlow.location,
      element: "fileRow",
      gesture: "click",
    });
    await expect(
      canvas.getByRole("link", { name: recording.name }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("link", { name: guide.name }),
    ).not.toBeInTheDocument();
  },
};

/** Acceptance 2.9 and PB-11 in a 480px floating tab. */
export const MediaNarrow: Story = {
  args: { ...MediaWide.args, narrow: true },
  play: async ({ args, canvas, userEvent }) => {
    const input = canvas.getByRole("searchbox");
    await userEvent.type(input, "INTRO");
    await expect(canvas.getAllByRole("link")).toHaveLength(1);
    const row = canvas.getByRole("link", { name: "intro.mp4" });
    const target = { target: introVideo.location, element: "fileRow" };
    await userEvent.tab();
    await expect(row).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      ...target,
      gesture: "keyboard",
    });
    await userEvent.keyboard("{Meta>}");
    await userEvent.click(row);
    await userEvent.keyboard("{/Meta}");
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      ...target,
      gesture: "modifierClick",
    });
    await userEvent.pointer({ keys: "[MouseMiddle]", target: row });
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      ...target,
      gesture: "middleClick",
    });
    await userEvent.pointer({ keys: "[MouseLeft>]", target: row });
    await waitFor(() =>
      expect(args.onOpenFile).toHaveBeenLastCalledWith({
        ...target,
        gesture: "longPress",
      }),
    );
    await userEvent.pointer({ keys: "[/MouseLeft]", target: row });
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      ...target,
      gesture: "longPress",
    });
    await userEvent.clear(input);
  },
};

export const Loading: Story = {
  args: { query: "안내", content: { state: "loading" } },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("searchbox")).toBeEnabled();
    await expect(canvas.getByRole("searchbox")).toHaveValue("안내");
    await expect(
      canvasElement.querySelectorAll('[data-slot="plugin-file-loading-row"]'),
    ).toHaveLength(6);
  },
};

function emptyResults(...extensions: string[]): PluginFilesContent {
  return {
    state: "ready",
    queries: extensions.map((extension) => ({
      state: "ready",
      extension,
      sources: visibleSources,
      items: [],
    })),
  };
}

export const MarkdownEmpty: Story = {
  args: { content: emptyResults("md", "markdown") },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No Markdown files yet")).toBeVisible();
  },
};
export const MediaEmpty: Story = {
  args: { kind: "media", content: emptyResults("png", "mp4", "ogg") },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No media files yet")).toBeVisible();
  },
};
export const MediaAudioSearch: Story = {
  args: { ...MediaWide.args, query: "설명" },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getAllByRole("link")).toHaveLength(1);
    const row = canvas.getByRole("link", { name: recording.name });
    await userEvent.click(row);
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      target: recording.location,
      element: "fileRow",
      gesture: "click",
    });
  },
};

export const PdfWide: Story = {
  args: { kind: "pdf", content: ready([...pdfFiles, recording]) },
  play: async ({ canvas }) => {
    const project = within(canvas.getByRole("region", { name: "Project A" }));
    await expect(
      project.getAllByRole("link").map((row) => row.getAttribute("aria-label")),
    ).toEqual([guide.name, "변경 내역.pdf"]);
    await expect(
      canvas.getByRole("heading", { name: "Project B" }),
    ).toBeVisible();
    await expect(
      canvas.getAllByRole("link", { name: guide.name }),
    ).toHaveLength(2);
    await expect(
      canvas.queryByRole("link", { name: recording.name }),
    ).not.toBeInTheDocument();
  },
};

export const PdfNarrow: Story = {
  args: {
    ...PdfWide.args,
    narrow: true,
    content: ready(pdfFiles, [createProjectSourceGrant(projectA)]),
  },
  play: async ({ args, canvas, userEvent }) => {
    const input = canvas.getByRole("searchbox");
    await expect(canvas.queryByText(projectB.name)).not.toBeInTheDocument();
    await userEvent.type(input, "안내서");
    await expect(canvas.getAllByRole("link")).toHaveLength(1);
    const row = canvas.getByRole("link", { name: guide.name });
    await expect(row).toHaveAttribute("href", guide.resourceUri);
    await expect(row).toHaveAttribute(
      "data-work-system-location",
      JSON.stringify(guide.location),
    );
    await userEvent.click(row);
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      target: guide.location,
      element: "fileRow",
      gesture: "click",
    });
    await userEvent.clear(input);
  },
};
export const PdfEmpty: Story = {
  args: { kind: "pdf", content: emptyResults("pdf") },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No PDF files yet")).toBeVisible();
  },
};

const budget = createPluginListFile(
  projectA,
  "finance/2026 예산.xlsx",
  "2026-11-27T09:00:00Z",
);
const workbooks = [
  budget,
  createPluginListFile(projectA, "data/legacy.xls", "2026-11-24T02:00:00Z"),
  createPluginListFile(projectB, "data/export.csv", "2026-11-27T01:00:00Z"),
];
/** A plugin with its own file types lists every extension it asked for. */
export const DocumentWide: Story = {
  args: { kind: "document", content: ready(workbooks) },
  play: async ({ args, canvas, userEvent }) => {
    const project = within(canvas.getByRole("region", { name: "Project A" }));
    await expect(
      project.getAllByRole("link").map((row) => row.getAttribute("aria-label")),
    ).toEqual([budget.name, "legacy.xls"]);
    await expect(
      canvas.getByRole("link", { name: "export.csv" }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("link", { name: budget.name }));
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      target: budget.location,
      element: "fileRow",
      gesture: "click",
    });
  },
};
export const DocumentEmpty: Story = {
  args: {
    kind: "document",
    emptyTitle: "No spreadsheets yet",
    content: emptyResults("xlsx", "csv"),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No spreadsheets yet")).toBeVisible();
  },
};
export const NoResults: Story = {
  args: { query: "dashboard" },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('No files match "dashboard"')).toBeVisible();
  },
};

const handbook = createPluginListFile(
  projectB,
  "docs/Handbook.markdown",
  "2026-11-26T08:00:00Z",
);

function FailedRequests({
  partial,
  retry,
  ...props
}: PluginFilesScreenProps & {
  partial: boolean;
  retry: (query: PluginFilesQuery) => void;
}) {
  const [recovered, setRecovered] = useState<string[]>(partial ? ["md"] : []);
  const queries = [formatDocument, handbook].map(
    (row): PluginFilesQueryResult => {
      const extension = fileExtensionOf(row.path);
      if (recovered.includes(extension))
        return {
          extension,
          sources: visibleSources,
          state: "ready",
          items: [row],
        };
      return {
        extension,
        sources: visibleSources,
        state: "error",
        onRetry: (request) => {
          retry(request);
          setRecovered((previous) => [...previous, request.extension]);
        },
      };
    },
  );
  return <FilesPreview {...props} content={{ state: "ready", queries }} />;
}

function lookupFailure(partial: boolean): Story {
  return {
    render: (args) => (
      <FailedRequests {...args} partial={partial} retry={fn()} />
    ),
    play: async ({ mount, args, userEvent }) => {
      const retry = fn<(query: PluginFilesQuery) => void>();
      const canvas = await mount(
        <FailedRequests {...args} partial={partial} retry={retry} />,
      );
      const alert = within(canvas.getByRole("alert"));
      await expect(
        alert.getByText(
          partial ? "Couldn't load some files" : "Couldn't load files",
        ),
      ).toBeVisible();
      await expect(alert.queryByText(/Project [AB]/)).not.toBeInTheDocument();
      await expect(canvas.queryAllByRole("link")).toHaveLength(partial ? 1 : 0);
      const initialRow = canvas.queryByRole("link", {
        name: formatDocument.name,
      });
      await userEvent.click(alert.getByRole("button", { name: "Try again" }));
      await waitFor(() =>
        expect(canvas.queryByRole("alert")).not.toBeInTheDocument(),
      );
      await expect(retry.mock.calls.map(([query]) => query)).toEqual(
        (partial ? ["markdown"] : ["md", "markdown"]).map((extension) => ({
          extension,
          kind: "file",
        })),
      );
      await expect(
        canvas.getByRole("link", { name: handbook.name }),
      ).toBeVisible();
      const recovered = canvas.getByRole("link", { name: formatDocument.name });
      await expect(recovered).toBeVisible();
      if (partial) await expect(recovered).toBe(initialRow);
    },
  };
}

export const ErrorWithRetry: Story = lookupFailure(false);
export const PartialFailure: Story = lookupFailure(true);

export const AllExtensionsFailed: Story = { render: ErrorWithRetry.render };
export const SomeExtensionsFailed: Story = { render: PartialFailure.render };

const newDiagramUrl = diagramSrc.replace(";utf8,", ";charset=utf-8,");

function deferred<T>() {
  let resolve = (_value: T) => {};
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

export const ThumbnailRetry: Story = {
  args: { kind: "media", narrow: true, content: ready([flow, otherFlow]) },
  play: async ({ mount, args, userEvent }) => {
    const fresh = deferred<string>();
    const renew = fn<NonNullable<PluginListFile["thumbnail"]>["renew"]>()
      .mockRejectedValueOnce(new Error("Preview unavailable"))
      .mockResolvedValueOnce(diagramSrc)
      .mockReturnValueOnce(fresh.promise);
    const onOpenFile = fn();
    const canvas = await mount(
      <FilesPreview
        {...args}
        onOpenFile={onOpenFile}
        content={ready([
          { ...flow, thumbnail: { url: diagramSrc, renew } },
          otherFlow,
        ])}
      />,
    );
    const project = within(canvas.getByRole("region", { name: projectA.name }));
    const other = within(canvas.getByRole("region", { name: projectB.name }));
    const link = project.getByRole("link", { name: flow.name });
    const otherImage = other.getByRole("presentation");
    fireEvent.error(within(link).getByRole("presentation"));
    const retry = await project.findByRole("button", { name: "Try again" });
    await expect(retry).toHaveAccessibleDescription(
      "Couldn't load the preview.",
    );
    await expect(link.querySelector("img")).toBeNull();
    await expect(link.querySelector("svg")).toBeInTheDocument();
    await expect(other.queryByRole("button")).not.toBeInTheDocument();
    for (const calls of [1, 2]) {
      await userEvent.click(retry);
      await waitFor(() => expect(renew).toHaveBeenCalledTimes(calls));
      await waitFor(() => expect(retry).toBeEnabled());
      await expect(link.querySelector("img")).toBeNull();
    }
    await userEvent.click(retry);
    await waitFor(() => expect(retry).toBeDisabled());
    fireEvent.click(retry);
    await expect(renew).toHaveBeenCalledTimes(3);
    for (const [resourceUri, signal] of renew.mock.calls) {
      await expect(resourceUri).toBe(flow.resourceUri);
      await expect(signal.aborted).toBe(false);
    }
    fresh.resolve(newDiagramUrl);
    await waitFor(() =>
      expect(within(link).getByRole("presentation")).toHaveAttribute(
        "src",
        newDiagramUrl,
      ),
    );
    await expect(
      project.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
    await expect(other.getByRole("presentation")).toBe(otherImage);
    await expect(onOpenFile).not.toHaveBeenCalled();
  },
};

export const ThumbnailUnavailable: Story = {
  args: {
    ...ThumbnailRetry.args,
    content: ready([
      {
        ...flow,
        thumbnail: {
          url: null,
          renew: async (resourceUri, signal) => {
            if (signal.aborted || resourceUri !== flow.resourceUri) return null;
            const url = new URL(viewerSamples.image.src);
            url.searchParams.set("preview", String(Date.now()));
            return url.href;
          },
        },
      },
      otherFlow,
    ]),
  },
};

function MediaRefresh({
  sources,
  initial,
  refresh,
  ...props
}: PluginFilesScreenProps & {
  sources: readonly PluginFileSource[];
  initial: readonly PluginListFile[];
  refresh: Promise<readonly PluginListFile[]>;
}) {
  const [rows, setRows] = useState(initial);
  useEffect(() => {
    let mounted = true;
    void refresh.then((items) => {
      if (mounted) setRows(items);
    });
    return () => {
      mounted = false;
    };
  }, [refresh]);
  return <FilesPreview {...props} content={ready(rows, sources)} />;
}

export const AccessRevoked: Story = {
  args: { kind: "media", content: ready([flow, otherFlow]) },
  play: async ({ mount, args, userEvent }) => {
    const local = new AbortController();
    const remote = new AbortController();
    const sources = [
      createProjectSourceGrant(projectA, local.signal),
      createProjectSourceGrant(projectB, remote.signal),
    ];
    const fresh = deferred<string>();
    const refresh = deferred<readonly PluginListFile[]>();
    const renew = fn<NonNullable<PluginListFile["thumbnail"]>["renew"]>(
      () => fresh.promise,
    );
    const onOpenFile = fn();
    const onFileContextMenu = fn();
    const privateImage = createPluginListFile(
      projectB,
      "assets/private.png",
      flow.modifiedAt,
      staticThumbnail(logoSrc),
    );
    const newImage = createPluginListFile(
      projectA,
      "assets/later.png",
      flow.modifiedAt,
      staticThumbnail(sketchSrc),
    );
    const canvas = await mount(
      <MediaRefresh
        {...args}
        onOpenFile={onOpenFile}
        onFileContextMenu={onFileContextMenu}
        sources={sources}
        refresh={refresh.promise}
        initial={[
          privateImage,
          { ...otherFlow, thumbnail: { url: null, renew } },
          flow,
        ]}
      />,
    );
    const input = canvas.getByRole("searchbox");
    await userEvent.type(input, ".png");
    const project = within(canvas.getByRole("region", { name: projectB.name }));
    const thumbnail = project.getByRole("presentation");
    const stale = project.getByRole("link", { name: otherFlow.name });
    const remaining = within(
      canvas.getByRole("region", { name: projectA.name }),
    );
    const kept = remaining.getByRole("link", { name: flow.name });
    await userEvent.click(project.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(renew).toHaveBeenCalledOnce());
    const signal = renew.mock.calls[0]?.[1];
    remote.abort();
    fireEvent.click(stale);
    fireEvent.contextMenu(stale);
    await waitFor(() =>
      expect(canvas.queryByText(projectB.name)).not.toBeInTheDocument(),
    );
    await expect(thumbnail).not.toBeInTheDocument();
    await expect(signal?.aborted).toBe(true);
    await expect(stale).not.toBeInTheDocument();
    await expect(onOpenFile).not.toHaveBeenCalled();
    await expect(onFileContextMenu).not.toHaveBeenCalled();
    await expect(canvas.getByRole("link", { name: flow.name })).toBe(kept);
    await expect(input).toHaveValue(".png");
    fresh.resolve(newDiagramUrl);
    refresh.resolve([privateImage, otherFlow, flow, newImage]);
    await waitFor(() =>
      expect(canvas.getByRole("link", { name: newImage.name })).toBeVisible(),
    );
    await expect(canvas.queryByText(projectB.name)).not.toBeInTheDocument();
    await expect(canvas.queryByText(privateImage.path)).not.toBeInTheDocument();
    await expect(canvas.getByRole("link", { name: flow.name })).toBe(kept);
    await expect(
      remaining
        .getAllByRole("presentation")
        .map((img) => img.getAttribute("src")),
    ).toEqual([sketchSrc, viewerSamples.image.src]);
    local.abort();
    await waitFor(() =>
      expect(canvas.getByText("No media files yet")).toBeVisible(),
    );
    await expect(input).toHaveValue(".png");
    await expect(canvas.queryByText(projectA.name)).not.toBeInTheDocument();
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    await expect(canvas.queryAllByRole("link")).toHaveLength(0);
  },
};

const firstPlan = createPluginListFile(
  projectA,
  "docs/a/plan.md",
  formatDocument.modifiedAt,
);
const lastPlan = createPluginListFile(
  projectA,
  "docs/z/plan.md",
  formatDocument.modifiedAt,
);
const remotePlan = createPluginListFile(
  projectB,
  firstPlan.path,
  firstPlan.modifiedAt,
);

export const FileSources: Story = {
  args: {
    content: ready([
      lastPlan,
      createPluginListFile(
        { ...projectA, source: "remote" },
        "deleted.md",
        firstPlan.modifiedAt,
      ),
      { ...firstPlan, changeKind: "added" },
      createPluginListFile(
        { ...projectB, source: "local" },
        "disconnected.md",
        firstPlan.modifiedAt,
      ),
      {
        ...createPluginListFile(projectB, "upload.md", firstPlan.modifiedAt),
        resourceUri: "attachment://upload",
      },
      {
        ...createPluginListFile(projectA, "bundle.md", firstPlan.modifiedAt),
        kind: "folder",
      },
      remotePlan,
    ]),
  },
  play: async ({ args, canvas, userEvent }) => {
    const local = within(
      canvas.getByRole("region", { name: projectA.name }),
    ).getAllByRole("link");
    await expect(local.map((row) => row.getAttribute("href"))).toEqual([
      firstPlan.resourceUri,
      lastPlan.resourceUri,
    ]);
    const remote = within(
      canvas.getByRole("region", { name: projectB.name }),
    ).getByRole("link");
    await expect(remote).toHaveAttribute("href", remotePlan.resourceUri);
    if (!local[0]) throw new Error("Missing the local file");
    await userEvent.click(local[0]);
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      target: firstPlan.location,
      element: "fileRow",
      gesture: "click",
    });
    await userEvent.click(remote);
    await expect(args.onOpenFile).toHaveBeenLastCalledWith({
      target: remotePlan.location,
      element: "fileRow",
      gesture: "click",
    });
    fireEvent.contextMenu(remote, { clientX: 16, clientY: 40 });
    await expect(args.onFileContextMenu).toHaveBeenLastCalledWith({
      target: remotePlan.location,
      element: "fileRow",
      x: 16,
      y: 40,
    });
  },
};

export const MarkdownOpenFailure: Story = {
  render: (args) => (
    <FilesPreview
      {...args}
      narrow
      onOpenFile={async () => {
        throw new Error("Unavailable");
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByRole("link", { name: "형식.md" });
    await userEvent.click(row);
    await expect(await within(row).findByRole("alert")).toHaveTextContent(
      "Couldn't open file",
    );
  },
};
