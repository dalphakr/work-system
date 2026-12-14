import type { Meta, StoryObj } from "@storybook/react-vite";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import {
  FileTabBody,
  type FileTabContent,
} from "@work-system/ui/patterns/files/file-tab-body";
import { FileTabHeader } from "@work-system/ui/patterns/files/file-tab-header";
import {
  projectA,
  projectAPaths,
  projects,
} from "@work-system/ui/patterns/files/files.fixtures";
import type { LocalChange } from "@work-system/ui/patterns/files/files-types";
import { ProjectFilesMenu } from "@work-system/ui/patterns/files/project-files-menu";
import {
  CrmCompanies,
  type CrmCompaniesView,
  CrmCompanyDetail,
  type CrmCompanyDetailProps,
  CrmCompanyPreview,
} from "@work-system/ui/patterns/plugin/crm-example";
import { PluginFileMenuItems } from "@work-system/ui/patterns/plugin/open-with-menu";
import {
  companyIcon,
  crmCompanies,
  crmMembers,
  crmPlugin,
  hanbit,
  markdownPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginTabHeader } from "@work-system/ui/patterns/plugin/plugin-tab-header";
import { PluginView } from "@work-system/ui/patterns/plugin/plugin-view";
import { PluginWidget } from "@work-system/ui/patterns/plugin/plugin-widget";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { Sidebar, type SidebarProps } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import type { ReactNode } from "react";
import {
  crmTab,
  PinnedCrmWindow,
  pinnedStoryApps,
  useStoryAppPins,
} from "./pinned-crm.fixtures";
import { PluginScreen } from "./plugin-screen";

// The example plugin CRM (07 AG-09) in the places of 완료 조건 1: 한빛.company
// in a file tab, its Preview in a document and a thread, and the Global screen
// of the pinned CRM. The plugin draws these inside its iframe.

