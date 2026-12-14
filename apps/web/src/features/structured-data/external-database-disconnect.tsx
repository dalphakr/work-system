import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type RdbSummary, rdbCommands } from "@work-system/protocol/rdb";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { DisconnectDatabaseAlertContent } from "@work-system/ui/screens/structured-data/database-dialogs";
import { useRef, useState } from "react";
import { notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { applyStructureEvent } from "./structure-events";

export function useExternalDatabaseDisconnect(
  p: ScreenProps,
  database: RdbSummary | undefined,
) {
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const [confirmation, setConfirmation] = useState<string>();
  const submitting = useRef(false);
  const workspace = p.session.workspace.id;
  const member = p.session.member.id;
  const allowed =
    database?.kind === "postgres" &&
    (database.my_role === "owner" || p.session.member.role !== "member");
  const scope = JSON.stringify([workspace, member, database?.id]);

  const disconnect = useMutation({
    mutationFn: ({ rdbId }: { rdbId: string; displayName: string }) =>
      p.command(rdbCommands.disconnect, { rdbId }),
    onSuccess: (_, { rdbId, displayName }) => {
      setConfirmation(undefined);
      refresh(rdbId, "archived");
      toast?.add({
        title: `Disconnected ${displayName}`,
        type: "success",
      });
    },
    onError: (error, target) => {
      refresh(target.rdbId);
      notifyFailure(toast, "Couldn't disconnect the database.", error, () => {
        submitting.current = true;
        disconnect.mutate(target);
      });
    },
    onSettled: () => {
      submitting.current = false;
    },
  });

  function refresh(rdbId: string, status?: "archived") {
    applyStructureEvent(
      { type: "rdb.updated", payload: { rdbId, status } },
      client,
      workspace,
      member,
      window,
    );
  }

  if (!allowed || !database) return undefined;
  return {
    open: () => setConfirmation(scope),
    dialog: (
      <AlertDialog
        open={confirmation === scope}
        onOpenChange={(open) => {
          if (!submitting.current) setConfirmation(open ? scope : undefined);
        }}
      >
        <DisconnectDatabaseAlertContent
          databaseName={database.display_name}
          pending={disconnect.isPending}
          onConfirm={() => {
            if (submitting.current) return;
            submitting.current = true;
            disconnect.mutate({
              rdbId: database.id,
              displayName: database.display_name,
            });
          }}
        />
      </AlertDialog>
    ),
  };
}
