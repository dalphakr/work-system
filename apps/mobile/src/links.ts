import {
  markdownBlockDestinations,
  maskPrivateBlockLinks,
} from "@work-system/markdown/block-links";
import { listEntities } from "@work-system/protocol/entities";
import {
  fileCommands,
  issueCommands,
  projectCommands,
  projectIdentifier,
  relativeFilePath,
} from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { entityLink } from "@work-system/protocol/rdb-structure";
import { z } from "zod";
import type { Workspace } from "./api";

import type { Route } from "./navigation";

export function internalLink(
  target: string,
  origin: string,
): Route | undefined {
  const direct = /^thread:\/\/([\w-]+)$/.exec(target);
  if (direct?.[1]) return { kind: "thread", id: direct[1] };
  try {
    const url = new URL(target, origin);
    if (url.origin !== origin || url.username || url.password) return;
    const match =
      /^\/(?:#\/)?(threads?|channels?|issue|pull-request)\/([\w-]+)\/?$/.exec(
        url.pathname + url.hash,
      );
    if (match?.[2])
      return match[1]?.startsWith("channel")
        ? { kind: "channel", id: match[2] }
        : { kind: "thread", id: match[2] };
    const attachment = /^\/attachments\/([\w-]+)$/.exec(url.pathname);
    if (attachment?.[1])
      return { kind: "attachment", id: attachment[1], name: "Attachment" };
  } catch {
    return;
  }
}
// Keep conversation titles out of transferred Markdown. Resolve a visible
// name from the recipient's own session when the link is displayed.
export function conversationSafeText(markdown: string, origin: string) {
  if (!markdown.includes("[") || !markdown.includes("/")) return markdown;
  const protectedLinks = new Set(
    markdownBlockDestinations(markdown).filter((url) => {
      const kind = internalLink(url, origin)?.kind;
      return kind === "thread" || kind === "channel";
    }),
  );
  return maskPrivateBlockLinks(markdown, protectedLinks);
}
export const threadUrl = (origin: string, id: string) =>
  `${origin}/#/thread/${encodeURIComponent(id)}`;

type Table = Extract<Route, { kind: "table" }>;
type File = Extract<Route, { kind: "file" }>;
type ReaderAddress =
  | { kind: "file"; identifier: string; file: Omit<File, "kind" | "projectId"> }
  | ({ database: string; branch?: string } & (
      | { kind: "database"; schema?: string }
      | { kind: "entity"; name: string; key?: string[] }
      | { kind: "metric"; name: string }
      | Pick<Table, "kind" | "schema" | "table" | "row" | "entityLink">
    ));
const invalid = () => new Error("This link isn't available on mobile.");
function dataName(value: string) {
  return value === ":." || value === ":.."
    ? value.slice(1)
    : decodeURIComponent(value);
}

