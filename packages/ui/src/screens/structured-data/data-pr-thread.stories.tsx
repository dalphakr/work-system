import { MultiFileDiff } from "@pierre/diffs/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ActivityRow } from "@work-system/ui/patterns/pr/activity-row";
import {
  ApplyDataChangesButton,
  DataChanges,
  type DataChangesProps,
  type DataChangesStatus,
  HiddenDataChanges,
  HiddenDataComments,
} from "@work-system/ui/patterns/pr/data-changes";
import {
  DiffFile,
  DiffSection,
  diffOptions,
  diffThemeStyle,
} from "@work-system/ui/patterns/pr/diff";
import {
  MergeButton,
  MergeFailure,
} from "@work-system/ui/patterns/pr/merge-button";
import {
  postReviewers,
  sectionCounts,
} from "@work-system/ui/patterns/pr/pr.fixtures";
import { PRPost } from "@work-system/ui/patterns/pr/pr-post";
import type {
  ChangedFile,
  PullRequestSection,
  PullRequestState,
} from "@work-system/ui/patterns/pr/pr-types";
import {
  SummaryGroup,
  SummarySection,
} from "@work-system/ui/patterns/pr/summary";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import {
  customersDiffColumns,
  customersDiffRows,
  customersTarget,
  ordersDiffColumns,
  ordersDiffRows,
  ordersStructureDiff,
  ordersTarget,
} from "@work-system/ui/patterns/structured-data/data-diff.fixtures";
import {
  CustomerRowComment,
  FilteredDataDiff,
} from "@work-system/ui/patterns/structured-data/data-diff-story.fixtures";
import {
  anna,
  jinsu,
  mina,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { pullRequestThreadTabs } from "@work-system/ui/screens/issue/issue-thread.fixtures";
import {
  ComposerStandIn,
  ReferenceWindow,
  TabFrame,
  TabHeaderStandIn,
  threadFloatingTabs,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import { pullRequestTab } from "@work-system/ui/shell/stories/fixtures";
import { FloatingTabDialog } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { GitPullRequestIcon } from "lucide-react";
import type { ReactNode } from "react";

const meta = {
  title: "Screens/Structured Data/PR thread",
  component: ThreadScreen,
  parameters: { layout: "fullscreen" },
  args: { rootPost: null, children: null },
} satisfies Meta<typeof ThreadScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** PRA-004 changes a report and the customers it lists (08 완료 조건 12). */
const reportFile: ChangedFile = {
  path: "docs/report.md",
  additions: 18,
  deletions: 4,
};
const reportFiles = [reportFile];

const reportDiff = {
  oldFile: {
    name: "docs/report.md",
    contents: "# Monthly report\n\n## Customers\n\nActive customers: 7\n",
  },
  newFile: {
    name: "docs/report.md",
    contents:
      "# Monthly report\n\n## Customers\n\nActive customers: 8\nEnterprise customers: 4\n",
  },
};

const customersReady = { ...customersTarget, conflict: false };

type PullRequestProps = {
  size?: ThreadSize;
  state: PullRequestState;
  stateDetail?: string;
  mergeButton?: ReactNode;
  mergeFailure?: ReactNode;
  dataApply?: boolean;
  files?: ChangedFile[];
  dataChanges: DataChangesProps;
  section?: PullRequestSection;
  children: ReactNode;
};

function PullRequestPost({
  size = "standard",
  state,
  stateDetail,
  mergeButton,
  mergeFailure,
  dataApply,
  files = reportFiles,
  dataChanges,
  section = "comments",
}: Omit<PullRequestProps, "children">) {
  return (
    <PRPost
      size={size}
      author={jinsu}
      timestamp="November 27, 2026"
      state={state}
      stateDetail={stateDetail}
      reviewers={postReviewers}
      mergeButton={mergeButton}
      mergeFailure={mergeFailure}
      dataApply={dataApply}
      files={files}
      dataChanges={
        <DataChanges onTargetSelect={() => undefined} {...dataChanges} />
      }
      section={section}
      sectionCounts={{ ...sectionCounts, diff: files.length + 2 }}
    >
      <p>
        Adds the enterprise segment to the monthly report and updates the
        customers it lists.
      </p>
    </PRPost>
  );
}

/** A PR thread tab of PRA-004 with its data changes. */
function PullRequestTab({ children, ...post }: PullRequestProps) {
  const size = post.size ?? "standard";
  return (
    <TabFrame>
      <ThreadScreen
        header={<TabHeaderStandIn kind="thread" />}
        rootPost={<PullRequestPost {...post} />}
        composer={<ComposerStandIn size={size} placeholder="Reply..." />}
      >
        {children}
      </ThreadScreen>
    </TabFrame>
  );
}

function Window({
  children,
  floating,
}: {
  children: ReactNode;
  floating?: ReactNode;
}) {
  return (
    <ReferenceWindow
      tabs={pullRequestThreadTabs}
      activeTabId={pullRequestTab.id}
      floatingTabs={threadFloatingTabs}
      floating={floating}
    >
      {children}
    </ReferenceWindow>
  );
}

/** Comments & Activities with the data activities of 08 DR-05 and 03 MG-09. */
function timeline(
  size: ThreadSize,
  {
    mergedOnGitHub = false,
    hiddenWarehouse = false,
  }: { mergedOnGitHub?: boolean; hiddenWarehouse?: boolean } = {},
) {
  return [
    <div key="opened">
      <ActivityRow
        size={size}
        kind="draft-opened"
        actor={jinsu}
        timestamp="2 hours ago"
      >
        Opened with 1 commit
      </ActivityRow>
      <ActivityRow
        size={size}
        kind="data"
        actor={jinsu}
        timestamp="2 hours ago"
      >
        Updated data in public.customers
      </ActivityRow>
      <ActivityRow
        size={size}
        kind="data"
        actor={jinsu}
        timestamp="2 hours ago"
      >
        {hiddenWarehouse
          ? "Updated data in a database you can't access"
          : "Updated data in sales.orders"}
      </ActivityRow>
    </div>,
    <ThreadRow
      key="review"
      size={size}
      author={anna}
      timestamp="1 hour ago"
      status="approved"
      actions={<ThreadActions context="review" />}
      attachments={
        hiddenWarehouse ? <HiddenDataComments count={2} /> : undefined
      }
    >
      <p>The report numbers match the customers changes.</p>
    </ThreadRow>,
    ...(mergedOnGitHub
      ? [
          <ActivityRow
            key="merged"
            size={size}
            kind="merged"
            actor={mina}
            timestamp="20 minutes ago"
          >
            Merged on GitHub. Data changes not applied yet
          </ActivityRow>,
        ]
      : []),
  ];
}

/** Files and data changes that apply to the original data. */
export const DataChangesReady: Story = {
  name: "Data changes",
  render: () => (
    <Window>
      <PullRequestTab
        state="ready-to-merge"
        mergeButton={<MergeButton method="squash" />}
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: [{ kind: "can-apply" }],
        }}
      >
        {timeline("standard")}
      </PullRequestTab>
    </Window>
  ),
};

