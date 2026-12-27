import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import {
  type BuiltInPluginDetails,
  type PluginDetailsFileType,
  PluginDisplaySettings,
} from "@work-system/ui/screens/plugin/plugin-details-screen";
import {
  Building2Icon,
  CalendarDaysIcon,
  FileCodeIcon,
  FileImageIcon,
  FileTextIcon,
  HandshakeIcon,
  NotebookPenIcon,
  PresentationIcon,
  ReceiptTextIcon,
  TimerIcon,
} from "lucide-react";
import { useState } from "react";
import { fn } from "storybook/test";
import type { CrmCompany } from "./crm-example";
import type { BuiltInPackageKey, CustomAppsPlugin } from "./custom-apps-menu";
import type { PluginIdentity } from "./plugin-types";

// The example plugins of 07: CRM opens the .company custom files of
// 상세 기획 09, Finder Tags runs on each member's computer (완료 조건 11),
// Calendar is a remote MCP server, and Slides is the pinned app of the shell
// stories.

export const crmPlugin: PluginIdentity = {
  name: "crm",
  displayName: "CRM",
  icon: <HandshakeIcon />,
};

/** No packaged icon, so it shows the puzzle icon. */
export const finderTagsPlugin: PluginIdentity = {
  name: "finder-tags",
  displayName: "Finder Tags",
};

export const slidesPlugin: PluginIdentity = {
  name: "slides",
  displayName: "Slides",
  icon: <PresentationIcon />,
};

/** A remote MCP server, which each member connects to their own account (PX-06). */
export const calendarPlugin: PluginIdentity = {
  name: "calendar",
  displayName: "Calendar",
  icon: <CalendarDaysIcon />,
};

/** The icon of CRM's Company file type. */
export const companyIcon = <Building2Icon />;

export const markdownPlugin = {
  name: "markdown",
  displayName: "Markdown",
  icon: <FileTextIcon />,
  description: "Read and edit Markdown files.",
  version: "0.1.0",
} as const satisfies PluginIdentity & { description: string; version: string };
export const mediaPlugin = {
  name: "media",
  displayName: "Media",
  icon: <FileImageIcon />,
  description: "View images and play video and audio.",
  version: "0.2.0",
} as const satisfies PluginIdentity & { description: string; version: string };
export const pdfPlugin = {
  name: "pdf",
  displayName: "PDF",
  icon: <FileTextIcon />,
  description: "Read PDF files.",
  version: "0.1.0",
} as const satisfies PluginIdentity & { description: string; version: string };
export const textEditorPlugin = {
  name: "text-editor",
  displayName: "Text Editor",
  icon: <FileCodeIcon />,
  description:
    "Read and edit code and plain text with syntax highlighting, line numbers and a minimap.",
  version: "0.1.0",
} as const satisfies PluginIdentity & { description: string; version: string };

const textEditorOptions = [
  {
    key: "lineNumbers",
    label: "Line numbers",
    description: "Show the number of each line on the left.",
    default: true,
  },
  {
    key: "minimap",
    label: "Minimap",
    description:
      "Show an outline of the whole file on the right. Hidden when the editor is narrower than 600 px.",
    default: true,
  },
];

export function useTextEditorSettings(initial: Record<string, boolean> = {}) {
  const [values, setValues] = useState(initial);
  return (
    <PluginDisplaySettings
      options={textEditorOptions}
      values={values}
      onChange={(key, value) =>
        setValues((current) => ({ ...current, [key]: value }))
      }
    />
  );
}

export const customAppsActions = {
  onAddPlugin: fn<() => void>(),
  onLoadFromFolder: fn<() => void>(),
};

export const builtInPlugins = [
  markdownPlugin,
  mediaPlugin,
  pdfPlugin,
  textEditorPlugin,
] as const;
export const builtInInstallations = builtInPlugins.map(
  (plugin) =>
    ({
      ...plugin,
      id: `official-${plugin.name}`,
      source: "included",
      packageKey: plugin.name,
      hasHome: true,
      status: "enabled",
      pinned: false,
      canManage: false,
    }) as const satisfies CustomAppsPlugin,
);

const builtInFileTypes: Record<BuiltInPackageKey, Record<string, string[]>> = {
  markdown: { Markdown: ["md", "markdown"] },
  media: {
    Image: ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"],
    Video: ["mp4", "webm", "mov", "m4v"],
    Audio: ["mp3", "wav", "m4a", "ogg", "flac"],
  },
  pdf: { PDF: ["pdf"] },
  "text-editor": {
    "TS file": ["ts"],
    "TXT file": ["txt"],
    "YAML file": ["yaml"],
  },
};

