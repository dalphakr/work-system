import { useQueries, useQuery } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { getEntity } from "@work-system/protocol/entities";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { searchCommands } from "@work-system/protocol/search";
import { Button } from "@work-system/ui/components/ui/button";
import {
  formatExactDateTime,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import { RowThreadLabel } from "@work-system/ui/patterns/structured-data/data-channel";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { EntityDetailScreen } from "@work-system/ui/screens/structured-data/entity-screens";
import {
  ItemListSkeleton,
  NoAccessState,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import { BoxIcon } from "lucide-react";
import { useEffect } from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { frameLayouts, useFramePlacement } from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { LoadErrorEmpty } from "../../load-error";
import { locationUrl } from "../../location-url";
import { usePeople } from "../conversations/data";
import { postAuthor, threadActivities } from "../conversations/post-author";
import { hasProjectRuntime } from "../local/client";
import { columnKind } from "./column-kind";
import { useDeviceBranches } from "./data-branch";
import { EntityHeader } from "./entities";
import { withManualLinks } from "./entity-links";
import { issueAtAddress } from "./issue-address";
import { useIssueTableSource } from "./issue-table-source";
import { LoadErrorTab } from "./load-error-tab";
import {
  entitiesLocation,
  readEntityRowAddress,
  tableCommentsLocation,
  tableLocation,
} from "./location";
import { tableDescriptionKey, useDatabases } from "./queries";
import {
  requestTableRowComment,
  type TableRowCommentMode,
  tableRowCommentScope,
} from "./table-row-comments-state";

type Detail = z.output<typeof getEntity.output>;
type Row = NonNullable<Detail["row"]>;

function value(row: Row, column: string) {
  const ref = row.references?.[column];
  if (ref?.state === "visible") return ref.label;
  if (ref) return ref.state === "restricted" ? "Restricted" : "Deleted";
  return row.values[column] ?? "NULL";
}

/** The Entity detail header label: the label column value, or the fallback. */
export function entityRowLabel(detail: Detail | undefined, fallback: string) {
  const row = detail?.row;
  return row && detail.entity.label_column
    ? value(row, detail.entity.label_column)
    : fallback;
}

export function EntityRowDetails(p: ScreenProps) {
  const address = readEntityRowAddress(p.location.id);
  const { header } = frameLayouts(useFramePlacement());
  const toast = useFrameToastManager();
  const databases = useDatabases(p);
  const database = databases.data?.rdbs.find(
    (row) => row.name === address?.database,
  );
  const scope = [
    "rdb",
    p.session.workspace.id,
    p.session.member.id,
    "entities",
  ];
  const requestedBranch = address?.branch;
  const issue = useQuery({
    queryKey: [...scope, "row-issue", requestedBranch],
    enabled: !!database && !!requestedBranch,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      (await issueAtAddress(requestedBranch ?? "", (input) =>
        p.command(searchCommands.threads, input, signal),
      )) ?? null,
  });
  const branch = requestedBranch ? issue.data : "original";
  const branches = useDeviceBranches(p);
  const device = useIssueTableSource(
    p,
    database?.id ?? "",
    requestedBranch && !issue.isFetching && branch ? branch : undefined,
    !!database?.my_role,
    branches.isSuccess,
    !!database && branch === "original",
  );
  const waitsForDevice =
    !!database?.my_role && hasProjectRuntime() && branches.isPending;
  const detail = useQuery({
    queryKey: [
      ...scope,
      "row",
      database?.id,
      address,
      branch,
      device.snapshot?.hash,
    ],
    enabled:
      !!database &&
      !!address &&
      !!branch &&
      !issue.isFetching &&
      !issue.isError &&
      !waitsForDevice &&
      !device.loading &&
      !device.error,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) => {
      if (!database || !address || !branch)
        throw new Error("Missing Entity address.");
      const { entity, entityId, key } = address;
      return withManualLinks((manual) =>
        p.command(
          getEntity,
          {
            rdb: database.id,
            entity,
            entityId,
            key,
            branch,
            local_changes: device.snapshot?.changes ?? [],
            ...manual,
          },
          signal,
        ),
      );
    },
  });
  const error = databases.error ?? issue.error ?? device.error ?? detail.error;
  const unavailable =
    !address ||
    (databases.isSuccess && !database) ||
    (!!requestedBranch && issue.isSuccess && !branch) ||
    (error instanceof CommandError && [403, 404].includes(error.status));
  const data =
    !error &&
    !unavailable &&
    !waitsForDevice &&
    !device.loading &&
    !issue.isFetching &&
    !databases.isFetching &&
    !detail.isFetching
      ? detail.data
      : undefined;
  const row = data?.row;
  const people = usePeople(p);
  const linkedColumns = useQueries({
    queries: database
      ? (data?.linked ?? []).map((table) => {
          const input = {
            rdb: database.id,
            schema: table.schema_name,
            table: table.table_name,
          };
          return {
            queryKey: tableDescriptionKey(
              p.session,
              input.rdb,
              input.schema,
              input.table,
            ),
            queryFn: ({ signal }: { signal: AbortSignal }) =>
              p.command(tableCommands.describe, input, signal),
            retry: false,
          };
        })
      : [],
  });
  const relatedPosts = useQueries({
    queries: (data?.threads ?? []).map(({ id }) => ({
      queryKey: [...scope, "related-thread", id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(conversationCommands.getThread, { threadId: id }, signal),
      gcTime: 0,
      retry: false,
    })),
  });
  const label = entityRowLabel(data, address?.key.join(", ") || "Entity");
  const { reportNotFound, setTitle } = p;
  useEffect(() => {
    if (unavailable) reportNotFound?.();
    else if (data) setTitle(label);
  }, [data, label, reportNotFound, setTitle, unavailable]);

  if (unavailable) return <NoAccessState />;
  if (error)
    return database && address ? (
      <LoadErrorTab
        layout={header}
        path={[database.display_name, address.entity]}
        current={{ label, icon: <BoxIcon /> }}
        link={p.location}
        message="Couldn't load the Entity row."
        error={error}
        onRetry={() => {
          if (issue.isError) void issue.refetch();
          else if (device.error) void device.retry();
          else void detail.refetch();
        }}
      />
    ) : (
      <LoadErrorEmpty
        message="Couldn't load the Entity row."
        error={error}
        onRetry={() => {
          if (databases.isError) void databases.refetch();
          else if (issue.isError) void issue.refetch();
          else if (device.error) void device.retry();
          else void detail.refetch();
        }}
      />
    );
  if (!database || !data) return <ItemListSkeleton />;

  const { entity, threads } = data;
  const anchor = row?.row_anchor;
  const openComments = (mode: TableRowCommentMode) => {
    if (!anchor) return;
    requestTableRowComment(
      tableRowCommentScope(
        p.session,
        database.name,
        entity.key_schema,
        entity.key_table,
      ),
      { mode, anchor, summary: label },
    );
    p.navigate(
      tableCommentsLocation(database.name, entity.key_schema, entity.key_table),
      {
        target: "drawer",
      },
    );
  };

  return (
    <EntityDetailScreen
      headerComponent={EntityHeader}
      layout={header}
      databaseName={database.display_name}
      entityName={entity.display_name}
      label={label}
      commentCount={threads.length}
      onOpenComments={anchor ? () => openComments("filter") : undefined}
      onComment={anchor ? () => openComments("compose") : undefined}
      onMenuAction={(action) => {
        if (action === "copy-link") {
          void copyText(locationUrl(p.location).href).catch(() =>
            toast?.add({ title: "Couldn't copy link.", type: "error" }),
          );
        } else {
          p.navigate(
            tableLocation(database.name, entity.key_schema, entity.key_table, {
              row: anchor?.values,
              branch: requestedBranch,
            }),
            { element: "link" },
          );
        }
      }}
      onOpenEntities={() =>
        p.navigate(entitiesLocation(database.name), { target: "current" })
      }
      onShowAll={
        row && address
          ? (schema, table) =>
              p.navigate(
                tableLocation(database.name, schema, table, {
                  branch: requestedBranch,
                  entityLink: {
                    entity: entity.name,
                    entityId: entity.id,
                    key: address.key,
                  },
                }),
                { element: "link" },
              )
          : undefined
      }
      content={
        data.state === "broken"
          ? { state: "broken" }
          : !row
            ? { state: "not-found" }
            : {
                state: "ready",
                fields: Object.keys(row.values).map((column) => ({
                  column,
                  value: value(row, column),
                })),
                linked: data.linked.map((table, index) => ({
                  schema: table.schema_name,
                  table: table.table_name,
                  rowCount: table.row_count,
                  columns: Object.keys(table.rows[0]?.values ?? {}).map(
                    (name) => {
                      const type =
                        linkedColumns[index]?.data?.columns.find(
                          (column) => column.name === name,
                        )?.type ?? "";
                      return { name, kind: columnKind(type), type };
                    },
                  ),
                  rows: table.rows.map((entry, index) => ({
                    key: String(index),
                    threadCount: 0,
                    values: Object.fromEntries(
                      Object.keys(entry.values).map((name) => [
                        name,
                        value(entry, name),
                      ]),
                    ),
                  })),
                })),
                threads: threads.map((thread, index) => {
                  const record = relatedPosts[index];
                  const post = record?.data?.thread;
                  if (!post || record?.isError || record?.isFetching)
                    return null;
                  const members = people.data?.members;
                  const viewer = p.session.member;
                  const { replies } = threadActivities(
                    post,
                    post.reactions,
                    members,
                    viewer,
                  );
                  const date = post.publishedAt ?? post.createdAt;
                  const open = () =>
                    p.navigate(
                      { kind: "thread", id: thread.id },
                      { element: "thread" },
                    );
                  return (
                    <ThreadRow
                      key={thread.id}
                      author={postAuthor(post, members, viewer)}
                      timestamp={date ? relativeTime(date) : ""}
                      timestampTitle={
                        date ? formatExactDateTime(date) : undefined
                      }
                      actions={
                        <ThreadActions
                          context="channel"
                          replyOnly
                          replies={replies}
                          onAction={open}
                        />
                      }
                    >
                      <ThreadBody>
                        <RowThreadLabel
                          table={data.entity.key_table}
                          primaryKey={address?.key.join(", ") ?? ""}
                          onOpenRow={() =>
                            p.navigate(
                              tableLocation(
                                database.name,
                                entity.key_schema,
                                entity.key_table,
                                {
                                  row: anchor?.values,
                                  branch: requestedBranch,
                                },
                              ),
                            )
                          }
                        />
                        <Button
                          variant="link"
                          className="h-auto max-w-full justify-start p-0 text-left"
                          onClick={open}
                        >
                          <span className="truncate">
                            {thread.firstLine || "Thread"}
                          </span>
                        </Button>
                      </ThreadBody>
                    </ThreadRow>
                  );
                }),
              }
      }
    />
  );
}