const meta = {
  title: "Screens/Plugin/CRM example",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <StoryWindow>
        <Story />
      </StoryWindow>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const hanbitPath = hanbit.path;
const hanbitChange: LocalChange = {
  path: `${hanbitPath}/profile.json`,
  status: "modified",
};

function FilesSidebar({
  activePath,
  pinnedApps = pinnedStoryApps,
  onUnpinApp,
}: Pick<SidebarProps, "onUnpinApp"> & {
  activePath: string;
  pinnedApps?: SidebarProps["pinnedApps"];
}) {
  const folders = activePath.split("/").slice(0, -1);
  return (
    <Sidebar
      selectedAppId="project-files"
      pinnedApps={pinnedApps}
      onUnpinApp={onUnpinApp}
      account={account}
      workspace={workspace}
    >
      <ProjectFilesMenu
        projects={projects}
        projectId={projectA.id}
        client="desktop"
        currentIssue={{ issueKey: "PRA-002", stage: "draft" }}
        state="ready"
        paths={[
          ...projectAPaths,
          "docs/고객 현황.md",
          ...crmCompanies.map((company) => company.path),
        ]}
        changes={[{ path: hanbitPath, status: "modified" }]}
        filter=""
        expandedPaths={folders.map((_, index) =>
          folders.slice(0, index + 1).join("/"),
        )}
        activePath={activePath}
        customFileTypes={[
          { extension: "company", name: "Company", icon: companyIcon },
        ]}
      />
    </Sidebar>
  );
}

function fileTab(path: string, icon?: ReactNode): ShellTab {
  return {
    id: `file-${path}`,
    title: path.slice(path.lastIndexOf("/") + 1),
    icon: icon ?? <FileIcon path={path} />,
  };
}

/** 한빛.company in a main tab: 06's file tab with CRM's File screen. */
function CompanyFileTab({
  source = "local",
  ...props
}: Partial<CrmCompanyDetailProps> & { source?: "local" | "remote" }) {
  const tab = fileTab(hanbitPath, companyIcon);
  return (
    <AppShell
      sidebar={<FilesSidebar activePath={hanbitPath} />}
      tabs={[channelTab, tab]}
      activeTabId={tab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <FileTabHeader
          layout="wide"
          projectName="Project A"
          path={hanbitPath}
          source={source}
          client={source === "local" ? "desktop" : "runtime-disconnected"}
          branch={source === "local" ? projectA.branch : "main"}
          hasCurrentIssue={source === "local"}
          change={source === "local" ? hanbitChange : undefined}
          commentCount={props.commentCounts?.owner ?? 0}
          icon={companyIcon}
          menuItems={<PluginFileMenuItems />}
        />
        <FileTabBody
          path={hanbitPath}
          source={source}
          content={{
            kind: "plugin",
            view: (
              <PluginView plugin={crmPlugin} content={{ state: "ready" }}>
                <CrmCompanyDetail
                  company={hanbit}
                  members={crmMembers}
                  readOnly={source === "remote"}
                  {...props}
                />
              </PluginView>
            ),
          }}
        />
      </TabFrame>
    </AppShell>
  );
}

/** B changed the status to Active and saved it (완료 조건 1, step 9). */
export const CompanyDetail: Story = {
  render: () => <CompanyFileTab />,
};

/** An edit not saved yet: Save is on. */
export const CompanyDetailEditing: Story = {
  render: () => <CompanyFileTab dirty />,
};

/**
 * Anna's comment on Owner (step 11) and the quote that points at it (step 12):
 * the field shows the count and the inline comment highlight.
 */
export const CompanyDetailComment: Story = {
  render: () => (
    <CompanyFileTab commentCounts={{ owner: 1 }} highlightedField="owner" />
  ),
};

/** The default branch from GitHub with the local runtime disconnected: read only. */
export const CompanyDetailReadOnly: Story = {
  render: () => <CompanyFileTab source="remote" />,
};

/** In a floating tab (480). */
export const CompanyDetailFloating: Story = {
  render: () => {
    const tab = fileTab(hanbitPath, companyIcon);
    return (
      <AppShell
        sidebar={<FilesSidebar activePath={hanbitPath} />}
        tabs={[channelTab]}
        activeTabId={channelTab.id}
        floatingTabs={[tab, ...exampleFloatingTabs]}
        openFloatingTabId={tab.id}
        floatingTab={
          <FloatingTabDialog
            title={tab.title}
            header={
              <FileTabHeader
                layout="narrow"
                projectName="Project A"
                path={hanbitPath}
                source="local"
                client="desktop"
                branch={projectA.branch}
                hasCurrentIssue
                commentCount={1}
                icon={companyIcon}
              />
            }
          >
            <FileTabBody
              path={hanbitPath}
              source="local"
              narrow
              content={{
                kind: "plugin",
                view: (
                  <PluginView plugin={crmPlugin} content={{ state: "ready" }}>
                    <CrmCompanyDetail
                      company={hanbit}
                      members={crmMembers}
                      commentCounts={{ owner: 1 }}
                      narrow
                    />
                  </PluginView>
                ),
              }}
            />
          </FloatingTabDialog>
        }
      >
        <TabFrame>
          <div className="flex flex-1 items-center justify-center bg-muted text-sm text-muted-foreground">
            # 잡담
          </div>
        </TabFrame>
      </AppShell>
    );
  },
};

const previewWidget = (
  <PluginWidget
    plugin={{ ...crmPlugin, icon: companyIcon }}
    file={{ name: "한빛.company" }}
    frame="main"
    content={{ state: "ready", height: 80 }}
  >
    <CrmCompanyPreview company={hanbit} />
  </PluginWidget>
);

/** `![[거래처/한빛.company]]` in docs/고객 현황.md (step 10). */
export const PreviewInDocument: Story = {
  render: () => {
    const path = "docs/고객 현황.md";
    const tab = fileTab(path);
    const document: FileTabContent = {
      kind: "plugin",
      view: (
        <PluginView plugin={markdownPlugin} content={{ state: "ready" }}>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <article className="mx-auto flex w-full max-w-200 flex-col gap-4 px-6 pt-6 pb-24">
              <h1 className="text-heading-1 font-semibold">고객 현황</h1>
              <p>Accounts we're renewing this quarter.</p>
              {previewWidget}
            </article>
          </div>
        </PluginView>
      ),
    };
    return (
      <AppShell
        sidebar={<FilesSidebar activePath={path} />}
        tabs={[channelTab, tab]}
        activeTabId={tab.id}
        floatingTabs={exampleFloatingTabs}
      >
        <TabFrame>
          <FileTabHeader
            layout="wide"
            projectName="Project A"
            path={path}
            source="local"
            client="desktop"
            branch={projectA.branch}
            hasCurrentIssue
            change={{ path, status: "added" }}
            commentCount={0}
            menuItems={<PluginFileMenuItems />}
          />
          <FileTabBody path={path} source="local" content={document} />
        </TabFrame>
      </AppShell>
    );
  },
};

function GlobalWindow({ view }: { view: CrmCompaniesView }) {
  return (
    <PinnedCrmWindow activePath={view === "list" ? "" : "/pipeline"}>
      <CrmCompanies companies={crmCompanies} view={view} />
    </PinnedCrmWindow>
  );
}

export const GlobalList: Story = {
  render: () => <GlobalWindow view="list" />,
};

export const GlobalPipeline: Story = {
  render: () => <GlobalWindow view="pipeline" />,
};

/** Split view (710 each): the Pipeline beside 한빛.company. */
export const SplitView: Story = {
  render: function CrmSplitView() {
    const pins = useStoryAppPins();
    const companyTab = fileTab(hanbitPath, companyIcon);
    const tab: ShellTab = {
      ...crmTab,
      split: { title: companyTab.title, icon: companyTab.icon },
    };
    return (
      <AppShell
        sidebar={
          <FilesSidebar
            activePath={hanbitPath}
            pinnedApps={pins.apps}
            onUnpinApp={pins.unpin}
          />
        }
        tabs={[channelTab, tab]}
        activeTabId={tab.id}
        floatingTabs={exampleFloatingTabs}
      >
        <TabFrame>
          <PluginScreen
            plugin={crmPlugin}
            header={
              <PluginTabHeader
                layout="wide"
                plugin={crmPlugin}
                pinned={pins.apps.some((app) => app.id === crmPlugin.name)}
                onPinnedChange={(next) => pins.setPinned(crmPlugin, next)}
              />
            }
            content={{ state: "ready" }}
          >
            <CrmCompanies companies={crmCompanies} view="pipeline" />
          </PluginScreen>
        </TabFrame>
        <TabFrame>
          <FileTabHeader
            layout="wide"
            projectName="Project A"
            path={hanbitPath}
            source="local"
            client="desktop"
            branch={projectA.branch}
            hasCurrentIssue
            change={hanbitChange}
            commentCount={1}
            icon={companyIcon}
          />
          <FileTabBody
            path={hanbitPath}
            source="local"
            content={{
              kind: "plugin",
              view: (
                <PluginView plugin={crmPlugin} content={{ state: "ready" }}>
                  <CrmCompanyDetail
                    company={hanbit}
                    members={crmMembers}
                    commentCounts={{ owner: 1 }}
                  />
                </PluginView>
              ),
            }}
          />
        </TabFrame>
      </AppShell>
    );
  },
};
