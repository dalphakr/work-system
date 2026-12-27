import {
  pluginCommands,
  type pluginFileItem,
  type pluginGlobalFileListInput,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError } from "../../api.ts";

type Row = z.output<typeof pluginFileItem>;
type Rows = { items: Row[] };
type Input = z.output<typeof pluginGlobalFileListInput>;
const localList = pluginCommands.listFiles.output.extend({
  projectIds: z.array(z.string()),
});
const unavailable = () =>
  new CommandError("not_found", "This file is no longer available.", 404);

function contains(root: Row, uri: string) {
  return (
    uri === root.resourceUri ||
    (root.kind === "folder" && uri.startsWith(root.resourceUri + "/"))
  );
}

/** Each Global grant remembers the source of rows it actually presented. */
export function globalFileList(
  fetchRemote: (input: Input) => Promise<unknown>,
  fetchLocal: (input: Input) => Promise<unknown>,
  signal: AbortSignal,
) {
  type Query = { epoch: number; rows: Row[]; retired: Row[]; loading: boolean };
  const queries = new Map<string, Query>();
  function route(uri: string) {
    if (uri.includes("?") || uri.includes("#")) return;
    // Explicit and implicit kind queries may describe the same folder.
    for (const query of Array.from(queries.values()).reverse()) {
      const row = query.rows.find((item) => contains(item, uri));
      if (
        (row && query.loading) ||
        (!row && query.retired.some((item) => contains(item, uri)))
      )
        throw unavailable();
      if (row) return row;
    }
    return;
  }
  return {
    async list(input: Input): Promise<Rows> {
      const key =
        "extensions" in input
          ? "declared"
          : JSON.stringify([input.extension, input.kind]);
      const query = queries.get(key) ?? {
        epoch: 0,
        rows: [],
        retired: [],
        loading: true,
      };
      queries.delete(key);
      queries.set(key, query);
      const epoch = ++query.epoch;
      query.loading = true;
      const remote = pluginCommands.listFiles.output.parse(
        await fetchRemote(input),
      );
      signal.throwIfAborted();
      const local = localList.parse(await fetchLocal(input));
      signal.throwIfAborted();
      if (query.epoch !== epoch) throw unavailable();
      const replaced = new Set(local.projectIds);
      if (
        local.items.some(
          (row) =>
            row.source !== "local" ||
            row.location.source !== "local" ||
            row.location.projectId !== row.projectId ||
            row.location.path !== row.path ||
            row.location.ref ||
            !replaced.has(row.projectId),
        )
      )
        throw new Error("The device returned a mismatched file location.");
      const rows = [
        ...remote.items.filter((row) => !replaced.has(row.projectId)),
        ...local.items,
      ];
      const current = new Set(rows.map((row) => row.resourceUri));
      // Preserve the last known local roots even after a removal. A late guest read
      // cannot silently replace a deleted working-copy resource with remote bytes.
      const retired = new Map(
        query.retired.map((row) => [row.resourceUri, row]),
      );
      for (const row of [
        ...query.rows,
        ...remote.items.filter((row) => replaced.has(row.projectId)),
      ])
        if (!current.has(row.resourceUri)) retired.set(row.resourceUri, row);
      for (const uri of current) retired.delete(uri);
      query.rows = rows;
      query.retired = [...retired.values()];
      query.loading = false;
      return { items: rows };
    },
    async read<T>(
      uri: string,
      local: () => Promise<T>,
      remote: () => Promise<T>,
    ) {
      const row = route(uri);
      const result = await (row?.source === "local" ? local() : remote());
      signal.throwIfAborted();
      if (route(uri) !== row) throw unavailable();
      return result;
    },
  };
}
