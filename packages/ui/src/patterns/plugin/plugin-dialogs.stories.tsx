import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { workspace } from "@work-system/ui/shell/stories/fixtures";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import {
  calendarPlugin,
  crmPlugin,
  finderTagsAllow,
  finderTagsPlugin,
} from "./plugin.fixtures";
import {
  AddPluginDialog,
  type AddPluginDialogContent,
  type AddPluginReview,
  type AddPluginSourceValues,
  AllowPluginDialog,
  ChangeRunOnDialogContent,
  CloseWithoutSavingDialogContent,
  initialAddPluginValues,
  NewCustomFileDialog,
  RemovePluginDialogContent,
  SetUpPluginDialog,
} from "./plugin-dialogs";
import type { DirectoryEntry, PluginDirectoryProps } from "./plugin-directory";
import type { PluginConnection } from "./plugin-types";

// 07 Dialog. CRM is the example plugin of 상세 기획 09 in Project A's
// plugins/crm folder, Finder Tags runs on each member's computer
// (완료 조건 11), and Calendar is a remote MCP server.

const meta = {
  title: "Patterns/Plugin/Dialogs",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const projects = [
  { id: "project-a", name: "Project A" },
  { id: "project-b", name: "Project B" },
];

const projectFolder: AddPluginSourceValues = {
  source: "project",
  projectId: "project-a",
  folderPath: "plugins/crm",
  packageFile: null,
  serverUrl: "",
};

const crmReview: AddPluginReview = {
  plugin: crmPlugin,
  version: "1.0.0",
  entryPoints: ["Home", "Thread", "File (.company)", "Preview (.company)"],
  fileTypes: [{ extension: "company", name: "Company" }],
  domains: ["api.hanbit.example"],
  skillCount: 2,
  kind: "package",
  secretKeys: ["CRM_API_KEY"],
};

const calendarReview: AddPluginReview = {
  plugin: calendarPlugin,
  version: "2.4.1",
  kind: "remote",
  entryPoints: ["Home", "Thread"],
  fileTypes: [],
  domains: ["calendar.example"],
  skillCount: 0,
  secretKeys: [],
};

const directoryEntries: DirectoryEntry[] = [
  {
    name: "deckcraft",
    displayName: "DeckCraft",
    version: "0.3.1",
    category: "Documents",
    size: 16811531,
    description:
      "Create and edit slide decks, then present them from any project.",
    extensions: [
      "deckcraft",
      "pptx",
      "potx",
      "ppsx",
      "ppt",
      "pot",
      "pps",
      "odp",
      "otp",
      "key",
      "pdf",
    ],
    editable: ["deckcraft", "pptx", "potx", "ppsx"],
  },
  {
    name: "effectcraft",
    displayName: "EffectCraft",
    version: "0.3.1",
    category: "Video",
    size: 29298800,
    description:
      "Compose motion graphics with keyframes and render PNG, GIF, or video.",
    extensions: [
      "ecproj",
      "ecprojx",
      "png",
      "gif",
      "mp4",
      "mov",
      "webm",
      "wav",
      "obj",
    ],
    editable: ["ecproj", "ecprojx"],
  },
  {
    name: "filmcraft",
    displayName: "FilmCraft",
    version: "0.3.1",
    category: "Video",
    size: 24476738,
    description:
      "Cut video on a timeline with linked project media, subtitles, and proxies.",
    extensions: ["fcproj", "srt", "mp4", "mov", "wav"],
    editable: ["fcproj"],
  },
  {
    name: "invoice-viewer",
    displayName: "Invoice Viewer",
    version: "1.0.0",
    category: "Business",
    size: 421888,
    description: "Preview .invoice files in threads and project folders.",
    extensions: ["invoice"],
  },
  {
    name: "lightcraft",
    displayName: "LightCraft",
    version: "0.2.0",
    category: "Photo",
    size: 31457280,
    description:
      "Develop photos with non-destructive adjustments saved as presets and XMP sidecars.",
    extensions: ["lcpreset", "xmp", "jpg", "png", "tiff", "dng"],
    editable: ["lcpreset", "xmp"],
  },
  {
    name: "pdfcraft",
    displayName: "PdfCraft",
    version: "0.2.0",
    category: "Documents",
    size: 53556570,
    description:
      "Read, annotate, and rearrange PDF pages, with offline text recognition.",
    extensions: ["pdf"],
    editable: ["pdf"],
  },
  {
    name: "photocraft",
    displayName: "PhotoCraft",
    version: "0.2.0",
    category: "Photo",
    size: 35841835,
    description: "Edit layered images with brushes, masks, and smart objects.",
    extensions: ["pcraft", "psd", "png", "jpg", "webp", "tiff"],
    editable: ["pcraft"],
  },
  {
    name: "vectorcraft",
    displayName: "VectorCraft",
    version: "0.3.1",
    category: "Design",
    size: 67676404,
    description:
      "Draw vector artwork on artboards and export SVG, PDF, EPS, or PNG.",
    extensions: [
      "vectorcraft",
      "drawcraft",
      "ai",
      "eps",
      "epsf",
      "svg",
      "pdf",
      "png",
    ],
    editable: ["vectorcraft", "drawcraft"],
    conditional: ["ai", "eps", "epsf"],
  },
  {
    name: "wordcraft",
    displayName: "WordCraft",
    version: "0.2.0",
    category: "Documents",
    size: 47185920,
    description:
      "Write and format documents, including Word and OpenDocument files.",
    extensions: [
      "docx",
      "docm",
      "dotx",
      "dotm",
      "odt",
      "ott",
      "fodt",
      "rtf",
      "doc",
      "dot",
    ],
    editable: ["docx", "docm", "dotx", "dotm", "odt", "ott", "fodt", "rtf"],
  },
];

function useDirectory(
  overrides?: Partial<PluginDirectoryProps>,
): PluginDirectoryProps {
  const [search, setSearch] = useState(overrides?.search ?? "");
  const [category, setCategory] = useState(overrides?.category ?? "");
  return {
    items: directoryEntries,
    installed: [
      { name: "deckcraft", version: "0.2.0", status: "enabled" },
      { name: "wordcraft", version: "0.2.0", status: "disabled" },
    ],
    loading: false,
    onView: fn(),
    onSelect: fn(),
    onRetry: fn(),
    ...overrides,
    search,
    category,
    onSearch: setSearch,
    onCategory: setCategory,
  };
}

/** Add plugin with the values wired to state. */
function AddPlugin({
  content,
  directoryAvailable = true,
  directoryState,
  serverUnavailableReason,
}: {
  content: AddPluginDialogContent;
  directoryAvailable?: boolean;
  directoryState?: Partial<PluginDirectoryProps>;
  serverUnavailableReason?: string;
}) {
  const [state, setState] = useState(content);
  const directory = useDirectory(directoryState);
  return (
    <AddPluginDialog
      open
      workspaceName={workspace.name}
      content={state}
      directory={
        directoryAvailable && state.step === "source" ? directory : undefined
      }
      serverUnavailableReason={serverUnavailableReason}
      onValuesChange={(values) =>
        state.step === "source" && setState({ ...state, values })
      }
      onRunOnChange={(runOn) =>
        state.step === "review" && setState({ ...state, runOn })
      }
      onSecretsChange={(secrets) =>
        state.step === "review" && setState({ ...state, secrets })
      }
    />
  );
}

function directoryStory(directoryState: Partial<PluginDirectoryProps>): Story {
  return {
    render: () => (
      <AddPlugin
        directoryState={directoryState}
        content={{
          step: "source",
          values: initialAddPluginValues,
          projects,
          folders: null,
        }}
      />
    ),
  };
}

export const AddSource: Story = {
  ...directoryStory({}),
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog", {
        name: "Add plugin",
      }),
    );
    const search = dialog.getByRole("textbox", {
      name: "Search plugins or file types",
    });
    await waitFor(() => expect(search).toHaveFocus());
    const browse = dialog.getByRole("tab", { name: "Browse plugins" });
    await expect(browse).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getAllByRole("tab")).toHaveLength(4);
    await expect(dialog.queryByRole("button", { name: "Continue" })).toBeNull();
    await userEvent.tab({ shift: true });
    await expect(browse).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(
      dialog.getByRole("tab", { name: "Project folder" }),
    ).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{End}");
    await expect(dialog.getByRole("tab", { name: "MCP server" })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    await expect(browse).toHaveFocus();
    await expect(search).toBeVisible();
  },
};

