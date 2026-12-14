import { useQuery } from "@tanstack/react-query";
import { LockIcon, Table2 } from "lucide-react";
import { useEffect } from "react";
import type { Session } from "../../feature";
import { historyIssueChanged } from "../../history-access";
import { checkHistoryLocations } from "../../history-checks";
import { LocationLink } from "../../location-link";
import { readTableAddress } from "../structured-data/location";

export function PostedTableLink({
  session,
  location,
}: {
  session: Session;
  location: { kind: string; id: string };
}) {
  // Session events reset the table-rows prefix when the reader's scope or data changes.
  const access = useQuery({
    queryKey: [
      "table-rows",
      session.workspace.id,
      session.member.id,
      "posted-link",
      location.id,
    ],
    queryFn: async ({ signal }) => {
      let readable = false;
      await checkHistoryLocations(
        session,
        [location],
        signal,
        (_, verdicts) => {
          readable = verdicts[0] === true;
        },
      );
      return readable;
    },
  });
  const address = readTableAddress(location.id);
  const branch = address?.branch;
  const { refetch } = access;
  useEffect(() => {
    if (!branch) return;
    const refresh = () => void refetch();
    window.addEventListener(historyIssueChanged, refresh);
    return () => window.removeEventListener(historyIssueChanged, refresh);
  }, [branch, refetch]);
  if (!address || !access.data || access.isFetching) {
    return (
      <span className="inline-flex items-center gap-1 align-bottom text-sm text-muted-foreground">
        <LockIcon aria-hidden className="size-3.5" />
        Restricted
      </span>
    );
  }
  return (
    <LocationLink
      location={location}
      element="link"
      className="inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-muted px-1 align-bottom text-sm font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Table2 aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{address.table}</span>
    </LocationLink>
  );
}
