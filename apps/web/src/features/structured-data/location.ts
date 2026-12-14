import { z } from "zod";
import type { ScreenLocation } from "../../feature.ts";

const schemaAddress = z.tuple([z.string().min(1), z.string().min(1)]);
const branchedAddress = z.union([
  schemaAddress,
  z.tuple([z.string().min(1), z.string().min(1), z.string().min(1)]),
]);

export function databaseCommentsLocation(name: string): ScreenLocation {
  return { kind: "database-comments", id: name };
}

export function metricsLocation(database: string): ScreenLocation {
  return { kind: "database-metrics", id: database };
}
export function entitiesLocation(database: string): ScreenLocation {
  return { kind: "database-entities", id: database };
}
export function entityLocation(database: string, name: string): ScreenLocation {
  return { kind: "database-entity", id: JSON.stringify([database, name]) };
}
const entityRowAddress = z.strictObject({
  database: z.string().min(1),
  entity: z
    .string()
    .regex(/^[a-z0-9_]+$/)
    .max(200),
  entityId: z.uuid().optional(),
  key: z.array(z.string()).min(1).max(32),
  branch: z.string().min(1).optional(),
});
export function entityRowLocation(
  address: z.input<typeof entityRowAddress>,
): ScreenLocation {
  const { database, entity, key, entityId, branch } = address;
  return {
    kind: "database-entity-row",
    id: JSON.stringify({ database, entity, key, entityId, branch }),
  };
}
export const readEntityRowAddress = (id?: string) =>
  readAddress(entityRowAddress, id);
const tableEntityLink = entityRowAddress
  .pick({ entity: true, entityId: true, key: true })
  .required();
export type TableEntityLink = z.output<typeof tableEntityLink>;
export function metricViewLocation(
  database: string,
  name: string,
  branch?: string,
): ScreenLocation {
  return {
    kind: "database-metric-view",
    id: JSON.stringify(branch ? [database, name, branch] : [database, name]),
  };
}

export function metricViewCommentsLocation(
  database: string,
  name: string,
): ScreenLocation {
  return {
    kind: "database-metric-view-comments",
    id: JSON.stringify([database, name]),
  };
}

export function databaseSettingsLocation(name: string): ScreenLocation {
  return { kind: "database-settings", id: name };
}

export function schemaLocation(
  database: string,
  schema: string,
  branch?: string,
): ScreenLocation {
  return {
    kind: "database-schema",
    id: JSON.stringify(
      branch ? [database, schema, branch] : [database, schema],
    ),
  };
}

export function schemaCommentsLocation(
  database: string,
  schema: string,
): ScreenLocation {
  return {
    kind: "database-schema-comments",
    id: JSON.stringify([database, schema]),
  };
}

export type TableLocationTarget =
  | string
  | {
      row?: readonly string[];
      branch?: string;
      entityLink?: TableEntityLink;
    };

export type TableAddress = {
  database: string;
  schema: string;
  table: string;
  row?: string[];
  branch?: string;
  entityLink?: TableEntityLink;
};

export function tableLocation(
  database: string,
  schema: string,
  table: string,
  target?: TableLocationTarget,
): ScreenLocation {
  const row =
    typeof target === "string"
      ? target.length > 0
        ? [target]
        : undefined
      : target?.row && target.row.length > 0
        ? [...target.row]
        : undefined;
  const branch =
    typeof target === "object" && target.branch ? target.branch : undefined;
  const entityLink = typeof target === "object" ? target.entityLink : undefined;
  return {
    kind: "database-table",
    id: JSON.stringify(
      row || branch || entityLink
        ? [
            database,
            schema,
            table,
            {
              ...(row && { row }),
              ...(branch && { branch }),
              ...(entityLink && { entityLink }),
            },
          ]
        : [database, schema, table],
    ),
  };
}

export function tableHistoryLocation(
  database: string,
  schema: string,
  table: string,
): ScreenLocation {
  return {
    kind: "database-table-history",
    id: JSON.stringify([database, schema, table]),
  };
}

export function tableCommentsLocation(
  database: string,
  schema: string,
  table: string,
): ScreenLocation {
  return {
    kind: "database-table-comments",
    id: JSON.stringify([database, schema, table]),
  };
}
const tableParts = z.tuple([
  z.string().min(1),
  z.string().min(1),
  z.string().min(1),
]);
export const productTables = {
  member: "members",
  project: "projects",
  channel: "channels",
  thread: "threads",
  issue: "issues",
} as const;
const productTable = z.enum(productTables);
const tableTarget = z
  .strictObject({
    row: z.array(z.string()).min(1).optional(),
    branch: z.string().min(1).optional(),
    entityLink: tableEntityLink.optional(),
  })
  .refine(({ row, branch, entityLink }) =>
    entityLink ? !row : !!row || !!branch,
  );
