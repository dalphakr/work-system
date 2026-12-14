import { z } from "zod";
import type { ScreenLocation } from "./feature";
import { appUrlPath, readAppUrl } from "./features/plugins/app-address.ts";
import { decodePlugin } from "./features/plugins/location.ts";
import {
  changesLocation,
  databaseCommentsLocation,
  databaseSettingsLocation,
  encodeRowKeyParam,
  entitiesLocation,
  entityLocation,
  entityRowLocation,
  metricsLocation,
  metricViewCommentsLocation,
  metricViewLocation,
  parseTableQuery,
  readChangesAddress,
  readEntityAddress,
  readEntityRowAddress,
  readMetricViewAddress,
  readMetricViewCommentsAddress,
  readRetainedAddress,
  readSchemaAddress,
  readSchemaCommentsAddress,
  readTableAddress,
  readTableCommentsAddress,
  readTableHistoryAddress,
  schemaCommentsLocation,
  schemaLocation,
  tableCommentsLocation,
  tableHistoryLocation,
  tableLocation,
} from "./features/structured-data/location.ts";
import {
  readSqlEditorAddress,
  sqlEditorLocation,
} from "./features/structured-data/sql-editor-location.ts";
import { fileUrl, isRunChangesLink } from "./file-route.ts";
import { attachmentFileLocation } from "./frame-file-page.ts";
import { workspaceOrigin } from "./registered-workspaces.ts";

export function attachmentShareUrl(attachmentId: string) {
  return new URL(
    "/attachments/" + z.uuid().parse(attachmentId),
    workspaceOrigin(),
  );
}

function attachmentLocation(attachmentId: string): ScreenLocation {
  return { kind: "file", id: JSON.stringify({ attachmentId }) };
}

function remoteAttachmentId(location: ScreenLocation) {
  const file = attachmentFileLocation(location);
  if (file && file.attachmentSource !== "local") return file.attachmentId;
  const plugin = decodePlugin(location);
  if (plugin?.entrypoint === "file") return plugin.attachmentId;
}

/** The post is a host navigation hint. Only the server can confirm the relation. */
export function withAttachmentPost(
  location: ScreenLocation,
  attachmentId: string,
  fromPostId?: string,
): ScreenLocation {
  if (
    !fromPostId ||
    !z.uuid().safeParse(fromPostId).success ||
    remoteAttachmentId(location) !== attachmentId
  )
    return location;
  return { ...location, attachmentPostId: fromPostId };
}

export function attachmentPostOf(location: ScreenLocation) {
  if (!location.attachmentPostId) return;
  const attachmentId = remoteAttachmentId(location);
  if (attachmentId) return { attachmentId, postId: location.attachmentPostId };
}

export function locationUrl(location: ScreenLocation, identifier?: string) {
  if (
    location.kind === "database-local-changes" &&
    readRetainedAddress(location.id)
  )
    throw new Error("These local changes have no shareable link.");
  const attachmentId = remoteAttachmentId(location);
  if (attachmentId) return attachmentShareUrl(attachmentId);
  return browserUrl(location, identifier);
}

// URL normalizes even percent-encoded dot segments. A raw colon is reserved
// here because encodeURIComponent escapes colons in literal names.
function encodeDataName(name: string) {
  return name === "." || name === ".." ? `:${name}` : encodeURIComponent(name);
}

function decodeDataName(segment: string) {
  return segment === ":." || segment === ":.."
    ? segment.slice(1)
    : decodeURIComponent(segment);
}

