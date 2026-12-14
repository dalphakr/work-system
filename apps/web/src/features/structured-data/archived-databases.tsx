import { useMutation, useQueryClient } from "@tanstack/react-query";
import { rdbCommands } from "@work-system/protocol/rdb";
import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { ArchivedDatabasesSettings } from "@work-system/ui/screens/settings/workspace-settings";
import { failureText } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { databaseListKey, useArchivedDatabases } from "./queries";

export function WorkspaceArchivedDatabases(
  p: Pick<ScreenProps, "session" | "command">,
) {
  const archived = useArchivedDatabases(p);
  const client = useQueryClient();
  const reconnect = useMutation({
    mutationFn: (rdbId: string) => p.command(rdbCommands.reconnect, { rdbId }),
    onSettled: () =>
      client.invalidateQueries({ queryKey: databaseListKey(p.session) }),
  });

  return (
    <>
      {reconnect.isError && (
        <Alert variant="destructive">
          <AlertTitle>
            {failureText(
              "Couldn't reconnect to the database.",
              reconnect.error,
            )}
          </AlertTitle>
        </Alert>
      )}
      <fieldset disabled={reconnect.isPending} className="min-w-0">
        <ArchivedDatabasesSettings
          content={
            archived.isError ||
            (archived.isPending && archived.errorUpdatedAt > 0)
              ? { state: "error", retrying: archived.isFetching }
              : archived.isPending
                ? { state: "loading" }
                : {
                    state: "ready",
                    databases: archived.data.map(
                      ({ id, name, display_name, visibility }) => ({
                        id,
                        name,
                        displayName: display_name,
                        visibility,
                      }),
                    ),
                  }
          }
          onRetry={() => void archived.refetch()}
          onReconnect={(id) => {
            if (
              !reconnect.isPending &&
              archived.data?.some((db) => db.id === id)
            )
              reconnect.mutate(id);
          }}
        />
      </fieldset>
    </>
  );
}