const tableAddress = z.union([
  tableParts,
  z.tuple([
    z.string().min(1),
    z.string().min(1),
    z.string().min(1),
    tableTarget,
  ]),
  z.tuple([
    z.string().min(1),
    z.literal("work_system"),
    productTable,
    z.string().min(1),
  ]),
]);
export function isProductReferenceTable(schema: string, table: string) {
  return schema === "work_system" && productTable.safeParse(table).success;
}
/** Encode primary key values in column order, URL-encoding each value separately (08 DB-12). */
export function encodeRowKeyParam(values: readonly string[]) {
  return values.map(encodeURIComponent).join(",");
}
/** Parse table query params (?row= and/or ?branch= in any order) without decoding commas before splitting. */
export function parseTableQuery(
  search: string,
  allowEntityLink = false,
):
  | { row?: string[]; branch?: string; entityLink?: TableEntityLink }
  | undefined {
  if (!search || search === "?") return {};
  if (!search.startsWith("?")) return;
  let row: string[] | undefined;
  let branch: string | undefined;
  let entityLink: TableEntityLink | undefined;
  for (const part of search.slice(1).split("&")) {
    if (!part) return;
    const eq = part.indexOf("=");
    if (eq < 0) return;
    const key = decodeURIComponent(part.slice(0, eq));
    const rawValue = part.slice(eq + 1);
    if (key === "row") {
      if (row !== undefined) return;
      row = rawValue.split(",").map(decodeURIComponent);
    } else if (key === "branch") {
      if (branch !== undefined) return;
      const decoded = decodeURIComponent(rawValue);
      if (!decoded) return;
      branch = decoded;
    } else if (key === "entityLink" && allowEntityLink && !entityLink) {
      try {
        entityLink = readAddress(tableEntityLink, decodeURIComponent(rawValue));
      } catch {
        return;
      }
      if (!entityLink) return;
    } else {
      return;
    }
  }
  if (row && entityLink) return;
  return {
    ...(row ? { row } : {}),
    ...(branch ? { branch } : {}),
    ...(entityLink && { entityLink }),
  };
}
export function referencedTableLocation(
  database: string,
  schema: string,
  table: string,
  row: string,
) {
  return isProductReferenceTable(schema, table) && row.length > 0
    ? tableLocation(database, schema, table, row)
    : undefined;
}
export const readSchemaAddress = (id?: string) =>
  readAddress(branchedAddress, id);
export const readMetricViewAddress = (id?: string) =>
  readAddress(branchedAddress, id);
export const readEntityAddress = (id?: string) =>
  readAddress(schemaAddress, id);
export const readMetricViewCommentsAddress = (id?: string) =>
  readAddress(schemaAddress, id);
export const readSchemaCommentsAddress = (id?: string) =>
  readAddress(schemaAddress, id);
export function readTableAddress(id?: string): TableAddress | undefined {
  const parsed = readAddress(tableAddress, id);
  if (!parsed) return;
  const [database, schema, table, extra] = parsed;
  if (extra === undefined) return { database, schema, table };
  if (typeof extra === "string")
    return { database, schema, table, row: [extra] };
  return {
    database,
    schema,
    table,
    ...(extra.row ? { row: extra.row } : {}),
    ...(extra.branch ? { branch: extra.branch } : {}),
    ...(extra.entityLink && { entityLink: extra.entityLink }),
  };
}
export const readTableHistoryAddress = (id?: string) =>
  readAddress(tableParts, id);
export const readTableCommentsAddress = (id?: string) =>
  readAddress(tableParts, id);

function readAddress<T>(shape: z.ZodType<T>, id?: string) {
  if (!id) return;
  try {
    return shape.safeParse(JSON.parse(id)).data;
  } catch {
    return;
  }
}

export function changesLocation(
  database: string,
  branch: string,
): ScreenLocation {
  return {
    kind: "database-local-changes",
    id: JSON.stringify([database, branch]),
  };
}
export const readChangesAddress = (id?: string) =>
  readAddress(schemaAddress, id);

const retainedAddress = z.tuple([
  z.string().min(1),
  z.object({ threadId: z.uuid() }),
]);
export const readRetainedAddress = (id?: string) =>
  readAddress(retainedAddress, id);
export function retainedChangesLocation(
  database: string,
  threadId: string,
): ScreenLocation {
  return {
    kind: "database-local-changes",
    id: JSON.stringify([database, { threadId }]),
  };
}