export const AddDirectoryLoading = directoryStory({ loading: true, items: [] });
export const AddDirectoryError = directoryStory({
  error:
    "Couldn't load the plugin directory. Check your connection and try again.",
});
export const AddEmptyDirectory = directoryStory({ items: [] });
export const AddNoMatches = directoryStory({ search: "unknown" });
export const AddDirectoryChanged = directoryStory({ directoryChanged: true });
export const AddDirectoryChecking = directoryStory({ pending: "effectcraft" });
export const AddDirectoryProblem = directoryStory({
  problem: {
    name: "effectcraft",
    message: "The package does not match the plugin you selected.",
  },
});
export const AddLongCategory = directoryStory({
  items: [
    {
      name: "contract-dashboard",
      displayName:
        "Enterprise Contract Lifecycle Management and Renewal Risk Dashboard",
      version: "12.0.0-beta.3",
      category: "Customer Success and Account Management",
      description:
        "Tracks every customer contract from first draft through signature and renewal.",
      extensions: ["contract"],
      size: 1048576,
    },
  ],
  category: "Customer Success and Account Management",
});

export const AddWithoutDirectory: Story = {
  render: () => (
    <AddPlugin
      directoryAvailable={false}
      content={{
        step: "source",
        values: initialAddPluginValues,
        projects,
        folders: null,
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    await expect(
      dialog.queryByRole("tab", { name: "Browse plugins" }),
    ).toBeNull();
    await expect(dialog.getAllByRole("tab")).toHaveLength(3);
    await expect(
      dialog.getByRole("tab", { name: "Project folder" }),
    ).toHaveAttribute("aria-selected", "true");
  },
};

/** First step from a project folder. */
export const AddFromProjectFolder: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "source",
        values: projectFolder,
        projects,
        folders: ["plugins/crm", "plugins/finder-tags", "tools/release-notes"],
      }}
    />
  ),
};