/** 08 DR-12: a change doesn't apply to the original data, so the merge is off. */
export const ConflictsWithOriginalData: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="data-conflicts"
        mergeButton={
          <MergeButton
            method="squash"
            disabledReason="Conflicts with original data"
          />
        }
        dataChanges={{
          targets: [customersTarget, ordersTarget],
          status: [{ kind: "conflicts", count: 1 }],
        }}
      >
        {timeline("standard")}
      </PullRequestTab>
    </Window>
  ),
};

/** 08 DR-12: an RDB with Require review lacks an approval from another member. */
export const DatabaseReviewRequired: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="review-required"
        mergeButton={
          <MergeButton method="squash" disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: [
            { kind: "can-apply" },
            { kind: "needs-approval", databaseName: "Warehouse" },
          ],
        }}
      >
        {timeline("standard")}
      </PullRequestTab>
    </Window>
  ),
};

/** 08 DR-12: the data changed after the last approval, so the approval doesn't count. */
export const ChangedAfterApproval: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="review-required"
        mergeButton={
          <MergeButton method="squash" disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: [
            { kind: "can-apply" },
            { kind: "needs-approval", databaseName: "Warehouse" },
            { kind: "changed-after-approval" },
          ],
        }}
      >
        {timeline("standard")}
      </PullRequestTab>
    </Window>
  ),
};

const approvalNotCounted: DataChangesStatus[] = [
  { kind: "can-apply" },
  { kind: "needs-approval", databaseName: "Warehouse" },
  { kind: "approval-not-counted", databaseName: "Warehouse" },
  { kind: "approval-not-counted" },
];

