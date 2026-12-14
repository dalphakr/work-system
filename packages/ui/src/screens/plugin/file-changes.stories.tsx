import { MultiFileDiff, PatchDiff } from "@pierre/diffs/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { FileTabBody } from "@work-system/ui/patterns/files/file-tab-body";
import { FileTabHeader } from "@work-system/ui/patterns/files/file-tab-header";
import { projectA } from "@work-system/ui/patterns/files/files.fixtures";
import {
  type CrmCompany,
  CrmCompanyDetail,
  CrmCompanyPreview,
} from "@work-system/ui/patterns/plugin/crm-example";
import {
  FileChangePreview,
  type FileChangePreviewSide,
} from "@work-system/ui/patterns/plugin/file-change-preview";
import {
  FileCompareBody,
  type FileCompareSide,
} from "@work-system/ui/patterns/plugin/file-compare";
import { PluginFileMenuItems } from "@work-system/ui/patterns/plugin/open-with-menu";
import {
  companyIcon,
  crmMembers,
  crmPlugin,
  finderTagsPlugin,
  hanbit,
  mediaPlugin,
  pdfPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import { PluginView } from "@work-system/ui/patterns/plugin/plugin-view";
import { flowSvg } from "@work-system/ui/patterns/plugin/svg-change.fixtures";
import {
  DiffCommentThread,
  DiffFile,
  DiffSection,
  diffOptions,
  diffThemeStyle,
} from "@work-system/ui/patterns/pr/diff";
import type { DiffView } from "@work-system/ui/patterns/pr/diff-view";
import type { ChangedFile } from "@work-system/ui/patterns/pr/pr-types";
import { anna } from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { LocalChangeDiff } from "@work-system/ui/screens/pr/local-change-diff";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { FileDiff } from "lucide-react";
import { useState } from "react";
import { expect, fn, within } from "storybook/test";
import { PluginViewerBody } from "./builtin-file-views";
import { viewerSamples } from "./builtin-views.fixtures";

// 07 커스텀 파일과 일반 파일의 변경 비교 (CF-16, CF-21, CF-22): Before and
// After in the PR Diff section and the local change diff, and the compare tab
// that a click on them opens.

const meta = {
  title: "Screens/Plugin/File changes",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const mergeBase = "0d56d315de9a47c40b7c24939e1ab708c564bbb8";
const prHead = "a3f9c21b7e4d5f60812c9d3e4b5a6f7081928374";
const openCompare = fn<(target: "default" | "background") => void>();

/** 한빛.company at the merge base, before B changed the status and added a contact. */
const hanbitBefore: CrmCompany = {
  ...hanbit,
  status: "Lead",
  contacts: hanbit.contacts.slice(0, 1),
};

const companyFile: ChangedFile = {
  path: hanbit.path,
  additions: 9,
  deletions: 2,
  openIn: { label: "Open in CRM", onSelect: fn() },
};
const profileFile: ChangedFile = {
  path: `${hanbit.path}/profile.json`,
  additions: 7,
  deletions: 2,
};
const logoFile: ChangedFile = {
  path: `${hanbit.path}/logo.png`,
  additions: 0,
  deletions: 0,
  lineCountsAvailable: false,
};
const profilePatch = `--- a/${profileFile.path}
+++ b/${profileFile.path}
@@ -1,12 +1,17 @@
 {
   "name": "한빛",
-  "status": "Lead",
+  "status": "Active",
   "owner": "Jinsu",
   "contacts": [
     {
       "name": "김서연",
       "role": "Procurement lead",
       "email": "seoyeon.kim@hanbit.example"
-    }
+    },
+    {
+      "name": "박준호",
+      "role": "CTO",
+      "email": "junho.park@hanbit.example"
+    }
   ]
 }
`;

function crmPair(
  before: CrmCompany | undefined,
  after: CrmCompany | undefined,
) {
  const side = (company: CrmCompany): FileChangePreviewSide => ({
    content: { state: "ready", height: 64 },
    view: <CrmCompanyPreview company={company} />,
  });
  return (
    <FileChangePreview
      plugin={crmPlugin}
      frame="main"
      before={before && side(before)}
      after={after && side(after)}
      onOpen={openCompare}
      onLongPress={fn()}
    />
  );
}

const media = {
  image: { sample: viewerSamples.image, plugin: mediaPlugin, height: 280 },
  pdf: { sample: viewerSamples.pdf, plugin: pdfPlugin, height: 360 },
  video: { sample: viewerSamples.video, plugin: mediaPlugin, height: 280 },
  // Match the widget's audio viewport. The example uses the browser player
  // without the fullscreen File view's padding.
  audio: { sample: viewerSamples.audio, plugin: mediaPlugin, height: 80 },
} satisfies Record<
  string,
  {
    sample: (typeof viewerSamples)[keyof typeof viewerSamples];
    plugin: PluginIdentity;
    height: number;
  }
>;
type MediaKind = keyof typeof media;

/** A file that Media or PDF opens, with its Preview on both sides (CF-22). */
function mediaPair(kind: MediaKind, after?: FileChangePreviewSide) {
  const { sample, plugin, height } = media[kind];
  const side: FileChangePreviewSide = {
    content: { state: "ready", height },
    view: <PluginViewerBody entry="preview" resource={sample.resource} />,
  };
  return (
    <FileChangePreview
      plugin={plugin}
      frame="main"
      before={side}
      after={after ?? side}
      className={
        kind === "audio" ? "[&_[data-slot=file-audio]]:p-0" : undefined
      }
      onOpen={openCompare}
      onLongPress={fn()}
    />
  );
}

function mediaFile(kind: MediaKind): ChangedFile {
  return {
    path: media[kind].sample.path,
    additions: 0,
    deletions: 0,
    lineCountsAvailable: false,
  };
}

const svgFile: ChangedFile = {
  path: flowSvg.path,
  additions: 10,
  deletions: 6,
};

/** flow.svg in Media's Preview on both sides (CF-22, PD-59). */
function svgPair() {
  const side = (version: typeof flowSvg.before): FileChangePreviewSide => ({
    content: { state: "ready", height: 160 },
    view: (
      <PluginViewerBody
        entry="preview"
        resource={{
          kind: "image",
          sourceId: `PRA/local/${flowSvg.path}`,
          src: version.src,
          name: "flow.svg",
          width: 480,
          height: 160,
          size: version.contents.length,
        }}
      />
    ),
  });
  return (
    <FileChangePreview
      plugin={mediaPlugin}
      frame="main"
      before={side(flowSvg.before)}
      after={side(flowSvg.after)}
      onOpen={openCompare}
      onLongPress={fn()}
    />
  );
}

/** The text diff of flow.svg, folded under its Preview pair (PD-59). */
function SvgTextDiff({ diffStyle }: { diffStyle: DiffView }) {
  return (
    <MultiFileDiff
      oldFile={{ name: flowSvg.path, contents: flowSvg.before.contents }}
      newFile={{ name: flowSvg.path, contents: flowSvg.after.contents }}
      options={{ ...diffOptions, diffStyle }}
      style={diffThemeStyle}
    />
  );
}

function ProfileDiff({
  diffStyle,
  comment = false,
}: {
  diffStyle: DiffView;
  comment?: boolean;
}) {
  return (
    <PatchDiff
      patch={profilePatch}
      options={{ ...diffOptions, diffStyle }}
      style={diffThemeStyle}
      lineAnnotations={
        comment
          ? [{ side: "additions", lineNumber: 3, metadata: "status" }]
          : []
      }
      renderAnnotation={() => (
        <DiffCommentThread>
          <ThreadRow
            size="compact"
            author={anna}
            timestamp="1 hour ago"
            actions={<ThreadActions context="review" />}
          >
            <p>They signed the renewal yesterday, so Active is right.</p>
          </ThreadRow>
        </DiffCommentThread>
      )}
    />
  );
}

/** The inner files of 한빛.company, shown when its row is expanded (PD-55). */
function CompanyInnerFiles({ diffStyle }: { diffStyle: DiffView }) {
  return (
    <div className="divide-y">
      <DiffFile file={profileFile} className="rounded-none border-0">
        <ProfileDiff diffStyle={diffStyle} comment />
      </DiffFile>
      <DiffFile
        file={logoFile}
        githubUrl="https://github.com/acme/project-a/pull/12/files"
        className="rounded-none border-0"
      />
    </div>
  );
}

function PRDiff({
  files,
  companyOpen = false,
}: {
  files: MediaKind[];
  companyOpen?: boolean;
}) {
  return (
    <div className="h-dvh overflow-auto bg-background">
      <DiffSection files={[companyFile, ...files.map(mediaFile)]}>
        {(diffStyle) => (
          <>
            <DiffFile
              file={companyFile}
              defaultOpen={companyOpen}
              preview={crmPair(hanbitBefore, hanbit)}
            >
              <CompanyInnerFiles diffStyle={diffStyle} />
            </DiffFile>
            {files.map((kind) => (
              <DiffFile key={kind} file={mediaFile(kind)}>
                {mediaPair(kind)}
              </DiffFile>
            ))}
          </>
        )}
      </DiffSection>
    </div>
  );
}

/**
 * PR Diff section: 한빛.company starts collapsed with Before and After visible.
 * The image and the PDF show their Preview pair in place of Diff not available.
 */
export const PRDiffSection: Story = {
  name: "PR Diff section",
  render: () => <PRDiff files={["image", "pdf"]} />,
  play: async ({ canvas, userEvent }) => {
    openCompare.mockClear();
    const company = canvas.getByRole("region", { name: hanbit.path });
    await expect(company).toHaveAttribute("data-closed");
    await userEvent.click(
      within(company).getByRole("button", {
        name: "Compare Before and After: Before",
      }),
    );
    await expect(openCompare).toHaveBeenCalledWith("default");
    await expect(canvas.queryByText("Diff not available")).toBeNull();
  },
};

/** Expanded: the inner diffs and Anna's inline comment follow the Preview pair. */
export const PRDiffExpanded: Story = {
  name: "PR Diff expanded",
  render: () => <PRDiff files={[]} companyOpen />,
};

/** Video and audio in a PR: the Preview of each version (CF-22). */
export const PRDiffVideoAudio: Story = {
  name: "PR Diff video and audio",
  render: () => <PRDiff files={["video", "audio"]} />,
  play: async ({ canvas }) => {
    const audio = canvas.getByRole("region", {
      name: media.audio.sample.path,
    });
    const players = audio.querySelectorAll("audio");
    await expect(players).toHaveLength(2);
    for (const player of players) {
      const viewport = player.closest(
        "[data-slot=file-change-preview-viewport]",
      );
      if (!viewport) throw new Error("Missing audio preview viewport");
      const bounds = viewport.getBoundingClientRect();
      const controls = player.getBoundingClientRect();
      await expect(controls.height).toBeGreaterThan(0);
      await expect(controls.top).toBeGreaterThanOrEqual(bounds.top);
      await expect(controls.bottom).toBeLessThanOrEqual(bounds.bottom);
    }
  },
};

/** A split tab: the Diff area is under 900px, so After goes under Before. */
export const PRDiffSplitTab710: Story = {
  name: "PR Diff split tab (710px)",
  render: () => <PRDiff files={["image"]} />,
  globals: { viewport: { value: "medium", isRotated: false } },
};

export const PRDiffDrawer480: Story = {
  name: "PR Diff Drawer (480px)",
  render: () => <PRDiff files={["image"]} companyOpen />,
  globals: { viewport: { value: "narrow", isRotated: false } },
};

/** Added and Deleted files show their only version (PD-57). */
export const PRDiffAddedDeleted: Story = {
  name: "PR Diff added and deleted",
  render: () => (
    <div className="h-dvh overflow-auto bg-background">
      <DiffSection
        files={[
          { path: "거래처/새빛.company", additions: 12, deletions: 0 },
          { path: "거래처/구름.company", additions: 0, deletions: 11 },
        ]}
      >
        <DiffFile
          file={{ path: "거래처/새빛.company", additions: 12, deletions: 0 }}
          defaultOpen={false}
          preview={crmPair(undefined, { ...hanbit, name: "새빛" })}
        />
        <DiffFile
          file={{ path: "거래처/구름.company", additions: 0, deletions: 11 }}
          defaultOpen={false}
          preview={crmPair(
            { ...hanbitBefore, name: "구름", status: "Churned" },
            undefined,
          )}
        />
      </DiffSection>
    </div>
  ),
};

/**
 * An SVG: Media's Preview pair first, and its text diff folded under it. The
 * header's toggle opens the text diff (PD-59).
 */
export const PRDiffSvg: Story = {
  name: "PR Diff SVG",
  render: () => (
    <div className="h-dvh overflow-auto bg-background">
      <DiffSection files={[svgFile]}>
        {(diffStyle) => (
          <DiffFile file={svgFile} defaultOpen={false} preview={svgPair()}>
            <SvgTextDiff diffStyle={diffStyle} />
          </DiffFile>
        )}
      </DiffSection>
    </div>
  ),
  play: async ({ canvas }) => {
    const svg = canvas.getByRole("region", { name: flowSvg.path });
    await expect(svg).toHaveAttribute("data-closed");
    await expect(
      within(svg).getByRole("button", {
        name: "Compare Before and After: After",
      }),
    ).toBeVisible();
  },
};

/** The one line that replaces a Preview pair on a device without the project's local folder. */
function linkFolderLine(plugin: PluginIdentity) {
  return (
    <FileChangePreview
      plugin={plugin}
      frame="main"
      needsLocalFolder
      onLinkFolder={fn()}
      onOpen={openCompare}
      onLongPress={fn()}
    />
  );
}

/**
 * C has no local folder for Project A. The image is within the server's 5 MB
 * preview, so its pair shows. The custom file and the PDF show the line
 * (CF-26, PD-64).
 */
export const PRDiffWithoutLocalFolder: Story = {
  name: "PR Diff without a local folder",
  render: () => (
    <div className="h-dvh overflow-auto bg-background">
      <DiffSection files={[companyFile, mediaFile("image"), mediaFile("pdf")]}>
        {(diffStyle) => (
          <>
            <DiffFile
              file={companyFile}
              defaultOpen={false}
              preview={linkFolderLine(crmPlugin)}
            >
              <CompanyInnerFiles diffStyle={diffStyle} />
            </DiffFile>
            <DiffFile file={mediaFile("image")}>{mediaPair("image")}</DiffFile>
            <DiffFile file={mediaFile("pdf")}>
              {linkFolderLine(pdfPlugin)}
            </DiffFile>
          </>
        )}
      </DiffSection>
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getAllByText("Link a local folder to preview this file."),
    ).toHaveLength(2);
    for (const kind of ["image", "pdf"] as const) {
      const file = within(
        canvas.getByRole("region", { name: media[kind].sample.path }),
      );
      await expect(file.queryByText("+0", { exact: true })).toBeNull();
      await expect(file.queryByText("-0", { exact: true })).toBeNull();
    }
  },
};

function LocalChange({
  kind,
  layout = "wide",
}: {
  kind: "company" | MediaKind;
  layout?: "wide" | "drawer";
}) {
  const [view, setView] = useState<DiffView>("unified");
  const path = kind === "company" ? hanbit.path : media[kind].sample.path;
  const working = kind === "company";
  return (
    <div className="h-dvh bg-background">
      <LocalChangeDiff
        header={
          <TabHeader
            layout={layout}
            path={[projectA.name, "Local changes"]}
            current={{ label: path, icon: <FileDiff /> }}
          />
        }
        change={{ path, status: "modified" }}
        view={view}
        onViewChange={setView}
        preview={working ? crmPair(hanbitBefore, hanbit) : mediaPair(kind)}
      >
        {working
          ? (diffStyle) => (
              <div className="divide-y">
                <DiffFile file={profileFile} className="rounded-none border-0">
                  <ProfileDiff diffStyle={diffStyle} />
                </DiffFile>
                <DiffFile
                  file={logoFile}
                  isBinary
                  byteSize={{ before: 18_432, after: 24_576 }}
                  className="rounded-none border-0"
                />
              </div>
            )
          : undefined}
      </LocalChangeDiff>
    </div>
  );
}

/** View changes of 한빛.company: Before is the last commit, After the working copy. */
export const LocalChangeCustomFile: Story = {
  name: "Local change: custom file",
  render: () => <LocalChange kind="company" />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Binary file changed · 18 KB → 24 KB"),
    ).toBeVisible();
  },
};

