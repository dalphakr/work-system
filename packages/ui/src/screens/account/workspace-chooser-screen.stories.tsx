import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { RemoveWorkspaceDialogContent } from "@work-system/ui/patterns/account/workspace-menu";
import {
  type WorkspaceChooserRow,
  WorkspaceChooserScreen,
  type WorkspaceChooserScreenProps,
} from "./workspace-chooser-screen";

const meta = {
  title: "Screens/Account/Workspace chooser",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const design: WorkspaceChooserRow = {
  key: "design",
  workspaceName: "Design",
  email: "alex@example.com",
  serverAddress: "https://design.example.com",
  signedIn: true,
};
const team = {
  ...design,
  key: "team",
  workspaceName: "Company",
  serverAddress: "https://team.example.com",
};
const shared = {
  ...design,
  workspaceName: "WorkspaceForTheInternationalDesignAndResearchDepartment",
};
const first = {
  ...shared,
  email: "international.product.design.and.research.team.one@example.com",
};
const second = {
  ...shared,
  key: "other",
  email: "international.product.design.and.research.team.two@example.com",
  signedIn: false,
};
const noop = () => {};
function chooser(props: Partial<WorkspaceChooserScreenProps> = {}): Story {
  return {
    render: () => (
      <WorkspaceChooserScreen
        rows={[design, { ...team, current: true }]}
        onAdd={noop}
        onSelect={noop}
        onUpdateAddress={noop}
        onRemove={noop}
        onBack={noop}
        {...props}
      />
    ),
  };
}
export const Default = chooser();
export const TwoAccountsSameServer = chooser({ rows: [first, second] });
export const Opening = chooser({ rows: [design, { ...team, opening: true }] });
export const RowFailed = chooser({
  rows: [
    {
      ...first,
      failure:
        "Couldn't open the workspace. The server took too long to respond.",
    },
    second,
  ],
});
export const KeychainUnavailable = chooser({
  rows: [
    {
      ...first,
      failure:
        "This Mac can't access the saved account. Try again when keychain access is available.",
    },
    second,
  ],
});
export const ListFailed = chooser({
  rows: [],
  listFailed: true,
  onRetryList: noop,
  onBack: undefined,
});
export const ServerFailed = chooser({
  rows: [design, team],
  server: {
    state: "failed",
    reason:
      "The built-in server didn't start. Check the server log and try again.",
  },
  onRetryServer: noop,
  onOpenServerLog: noop,
});
export const ThisMacRemoved = chooser({ onOpenThisMac: noop });
export const ManyRows = chooser({
  rows: Array.from({ length: 9 }, (_, index) => ({
    ...design,
    key: String(index),
    email: `member${index + 1}@example.com`,
  })),
});
export const RemoveConfirm: Story = {
  render: () => (
    <AlertDialog defaultOpen>
      <RemoveWorkspaceDialogContent
        workspaceName={first.workspaceName}
        email={first.email}
        serverAddress={first.serverAddress}
        localWork={{ state: "counted", dataChanges: 2, agentThreads: 1 }}
      />
    </AlertDialog>
  ),
};
export const Narrow480: Story = {
  ...RowFailed,
  name: "Narrow 480",
  globals: { viewport: { value: "narrow", isRotated: false } },
};
