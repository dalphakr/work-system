import { getEntity } from "@work-system/protocol/entities";
import { tableCommands } from "@work-system/protocol/rdb-structure";

import { NetworkIcon, Table2Icon } from "lucide-react";

import type { Route } from "../navigation";
import { Header, Page, State } from "../ui";
import { useApp, useRead } from "../workspace";
import { useCloseOnAccessLoss } from "./access";

import { LinkedRecords } from "./linked";
import { displayCell } from "./read";
import { DataState, useLookupFailure } from "./reader";
import { RecordFields, useRecordEdge } from "./record";
import { useOpenRecord } from "./table";

export { MetricPage } from "./metric";

export function EntityPage({
  route,
}: {
  route: Extract<Route, { kind: "entity" }>;
}) {
  const ui = useApp();
  const state = useRead(
    getEntity,
    {
      rdb: route.rdbId,
      branch: route.branch,
      entity: route.name,
      entityId: route.entityId,
      key: route.key,
      includeManualLinks: true,
    },
    true,
    "data",
  );
  const detail = state.isSuccess ? state.data : undefined,
    entity = detail?.entity;
  const description = useRead(
    tableCommands.describe,
    {
      rdb: route.rdbId,
      schema: entity?.key_schema ?? "",
      table: entity?.key_table ?? "",
      branch: route.branch,
    },
    detail?.state === "ready" && !!entity,
    "data",
  );
  const failure = useLookupFailure(
    "Entity",
    state,
    detail?.state === "ready" ? description : undefined,
  );
  useCloseOnAccessLoss(state.isError || !!failure);
  const record = useOpenRecord(
    detail?.state === "ready" ? detail.linked.flatMap((link) => link.rows) : [],
  );
  const edge = useRecordEdge(!!detail?.row);
  if (failure) return failure;
  const label =
    entity?.label_column && detail?.row
      ? displayCell(
          detail.row.values[entity.label_column],
          detail.row.references?.[entity.label_column],
        )
      : undefined;
  if (entity && detail?.state === "broken" && ui.api.platform === "android") {
    return (
      <Page header={<Header title={entity.display_name} context="Entity" />}>
        <DataState
          center
          icon={NetworkIcon}
          title="The key of this entity no longer exists."
          text="Its key table or key column was deleted. Ask a database admin to fix it on desktop."
        />
      </Page>
    );
  }
  if (entity && detail?.state === "missing_row") {
    return (
      <Page header={<Header title={entity.display_name} context="Entity" />}>
        <DataState
          center
          icon={NetworkIcon}
          title="This entity is no longer available"
          text={`Its row in ${entity.key_schema}.${entity.key_table} was deleted or its key changed. Open the table to find it again.`}
          action={
            <button
              type="button"
              className="dr-button"
              onClick={() =>
                ui.go({
                  kind: "table",
                  rdbId: route.rdbId,
                  branch: route.branch,
                  schema: entity.key_schema,
                  table: entity.key_table,
                })
              }
            >
              <Table2Icon size={16} aria-hidden />
              Open table
            </button>
          }
        />
      </Page>
    );
  }
  return (
    <Page
      className="dr-entity"
      onScroll={edge.onScroll}
      header={
        <Header
          fixedHeader={edge.fixedHeader}
          title={label || entity?.display_name || route.name}
          context={label ? entity?.display_name : "Entity"}
        />
      }
    >
      <State
        fill
        query={state}
        empty={detail?.state !== "ready" && "This row is no longer available."}
      >
        {detail?.row && (
          <RecordFields
            showTypes={false}
            row={detail.row}
            columns={
              description.isSuccess ? description.data.columns : undefined
            }
            keys={detail.entity.key_columns}
          />
        )}
        {detail && (
          <LinkedRecords detail={detail} route={route} record={record} />
        )}
      </State>
    </Page>
  );
}