/** An image in the local change diff: the pair in place of Binary file changed. */
export const LocalChangeImage: Story = {
  name: "Local change: image",
  render: () => <LocalChange kind="image" />,
};

export const LocalChangePdfDrawer480: Story = {
  name: "Local change: PDF in a Drawer (480px)",
  render: () => <LocalChange kind="pdf" layout="drawer" />,
  globals: { viewport: { value: "narrow", isRotated: false } },
};

/** The working copy is over the size limit on one side (CF-22). */
export const LocalChangeTooLarge: Story = {
  name: "Local change: too large",
  render: () => (
    <div className="h-dvh bg-background">
      <LocalChangeDiff
        header={
          <TabHeader
            layout="wide"
            path={[projectA.name, "Local changes"]}
            current={{ label: media.video.sample.path, icon: <FileDiff /> }}
          />
        }
        change={{ path: media.video.sample.path, status: "modified" }}
        onViewChange={fn()}
        preview={mediaPair("video", { content: { state: "too-large" } })}
      />
    </div>
  ),
};

function LocalChangeSvgScreen() {
  const [view, setView] = useState<DiffView>("unified");
  return (
    <div className="h-dvh bg-background">
      <LocalChangeDiff
        header={
          <TabHeader
            layout="wide"
            path={[projectA.name, "Local changes"]}
            current={{ label: flowSvg.path, icon: <FileDiff /> }}
          />
        }
        change={{ path: flowSvg.path, status: "modified" }}
        view={view}
        onViewChange={setView}
        preview={svgPair()}
      >
        {(diffStyle) => (
          <DiffFile
            file={svgFile}
            defaultOpen={false}
            className="rounded-none border-0"
          >
            <SvgTextDiff diffStyle={diffStyle} />
          </DiffFile>
        )}
      </LocalChangeDiff>
    </div>
  );
}

