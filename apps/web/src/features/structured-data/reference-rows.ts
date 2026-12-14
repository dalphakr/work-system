import { useQueries } from "@tanstack/react-query";
import { firstLine } from "@work-system/markdown/first-line";
import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  type OriginalTableDescription,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import type {
  ReferenceOption,
  ReferenceSearch,
} from "@work-system/ui/patterns/structured-data/cell-editor";
import type {
  DataColumn,
  DataColumnReference,
  WorkSystemReference,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import { useState } from "react";
import type { z } from "zod";
import type { ScreenProps } from "../../feature";
import { findCreatedTable } from "./created-table";
import type { Entity } from "./entity-links";

/** Rows offered for a foreign key at a time (08 DE-02). The search narrows them. */
const REFERENCE_LIMIT = 20;

type LocalChanges = z.infer<typeof dataChange>[];
type Values = Record<string, unknown>;

/**
 * How the rows of one referenced table are searched and shown. The typed text
 * is matched against every search column, and each row becomes one option.
 */
type Lookup = {
  searchColumns: string[];
  option: (value: string, values: Values) => ReferenceOption;
};

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

/** 08 DB-13: rows of work_system show the target's chip and are found by name. */
const productLookups: Record<
  string,
  {
    kind: WorkSystemReference["kind"];
    searchColumns: string[];
    label: (values: Values) => string;
    avatarUrl?: (values: Values) => string | undefined;
  }
> = {
  members: {
    kind: "member",
    searchColumns: ["name"],
    label: (values) => text(values.name),
    avatarUrl: (values) => text(values.avatar_url) || undefined,
  },
  projects: {
    kind: "project",
    searchColumns: ["name"],
    label: (values) => text(values.name),
  },
  channels: {
    kind: "channel",
    searchColumns: ["name"],
    label: (values) => text(values.name),
  },
  threads: {
    kind: "thread",
    searchColumns: ["body"],
    label: (values) => firstLine(text(values.body)),
  },
  issues: {
    kind: "issue",
    searchColumns: ["key", "title"],
    label: (values) => `${text(values.key)} ${text(values.title)}`,
  },
};

const textType = /^(text|character|varchar|citext|bpchar|name)\b/;

/**
 * The column that tells referenced rows apart (08 DE-02): the Entity's label
 * column when the table is an Entity's key table (EN-02), otherwise the
 * table's first text column. The same column is used for every row.
 */
export function referenceLabelColumn(
  reference: DataColumnReference,
  entities: readonly Entity[],
  description: OriginalTableDescription | undefined,
) {
  const entity = entities.find(
    (entry) =>
      entry.key_schema === reference.schema &&
      entry.key_table === reference.table &&
      entry.label_column,
  );
  if (entity?.label_column && entity.label_column !== reference.column)
    return entity.label_column;
  return description?.columns.find(
    (column) => column.name !== reference.column && textType.test(column.type),
  )?.name;
}

function lookupFor(
  reference: DataColumnReference,
  labelColumn: string | undefined,
): Lookup {
  const product =
    reference.schema === "work_system"
      ? productLookups[reference.table]
      : undefined;
  if (product)
    return {
      searchColumns: product.searchColumns,
      option: (value, values) => ({
        value,
        reference: {
          kind: product.kind,
          label: product.label(values),
          access: "visible",
          avatarUrl: product.avatarUrl?.(values),
        },
      }),
    };
  return {
    searchColumns: labelColumn
      ? [reference.column, labelColumn]
      : [reference.column],
    option: (value, values) => {
      const label = labelColumn ? text(values[labelColumn]) : "";
      return { value, label: label || undefined };
    },
  };
}

/**
 * The rows a foreign key column can point at, read from the referenced table on
 * the same data branch and narrowed by the typed search (08 DE-02, DB-13).
 * `read` is undefined while the table can't be edited, so nothing is read.
 */
export function useReferenceRows(
  p: ScreenProps,
  rdb: string,
  columns: readonly DataColumn[],
  read:
    | {
        branch: string;
        localChanges?: LocalChanges;
        branchChanges: readonly LocalChanges[number][];
      }
    | undefined,
  entities: readonly Entity[],
) {
  const [queries, setQueries] = useState<Record<string, string>>({});
  const targets = columns.filter((column) => column.references);
  // The label column of an ordinary table comes from its description. Product
  // tables have fixed columns, and Issue-created tables have no description.
  const created = targets.map(({ references }) =>
    read && references && references.schema !== "work_system"
      ? findCreatedTable(read.branchChanges, {
          rdb,
          schema: references.schema,
          table: references.table,
        })
      : undefined,
  );
  const descriptions = useQueries({
    queries: targets.map((column, index) => {
      const reference = column.references;
      return {
        queryKey: [
          "rdb",
          p.session.workspace.id,
          p.session.member.id,
          "reference-description",
          rdb,
          reference?.schema,
          reference?.table,
        ],
        enabled:
          !!read &&
          !!reference &&
          !created[index] &&
          reference.schema !== "work_system",
        retry: false,
        queryFn: ({ signal }: { signal: AbortSignal }) => {
          if (!reference) throw new Error("Missing reference.");
          return p.command(
            tableCommands.describe,
            { rdb, schema: reference.schema, table: reference.table },
            signal,
          );
        },
      };
    }),
  });
  const results = useQueries({
    queries: targets.map((column, index) => {
      const reference = column.references;
      const query = queries[column.name] ?? "";
      const description = descriptions[index];
      const labelColumn = reference
        ? referenceLabelColumn(
            reference,
            entities,
            created[index]?.detail ?? description?.data,
          )
        : undefined;
      const described =
        reference?.schema === "work_system" ||
        !!created[index] ||
        !!description?.data ||
        !!description?.isError;
      return {
        queryKey: [
          "table-reference-rows",
          p.session.workspace.id,
          p.session.member.id,
          rdb,
          reference,
          labelColumn,
          query,
          created[index]?.ref,
          read?.branch,
          read?.localChanges,
        ],
        enabled: !!read && !!reference && described,
        gcTime: 0,
        retry: false,
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          if (!reference || !read) throw new Error("Missing reference.");
          const lookup = lookupFor(reference, labelColumn);
          // work_system isn't branched, so its rows are read as they are.
          const branchInput =
            (read.localChanges || created[index]) &&
            reference.schema !== "work_system"
              ? {
                  branch: read.branch,
                  local_changes: read.localChanges ?? [],
                  createdTable: created[index]?.ref,
                }
              : {};
          // table.rows combines filters with AND, so each search column is read
          // on its own and the matches are merged.
          const pages = await Promise.all(
            (query ? lookup.searchColumns : [reference.column]).map(
              (searchColumn) =>
                p.command(
                  tableCommands.rows,
                  {
                    rdb,
                    schema: reference.schema,
                    table: reference.table,
                    sort: { column: reference.column, direction: "asc" },
                    filters: query
                      ? [
                          {
                            column: searchColumn,
                            operator: "contains",
                            value: query,
                          },
                        ]
                      : [],
                    limit: REFERENCE_LIMIT,
                    ...branchInput,
                  },
                  signal,
                ),
            ),
          );
          const options = new Map<string, ReferenceOption>();
          for (const page of pages)
            for (const row of page.rows) {
              const value = row.values[reference.column];
              if (value === null || value === undefined) continue;
              const key = String(value);
              if (!options.has(key))
                options.set(key, lookup.option(key, row.values));
            }
          return [...options.values()]
            .sort((a, b) =>
              a.value.localeCompare(b.value, undefined, { numeric: true }),
            )
            .slice(0, REFERENCE_LIMIT);
        },
      };
    }),
  });
  const byColumn = new Map(
    targets.map((column, index) => [
      column.name,
      { rows: results[index], description: descriptions[index] },
    ]),
  );
  function options(column: DataColumn): ReferenceOption[] {
    return byColumn.get(column.name)?.rows?.data ?? [];
  }
  function search(column: DataColumn): ReferenceSearch | undefined {
    const entry = byColumn.get(column.name);
    if (!entry?.rows) return undefined;
    const { rows, description } = entry;
    return {
      query: queries[column.name] ?? "",
      onQueryChange: (query) =>
        setQueries((current) => ({ ...current, [column.name]: query })),
      state: rows.isError
        ? "error"
        : rows.isFetching || description?.isFetching
          ? "loading"
          : "ready",
      onRetry: () => void rows.refetch(),
    };
  }
  return { options, search };
}
