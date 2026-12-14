import { MultiFileDiff } from "@pierre/diffs/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { diffOptions, diffThemeStyle } from "@work-system/ui/patterns/pr/diff";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import {
  customerEntityDefinition,
  customerEntityTarget,
  customersDiffColumns,
  customersDiffRows,
  customersTarget,
  ordersDiffColumns,
  ordersDiffRows,
  ordersStructureDiff,
  ordersTarget,
} from "@work-system/ui/patterns/structured-data/data-diff.fixtures";
import { FilteredDataDiff } from "@work-system/ui/patterns/structured-data/data-diff-story.fixtures";
import type { DataBranch } from "@work-system/ui/patterns/structured-data/structured-data-types";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import type { TabHeaderLayout } from "@work-system/ui/shell/tab-header";
import { FileDiffIcon } from "lucide-react";
import { useState } from "react";
import {
  LocalChangesScreen,
  type LocalChangesScreenProps,
  LocalChangesTabHeader,
  LocalChangesTableMenu,
} from "./local-changes-screen";
import {
  customersTab,
  StructuredDataWindow,
  TableStory,
  workspaceTab,
} from "./structured-data.fixtures";

const meta = {
  title: "Screens/Structured Data/Local changes",
  component: LocalChangesScreen,
  parameters: { layout: "fullscreen" },
  args: { state: "ready" },
} satisfies Meta<typeof LocalChangesScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const localChangesTab: ShellTab = {
  id: "data-workspace-local-changes",
  title: "Local changes",
  icon: <FileDiffIcon />,
};

const tabs = [workspaceTab, customersTab, localChangesTab];

const originalBranch: DataBranch = { kind: "original" };
const issueBranch: DataBranch = {
  kind: "issue",
  issueKey: "PRA-006",
  title: "Add partner orders",
};

/** Workspace's local changes on the Original branch: customers and the Customer Entity. */
function OriginalChanges({
  layout,
  initialSelected = [],
  state = "ready",
}: {
  layout: TabHeaderLayout;
  initialSelected?: string[];
  state?: LocalChangesScreenProps["state"];
}) {
  const [selected, setSelected] = useState(initialSelected);
  const select = (id: string) => (picked: boolean) =>
    setSelected(
      picked ? [...selected, id] : selected.filter((item) => item !== id),
    );
  return (
    <LocalChangesScreen
      state={state}
      header={
        layout === "narrow" ? undefined : (
          <LocalChangesTabHeader
            layout={layout}
            databaseName="Workspace"
            branch={originalBranch}
            selectedCount={selected.length}
            empty={state !== "ready"}
          />
        )
      }
    >
      <FilteredDataDiff
        target={customersTarget}
        columns={customersDiffColumns}
        rows={customersDiffRows}
        conflictOwner="mine"
        selected={selected.includes(customersTarget.id)}
        onSelectedChange={select(customersTarget.id)}
        menu={<LocalChangesTableMenu />}
        onKeepOriginal={() => undefined}
        onKeepChange={() => undefined}
        onDiscardRow={() => undefined}
      />
      <DataDiff
        target={customerEntityTarget}
        selected={selected.includes(customerEntityTarget.id)}
        onSelectedChange={select(customerEntityTarget.id)}
        menu={<LocalChangesTableMenu />}
        defaultOpen={false}
        definition={
          <MultiFileDiff
            oldFile={customerEntityDefinition.oldFile}
            newFile={customerEntityDefinition.newFile}
            options={diffOptions}
            style={diffThemeStyle}
          />
        }
      />
    </LocalChangesScreen>
  );
}

/**
 * The Original branch of an RDB with Require review off. Apply changes applies
 * everything, Agent rows carry the bot icon, and a conflict offers Keep original
 * and Keep mine. Hover a row for Discard.
 */
export const OriginalBranch: Story = {
  render: () => (
    <StructuredDataWindow tabs={tabs} activeTabId={localChangesTab.id}>
      <TabFrame>
        <OriginalChanges layout="wide" />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** With a table picked, the header button reads Apply selected. */
export const ApplySelected: Story = {
  render: () => (
    <StructuredDataWindow tabs={tabs} activeTabId={localChangesTab.id}>
      <TabFrame>
        <OriginalChanges layout="wide" initialSelected={[customersTarget.id]} />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** An Issue branch: Open issue in place of Apply changes, and no Checkboxes. */
export const IssueBranch: Story = {
  render: () => (
    <StructuredDataWindow tabs={tabs} activeTabId={localChangesTab.id}>
      <TabFrame>
        <LocalChangesScreen
          state="ready"
          header={
            <LocalChangesTabHeader
              layout="wide"
              databaseName="Warehouse"
              branch={issueBranch}
            />
          }
        >
          <FilteredDataDiff
            target={ordersTarget}
            columns={ordersDiffColumns}
            rows={ordersDiffRows.map((row) => ({
              ...row,
              recordedBy: "Claude Code",
            }))}
            structure={ordersStructureDiff}
            conflictOwner="mine"
            menu={<LocalChangesTableMenu />}
            onDiscardRow={() => undefined}
          />
        </LocalChangesScreen>
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** Split tabs, 710 wide each: the local changes beside the table. */
export const Split: Story = {
  render: () => (
    <StructuredDataWindow tabs={tabs} activeTabId={localChangesTab.id}>
      <TabFrame>
        <TableStory />
      </TabFrame>
      <TabFrame>
        <OriginalChanges layout="wide" />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** The 480 wide floating tab. Its narrow header has no actions. */
export const Floating: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={tabs}
      activeTabId={customersTab.id}
      floating={
        <FloatingTabDialog
          title="Local changes"
          header={
            <LocalChangesTabHeader
              layout="narrow"
              databaseName="Workspace"
              branch={originalBranch}
            />
          }
        >
          <OriginalChanges layout="narrow" />
        </FloatingTabDialog>
      }
    >
      <TabFrame>
        <TableStory />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** No local changes on this device. */
export const Empty: Story = {
  render: () => (
    <StructuredDataWindow tabs={tabs} activeTabId={localChangesTab.id}>
      <TabFrame>
        <OriginalChanges layout="wide" state="empty" />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** The same address on another device or with the local runtime disconnected (08 DV-16). */
export const OnAnotherDevice: Story = {
  render: () => (
    <StructuredDataWindow tabs={tabs} activeTabId={localChangesTab.id}>
      <TabFrame>
        <OriginalChanges layout="wide" state="elsewhere" />
      </TabFrame>
    </StructuredDataWindow>
  ),
};