/** An SVG in the local change diff: the pair, then the folded text diff (PD-59). */
export const LocalChangeSvg: Story = {
  name: "Local change: SVG",
  render: () => <LocalChangeSvgScreen />,
};

function companyDetail(company: CrmCompany, readOnly: boolean) {
  return (
    <FileTabBody
      path={hanbit.path}
      source={readOnly ? "remote" : "local"}
      content={{
        kind: "plugin",
        view: (
          <PluginView plugin={crmPlugin} content={{ state: "ready" }}>
            <CrmCompanyDetail
              company={company}
              members={crmMembers}
              readOnly={readOnly}
            />
          </PluginView>
        ),
      }}
    />
  );
}

function mediaDetail(kind: MediaKind, readOnly: boolean) {
  const { sample, plugin } = media[kind];
  return (
    <FileTabBody
      path={sample.path}
      source={readOnly ? "remote" : "local"}
      content={{
        kind: "plugin",
        view: (
          <PluginView plugin={plugin} content={{ state: "ready" }}>
            <PluginViewerBody entry="file" resource={sample.resource} />
          </PluginView>
        ),
      }}
    />
  );
}

function CompareTab({
  origin,
  kind = "company",
  layout = "wide",
  needsLocalFolder = false,
}: {
  origin: "local" | "pr";
  kind?: "company" | MediaKind;
  layout?: "wide" | "drawer";
  /** This device has no local folder for the project (CF-26). */
  needsLocalFolder?: boolean;
}) {
  const [activeSide, setActiveSide] = useState<FileCompareSide>("after");
  const company = kind === "company";
  const plugin = company ? crmPlugin : media[kind].plugin;
  const path = company ? hanbit.path : media[kind].sample.path;
  const local = origin === "local";
  return (
    <div className="flex h-dvh flex-col bg-background">
      <FileTabHeader
        layout={layout}
        projectName={projectA.name}
        path={path}
        source="local"
        client="desktop"
        branch={projectA.branch}
        hasCurrentIssue
        commentCount={company ? 1 : 0}
        icon={company ? companyIcon : undefined}
        menuItems={
          <PluginFileMenuItems
            openWith={
              company
                ? {
                    views: [
                      { kind: "plugin", id: "crm", plugin: crmPlugin },
                      {
                        kind: "plugin",
                        id: "finder-tags",
                        plugin: finderTagsPlugin,
                      },
                    ],
                    currentViewId: "crm",
                    defaultViewId: "crm",
                  }
                : undefined
            }
          />
        }
        compare={{
          base: mergeBase,
          head: local ? "working" : prHead,
          open: {
            label: local ? "Open file" : `Open in ${plugin.displayName}`,
            onSelect: fn(),
          },
        }}
      />
      {needsLocalFolder ? (
        <FileTabBody
          path={path}
          source="remote"
          content={{ kind: "link-folder" }}
          onLinkFolder={fn()}
        />
      ) : (
        <FileCompareBody
          activeSide={activeSide}
          onActiveSideChange={setActiveSide}
          afterWritable={local}
          before={
            company
              ? companyDetail(hanbitBefore, true)
              : mediaDetail(kind, true)
          }
          after={
            company ? companyDetail(hanbit, !local) : mediaDetail(kind, !local)
          }
        />
      )}
    </div>
  );
}