/**
 * 08 DR-12 (P-308): the viewer approved, but isn't a member of Warehouse or of
 * an RDB they can't read, so the approval doesn't count for them.
 */
export const ApprovalNotCounted: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="review-required"
        mergeButton={
          <MergeButton method="squash" disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: approvalNotCounted,
        }}
      >
        {timeline("standard")}
      </PullRequestTab>
    </Window>
  ),
};

/** The same lines in a 710 wide split tab. */
export const ApprovalNotCountedSplit: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        size="compact"
        state="review-required"
        mergeButton={
          <MergeButton method="squash" disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: approvalNotCounted,
        }}
      >
        {timeline("compact")}
      </PullRequestTab>
      <PullRequestTab
        size="compact"
        state="review-required"
        section="diff"
        mergeButton={
          <MergeButton method="squash" disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: approvalNotCounted,
        }}
      >
        {diff("compact")}
      </PullRequestTab>
    </Window>
  ),
};

/** The same lines in a 480 wide floating tab. */
export const ApprovalNotCountedFloating: Story = {
  render: () => (
    <Window
      floating={
        <FloatingTabDialog
          title="PRA-004"
          header={
            <TabHeader
              layout="narrow"
              path={["Project A"]}
              current={{ label: "PRA-004", icon: <GitPullRequestIcon /> }}
            />
          }
          footer={<ComposerStandIn size="floating" placeholder="Reply..." />}
        >
          <ThreadScreen
            rootPost={
              <PullRequestPost
                size="floating"
                state="review-required"
                mergeButton={
                  <MergeButton
                    method="squash"
                    disabledReason="Review required"
                  />
                }
                dataChanges={{
                  targets: [customersReady, ordersTarget],
                  status: approvalNotCounted,
                }}
              />
            }
          >
            {timeline("floating")}
          </ThreadScreen>
        </FloatingTabDialog>
      }
    >
      <PullRequestTab
        state="review-required"
        mergeButton={
          <MergeButton method="squash" disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: [{ kind: "can-apply" }],
        }}
      >
        {timeline("standard")}
      </PullRequestTab>
    </Window>
  ),
};

/**
 * 03 MG-09: merged on GitHub before anyone approved the data. Data not applied
 * with its reason, and Apply data changes in place of the merge button.
 */
export const DataNotApplied: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="data-not-applied"
        stateDetail="Review required"
        mergeButton={
          <ApplyDataChangesButton disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady],
          status: [
            { kind: "needs-approval", databaseName: "Workspace" },
            { kind: "not-applied", databaseName: "Workspace" },
          ],
        }}
      >
        {timeline("standard", { mergedOnGitHub: true })}
      </PullRequestTab>
    </Window>
  ),
};

/** 03 MG-09: merged on GitHub while a change conflicts with the original data. */
export const DataNotAppliedConflicts: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="data-not-applied"
        stateDetail="Conflicts with original data"
        mergeButton={
          <ApplyDataChangesButton disabledReason="Conflicts with original data" />
        }
        dataChanges={{
          targets: [customersTarget],
          status: [
            { kind: "conflicts", count: 1 },
            { kind: "not-applied", databaseName: "Workspace" },
          ],
        }}
      >
        {timeline("standard", { mergedOnGitHub: true })}
      </PullRequestTab>
    </Window>
  ),
};

/** Approved after the merge on GitHub: Apply data changes is on (08 완료 조건 12의 4). */
export const ApplyDataChanges: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="data-not-applied"
        stateDetail="Review required"
        mergeButton={<ApplyDataChangesButton />}
        dataChanges={{
          targets: [customersReady],
          status: [
            { kind: "can-apply" },
            { kind: "not-applied", databaseName: "Workspace" },
          ],
        }}
      >
        {timeline("standard", { mergedOnGitHub: true })}
      </PullRequestTab>
    </Window>
  ),
};

/** 08 DR-22: the data is being applied. */
export const ApplyingData: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="data-not-applied"
        stateDetail="Review required"
        mergeButton={<ApplyDataChangesButton pending />}
        dataChanges={{
          targets: [customersReady],
          status: [
            { kind: "can-apply" },
            { kind: "not-applied", databaseName: "Workspace" },
          ],
        }}
      >
        {timeline("standard", { mergedOnGitHub: true })}
      </PullRequestTab>
    </Window>
  ),
};

