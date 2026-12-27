import { getEntity } from "@work-system/protocol/entities";

import { MessageCircleIcon, NetworkIcon, Table2Icon } from "lucide-react";

import type { Route } from "../navigation";
import { Group, Header, Page, Row, State } from "../ui";
import { useApp, useRead } from "../workspace";
import { useCloseOnAccessLoss } from "./access";

import { describeCount, displayCell } from "./read";
import { DataState } from "./reader";
import { Properties, useOpenRecord } from "./table";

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
  useCloseOnAccessLoss(state.isError);
  const detail = state.isSuccess ? state.data : undefined,
    entity = detail?.entity;
  const record = useOpenRecord(
    detail?.linked.flatMap((link) => link.rows) ?? [],
  );
  const label =
    entity?.label_column && detail?.row
      ? displayCell(
          detail.row.values[entity.label_column],
          detail.row.references?.[entity.label_column],
        )
      : undefined;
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
      header={
        <Header
          title={label || entity?.display_name || route.name}
          context={label ? entity?.display_name : "Entity"}
        />
      }
    >
      <State
        query={state}
        empty={detail?.state !== "ready" && "This row is no longer available."}
      >
        {detail?.row && <Properties row={detail.row} />}
        {!!detail?.threads.length && (
          <Group title="Discussions">
            {detail.threads.map((v) => (
              <Row
                key={v.id}
                label={v.firstLine}
                icon={MessageCircleIcon}
                arrow
                onClick={() => ui.go({ kind: "thread", id: v.id })}
              />
            ))}
          </Group>
        )}
        {detail?.linked.map((link) => (
          <Group
            key={`${link.schema_name}.${link.table_name}`}
            title={link.table_name}
            action={
              <small>{describeCount(link.row_count, link.count_kind)}</small>
            }
          >
            {link.rows.map((item, i) => (
              <Row
                key={i}
                label={Object.keys(item.values)
                  .slice(0, 4)
                  .map((k) => displayCell(item.values[k], item.references?.[k]))
                  .join(" · ")}
                onClick={() =>
                  ui.show(
                    link.table_name,
                    <Properties row={item} record={record} />,
                  )
                }
              />
            ))}
            <Row
              label="Open table"
              icon={Table2Icon}
              onClick={() =>
                ui.go({
                  kind: "table",
                  rdbId: route.rdbId,
                  branch: route.branch,
                  entityLink: {
                    entity: route.name,
                    entityId: route.entityId,
                    key: route.key,
                  },
                  schema: link.schema_name,
                  table: link.table_name,
                })
              }
            />
          </Group>
        ))}
      </State>
    </Page>
  );
}
