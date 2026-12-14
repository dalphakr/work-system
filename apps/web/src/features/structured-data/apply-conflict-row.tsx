import { useQuery } from "@tanstack/react-query";
import { getApplyConflict } from "@work-system/protocol/data-apply";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { RotateCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { historyAccessChanged } from "../../history-access";
import { LocalCommandError, localCommand } from "../local/client";
import { resolutionFailureMessage } from "./apply-conflicts";
import { ConflictValues } from "./conflict-values";
import { deviceScope } from "./device-edits";

const detail = getApplyConflict.output.extend({ requestId: z.uuidv7() });
type Choice = z.output<typeof detail>["choices"][number];

export function ApplyConflictRow({
  p,
  rdb,
  id,
  marker,
  refresh,
}: {
  p: ScreenProps;
  rdb: string;
  id: string;
  marker: { version: number; reason: string; requestId?: string };
  refresh: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const resolving = useRef(false);
  const scope = {
    ...deviceScope(p.session, rdb, "original"),
    changeId: id,
    version: marker.version,
    requestId: marker.requestId,
  };
  const read = useQuery({
    queryKey: [
      "original-conflict",
      p.session.workspace.id,
      p.session.member.id,
      rdb,
      id,
      marker.version,
      marker.requestId,
    ],
    enabled: expanded,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: async () => {
      const row = detail.parse(
        await localCommand("local.data.getApplyConflict", scope),
      );
      if (
        row.id !== id ||
        row.version !== marker.version ||
        (marker.requestId && row.requestId !== marker.requestId)
      )
        throw new Error("The selected change has been updated.");
      return row;
    },
  });
  useEffect(() => {
    if (
      read.error instanceof LocalCommandError &&
      ["forbidden", "unauthorized", "wrong_account"].includes(read.error.code)
    ) {
      window.dispatchEvent(new Event(historyAccessChanged));
      refresh();
    }
  }, [read.error, refresh]);
  const row = read.isSuccess && !read.isFetching ? read.data : undefined;
  async function resolve(choice: Choice) {
    if (!row?.choices.includes(choice) || resolving.current) return;
    resolving.current = true;
    setBusy(true);
    setMessage("");
    try {
      await localCommand("local.data.resolveApplyConflict", {
        ...scope,
        requestId: row.requestId,
        choice,
        stamp: row.stamp,
      });
      refresh();
    } catch (error) {
      if (
        error instanceof LocalCommandError &&
        ["forbidden", "not_found", "wrong_account", "unauthorized"].includes(
          error.code,
        )
      ) {
        setExpanded(false);
        window.dispatchEvent(new Event(historyAccessChanged));
        refresh();
      } else {
        const latest = await read.refetch();
        setMessage(
          resolutionFailureMessage(
            error instanceof LocalCommandError ? error : undefined,
            row.stamp,
            latest.isSuccess ? latest.data.stamp : undefined,
          ),
        );
      }
    } finally {
      resolving.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-start gap-2 px-3 py-2">
      <div className="flex items-center gap-2">
        <Badge
          variant="amber"
          render={
            <button type="button" disabled={busy} aria-expanded={expanded} />
          }
          onClick={() => {
            setMessage("");
            setExpanded(!expanded);
          }}
        >
          Conflict
        </Badge>
        <span>{marker.reason}</span>
      </div>
      {expanded && (
        <>
          {message && <p role="status">{message}</p>}
          {read.isFetching && <span role="status">Loading conflict…</span>}
          {read.isError && (
            <span role="status">Couldn't load the current conflict.</span>
          )}
          {read.isError && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void read.refetch()}
            >
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          )}
          {row && (
            <>
              {row.columns.length > 0 && (
                <ConflictValues
                  columns={row.columns.map(({ mine, ...column }) => ({
                    ...column,
                    proposed: mine,
                  }))}
                  proposedLabel="Mine"
                />
              )}
              <div className="flex gap-2">
                {row.choices.map((choice) => (
                  <Button
                    key={choice}
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    onClick={() => void resolve(choice)}
                  >
                    {choice === "keep_original" ? "Keep original" : "Keep mine"}
                  </Button>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
