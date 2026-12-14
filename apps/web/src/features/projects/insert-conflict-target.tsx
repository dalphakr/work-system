import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { Button } from "@work-system/ui/components/ui/button";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { DiffValue } from "@work-system/ui/patterns/structured-data/data-diff";
import { useId } from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import { LoadErrorLine } from "../../load-error";
import { type Connection, projectKey } from "./data";

type Prepare = typeof dataPullCommands.prepareInsertTarget;
export type InsertTarget = z.output<Prepare["output"]>["insertTarget"];
type SelectedKey = InsertTarget["selectedKey"];

function keyLabel(key: SelectedKey) {
  return key.columns
    .map((column, i) => `${column.name} = ${key.oldValues[i]?.text ?? "NULL"}`)
    .join(", ");
}

export function InsertConflictTarget({
  p,
  source,
  conflict,
  busy,
  onConflictChanged,
  confirm,
}: {
  p: Connection;
  source: { rdb: string; schema: string; table: string };
  conflict: Omit<z.input<Prepare["input"]>, "selectedKey">;
  busy: boolean;
  onConflictChanged: (message: string) => void;
  confirm: (target: InsertTarget) => void;
}) {
  const radioId = useId();
  const rows = useInfiniteQuery({
    queryKey: [...projectKey(p), "insert-conflict-rows", source, conflict],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      p.command(
        tableCommands.rows,
        { ...source, branch: "original", cursor: pageParam },
        signal,
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    retry: false,
    gcTime: 0,
  });
  const selection = useMutation({
    mutationFn: (selectedKey: SelectedKey) =>
      p.command(dataPullCommands.prepareInsertTarget, {
        ...conflict,
        selectedKey,
      }),
  });
  if (rows.isError)
    return (
      <LoadErrorLine
        message="Couldn't load original rows."
        error={rows.error}
        onRetry={() => void rows.refetch()}
      />
    );
  if (!rows.data || (rows.isFetching && !rows.isFetchingNextPage))
    return <p role="status">Loading original rows…</p>;
  const keys = rows.data.pages.flatMap((page) =>
    page.rows.flatMap((row) => (row.rowKey ? [row.rowKey] : [])),
  );
  const prepared = selection.data;
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-2">
      <RadioGroup
        className="max-h-64 w-full overflow-auto rounded-md border p-2"
        aria-label="Original row"
        disabled={busy || !keys.length}
        value={selection.variables ? JSON.stringify(selection.variables) : ""}
        onValueChange={(value) => {
          const key = keys.find((key) => JSON.stringify(key) === value);
          if (key)
            selection.mutate(key, {
              onError: (error) => {
                if (
                  error instanceof CommandError &&
                  [403, 404, 409].includes(error.status)
                )
                  onConflictChanged(error.message);
              },
            });
          else selection.reset();
        }}
      >
        {keys.map((key, index) => (
          <label
            key={JSON.stringify(key)}
            htmlFor={`${radioId}-${index}`}
            className="flex items-start gap-2 rounded-md p-2 hover:bg-muted"
          >
            <RadioGroupItem
              id={`${radioId}-${index}`}
              value={JSON.stringify(key)}
              className="mt-0.5"
            />
            <span className="min-w-0 space-y-1">
              {key.columns.map((column, index) => (
                <span key={column.name} className="flex gap-2 wrap-anywhere">
                  <span className="text-muted-foreground">{column.name}</span>
                  <span>
                    <DiffValue value={key.oldValues[index]?.text} />
                  </span>
                </span>
              ))}
            </span>
          </label>
        ))}
      </RadioGroup>
      {!keys.length && <p>No selectable rows.</p>}
      {rows.hasNextPage && (
        <Button
          size="xs"
          variant="outline"
          disabled={busy || rows.isFetchingNextPage}
          onClick={() => void rows.fetchNextPage()}
        >
          Load more rows
        </Button>
      )}
      {selection.isPending && <p role="status">Checking original row…</p>}
      {selection.isError && <p role="alert">{selection.error.message}</p>}
      {prepared && (
        <section
          aria-label="Selected original row"
          className="flex w-full min-w-0 flex-col items-start gap-2"
        >
          <p className="font-medium wrap-anywhere">
            {prepared.insertTarget.selectedKey.kind === "primary"
              ? "Primary key"
              : "Unique key"}{" "}
            · {keyLabel(prepared.insertTarget.selectedKey)}
          </p>
          <dl
            aria-label="Current original values"
            className="grid max-w-full grid-cols-2 gap-x-2"
          >
            {Object.entries(prepared.insertTarget.before).map(
              ([column, value]) => (
                <div key={column} className="contents">
                  <dt className="wrap-anywhere">{column}</dt>
                  <dd className="whitespace-pre-wrap wrap-anywhere">
                    <DiffValue value={value.text} />
                  </dd>
                </div>
              ),
            )}
          </dl>
          <p role="status">
            {prepared.canKeepPullRequest
              ? "Keeping the pull request will change this insertion to an update of the selected row."
              : "The pull request cannot update this row."}
          </p>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !prepared.canKeepPullRequest}
            onClick={() => confirm(prepared.insertTarget)}
          >
            Keep pull request
          </Button>
        </section>
      )}
    </div>
  );
}