export function readerAddress(
  target: string,
  origin: string,
): ReaderAddress | undefined {
  try {
    const url = new URL(target, origin);
    if (url.origin !== origin || url.username || url.password) return;
    const params = url.searchParams;
    const keys = [...params.keys()];
    if (new Set(keys).size !== keys.length) return;
    const project = /^\/projects\/([^/]+)\/files\/(.+)$/.exec(url.pathname);
    if (project?.[1] && project[2]) {
      if (keys.some((k) => k !== "ref" && k !== "pullId")) return;
      const identifier = projectIdentifier.parse(
        decodeURIComponent(project[1]),
      );
      const parts = project[2].split("/").map(decodeURIComponent);
      if (parts.some((p) => p.includes("/"))) return;
      const path = relativeFilePath.parse(parts.join("/"));
      const line = /^#L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(url.hash);
      const page = /^#page=([1-9]\d*)$/.exec(url.hash);
      if (url.hash && !line && !page) return;
      const file: Omit<File, "kind" | "projectId"> = { path };
      if (line) {
        file.line = z.int().positive().parse(Number(line[1]));
        if (line[2])
          file.endLine = z.int().min(file.line).parse(Number(line[2]));
      }
      if (page) file.page = z.int().positive().parse(Number(page[1]));
      if (params.has("ref")) {
        file.ref = fileCommands.readAtRef.input.shape.ref.parse(
          params.get("ref"),
        );
        file.refOrigin = params.has("pullId")
          ? {
              kind: "pull",
              pullId: z.string().min(1).max(180).parse(params.get("pullId")),
            }
          : { kind: "project" };
      } else if (params.has("pullId")) return;
      return { kind: "file", identifier, file };
    }
    if (
      !url.pathname.startsWith("/data/") ||
      url.hash ||
      keys.some((k) => !["row", "branch", "entityLink"].includes(k))
    )
      return;
    const branch = params.get("branch") ?? undefined;
    if (
      branch !== undefined &&
      branch !== "original" &&
      !/^[A-Z][A-Z0-9]{1,9}-\d+$/.test(branch) &&
      !z.uuid().safeParse(branch).success
    )
      return;
    const key = /^\/data\/([^/]+)\/entities\/([^/]+)\/keys\/([^/]*)\/?$/.exec(
      url.pathname,
    );
    if (key?.[1] && key[2] && key[3] !== undefined) {
      if (params.has("row") || params.has("entityLink")) return;
      return {
        kind: "entity",
        database: dataName(key[1]),
        name: dataName(key[2]),
        key: key[3].split(",").map(dataName),
        branch,
      };
    }
    const path = url.pathname.slice(6).replace(/\/$/, "").split("/");
    if (path.some((p) => !p)) return;
    const [database, group, name, section, table] = path.map(dataName);
    if (!database) return;
    if (
      path.length === 5 &&
      group === "schemas" &&
      name &&
      section === "tables" &&
      table
    ) {
      const row = url.search
        .slice(1)
        .split("&")
        .find((p) => p.startsWith("row="))
        ?.slice(4)
        .split(",")
        .map(decodeURIComponent);
      if (
        params.has("row") &&
        (!row || row.length > 32 || params.has("entityLink"))
      )
        return;
      const linked = params.get("entityLink");
      return {
        kind: "table",
        database,
        schema: name,
        table,
        branch,
        row,
        entityLink:
          linked === null ? undefined : entityLink.parse(JSON.parse(linked)),
      };
    }
    if (params.has("row") || params.has("entityLink")) return;
    if (path.length === 1 && !branch) return { kind: "database", database };
    if (path.length !== 3 || !name) return;
    if (group === "schemas")
      return { kind: "database", database, schema: name, branch };
    if (group === "metrics") return { kind: "metric", database, name, branch };
    if (group === "entities") return { kind: "entity", database, name, branch };
  } catch {
    return;
  }
}

// Resolve human-readable desktop addresses using the current member's directory.
// Never substitute another file, database or branch when a lookup fails.
export async function resolveReader(
  api: Workspace,
  address: ReaderAddress,
  signal: AbortSignal,
): Promise<Route> {
  if (address.kind === "file") {
    const { projects } = await api.call(projectCommands.list, {}, signal);
    const project = projects.find((p) => p.identifier === address.identifier);
    if (!project) throw invalid();
    return { kind: "file", projectId: project.id, ...address.file };
  }
  const { rdbs } = await api.call(
    rdbCommands.list,
    { includeExternal: true },
    signal,
  );
  const db = rdbs.find(
    (d) => d.name === address.database && d.status === "available",
  );
  if (!db) throw invalid();
  const rdbId = db.id;
  let branch: string | undefined;
  if (address.branch && address.branch !== "original") {
    const issue = await api.call(
      issueCommands.get,
      z.uuid().safeParse(address.branch).success
        ? { threadId: address.branch }
        : { identifier: address.branch },
      signal,
    );
    if (![issue.threadId, issue.identifier].includes(address.branch))
      throw invalid();
    branch = issue.threadId;
  }
  switch (address.kind) {
    case "table":
      return {
        kind: "table",
        rdbId,
        branch,
        schema: address.schema,
        table: address.table,
        row: address.row,
        entityLink: address.entityLink,
      };
    case "database":
      return { kind: "database", rdbId, branch, schema: address.schema };
    case "metric":
      return { kind: "metric", rdbId, branch, name: address.name };
    case "entity": {
      const { entities } = await api.call(
        listEntities,
        { rdb: rdbId, branch, includeManualLinks: true },
        signal,
      );
      const entity = entities.find((e) => e.name === address.name && !e.broken);
      if (!entity) throw invalid();
      if (!address.key)
        return {
          kind: "table",
          schema: entity.key_schema,
          table: entity.key_table,
          rdbId,
          branch,
          entity: entity.name,
        };
      if (address.key.length !== entity.key_columns.length) throw invalid();
      return {
        kind: "entity",
        rdbId,
        branch,
        entityId: entity.id,
        name: entity.name,
        key: address.key,
      };
    }
  }
}
