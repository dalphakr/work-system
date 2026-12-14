import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { LocalCommandError } from "../local/client";
import type { Connection } from "../projects/data";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import {
  type Change,
  deviceScope,
  deviceSnapshot,
  recordDeviceChanges,
} from "./device-edits";
import { recordFailureReason } from "./row-action-failure";

export type StructureDialogScope = {
  p: Connection;
  rdb: string;
  branch: string;
  schema: string;
  table: string;
  close: () => void;
  saved: () => void;
};
type RecordInput = Parameters<typeof recordDeviceChanges>[0];
export function StructureChangeDialog({
  p,
  rdb,
  branch,
  close,
  saved,
  title,
  description,
  action,
  destructive,
  valid = true,
  children,
  calculate,
}: Omit<StructureDialogScope, "table" | "schema"> & {
  title: string;
  description: ReactNode;
  action: string;
  destructive?: boolean;
  valid?: boolean;
  // A render function shows the error next to its field instead of below the form.
  children?: ReactNode | ((error: string | undefined) => ReactNode);
  calculate: (changes: Change[]) => Promise<RecordInput["changes"]>;
}) {
  const client = useQueryClient();
  const progressLabel = action.startsWith("Create")
    ? "Creating…"
    : action.startsWith("Rename")
      ? "Renaming…"
      : action.startsWith("Delete")
        ? "Deleting…"
        : "Saving…";
  const pending = useRef<RecordInput>(undefined),
    sending = useRef(false),
    active = useRef(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string>();
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function submit() {
    if (sending.current || !valid) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (!pending.current) {
        const scope = deviceScope(p.session, rdb, branch);
        const snapshot = await deviceSnapshot(scope);
        if (!active.current) return;
        const changes = await calculate(snapshot.changes);
        if (!active.current) return;
        pending.current = {
          ...scope,
          baseHash: snapshot.hash,
          requestId: dataRequestId(),
          changes,
        };
      }
      await recordDeviceChanges(pending.current);
      if (active.current) saved();
      await client.invalidateQueries({ queryKey: projectKey(p) });
    } catch (cause) {
      if (cause instanceof LocalCommandError) pending.current = undefined;
      if (active.current)
        setError(
          recordFailureReason(cause) ??
            (cause instanceof Error
              ? cause.message
              : "Couldn't record the change."),
        );
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) close();
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children && (
          <fieldset
            className="min-w-0 space-y-3"
            disabled={busy || !!pending.current}
          >
            {typeof children === "function" ? children(error) : children}
          </fieldset>
        )}
        {error && typeof children !== "function" && <p role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            disabled={busy || !valid}
            onClick={() => void submit()}
          >
            {busy && <Spinner />}
            {busy ? progressLabel : action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
