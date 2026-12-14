import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getEntity } from "@work-system/protocol/entities";
import { searchCommands } from "@work-system/protocol/search";
import { Box, LockIcon } from "lucide-react";
import { useContext, useLayoutEffect, useMemo, useRef } from "react";
import type { Navigate, ScreenProps } from "../../feature";
import {
  historyAccessChanged,
  historyIssueChanged,
} from "../../history-access";
import { FrameNavigation, LocationLink } from "../../location-link";
import { workspaceOrigin } from "../../registered-workspaces";
import { issueAtAddress } from "../structured-data/issue-address";
import { readEntityRowAddress } from "../structured-data/location";
import { key } from "./data";

type Access = Pick<ScreenProps, "session" | "command">;
type EntityAddress = NonNullable<ReturnType<typeof readEntityRowAddress>>;

async function readLabel(
  command: Access["command"],
  address: EntityAddress,
  signal: AbortSignal,
) {
  const branch = address.branch
    ? await issueAtAddress(address.branch, (input) =>
        command(searchCommands.threads, input, signal),
      )
    : "original";
  if (!branch) return null;
  const { entity, row, state } = await command(
    getEntity,
    {
      rdb: address.database,
      entity: address.entity,
      entityId: address.entityId,
      key: address.key,
      branch,
    },
    signal,
  );
  if (state !== "ready" || !row) return null;
  const column = entity.label_column;
  if (!column) return address.key.join(", ") || "Entity";
  const reference = row.references?.[column];
  if (reference?.state === "visible") return reference.label;
  if (reference)
    return reference.state === "restricted" ? "Restricted" : "Deleted";
  return row.values[column] ?? "NULL";
}

export function PostedEntityLink({
  access: { session, command },
  location,
}: {
  access: Access;
  location: { kind: string; id: string };
}) {
  const address = readEntityRowAddress(location.id);
  const frame = useContext(FrameNavigation);
  const client = useQueryClient();
  const scope = key({ session })[1];
  const origin = workspaceOrigin();
  const queryKey = useMemo(
    () => ["conversations", scope, "posted-entity-link", origin, location.id],
    [scope, origin, location.id],
  );
  const label = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      address ? readLabel(command, address, signal) : null,
    gcTime: 0,
    retry: false,
  });
  const pending = useRef<AbortController>(undefined);
  const branch = address?.branch;
  useLayoutEffect(() => {
    const reset = () => {
      pending.current?.abort();
      void client.resetQueries({ queryKey, exact: true });
    };
    window.addEventListener(historyAccessChanged, reset);
    if (branch) window.addEventListener(historyIssueChanged, reset);
    return () => {
      pending.current?.abort();
      window.removeEventListener(historyAccessChanged, reset);
      if (branch) window.removeEventListener(historyIssueChanged, reset);
    };
  }, [branch, client, command, queryKey]);

  if (
    !frame ||
    !address ||
    !label.isSuccess ||
    label.fetchStatus !== "idle" ||
    label.data === null
  )
    return (
      <span className="inline-flex items-center gap-1 align-bottom text-sm text-muted-foreground">
        <LockIcon aria-hidden className="size-3.5" />
        Restricted
      </span>
    );

  const navigate: Navigate = (target, options) => {
    pending.current?.abort();
    const open = new AbortController();
    pending.current = open;
    void readLabel(command, address, open.signal)
      .catch(() => null)
      .then((current) => {
        if (open.signal.aborted) return;
        client.setQueryData(queryKey, current);
        if (current !== null) frame.navigate(target, options);
      })
      .finally(() => {
        if (pending.current === open) pending.current = undefined;
      });
  };
  return (
    <FrameNavigation.Provider value={{ ...frame, navigate }}>
      <LocationLink
        location={location}
        className="inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-muted px-1 align-bottom text-sm font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Box aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{label.data}</span>
      </LocationLink>
    </FrameNavigation.Provider>
  );
}