/** The folder list of the chosen project. */
export const AddFolderList: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "source",
        values: { ...projectFolder, folderPath: null },
        projects,
        folders: ["plugins/crm", "plugins/finder-tags", "tools/release-notes"],
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByLabelText("Folder"));
  },
};

export const AddFromPackage: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "source",
        values: { ...projectFolder, source: "package", packageFile: null },
        projects,
        folders: null,
      }}
    />
  ),
};

export const AddPackageChosen: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "source",
        values: {
          ...projectFolder,
          source: "package",
          packageFile: { name: "crm-1.0.0.zip", size: 482_304 },
        },
        projects,
        folders: null,
      }}
    />
  ),
};

export const AddFromMcpServer: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "source",
        values: {
          ...projectFolder,
          source: "remote",
          serverUrl: "https://mcp.calendar.example/mcp",
        },
        projects,
        folders: null,
      }}
    />
  ),
};

/** Continue runs the declaration check (PA-04). */
export const AddChecking: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "source",
        values: projectFolder,
        projects,
        folders: ["plugins/crm"],
        checking: true,
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    for (const tab of dialog.getAllByRole("tab")) {
      await expect(tab).toHaveAttribute("aria-disabled", "true");
    }
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
};

/** The declaration check failed. */
export const AddProblems: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "source",
        values: projectFolder,
        projects,
        folders: ["plugins/crm"],
        problems: [
          "A plugin named crm already exists.",
          "The .company file type has no template.",
        ],
      }}
    />
  ),
};

/** The name was claimed between inspection and Add. The remote source can be inspected again with a new name. */
function NameTaken() {
  const directory = useDirectory();
  const [step, setStep] = useState<"source" | "review">("review");
  const [values, setValues] = useState<AddPluginSourceValues>({
    ...projectFolder,
    source: "remote",
    serverUrl: "https://mcp.calendar.example/mcp",
  });
  const [conflict, setConflict] = useState<
    { name: string; reason: string } | undefined
  >({
    name: "calendar",
    reason: "A plugin named calendar already exists.",
  });
  const review: AddPluginReview = {
    ...calendarReview,
    plugin: { ...calendarPlugin, name: values.remoteName ?? "calendar" },
  };
  return (
    <AddPluginDialog
      open
      workspaceName={workspace.name}
      content={
        step === "review"
          ? {
              step,
              review,
              runOn: "server",
              secrets: {},
              nameConflict: conflict,
            }
          : { step, values, projects, folders: [], nameConflict: conflict }
      }
      directory={directory}
      onBack={() => setStep("source")}
      onValuesChange={setValues}
      onContinue={() => {
        setConflict(undefined);
        setStep("review");
      }}
    />
  );
}

export const AddNameTaken: Story = {
  render: () => <NameTaken />,
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    await waitFor(() =>
      expect(dialog.getByText("This plugin can't be added")).toBeVisible(),
    );
    await expect(dialog.getByRole("button", { name: "Add" })).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    const name = dialog.getByRole("textbox", { name: "Name" });
    await userEvent.clear(name);
    await userEvent.type(name, "team-calendar");
    await userEvent.click(dialog.getByRole("button", { name: "Continue" }));
    await expect(dialog.getByText("team-calendar · v2.4.1")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Add" })).toBeEnabled();
  },
};

