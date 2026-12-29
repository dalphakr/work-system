import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CommandDefinition } from "@work-system/protocol/command";
import type { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { useProjectEvents } from "./live";
export type Connection = Pick<ScreenProps, "session" | "command">;
// The runtime rejects a full SQL slot before executing the command.
export function retryBusyDataCommand(failures: number, error: Error) {
  return (
    failures < 2 &&
    error instanceof CommandError &&
    error.status === 409 &&
    error.code === "conflict" &&
    error.message === "Database is busy. Try again."
  );
}
export function projectKey({ session }: Pick<Connection, "session">) {
  return ["projects", session.workspace.id, session.member.id];
}
/**
 * A result cached before the screen opened can predate a GitHub or workspace
 * setting change. While it is read again, show the loading state instead of the
 * guidance it implies (02 Settings Dialog, P-301).
 */
export function isRereading(query: {
  isFetching: boolean;
  isFetchedAfterMount: boolean;
}) {
  return query.isFetching && !query.isFetchedAfterMount;
}
export function useData<I extends z.ZodType, O extends z.ZodType>(
  connection: Connection,
  definition: CommandDefinition<I, O>,
  input: z.input<I>,
  enabled = true,
  refetchInterval?: (data: z.output<O> | undefined) => number | false,
) {
  useProjectEvents(connection.session);
  return useQuery({
    queryKey: [...projectKey(connection), definition.name, input],
    queryFn: ({ signal }) => connection.command(definition, input, signal),
    enabled,
    retry: false,
    refetchInterval: (query) => refetchInterval?.(query.state.data) ?? false,
  });
}
export function useAction(
  connection: Connection,
  retry: false | typeof retryBusyDataCommand = false,
  refresh?: () => Promise<void>,
) {
  const client = useQueryClient();
  return useMutation({
    retry,
    mutationFn: (act: () => Promise<unknown>) => act(),
    onSuccess:
      refresh ??
      (() => client.invalidateQueries({ queryKey: projectKey(connection) })),
  });
}
