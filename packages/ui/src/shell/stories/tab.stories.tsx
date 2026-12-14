import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  FloatingTabList,
  HorizontalTabList,
  type ShellTab,
  Tab,
  type TabType,
  VerticalTabList,
} from "@work-system/ui/shell/tab";
import {
  Building2Icon,
  FileTextIcon,
  HashIcon,
  MessageSquareTextIcon,
  SquareDashedIcon,
} from "lucide-react";
import { expect } from "storybook/test";

// Reproduces the Tab component set (node 200:10805): Type × State × Split.

const meta = {
  title: "Shell/Tab",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const pane = { title: "Tab Example", icon: <SquareDashedIcon /> };

function TabRow({ type }: { type: TabType }) {
  const width = type === "vertical" ? "w-53" : undefined;
  return (
    <div className="flex items-center gap-8">
      <div className={width}>
        <Tab type={type} state="default" {...pane} />
      </div>
      <div className={width}>
        <Tab type={type} state="active" {...pane} />
      </div>
      {type !== "floating" && (
        <>
          <div className={width}>
            <Tab type={type} state="default" {...pane} split={pane} />
          </div>
          <div className={width}>
            <Tab type={type} state="active" {...pane} split={pane} />
          </div>
        </>
      )}
    </div>
  );
}

export const Variants: Story = {
  render: () => (
    <div className="flex flex-col gap-8 bg-sidebar p-4">
      <TabRow type="horizontal" />
      <TabRow type="vertical" />
      <TabRow type="floating" />
    </div>
  ),
};

export const LongTitle: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-4 bg-sidebar p-4">
      <Tab
        type="horizontal"
        state="active"
        title="Investigate why CSV export times out on workspaces with more than 50,000 rows"
        icon={<SquareDashedIcon />}
      />
      <Tab
        type="floating"
        state="default"
        title="Investigate why CSV export times out on workspaces with more than 50,000 rows"
        icon={<SquareDashedIcon />}
      />
    </div>
  ),
};

const previewPane = {
  title: "Threads",
  icon: <MessageSquareTextIcon />,
  preview: true,
};
const keptPane = { title: "Project A | 잡담", icon: <HashIcon /> };

/** Preview tabs (P-038). The italic title marks the tab that the next sidebar menu click reuses. */
export const PreviewTabs: Story = {
  render: () => (
    <div className="flex flex-col gap-8 bg-sidebar p-4">
      {(["horizontal", "vertical"] as const).map((type) => {
        const width = type === "vertical" ? "w-53" : undefined;
        return (
          <div key={type} className="flex items-center gap-8">
            <div className={width}>
              <Tab type={type} state="default" {...previewPane} />
            </div>
            <div className={width}>
              <Tab type={type} state="active" {...previewPane} />
            </div>
            <div className={width}>
              <Tab type={type} state="active" {...keptPane} />
            </div>
            <div className={width}>
              <Tab
                type={type}
                state="active"
                {...keptPane}
                split={previewPane}
              />
            </div>
          </div>
        );
      })}
    </div>
  ),
};

function FileTabLists({
  documentUnsaved,
  companyUnsaved,
}: {
  documentUnsaved: boolean;
  companyUnsaved: boolean;
}) {
  const company: ShellTab = {
    id: "company",
    title: "한빛.company",
    icon: <Building2Icon />,
    unsaved: companyUnsaved,
    unread: true,
  };
  const tabs: ShellTab[] = [
    {
      id: "files",
      title: "spec.md",
      icon: <FileTextIcon />,
      unsaved: documentUnsaved,
      split: company,
    },
    { id: "readme", title: "README.md", icon: <FileTextIcon /> },
  ];
  return (
    <div className="flex flex-col gap-6 bg-sidebar p-4">
      <HorizontalTabList tabs={tabs} activeTabId="readme" />
      <div className="w-61">
        <VerticalTabList tabs={tabs} activeTabId="readme" />
      </div>
      <FloatingTabList tabs={[company]} />
    </div>
  );
}

/** Toggle either file's unsaved state in Controls. Hover the company tab to reveal its close button. */
export const UnsavedPanes: StoryObj<typeof FileTabLists> = {
  args: { documentUnsaved: true, companyUnsaved: true },
  render: FileTabLists,
  play: async ({ canvas, args }) => {
    const documentName = args.documentUnsaved
      ? /spec\.md.*unsaved changes/i
      : /^spec\.md$/;
    const companyName = args.companyUnsaved
      ? /한빛\.company.*unsaved changes.*unread/i
      : /한빛\.company\s*, unread/i;
    await expect(
      canvas.getAllByRole("button", { name: documentName }),
    ).toHaveLength(2);
    await expect(
      canvas.getAllByRole("button", { name: companyName }),
    ).toHaveLength(3);
  },
};

export const UnsavedFirstPane: StoryObj<typeof FileTabLists> = {
  ...UnsavedPanes,
  args: { documentUnsaved: true, companyUnsaved: false },
};

export const UnsavedSecondPane: StoryObj<typeof FileTabLists> = {
  ...UnsavedPanes,
  args: { documentUnsaved: false, companyUnsaved: true },
};