/**
 * Second step of a package with a plugin server. Run on starts on each
 * member's computer, so there are no environment variable fields (PD-65).
 */
export const AddReview: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "review",
        review: crmReview,
        runOn: "device",
        secrets: {},
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    const options = dialog.getAllByRole("radio");
    await expect(
      dialog.queryByRole("tab", { name: "Browse plugins" }),
    ).toBeNull();
    await expect(options[0]).toHaveAccessibleName("Each member's computer");
    await expect(options[0]).toBeChecked();
    await expect(dialog.queryByLabelText("CRM_API_KEY")).toBeNull();
  },
};

/** A plugin admin picks the workspace server: one field per empty environment variable. */
export const AddReviewOnServer: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "review",
        review: crmReview,
        runOn: "server",
        secrets: {},
      }}
    />
  ),
};

/** Finder Tags picks each member's computer, so there are no fields (완료 조건 11). */
export const AddReviewOnDevice: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "review",
        review: {
          plugin: finderTagsPlugin,
          version: "0.3.0",
          entryPoints: ["Home"],
          fileTypes: [],
          domains: [],
          skillCount: 1,
          kind: "package",
          secretKeys: ["TAG_PREFIX"],
        },
        runOn: "device",
        secrets: {},
      }}
    />
  ),
};

/**
 * This server can't run plugin servers (PX-19). Workspace server is disabled with the server's
 * reason, and each member's computer is chosen even if the package declares server.
 */
export const AddReviewServerUnavailable: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "review",
        review: crmReview,
        runOn: "device",
        secrets: {},
      }}
      serverUnavailableReason="This server can't run plugin servers. It needs a container runtime."
    />
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    const server = dialog.getByRole("radio", { name: "Workspace server" });
    await expect(server).toHaveAttribute("aria-checked", "false");
    const gap = (label: string) => {
      const title = dialog.getByText(label);
      const description = title.nextElementSibling;
      if (!description) throw new Error("Missing Run on description");
      return (
        description.getBoundingClientRect().top -
        title.getBoundingClientRect().bottom
      );
    };
    await expect(gap("Workspace server")).toBeCloseTo(
      gap("Each member's computer"),
    );
    await expect(
      dialog.getByText(/This server can't run plugin servers/),
    ).toBeVisible();
  },
};

/** A package with screens only and no Global entry point (PK-08, PA-04). */
export const AddReviewNoHome: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "review",
        review: {
          ...crmReview,
          entryPoints: ["File (.company)"],
          noHomeExtension: "company",
          kind: "screens",
          secretKeys: [],
          domains: [],
          skillCount: 0,
        },
        runOn: "device",
        secrets: {},
      }}
    />
  ),
};

function remoteReviewStory(
  connection: PluginConnection,
  expectedLabel: string | null,
): Story {
  const onConnect = fn();
  const onAdd = fn();
  return {
    render: () => (
      <AddPluginDialog
        open
        workspaceName={workspace.name}
        content={{
          step: "review",
          review: { ...calendarReview, connection },
          runOn: "server",
          secrets: {},
        }}
        onConnect={onConnect}
        onAdd={onAdd}
      />
    ),
    play: async ({ canvasElement }) => {
      const dialog = within(
        await within(canvasElement.ownerDocument.body).findByRole("dialog"),
      );
      const add = dialog.getByRole("button", { name: "Add" });
      if (expectedLabel === null) {
        await expect(add).toBeDisabled();
        await userEvent.click(dialog.getByRole("button", { name: "Connect" }));
        await expect(onConnect).toHaveBeenCalledOnce();
        await expect(onAdd).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() =>
        expect(dialog.getByText(expectedLabel)).toBeVisible(),
      );
      await expect(
        dialog.queryByRole("button", { name: "Connect" }),
      ).toBeNull();
      await expect(add).toBeEnabled();
      await userEvent.click(add);
      await expect(onAdd).toHaveBeenCalledOnce();
    },
  };
}

export const AddReviewConnect = remoteReviewStory(
  { connected: false, account: null },
  null,
);

export const AddReviewConnectedWithoutAccount = remoteReviewStory(
  { connected: true, account: null },
  "Connected",
);

export const AddReviewConnectedWithAccount = remoteReviewStory(
  { connected: true, account: "Anna" },
  "Connected as Anna",
);

/** An old label does not authorize Add after the server reports a disconnect. */
export const AddReviewDisconnectedWithPreviousAccount = remoteReviewStory(
  { connected: false, account: "Anna" },
  null,
);

