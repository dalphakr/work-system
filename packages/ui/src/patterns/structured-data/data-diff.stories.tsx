import { MultiFileDiff } from "@pierre/diffs/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { diffOptions, diffThemeStyle } from "@work-system/ui/patterns/pr/diff";
import { useState } from "react";
import { DataChangesPicker } from "./data-changes-picker";
import { DataDiff } from "./data-diff";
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
} from "./data-diff.fixtures";
import {
  CustomerRowComment,
  FilteredDataDiff,
} from "./data-diff-story.fixtures";

const meta = {
  title: "Patterns/Structured Data/Data diff",
  component: DataDiff,
  parameters: { layout: "padded" },
  args: { target: customersTarget },
} satisfies Meta<typeof DataDiff>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Rows of a pull request (08 DR-07): changed columns only, the previous value
 * struck through, a conflict with Keep original and Keep pull request, and an
 * inline comment. Hover a row or cell for its plus button.
 */
export const Rows: Story = {
  render: () => (
    <FilteredDataDiff
      target={customersTarget}
      columns={customersDiffColumns}
      rows={customersDiffRows}
      onKeepOriginal={() => undefined}
      onKeepChange={() => undefined}
      onCommentRow={() => undefined}
      onCommentCell={() => undefined}
      comments={{ "2": <CustomerRowComment /> }}
      hasMore
    />
  ),
};

/** A structure change comes first: the column lists before and after, then Show SQL. */
export const Structure: Story = {
  render: () => (
    <FilteredDataDiff
      target={ordersTarget}
      columns={ordersDiffColumns}
      rows={ordersDiffRows}
      structure={ordersStructureDiff}
    />
  ),
};

const activeCustomersView = {
  id: "workspace.public.active_customers",
  kind: "table",
  tableKind: "view",
  name: "active_customers",
  databaseName: "Workspace",
  schemaName: "public",
  counts: { added: 0, modified: 0, deleted: 0 },
  schemaChanged: true,
} as const;

/**
 * A replaced view (08 DE-09, DV-03): a table-kind target with the eye icon, its
 * columns before and after, and the SELECT on each side as SQL.
 */
export const ReplaceView: Story = {
  render: () => (
    <DataDiff
      target={activeCustomersView}
      structure={{
        columns: [
          {
            name: "id",
            change: "unchanged",
            before: "bigint",
            after: "bigint",
          },
          { name: "name", change: "unchanged", before: "text", after: "text" },
          { name: "segment", change: "added", after: "text" },
        ],
        edits: [
          {
            label: "Definition",
            format: "sql",
            before:
              "SELECT customers.id,\n    customers.name\n   FROM customers\n  WHERE customers.status = 'active'::text;",
            after:
              "SELECT customers.id,\n    customers.name,\n    customers.segment\n   FROM customers\n  WHERE customers.status = ANY (ARRAY['active'::text, 'trial'::text]);",
          },
        ],
        sql: "CREATE OR REPLACE VIEW public.active_customers AS\n SELECT customers.id,\n    customers.name,\n    customers.segment\n   FROM customers\n  WHERE customers.status = ANY (ARRAY['active'::text, 'trial'::text]);",
      }}
    />
  ),
};

/** A new view: the empty side of each line reads None. */
export const CreateView: Story = {
  render: () => (
    <DataDiff
      target={{ ...activeCustomersView, name: "trial_customers" }}
      structure={{
        columns: [
          { name: "id", change: "added", after: "bigint" },
          { name: "name", change: "added", after: "text" },
        ],
        edits: [
          { label: "View", before: null, after: "public.trial_customers" },
          {
            label: "Definition",
            format: "sql",
            before: null,
            after:
              "SELECT customers.id,\n    customers.name\n   FROM customers\n  WHERE customers.status = 'trial'::text;",
          },
        ],
        sql: "CREATE VIEW public.trial_customers AS\n SELECT customers.id,\n    customers.name\n   FROM customers\n  WHERE customers.status = 'trial'::text;",
      }}
    />
  ),
};

/** An Entity or Metric View definition is a YAML line diff. */
export const Definition: Story = {
  render: () => (
    <DataDiff
      target={customerEntityTarget}
      definition={
        <MultiFileDiff
          oldFile={customerEntityDefinition.oldFile}
          newFile={customerEntityDefinition.newFile}
          options={diffOptions}
          style={diffThemeStyle}
        />
      }
    />
  ),
};

/** An Agent recorded the definition change: the header ends with the bot icon (08 DA-06). */
export const DefinitionRecordedByAgent: Story = {
  render: () => (
    <DataDiff
      target={{ ...customerEntityTarget, recordedBy: "Claude Code" }}
      definition={
        <MultiFileDiff
          oldFile={customerEntityDefinition.oldFile}
          newFile={customerEntityDefinition.newFile}
          options={diffOptions}
          style={diffThemeStyle}
        />
      }
    />
  ),
};

/** A long table name truncates before the counts, Badges, and the Agent icon. */
export const StructureRecordedByAgentLongName: Story = {
  render: () => (
    <FilteredDataDiff
      target={{
        ...ordersTarget,
        name: "order_fulfillment_events_by_warehouse_and_carrier_region",
        recordedBy: "Claude Code",
      }}
      columns={ordersDiffColumns}
      rows={ordersDiffRows}
      structure={ordersStructureDiff}
    />
  ),
};

/** Conflicts without Keep pull request open the row on the Issue branch in the desktop app. */
export const ConflictKinds: Story = {
  render: () => (
    <DataDiff
      target={customersTarget}
      columns={customersDiffColumns}
      issueKey="PRA-004"
      onKeepOriginal={() => undefined}
      onKeepChange={() => undefined}
      onEditConflict={() => undefined}
      rows={[
        {
          key: "6",
          change: "modified",
          values: { id: 6, segment: "enterprise" },
          previousValues: { segment: "mid-market" },
          conflict: { kind: "modified-deleted" },
        },
        {
          key: "13",
          change: "added",
          values: { id: 13, name: "Oscorp", segment: "enterprise" },
          conflict: {
            kind: "added",
            originalValues: { name: "Oscorp Industries", segment: "smb" },
          },
        },
        {
          key: "14",
          change: "added",
          values: { id: 14, name: "Northwind Traders" },
          conflict: { kind: "constraint", constraint: "customers_name_key" },
        },
      ]}
    />
  ),
};

/**
 * The composer's PR type lists the Issue's local changes under the files. Only
 * data changes: the file side reads No file changes. The second box is an app
 * that isn't connected to its local runtime, which can't add them (08 DV-16).
 */
export const ComposerDataChanges: Story = {
  render: function Render() {
    const [selected, setSelected] = useState([
      customersTarget.id,
      ordersTarget.id,
    ]);
    return (
      <div className="flex max-w-120 flex-col gap-4">
        <div className="flex flex-col gap-1 rounded-lg border p-2">
          <span className="px-2 text-xs font-medium text-muted-foreground">
            Files
          </span>
          <p className="px-2 py-1 text-sm text-muted-foreground">
            No file changes
          </p>
          <DataChangesPicker
            client="desktop"
            targets={[{ ...customersTarget, conflict: false }, ordersTarget]}
            selected={selected}
            onSelectedChange={(id, picked) =>
              setSelected(
                picked
                  ? [...selected, id]
                  : selected.filter((item) => item !== id),
              )
            }
          />
        </div>
        <div className="rounded-lg border p-2">
          <DataChangesPicker
            client="runtime-disconnected"
            targets={[]}
            selected={[]}
          />
        </div>
      </div>
    );
  },
};