/**
 * Opened from the local change diff: Before is the last commit, After is the
 * working copy and can be changed and saved here. Open file opens the file tab.
 */
export const CompareLocal: Story = {
  name: "Compare tab: local change",
  render: () => <CompareTab origin="local" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Working copy")).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Open file" }),
    ).toBeVisible();
    await expect(canvas.getAllByText("Read only")).toHaveLength(1);
  },
};

/** Opened from a PR: the merge base and the head commit, both read only. */
export const ComparePR: Story = {
  name: "Compare tab: PR",
  render: () => <CompareTab origin="pr" />,
};

/** An image from a PR: Media's File screen on both sides. */
export const CompareImage: Story = {
  name: "Compare tab: image",
  render: () => <CompareTab origin="pr" kind="image" />,
};

/** A split tab under 900px: the Before and After selection shows one side. */
export const CompareSplitTab710: Story = {
  name: "Compare tab: split tab (710px)",
  render: () => <CompareTab origin="local" />,
  globals: { viewport: { value: "medium", isRotated: false } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Before" }));
    await expect(canvas.getByRole("region", { name: "Before" })).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "After" })).toBeNull();
  },
};

export const CompareDrawer480: Story = {
  name: "Compare tab: Drawer (480px)",
  render: () => <CompareTab origin="pr" layout="drawer" />,
  globals: { viewport: { value: "narrow", isRotated: false } },
  play: async ({ canvas }) => {
    const nav = canvas.getByRole("navigation", { name: "Breadcrumb" });
    const filename = within(nav).getByText("한빛.company");
    const versions = within(nav).getByTitle("0d56d31 → a3f9c21");
    for (const item of [filename, versions, nav])
      await expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth);
    await expect(versions.getBoundingClientRect().right).toBeLessThanOrEqual(
      nav.getBoundingClientRect().right + 1,
    );
  },
};

/** C opens the copied link without the project's local folder: one Empty in place of both File screens (CF-26). */
export const CompareWithoutLocalFolder: Story = {
  name: "Compare tab: without a local folder",
  render: () => <CompareTab origin="pr" needsLocalFolder />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Link a local folder to open this file"),
    ).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Before" })).toBeNull();
  },
};
