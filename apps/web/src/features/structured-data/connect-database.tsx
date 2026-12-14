import { useQueryClient } from "@tanstack/react-query";
import { rdbCommands } from "@work-system/protocol/rdb";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  ConnectDatabaseDialogContent,
  type ConnectDatabaseValues,
} from "@work-system/ui/screens/structured-data/database-dialogs";
import { useEffect, useRef, useState } from "react";
import { CommandError } from "../../api";
import type { SidebarProps } from "../../feature";
import {
  addressDenied,
  safeConnectionError,
  sslModes,
  useExternalConnection,
} from "./external-connection";
import { databaseListKey } from "./queries";

export function ConnectDatabaseDialog({
  p,
  close,
  onConnected,
}: {
  p: Pick<SidebarProps, "session" | "command">;
  close: () => void;
  /** The new RDB, which the member who connected it sees next (P-240). */
  onConnected?: (rdbId: string) => void;
}) {
  const client = useQueryClient();
  const [details, setDetails] = useState<
    Pick<ConnectDatabaseValues, "name" | "displayName" | "visibility">
  >({
    name: "",
    displayName: "",
    visibility: "private",
  });
  const draft = useExternalConnection(p.command);
  const { connection, test } = draft;
  const [connectError, setConnectError] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => request.current?.abort(), []);

  const submission =
    connection && test.state === "connected"
      ? rdbCommands.connect.input.safeParse({
          name: details.name.trim(),
          display_name: details.displayName,
          visibility: details.visibility,
          connection,
          included_schemas: test.schemas
            .filter((schema) => schema.selected)
            .map((schema) => schema.name),
        })
      : undefined;

  async function connect() {
    if (!submission?.success || request.current) return;
    const pending = new AbortController();
    request.current = pending;
    setConnecting(true);
    setConnectError(undefined);
    try {
      const connected = await p.command(
        rdbCommands.connect,
        submission.data,
        pending.signal,
      );
      if (pending.signal.aborted) return;
      onConnected?.(connected.rdbId);
      void client.invalidateQueries({ queryKey: databaseListKey(p.session) });
      close();
    } catch (error) {
      if (pending.signal.aborted) return;
      const message = safeConnectionError(error, "connect");
      if (
        message === addressDenied ||
        (error instanceof CommandError &&
          (error.code === "invalid_input" || error.code === "rdb_unavailable"))
      )
        draft.fail(message);
      else setConnectError(message);
    } finally {
      if (request.current === pending) request.current = undefined;
      if (!pending.signal.aborted) setConnecting(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !connecting) close();
      }}
    >
      <ConnectDatabaseDialogContent
        values={{ ...details, ...draft.values }}
        onValuesChange={({ name, displayName, visibility, ...fields }) => {
          if (connecting) return;
          setDetails({ name, displayName, visibility });
          draft.update(fields);
          setConnectError(undefined);
        }}
        test={test}
        allowedSslModes={sslModes}
        canTest={!!connection}
        canConnect={submission?.success === true}
        hostError={draft.hostError}
        connectError={connectError}
        onTest={() => {
          setConnectError(undefined);
          void draft.probe();
        }}
        onConnect={() => void connect()}
        connecting={connecting}
        onSchemaToggle={draft.toggleSchema}
      />
    </Dialog>
  );
}