/** 08 DR-15의 4: Workspace is applied and Warehouse is not. Apply data changes tries again. */
export const ApplyFailed: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="data-not-applied"
        mergeButton={<ApplyDataChangesButton />}
        dataApply
        mergeFailure={
          <MergeFailure reason="Couldn't apply data to Warehouse." />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: [
            { kind: "applied", databaseName: "Workspace" },
            { kind: "not-applied", databaseName: "Warehouse" },
          ],
        }}
      >
        {timeline("standard", { mergedOnGitHub: true })}
      </PullRequestTab>
    </Window>
  ),
};

/**
 * A data pull request without GitHub stays open when an RDB fails, and only the
 * remaining RDB is applied on the next merge (08 DR-15의 4, 완료 조건 12의 5).
 */
export const DataPullRequestPartlyApplied: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="ready-to-merge"
        files={[]}
        mergeButton={<MergeButton method="squash" />}
        dataApply
        mergeFailure={
          <MergeFailure reason="Couldn't apply data to Warehouse." />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: [
            { kind: "applied", databaseName: "Workspace" },
            { kind: "not-applied", databaseName: "Warehouse" },
          ],
        }}
      >
        {timeline("standard")}
      </PullRequestTab>
    </Window>
  ),
};

/**
 * 03 PR-16 for a member who can't read Warehouse: one line in place of its
 * changes, its name left out of the status and activity, and its comments counted.
 */
export const DatabaseYouCantAccess: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="review-required"
        mergeButton={
          <MergeButton method="squash" disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady],
          hiddenChanges: true,
          status: [{ kind: "can-apply" }, { kind: "needs-approval" }],
        }}
      >
        {timeline("standard", { hiddenWarehouse: true })}
      </PullRequestTab>
    </Window>
  ),
};

/** 08 DR-17: a Private pull request opened away from the device that keeps its changes. */
export const PrivateOnAnotherDevice: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        state="draft"
        dataChanges={{ targets: [], elsewhere: true }}
      >
        {timeline("standard").slice(0, 1)}
      </PullRequestTab>
    </Window>
  ),
};

function diff(size: ThreadSize, { hidden = false } = {}) {
  return (
    <DiffSection size={size} files={reportFiles}>
      <DiffFile file={reportFile} defaultOpen={false}>
        <MultiFileDiff
          oldFile={reportDiff.oldFile}
          newFile={reportDiff.newFile}
          options={diffOptions}
          style={diffThemeStyle}
        />
      </DiffFile>
      <FilteredDataDiff
        target={customersTarget}
        columns={customersDiffColumns}
        rows={customersDiffRows}
        issueKey="PRA-004"
        onKeepOriginal={() => undefined}
        onKeepChange={() => undefined}
        onCommentRow={() => undefined}
        onCommentCell={() => undefined}
        comments={{ "2": <CustomerRowComment /> }}
      />
      {hidden ? (
        <HiddenDataChanges className="w-full max-w-310.5 rounded-lg border" />
      ) : (
        <DataDiff
          target={ordersTarget}
          columns={ordersDiffColumns}
          rows={ordersDiffRows}
          structure={ordersStructureDiff}
          onCommentRow={() => undefined}
          onCommentCell={() => undefined}
        />
      )}
    </DiffSection>
  );
}

/** 08 DR-07: data diffs follow the file diffs in the Diff section. */
export const DiffTab: Story = {
  name: "Diff section",
  render: () => (
    <Window>
      <PullRequestTab
        state="data-conflicts"
        section="diff"
        mergeButton={
          <MergeButton
            method="squash"
            disabledReason="Conflicts with original data"
          />
        }
        dataChanges={{
          targets: [customersTarget, ordersTarget],
          status: [{ kind: "conflicts", count: 1 }],
        }}
      >
        {diff("standard")}
      </PullRequestTab>
    </Window>
  ),
};

/** The Diff section for a member who can't read Warehouse (08 DR-20). */
export const DiffTabDatabaseYouCantAccess: Story = {
  name: "Diff section, database you can't access",
  render: () => (
    <Window>
      <PullRequestTab
        state="data-conflicts"
        section="diff"
        mergeButton={
          <MergeButton
            method="squash"
            disabledReason="Conflicts with original data"
          />
        }
        dataChanges={{
          targets: [customersTarget],
          hiddenChanges: true,
          status: [{ kind: "conflicts", count: 1 }],
        }}
      >
        {diff("standard", { hidden: true })}
      </PullRequestTab>
    </Window>
  ),
};

