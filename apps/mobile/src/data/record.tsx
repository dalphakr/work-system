import { listEntities } from "@work-system/protocol/entities";
import type {
  OriginalRowsPage,
  OriginalTableDescription,
  ProductCellReference,
} from "@work-system/protocol/rdb-structure";
import {
  CopyIcon,
  KeyRoundIcon,
  ListTodoIcon,
  LockIcon,
  MessageCircleIcon,
  NetworkIcon,
} from "lucide-react";
import { useEffectEvent, useLayoutEffect, useState } from "react";
import { appleUI } from "../native";
import type { Route } from "../navigation";
import { useHold } from "../press";
import { useReaderDiscussion } from "../reader-discussion";
import { IconButton, Page, Row } from "../ui";
import { useApp, useCopy, useRead } from "../workspace";
import { displayCell, entityKey, type RowValues, recordFields } from "./read";
import { ReaderBar } from "./reader";
import { groupDigits, numeric } from "./values";
import "./record.css";

type Column = OriginalTableDescription["columns"][number];
type RecordData = Pick<
  OriginalRowsPage["rows"][number],
  "row_anchor" | "references" | "values"
>;
type TableRoute = Extract<Route, { kind: "table" }>;

// UIKit sees the outer web view, not the record scrolling inside it. Protect
// the first field at rest and restore the native edge as it scrolls under the bar.
export function useRecordEdge(fieldFirst: boolean) {
  const [atStart, setAtStart] = useState(true);
  return {
    fixedHeader: appleUI && fieldFirst && atStart,
    onScroll: appleUI
      ? (list: HTMLDivElement) => setAtStart(list.scrollTop <= 0)
      : undefined,
  };
}

function RecordField({
  name,
  raw,
  reference,
  keyColumn,
  type,
  showType,
}: {
  name: string;
  raw: RowValues[string] | undefined;
  reference?: ProductCellReference;
  keyColumn: boolean;
  type?: string;
  showType: boolean;
}) {
  const ui = useApp();
  const copy = useCopy();
  const masked = reference && reference.state !== "visible";
  const identifier = keyColumn || /(^|_)id$/i.test(name);
  const value = displayCell(raw, reference);
  const plain = reference ? value : raw;
  const copyable = !masked && !!plain;
  const showCopy = copyable && identifier && !reference;
  const copyValue = () => {
    if (copyable) copy(plain);
  };
  const held = useHold(copyValue);
  const link: Route | undefined =
    reference?.state === "visible"
      ? reference.kind === "issue" || reference.kind === "thread"
        ? { kind: "thread", id: reference.id }
        : reference.kind === "channel"
          ? { kind: "channel", id: reference.id }
          : undefined
      : undefined;
  const number = !identifier && !reference && type && numeric(type);
  const Icon =
    reference?.state === "restricted"
      ? LockIcon
      : reference?.state === "visible" && reference.kind === "issue"
        ? ListTodoIcon
        : link
          ? MessageCircleIcon
          : undefined;
  const content = (
    <>
      {Icon && <Icon aria-hidden size={16} />}
      <span>{number ? groupDigits(value) : value}</span>
    </>
  );
  return (
    <div>
      <dt>
        {keyColumn && <KeyRoundIcon size={14} role="img" aria-label="Key" />}
        <span>{name}</span>
        {showType && type && <code>{type}</code>}
      </dt>
      <dd
        data-dim={masked || (!reference && !raw) || undefined}
        data-numeric={!!number || undefined}
      >
        {link ? (
          <button
            className="dr-field-link"
            type="button"
            aria-label={`Open ${value}`}
            {...held}
            onClick={() => ui.go(link)}
          >
            {content}
          </button>
        ) : (
          <span className="dr-field-value" {...(copyable ? held : {})}>
            {content}
          </span>
        )}
        {copyable && (
          <IconButton
            label={`Copy ${name}`}
            icon={CopyIcon}
            className={showCopy ? "dr-copy" : "dr-copy on-focus"}
            onClick={copyValue}
          />
        )}
      </dd>
    </div>
  );
}

export function RecordFields({
  row,
  columns,
  keys,
  showTypes = true,
}: {
  row: RecordData;
  columns?: readonly Column[];
  keys: readonly string[];
  showTypes?: boolean;
}) {
  const byName = new Map(columns?.map((c) => [c.name, c]));
  return (
    <dl className="dr-record-fields">
      {recordFields(row.values, keys, columns).map((name) => (
        <RecordField
          key={name}
          name={name}
          raw={row.values[name]}
          reference={row.references?.[name]}
          keyColumn={keys.includes(name)}
          type={byName.get(name)?.type}
          showType={showTypes}
        />
      ))}
    </dl>
  );
}

export function RecordPage({
  route,
  row,
  columns,
  keys: primary,
  index,
  back,
}: {
  route: TableRoute;
  row: RecordData;
  columns: readonly Column[];
  keys?: readonly string[];
  index: number;
  back?: () => void;
}) {
  const ui = useApp();
  const leave = useEffectEvent(() => back?.());
  const inline = !!back;
  useLayoutEffect(() => {
    if (!inline) return;
    const up = (event: Event) => {
      if (event.defaultPrevented || document.querySelector("dialog[open]"))
        return;
      event.preventDefault();
      leave();
    };
    window.addEventListener("reader-back", up);
    return () => window.removeEventListener("reader-back", up);
  }, [inline]);
  const discussion = useReaderDiscussion(
    row.row_anchor
      ? {
          kind: "data",
          data: { rdb: route.rdbId, schema: route.schema, table: route.table },
          anchor: row.row_anchor,
        }
      : undefined,
  );
  const entities = useRead(
    listEntities,
    { rdb: route.rdbId, branch: route.branch, includeManualLinks: true },
    true,
    "data",
  );
  const keys =
    primary ??
    columns.filter((column) => column.primary_key).map((column) => column.name);
  const titleKey =
    keys[0] ??
    columns.find(({ name }) => row.values[name] && !row.references?.[name])
      ?.name;
  const ref = titleKey && row.references?.[titleKey];
  // Never fall back to the raw value of a restricted product reference.
  const title =
    titleKey && (!ref || ref.state === "visible")
      ? ref
        ? ref.label
        : row.values[titleKey]
      : undefined;
  const related = entities.isSuccess
    ? entities.data.entities.flatMap((entity) => {
        if (
          entity.broken ||
          entity.key_table !== route.table ||
          entity.key_schema !== route.schema
        )
          return [];
        const key = entityKey(entity.key_columns, row.values, row.references);
        return key ? [{ entity, key }] : [];
      })
    : [];
  const edge = useRecordEdge(related.length === 0);
  return (
    <Page
      className="dr-row"
      onScroll={edge.onScroll}
      customScroll={inline}
      header={
        <ReaderBar
          fixedHeader={edge.fixedHeader}
          title={title || `Row ${index + 1}`}
          context={route.table}
          discussion={discussion}
          back={back}
        />
      }
    >
      {related.length > 0 && (
        <div className="dr-related-entities">
          {related.map(({ entity, key }) => (
            <Row
              key={entity.id}
              className="fr-row"
              aria-label={entity.display_name}
              icon={NetworkIcon}
              label={entity.display_name}
              detail="Open entity"
              arrow
              onClick={() =>
                ui.go({
                  kind: "entity",
                  name: entity.name,
                  entityId: entity.id,
                  rdbId: route.rdbId,
                  branch: route.branch,
                  key,
                })
              }
            />
          ))}
        </div>
      )}
      <RecordFields row={row} columns={columns} keys={keys} />
    </Page>
  );
}
