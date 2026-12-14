import { cn } from "@work-system/ui/lib/utils";
import { markdownPlugin } from "@work-system/ui/patterns/plugin/plugin.fixtures";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import {
  PluginView,
  type PluginViewContent,
} from "@work-system/ui/patterns/plugin/plugin-view";
import { PluginStoryFrame } from "@work-system/ui/screens/plugin/plugin-frame.fixtures";
import type { ReactNode } from "react";
import type { FileTabContent } from "./file-tab-body";
import type { LocalChange } from "./files-types";
import type { ProjectFilesProject } from "./project-switcher";

// Project A follows the example repository of 06 (README.md, docs/spec.md,
// docs/img/diagram.png, docs/guide.pdf, src/app.ts, assets/font.woff2) and
// the files the thread stories mention.

export const projectA: ProjectFilesProject = {
  id: "project-a",
  name: "Project A",
  key: "PRA",
  source: "local",
  branch: "pra-001-redesign-the-client-dashboard-for-mobile",
};

export const projectB: ProjectFilesProject = {
  id: "project-b",
  name: "Project B",
  key: "PRB",
  source: "remote",
  branch: "main",
};

export const projects = [projectB, projectA];

export const projectAPaths = [
  "README.md",
  "package.json",
  "apps/web/src/dashboard/dashboard-page.tsx",
  "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
  "apps/web/src/dashboard/analytics/weekly-metrics-widget.tsx",
  "assets/dashboard-mobile.png",
  "assets/dashboard-walkthrough.mp4",
  "assets/font.woff2",
  "assets/interview-01.m4a",
  "docs/spec.md",
  "docs/guide.pdf",
  "docs/research-export.pdf",
  "docs/img/diagram.png",
  "docs/notes/10. Retro.md",
  "docs/notes/2. Kickoff.md",
  "docs/meeting-notes.md",
  "docs/dashboard-redesign.md",
  "docs/Mobile dashboard research notes and interview summary.md",
  "docs/assets/Pasted image 20261119103000.png",
  "src/app.ts",
  "vendor/design-tokens/",
];

export const projectAChanges: LocalChange[] = [
  { path: "README.md", status: "modified" },
  { path: "docs/dashboard-redesign.md", status: "added" },
  { path: "docs/assets/Pasted image 20261119103000.png", status: "added" },
  { path: "docs/old-plan.md", status: "deleted" },
  {
    path: "docs/meeting-notes.md",
    status: "renamed",
    originalPath: "docs/notes.md",
  },
  {
    path: "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
    status: "modified",
  },
];

/** The remote tree of the default branch: the example repository of 06. */
export const projectARemotePaths = [
  "README.md",
  "assets/font.woff2",
  "docs/spec.md",
  "docs/guide.pdf",
  "docs/img/diagram.png",
  "src/app.ts",
];

/** Sample document blocks from docs/spec.md in the 06 file scenarios. */
export function MarkdownStandIn() {
  return (
    <article className="flex flex-col gap-3 text-sm text-foreground">
      <h1 className="pb-1 text-3xl font-semibold tracking-tight">
        Dashboard redesign spec
      </h1>
      <p>
        The client asked for a dashboard that works on phones first. This spec
        covers the layout, the metrics widgets, and the release plan.
      </p>
      <h2 className="pt-3 text-2xl font-semibold tracking-tight">Layout</h2>
      <p>
        Cards stack in one column below 640px. The daily and weekly metrics
        widgets share one card with a segmented control.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-6">
        <li>Keep the navigation in a bottom bar on phones.</li>
        <li>Move filters into a sheet that opens from the header.</li>
        <li>Show the last sync time under the title.</li>
      </ul>
      <h2 className="pt-3 text-2xl font-semibold tracking-tight">Release</h2>
      <p>배포는 매주 월요일에 한다.</p>
    </article>
  );
}

/** The host owns the status and retry. The installed File owns the contents of the frame. */
export function pluginFileContent(
  plugin: PluginIdentity,
  body: ReactNode,
  status: PluginViewContent = { state: "ready" },
): Extract<FileTabContent, { kind: "plugin" }> {
  return {
    kind: "plugin",
    view: (
      <PluginView plugin={plugin} content={status}>
        <PluginStoryFrame title={`${plugin.displayName} File`}>
          {body}
        </PluginStoryFrame>
      </PluginView>
    ),
  };
}

export function markdownFileContent({
  document = <MarkdownStandIn />,
  narrow = false,
  status,
}: {
  document?: ReactNode;
  narrow?: boolean;
  status?: PluginViewContent;
} = {}) {
  return pluginFileContent(
    markdownPlugin,
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div
        className={cn(
          "mx-auto w-full max-w-200 pt-6 pb-24",
          narrow ? "px-4" : "px-6",
        )}
      >
        {document}
      </div>
    </main>,
    status,
  );
}

export const appSource = `import { createServer } from "node:http";
import { renderDashboard } from "./dashboard";

const port = Number(process.env.PORT ?? 3000);

const server = createServer(async (request, response) => {
  const html = await renderDashboard(request.url ?? "/");
  response.writeHead(200, { "content-type": "text/html" });
  response.end(html);
});

server.listen(port, () => {
  console.log(\`Dashboard on http://localhost:\${port}\`);
});
`;

// docs/img/diagram.png of the 06 example, drawn as an SVG for the stories.
const diagramSvg = [
  "<svg xmlns='http://www.w3.org/2000/svg' width='1280' height='720' viewBox='0 0 1280 720'>",
  "<rect width='1280' height='720' fill='white'/>",
  "<rect x='120' y='280' width='240' height='160' rx='16' fill='gainsboro'/>",
  "<rect x='520' y='160' width='240' height='160' rx='16' fill='lightgray'/>",
  "<rect x='520' y='400' width='240' height='160' rx='16' fill='lightgray'/>",
  "<rect x='920' y='280' width='240' height='160' rx='16' fill='silver'/>",
  "<path d='M360 360 L520 240 M360 360 L520 480 M760 240 L920 360 M760 480 L920 360' stroke='gray' stroke-width='6' fill='none'/>",
  "</svg>",
].join("");

export const diagramSrc = `data:image/svg+xml;utf8,${encodeURIComponent(diagramSvg)}`;