/**
 * Summary for a member who can't read Warehouse (03 PR-16의 5): the shared
 * section and Workspace's section, then one line in place of Warehouse's section.
 */
export const SummaryDatabaseYouCantAccess: Story = {
  name: "Summary, database you can't access",
  render: () => (
    <Window>
      <PullRequestTab
        state="review-required"
        section="summary"
        mergeButton={
          <MergeButton method="squash" disabledReason="Review required" />
        }
        dataChanges={{
          targets: [customersReady],
          hiddenChanges: true,
          status: [{ kind: "can-apply" }, { kind: "needs-approval" }],
        }}
      >
        <SummarySection state="ready">
          <SummaryGroup
            index={1}
            total={2}
            title="Count enterprise customers in the report"
            description={
              <p>The monthly report adds a line for enterprise customers.</p>
            }
          >
            <DiffFile file={reportFile} defaultOpen={false}>
              <MultiFileDiff
                oldFile={reportDiff.oldFile}
                newFile={reportDiff.newFile}
                options={diffOptions}
                style={diffThemeStyle}
              />
            </DiffFile>
          </SummaryGroup>
          <SummaryGroup
            index={2}
            total={2}
            title="Update customers in Workspace"
            description={
              <p>Acme Corporation becomes active and Oscorp is added.</p>
            }
          >
            <DataDiff
              target={customersReady}
              columns={customersDiffColumns}
              rows={customersDiffRows}
              defaultOpen={false}
            />
          </SummaryGroup>
          <HiddenDataChanges className="w-full max-w-310.5 rounded-lg border" />
        </SummarySection>
      </PullRequestTab>
    </Window>
  ),
};

/** Split tabs, 710 wide each: Data not applied beside its Diff section. */
export const Split: Story = {
  render: () => (
    <Window>
      <PullRequestTab
        size="compact"
        state="data-not-applied"
        mergeButton={<ApplyDataChangesButton />}
        dataApply
        mergeFailure={
          <MergeFailure reason="Couldn't apply data to Warehouse." />
        }
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: [
            { kind: "applied", databaseName: "Workspace" },
            { kind: "not-applied", databaseName: "Warehouse" },
          ],
        }}
      >
        {timeline("compact", { mergedOnGitHub: true })}
      </PullRequestTab>
      <PullRequestTab
        size="compact"
        state="data-conflicts"
        section="diff"
        mergeButton={
          <MergeButton
            method="squash"
            disabledReason="Conflicts with original data"
          />
        }
        dataChanges={{
          targets: [customersTarget, ordersTarget],
          status: [{ kind: "conflicts", count: 1 }],
        }}
      >
        {diff("compact")}
      </PullRequestTab>
    </Window>
  ),
};

/** The 480 wide floating tab: Data not applied with Apply data changes. */
export const Floating: Story = {
  render: () => (
    <Window
      floating={
        <FloatingTabDialog
          title="PRA-004"
          header={
            <TabHeader
              layout="narrow"
              path={["Project A"]}
              current={{ label: "PRA-004", icon: <GitPullRequestIcon /> }}
            />
          }
          footer={<ComposerStandIn size="floating" placeholder="Reply..." />}
        >
          <ThreadScreen
            rootPost={
              <PullRequestPost
                size="floating"
                state="data-not-applied"
                stateDetail="Review required"
                mergeButton={
                  <ApplyDataChangesButton disabledReason="Review required" />
                }
                dataChanges={{
                  targets: [customersReady, ordersTarget],
                  status: [
                    { kind: "needs-approval", databaseName: "Workspace" },
                    { kind: "not-applied", databaseName: "Workspace" },
                    { kind: "not-applied", databaseName: "Warehouse" },
                  ],
                }}
              />
            }
          >
            {timeline("floating", { mergedOnGitHub: true })}
          </ThreadScreen>
        </FloatingTabDialog>
      }
    >
      <PullRequestTab
        state="ready-to-merge"
        mergeButton={<MergeButton method="squash" />}
        dataChanges={{
          targets: [customersReady, ordersTarget],
          status: [{ kind: "can-apply" }],
        }}
      >
        {timeline("standard")}
      </PullRequestTab>
    </Window>
  ),
};
