import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { moveDeviceChanges } from "@work-system/protocol/device-data";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import type { DataBranch } from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  MoveDataChangesDialogContent,
  type MoveDataChangesDialogContentProps,
} from "@work-system/ui/screens/structured-data/database-dialogs";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { LocalCommandError, localCommand } from "../local/client";
import { projectKey } from "../projects/data";
import type { DiscardRequest } from "./device-discard";
import { deviceScope, deviceSnapshot } from "./device-edits";
import { retainedThread } from "./issue-address";

export function MoveChangesDialog({
  p,
  selection,
  from,
  allowOriginal,
  close,
}: {
  p: ScreenProps;
  selection: DiscardRequest;
  from: MoveDataChangesDialogContentProps["from"];
  allowOriginal: boolean;
  close: () => void;
}) {
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const pending = useRef<z.input<typeof moveDeviceChanges> | undefined>(
    undefined,
  );
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const issues = useQuery({
    queryKey: [...projectKey(p), "move-destinations", selection.requestId],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const items: { id: string; issueKey: string; title: string }[] = [];
      for (let offset = 0; ; ) {
        const page = await p.command(
          issueCommands.list,
          { offset, limit: 500 },
          signal,
        );
        items.push(
          ...page.issues.map((i) => ({
            id: i.threadId,
            issueKey: i.identifier,
            title: i.title,
          })),
        );
        if (!page.hasMore || !page.issues.length) return items;
        offset += page.issues.length;
      }
    },
  });
  function refresh() {
    void client.invalidateQueries({ queryKey: projectKey(p) });
    void client.invalidateQueries({
      queryKey: ["table-rows", p.session.workspace.id, p.session.member.id],
    });
  }
  async function send(to?: DataBranch) {
    if (sending.current) return;
    const destination =
      pending.current?.destinationBranch ??
      (to?.kind === "original"
        ? "original"
        : issues.data?.find(
            (i) => to?.kind === "issue" && i.issueKey === to.issueKey,
          )?.id);
    if (!destination || destination === selection.branch) return;
    sending.current = true;
    setBusy(true);
    setError("");
    controller.current = new AbortController();
    const { signal } = controller.current;
    try {
      const database = await p.command(
        rdbCommands.get,
        { rdbId: selection.rdb },
        signal,
      );
      if (
        !database.my_role ||
        !database.can_write ||
        (destination === "original" && database.require_review)
      ) {
        throw new LocalCommandError(
          "forbidden",
          "This destination is no longer available.",
        );
      }
      if (from.kind === "retained") {
        if (!(await retainedThread(p.command, selection.branch, signal)))
          throw new LocalCommandError(
            "forbidden",
            "This thread is no longer available.",
          );
      } else if (from.kind === "issue") {
        await p.command(
          issueCommands.get,
          { threadId: selection.branch },
          signal,
        );
      }
      if (destination !== "original")
        await p.command(issueCommands.get, { threadId: destination }, signal);
      if (!pending.current) {
        const snapshot = await deviceSnapshot(
          deviceScope(p.session, selection.rdb, destination),
        );
        pending.current = {
          ...selection,
          destinationBranch: destination,
          destinationHash: snapshot.hash,
        };
      }
      signal.throwIfAborted();
      z.object({ changeCount: z.int().nonnegative() }).parse(
        await localCommand("local.data.move", pending.current),
      );
      close();
      refresh();
      toast?.add({ title: "Local changes moved.", type: "success" });
    } catch (e) {
      if (signal.aborted) return;
      if (
        e instanceof LocalCommandError ||
        (e instanceof Error &&
          "status" in e &&
          (e.status === 403 || e.status === 404))
      ) {
        close();
        toast?.add({ title: e.message, type: "error" });
        refresh();
      } else {
        setError(
          pending.current
            ? "Couldn't confirm the move."
            : "Couldn't load the destination.",
        );
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const showPicker = !busy && !error && issues.isSuccess && !issues.isFetching;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) close();
      }}
    >
      {showPicker ? (
        <MoveDataChangesDialogContent
          from={from}
          allowOriginal={allowOriginal}
          issues={issues.data}
          onMove={(to) => void send(to)}
        />
      ) : (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Move data changes to…</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {busy
              ? "Moving local changes…"
              : error ||
                (issues.isError ? "Couldn't load issues." : "Loading issues…")}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            {!busy && (error || issues.isError) && (
              <Button
                onClick={() => {
                  if (pending.current) void send();
                  else {
                    setError("");
                    void issues.refetch();
                  }
                }}
              >
                Try again
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