export function builtInDetailsFor(
  plugin: (typeof builtInPlugins)[number],
): BuiltInPluginDetails {
  const fileTypes = Object.entries(builtInFileTypes[plugin.name]).flatMap(
    ([name, extensions]) =>
      extensions.map(
        (extension): PluginDetailsFileType => ({
          kind: "file",
          name,
          extension,
          icon: <FileIcon path={`file.${extension}`} />,
          isDefault: true,
        }),
      ),
  );
  const extensions = fileTypes.map((type) => type.extension);
  return {
    ...plugin,
    source: { kind: "included" },
    hasHome: true,
    pinned: false,
    status: "enabled",
    overview: {
      entryPoints: [
        { type: "global" },
        { type: "file", extensions },
        { type: "preview", extensions },
      ],
      fileTypes,
      tools: [],
      skills: [],
      domains: [],
    },
  };
}

/**
 * The added plugins as their admin sees them: one of each status Badge.
 * Invoices stopped, Timesheet is disabled, Slides has an update, and
 * Release Notes is loaded from a folder.
 */
export const customAppsPlugins: CustomAppsPlugin[] = [
  ...builtInInstallations,
  {
    ...crmPlugin,
    id: "install-crm",
    source: "project",
    hasHome: true,
    description: "Companies, deals, and notes kept as .company files.",
    status: "enabled",
    pinned: true,
    canManage: true,
  },
  {
    ...calendarPlugin,
    id: "install-calendar",
    source: "remote",
    hasHome: true,
    description: "Your meetings and free time from your calendar.",
    status: "enabled",
    pinned: false,
    canManage: true,
  },
  {
    ...finderTagsPlugin,
    id: "install-finder-tags",
    source: "project",
    hasHome: true,
    description: "Reads Finder tags of files on your Mac.",
    status: "enabled",
    pinned: false,
    canManage: true,
  },
  {
    name: "invoices",
    id: "install-invoices",
    source: "package",
    hasHome: false,
    displayName: "Invoices",
    icon: <ReceiptTextIcon />,
    description: "Drafts and sends invoices for closed deals.",
    status: "error",
    pinned: false,
    canManage: true,
  },
  {
    name: "release-notes",
    id: "install-release-notes",
    source: "dev",
    hasHome: true,
    displayName: "Release Notes",
    icon: <NotebookPenIcon />,
    description: "Writes release notes from merged PRs.",
    status: "enabled",
    dev: true,
    pinned: false,
    canManage: true,
  },
  {
    ...slidesPlugin,
    id: "install-slides",
    source: "package",
    hasHome: true,
    description: "Presents Markdown and PDF files as slides.",
    status: "enabled",
    updateAvailable: true,
    pinned: true,
    canManage: true,
  },
  {
    name: "timesheet",
    id: "install-timesheet",
    source: "package",
    hasHome: true,
    displayName: "Timesheet",
    icon: <TimerIcon />,
    description: "Logs hours against issues.",
    status: "disabled",
    pinned: false,
    canManage: true,
  },
];

export const finderTagsAllow = {
  addedBy: "Anna",
  command: "node server/index.js --stdio",
  cwd: "plugins/finder-tags",
  source: "Project A · plugins/finder-tags",
};

/** Stands in for the iframe the plugin draws. */
export function PluginContentStandIn({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center bg-muted text-sm text-muted-foreground">
      {label}
    </div>
  );
}

/** Members of the example data, for CRM's owner field. */
export const crmMembers = [jinsu, anna, james];

/** 거래처/한빛.company after B changed its status to Active (07 완료 조건 1). */
export const hanbit: CrmCompany = {
  name: "한빛",
  path: "거래처/한빛.company",
  status: "Active",
  owner: jinsu,
  contacts: [
    {
      name: "김서연",
      role: "Procurement lead",
      email: "seoyeon.kim@hanbit.example",
    },
    { name: "박준호", role: "CTO", email: "junho.park@hanbit.example" },
  ],
  notes:
    "Renewal is due on Dec 31.\nThey want the dashboard redesign in the same contract.",
  updatedAt: "Nov 27, 2026",
  activity: [
    {
      id: "a2",
      person: anna,
      action: "logged a call",
      note: "Confirmed the renewal date with 김서연.",
      at: "Nov 27",
    },
    {
      id: "a1",
      person: jinsu,
      action: "changed the status to Active",
      at: "Nov 26",
    },
  ],
};

function company(
  name: string,
  status: CrmCompany["status"],
  owner: CrmCompany["owner"],
  updatedAt: string,
): CrmCompany {
  return {
    name,
    path: `거래처/${name}.company`,
    status,
    owner,
    contacts: [],
    notes: "",
    updatedAt,
    activity: [],
  };
}

/** Every .company file of the workspace, for CRM's Global screen. */
export const crmCompanies: CrmCompany[] = [
  company("가람", "Lead", james, "Nov 27, 2026"),
  company("누리", "Churned", jinsu, "Nov 12, 2026"),
  company("다온", "Lead", anna, "Nov 25, 2026"),
  company("바른", "Active", anna, "Nov 24, 2026"),
  company("세움", "Paused", james, "Nov 20, 2026"),
  hanbit,
];