export function browserUrl(location: ScreenLocation, identifier?: string) {
  // A reload must restore this frame's selected viewer and position.
  const fileAttachment = attachmentFileLocation(location);
  if (
    fileAttachment &&
    location.id === attachmentLocation(fileAttachment.attachmentId).id
  )
    return attachmentShareUrl(fileAttachment.attachmentId);
  const origin = workspaceOrigin();
  if (location.kind === "pull-conflicts" && location.id)
    return new URL(
      `/threads/${encodeURIComponent(location.id)}/conflicts`,
      origin,
    );
  if (location.kind === "database-local-changes") {
    if (readRetainedAddress(location.id)) return new URL("/", origin);
    const address = readChangesAddress(location.id);
    if (address)
      return new URL(
        "/data/" +
          encodeDataName(address[0]) +
          "/local-changes/" +
          encodeDataName(address[1]),
        origin,
      );
  }
  if (location.kind === "database-settings" && location.id)
    return new URL(`/data/${encodeDataName(location.id)}/settings`, origin);
  if (location.kind === "database-sql-editor") {
    const address = readSqlEditorAddress(location.id);
    if (address) {
      const [database, draftId] = address;
      const url = new URL(`/data/${encodeDataName(database)}/sql`, origin);
      if (draftId) url.searchParams.set("draft", draftId);
      return url;
    }
  }
  if (location.kind === "database" && location.id)
    return new URL("/data/" + encodeDataName(location.id), origin);
  if (location.kind === "database-comments" && location.id)
    return new URL(`/data/${encodeDataName(location.id)}/comments`, origin);
  if (location.kind === "database-metrics" && location.id)
    return new URL(`/data/${encodeDataName(location.id)}/metrics`, origin);
  if (location.kind === "database-entities" && location.id)
    return new URL(`/data/${encodeDataName(location.id)}/entities`, origin);
  if (location.kind === "database-entity-row") {
    const address = readEntityRowAddress(location.id);
    if (address) {
      const { database, entity, key, branch } = address;
      return new URL(
        `/data/${encodeDataName(database)}/entities/${encodeDataName(entity)}/keys/${key.map(encodeDataName).join(",")}${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`,
        origin,
      );
    }
  }
  if (location.kind === "database-entity") {
    const address = readEntityAddress(location.id);
    if (address)
      return new URL(
        `/data/${encodeDataName(address[0])}/entities/${encodeDataName(address[1])}`,
        origin,
      );
  }
  if (location.kind === "database-metric-view") {
    const address = readMetricViewAddress(location.id);
    if (address) {
      const [database, name, branch] = address;
      return new URL(
        `/data/${encodeDataName(database)}/metrics/${encodeDataName(name)}${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`,
        origin,
      );
    }
  }
  if (location.kind === "database-metric-view-comments") {
    const address = readMetricViewCommentsAddress(location.id);
    if (address) {
      const [database, metricView] = address.map(encodeDataName);
      return new URL(
        `/data/${database}/metrics/${metricView}/comments`,
        origin,
      );
    }
  }
  if (location.kind === "database-table") {
    const address = readTableAddress(location.id);
    if (address) {
      const database = encodeDataName(address.database);
      const schema = encodeDataName(address.schema);
      const table = encodeDataName(address.table);
      const query: string[] = [];
      if (address.row) query.push(`row=${encodeRowKeyParam(address.row)}`);
      if (address.branch)
        query.push(`branch=${encodeURIComponent(address.branch)}`);
      if (address.entityLink)
        query.push(
          `entityLink=${encodeURIComponent(JSON.stringify(address.entityLink))}`,
        );
      return new URL(
        `/data/${database}/schemas/${schema}/tables/${table}${query.length ? `?${query.join("&")}` : ""}`,
        origin,
      );
    }
  }
  if (location.kind === "database-schema") {
    const address = readSchemaAddress(location.id);
    if (address) {
      const [database, schema, branch] = address;
      return new URL(
        `/data/${encodeDataName(database)}/schemas/${encodeDataName(schema)}${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`,
        origin,
      );
    }
  }
  if (
    location.kind === "database-table-history" ||
    location.kind === "database-table-comments" ||
    location.kind === "database-schema-comments"
  ) {
    const address =
      location.kind === "database-table-comments"
        ? readTableCommentsAddress(location.id)
        : location.kind === "database-table-history"
          ? readTableHistoryAddress(location.id)
          : readSchemaCommentsAddress(location.id);
    if (address) {
      const [database, schema, table] = address.map(encodeDataName);
      const suffix =
        location.kind === "database-table-history"
          ? "/history"
          : location.kind === "database-table-comments" ||
              location.kind === "database-schema-comments"
            ? "/comments"
            : "";
      return new URL(
        `/data/${database}/schemas/${schema}${table ? `/tables/${table}` : ""}${suffix}`,
        origin,
      );
    }
  }
  const app = appUrlPath(location);
  if (app) return new URL(app, origin);
  const file = identifier && fileUrl(location, identifier, origin);
  if (file) return file;
  const url = new URL("/", origin);
  if (location.kind === "project-change-diff" && !isRunChangesLink(location))
    return url;
  url.hash =
    "/" +
    [location.kind, ...(location.id === undefined ? [] : [location.id])]
      .map(encodeURIComponent)
      .join("/");
  return url;
}
export function browserLocation(
  {
    pathname,
    hash,
    search,
  }: Pick<URL, "pathname" | "hash" | "search"> = window.location,
): ScreenLocation | undefined {
  const sqlEditor = /^\/data\/([^/]+)\/sql\/?$/.exec(pathname);
  if (sqlEditor?.[1]) {
    try {
      const draftId = z
        .uuid()
        .safeParse(new URLSearchParams(search).get("draft")).data;
      return sqlEditorLocation(decodeDataName(sqlEditor[1]), draftId);
    } catch {
      return;
    }
  }
  const settings = /^\/data\/([^/]+)\/settings\/?$/.exec(pathname);
  if (settings?.[1]) {
    try {
      return databaseSettingsLocation(decodeDataName(settings[1]));
    } catch {
      return;
    }
  }
  const changes = /^\/data\/([^/]+)\/local-changes\/([^/]+)\/?$/.exec(pathname);
  if (changes?.[1] && changes[2]) {
    try {
      return changesLocation(
        decodeDataName(changes[1]),
        decodeDataName(changes[2]),
      );
    } catch {
      return;
    }
  }
  const rdbComments = /^\/data\/([^/]+)\/comments\/?$/.exec(pathname);
  if (rdbComments?.[1]) {
    try {
      const params = new URLSearchParams(search);
      if (params.has("row") || params.has("branch")) return;
      return databaseCommentsLocation(decodeDataName(rdbComments[1]));
    } catch {
      return;
    }
  }
  const [, entityDatabase, entityName, entityKey] =
    /^\/data\/([^/]+)\/entities\/([^/]+)\/keys\/([^/]*)\/?$/.exec(pathname) ??
    [];
  if (entityDatabase && entityName && entityKey !== undefined) {
    try {
      const query = parseTableQuery(search);
      if (!query || query.row) return;
      const location = entityRowLocation({
        database: decodeDataName(entityDatabase),
        entity: decodeDataName(entityName),
        key: entityKey.split(",").map(decodeDataName),
        branch: query.branch,
      });
      return readEntityRowAddress(location.id) ? location : undefined;
    } catch {
      return;
    }
  }
  const entities = /^\/data\/([^/]+)\/entities(?:\/([^/]+))?\/?$/.exec(
    pathname,
  );
  if (entities?.[1] && !search) {
    try {
      const database = decodeDataName(entities[1]);
      return entities[2]
        ? entityLocation(database, decodeDataName(entities[2]))
        : entitiesLocation(database);
    } catch {
      return;
    }
  }
  const metrics = /^\/data\/([^/]+)\/metrics(?:\/([^/]+))?\/?$/.exec(pathname);
  if (metrics?.[1]) {
    try {
      const params = new URLSearchParams(search);
      const [branch, repeated] = params.getAll("branch");
      if (params.has("row") || repeated !== undefined || branch === "") return;
      const database = decodeDataName(metrics[1]);
      return metrics[2]
        ? metricViewLocation(database, decodeDataName(metrics[2]), branch)
        : branch === undefined
          ? metricsLocation(database)
          : undefined;
    } catch {
      return;
    }
  }
  const metricComments =
    /^\/data\/([^/]+)\/metrics\/([^/]+)\/comments\/?$/.exec(pathname);
  if (metricComments?.[1] && metricComments[2]) {
    try {
      const params = new URLSearchParams(search);
      if (params.has("row") || params.has("branch")) return;
      return metricViewCommentsLocation(
        decodeDataName(metricComments[1]),
        decodeDataName(metricComments[2]),
      );
    } catch {
      return;
    }
  }
  const database =
    /^\/data\/([^/]+)(?:\/schemas\/([^/]+)(?:(\/comments)|\/tables\/([^/]+)(\/history|\/comments)?)?)?\/?$/.exec(
      pathname,
    );
  if (database?.[1]) {
    try {
      const name = decodeDataName(database[1]);
      if (database[2] && database[3]) {
        const params = new URLSearchParams(search);
        if (params.has("row") || params.has("branch")) return;
        return schemaCommentsLocation(name, decodeDataName(database[2]));
      }
      if (database[2] && database[4]) {
        const schema = decodeDataName(database[2]);
        const table = decodeDataName(database[4]);
        if (database[5]) {
          const params = new URLSearchParams(search);
          if (params.has("row") || params.has("branch")) return;
          return database[5] === "/comments"
            ? tableCommentsLocation(name, schema, table)
            : tableHistoryLocation(name, schema, table);
        }
        const query = parseTableQuery(search, true);
        if (!query) return;
        return tableLocation(name, schema, table, query);
      }
      if (database[2]) {
        const query = parseTableQuery(search);
        if (!query || query.row) return;
        return schemaLocation(name, decodeDataName(database[2]), query.branch);
      }
      return { kind: "database", id: name };
    } catch {
      return;
    }
  }
  const app = readAppUrl(pathname, search);
  if (app) return app;
  const conflicts = /^\/threads\/([^/]+)\/conflicts\/?$/.exec(pathname);
  if (conflicts) {
    const id = z.uuid().safeParse(conflicts[1]);
    return id.success ? { kind: "pull-conflicts", id: id.data } : undefined;
  }
  const match = /^\/attachments\/([^/]+)\/?$/.exec(pathname);
  if (match) {
    const id = z.uuid().safeParse(match[1]);
    if (id.success) return attachmentLocation(id.data);
    return;
  }
  if (!hash.startsWith("#/")) return;
  try {
    const [kind, id] = hash.slice(2).split("/").map(decodeURIComponent);
    if (kind === "database-local-changes" && readRetainedAddress(id)) return;
    if (kind) return { kind, id };
  } catch {
    return;
  }
}
