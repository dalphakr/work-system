import { useQuery, useQueryClient } from "@tanstack/react-query";
import { searchCommands } from "@work-system/protocol/search";
import {
  type MouseEvent,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import {
  historyAccessChanged,
  historyIssueChanged,
} from "../../history-access";
import { locationUrl } from "../../location-url";
import { key } from "./data";

type Access = Pick<ScreenProps, "session" | "command" | "navigate">;
const uuid = z.uuid();

async function findIssue(
  command: Access["command"],
  identifier: string,
  signal: AbortSignal,
) {
  const { results } = await command(
    searchCommands.threads,
    { query: identifier, type: "issue", sort: "relevance" },
    signal,
  );
  const matching = results.filter(
    (row) => row.issue?.identifier === identifier,
  );
  if (matching.length !== 1) return null;
  const found = uuid.safeParse(matching[0]?.id);
  return found.success ? found.data : null;
}

export function ProjectIssueReference({
  access,
  identifier,
  label,
  source,
}: {
  access: Access;
  identifier: string;
  label: ReactNode;
  source: string;
}) {
  const client = useQueryClient();
  const { command, navigate, session } = access;
  const scope = key({ session })[1];
  const queryKey = useMemo(
    () => ["conversations", scope, "posted-project-issue", identifier],
    [scope, identifier],
  );
  const issue = useQuery({
    queryKey,
    queryFn: ({ signal }) => findIssue(command, identifier, signal),
    refetchOnMount: "always",
    retry: false,
    staleTime: 30000,
  });
  const pending = useRef<AbortController>(undefined);
  useLayoutEffect(() => {
    const listener = new AbortController();
    const revoke = () => {
      pending.current?.abort();
      void client.resetQueries({ queryKey, exact: true });
    };
    const options = { signal: listener.signal };
    window.addEventListener(historyAccessChanged, revoke, options);
    window.addEventListener(historyIssueChanged, revoke, options);
    return () => {
      listener.abort();
      pending.current?.abort();
    };
  }, [client, command, queryKey, source]);
  if (!issue.isSuccess || issue.isFetching || !issue.data) return label;

  const location = { kind: "thread", id: issue.data };
  function open(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    event.stopPropagation();
    pending.current?.abort();
    const click = new AbortController();
    pending.current = click;
    const background = event.button === 1 || event.metaKey || event.ctrlKey;
    void findIssue(command, identifier, click.signal)
      .then((current) => {
        if (click.signal.aborted) return;
        client.setQueryData(queryKey, current);
        if (current === location.id)
          navigate(location, {
            element: "link",
            target: background ? "background" : undefined,
          });
      })
      .catch(() => {
        if (!click.signal.aborted) client.setQueryData(queryKey, null);
      })
      .finally(() => {
        if (pending.current === click) pending.current = undefined;
      });
  }
  return (
    <a
      href={locationUrl(location).href}
      onClick={open}
      onAuxClick={(event) => {
        if (event.button === 1) open(event);
      }}
    >
      {label}
    </a>
  );
}
