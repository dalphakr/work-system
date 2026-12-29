import { useMutation, useQueryClient } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { useCallback, useRef, useState } from "react";
import { CommandError } from "../../api";
import { readStorage, removeStorage, writeStorage } from "../../storage";
import { type Connection, projectKey } from "./data";
import { dataRequestId } from "./data-apply";
import { refreshProjectChanges } from "./live";

type DataVersionAction = { mode: "approve" | "merge"; version: number };

// Keep the request guard mounted while the selected Diff or PR summary reloads.
export function useDataVersionAction(
  p: Connection,
  pullId: string,
  onError: (message: string) => void,
) {
  const client = useQueryClient();
  const inFlight = useRef(false);
  const [partialVersion, setPartialVersion] = useState<number>();
  const clearPartialFailure = useCallback(
    () => setPartialVersion(undefined),
    [],
  );
  const approvalKey = (version: number) =>
    JSON.stringify([
      "approve-data-version",
      p.session.workspace.id,
      p.session.member.id,
      pullId,
      version,
    ]);
  const action = useMutation({
    mutationFn: async ({ mode, version }: DataVersionAction) => {
      onError("");
      if (mode === "approve") {
        const idKey = approvalKey(version);
        const requestId = readStorage(idKey, "session") ?? dataRequestId();
        writeStorage(idKey, requestId, "session");
        await p.command(conversationCommands.createThread, {
          id: requestId,
          parentThreadId: pullId,
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
          body: "Approved",
          review: { verdict: "approve", data_version: version },
        });
        removeStorage(idKey, "session");
      } else {
        await p.command(dataPullCommands.merge, {
          pullRequestId: pullId,
          expectedDataVersion: version,
        });
      }
    },
    onError: (error, { mode, version }) => {
      if (
        mode === "merge" &&
        error instanceof CommandError &&
        error.code === "not_mergeable" &&
        (error.message.startsWith("Couldn't apply data to ") ||
          error.message === "Couldn't apply data changes.")
      ) {
        setPartialVersion(version);
        return;
      }
      if (
        mode === "approve" &&
        error instanceof CommandError &&
        error.status >= 400 &&
        error.status < 500
      )
        removeStorage(approvalKey(version), "session");
      onError(error.message);
    },
    onSuccess: (_, { mode }) => {
      if (mode === "merge") clearPartialFailure();
    },
    onSettled: async () => {
      try {
        await refreshProjectChanges(client, projectKey(p));
      } finally {
        inFlight.current = false;
      }
    },
  });
  return {
    pending: action.isPending ? action.variables?.mode : undefined,
    partialVersion,
    clearPartialFailure,
    start(request: DataVersionAction) {
      if (inFlight.current) return;
      inFlight.current = true;
      action.mutate(request);
    },
  };
}

export function DataVersionActions({
  canApprove,
  canMerge,
  mergeReason,
  pending,
  approve,
  merge,
}: {
  canApprove: boolean;
  canMerge: boolean;
  mergeReason?: string;
  pending?: DataVersionAction["mode"];
  approve: () => void;
  merge: () => void;
}) {
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2 @max-[480px]/pr-post:flex-col @max-[480px]/pr-post:items-stretch">
        {canApprove && (
          <Button variant="outline" disabled={!!pending} onClick={approve}>
            Approve
          </Button>
        )}
        <Button
          variant="success"
          disabled={!canMerge || !!pending}
          title={mergeReason}
          onClick={merge}
        >
          {pending === "merge" && <Spinner />}
          Merge pull request
        </Button>
      </div>
    </div>
  );
}