/** Add on the workspace server starts the plugin and checks it (PA-14). */
export const AddStarting: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "review",
        review: crmReview,
        runOn: "server",
        secrets: { CRM_API_KEY: "sk-live-0000" },
        starting: true,
      }}
    />
  ),
};

export const AddStartFailed: Story = {
  render: () => (
    <AddPlugin
      content={{
        step: "review",
        review: crmReview,
        runOn: "server",
        secrets: { CRM_API_KEY: "sk-live-0000" },
        startError:
          "The server didn't answer the MCP initialize request in 30 seconds.",
      }}
    />
  ),
};

export const SetUp: Story = {
  render: () => (
    <SetUpPluginDialog
      open
      plugin={finderTagsPlugin}
      keys={["TAG_PREFIX"]}
      values={{}}
    />
  ),
};

/** From a widget's Review (PX-14). */
export const AllowToRun: Story = {
  render: () => (
    <AllowPluginDialog open plugin={finderTagsPlugin} {...finderTagsAllow} />
  ),
};

/** Moving to the workspace server asks for the shared values (PX-12). */
export const RunOnServer: Story = {
  render: () => (
    <AlertDialog open>
      <ChangeRunOnDialogContent
        plugin={finderTagsPlugin}
        runOn="server"
        secretKeys={["TAG_PREFIX"]}
      />
    </AlertDialog>
  ),
};

export const RunOnEachComputer: Story = {
  render: () => (
    <AlertDialog open>
      <ChangeRunOnDialogContent plugin={crmPlugin} runOn="device" />
    </AlertDialog>
  ),
};

export const Remove: Story = {
  render: () => (
    <AlertDialog open>
      <RemovePluginDialogContent
        plugin={crmPlugin}
        workspaceName={workspace.name}
      />
    </AlertDialog>
  ),
};

/** Closing 한빛.company while CRM has unsaved edits (CF-12). */
export const CloseWithoutSaving: Story = {
  render: () => (
    <AlertDialog open>
      <CloseWithoutSavingDialogContent
        plugin={crmPlugin}
        fileName="한빛.company"
      />
    </AlertDialog>
  ),
};

const localProjects = [
  { id: "project-a", name: "Project A", branch: "feat/PRA-001-company-files" },
];

/** New Company from the 거래처 folder (CF-13). */
export const NewCustomFile: Story = {
  render: () => (
    <NewCustomFileDialog
      open
      fileType={{ extension: "company", name: "Company" }}
      projects={localProjects}
      projectId="project-a"
      folders={["", "docs", "거래처"]}
      folder="거래처"
      name="다온"
    />
  ),
};

export const NewDocumentLongName: Story = {
  render: () => (
    <NewCustomFileDialog
      open
      fileType={{ extension: "pptx", name: "Slides presentation" }}
      projects={[{ id: "project-a", name: "Project A", branch: "main" }]}
      projectId="project-a"
      folders={["", "docs"]}
      folder=""
      name={"Campaign ".repeat(8).trim()}
    />
  ),
};

/** The same path is taken. */
export const NewCustomFileTaken: Story = {
  render: () => (
    <NewCustomFileDialog
      open
      fileType={{ extension: "company", name: "Company" }}
      projects={localProjects}
      projectId="project-a"
      folders={["", "docs", "거래처"]}
      folder="거래처"
      name="한빛"
      taken
    />
  ),
};

/** The chosen folder is ignored by Git (07 Dialog, PD-68). */
export const NewCustomFileIgnoredFolder: Story = {
  render: () => (
    <NewCustomFileDialog
      open
      fileType={{ extension: "company", name: "Company" }}
      projects={localProjects}
      projectId="project-a"
      folders={["", "docs", "거래처", "ignored"]}
      folder="ignored"
      folderIgnored
      name="다온"
    />
  ),
};

/** The file name with its extension exceeds 255 UTF-8 bytes (07 Dialog, PD-68). */
export const NewCustomFileNameTooLong: Story = {
  render: () => (
    <NewCustomFileDialog
      open
      fileType={{ extension: "company", name: "Company" }}
      projects={localProjects}
      projectId="project-a"
      folders={["", "docs", "거래처"]}
      folder="거래처"
      name={"가".repeat(83)}
    />
  ),
};

export const SetUpLong: Story = {
  render: () => (
    <SetUpPluginDialog
      open
      plugin={finderTagsPlugin}
      keys={Array.from({ length: 24 }, (_, i) => "TAG_PREFIX_" + (i + 1))}
      values={{}}
      error="Couldn't save your settings."
    />
  ),
};
