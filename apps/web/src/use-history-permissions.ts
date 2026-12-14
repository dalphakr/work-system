import {
  type QueryClient,
  type QueryKey,
  useQueryClient,
} from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { rdbCommands } from "@work-system/protocol/rdb";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { useEffect, useRef } from "react";
import type { Session } from "./feature";
import { key as conversationKey } from "./features/conversations/data.ts";
import { readSelectedBranch } from "./features/structured-data/branch-selection";
import { readTableAddress } from "./features/structured-data/location";
import {
  databaseListKey,
  tableDescriptionKey,
} from "./features/structured-data/queries";
import type { Edit } from "./frame";
import {
  beginHistoryCheck,
  failUnresolvedHistoryChecks,
  finishHistoryCheck,
  type HistoryTarget,
  historyAccessChanged,
  historyAccessOf,
  historyIssueChanged,
  historyTargets,
  issueVisitAffected,
} from "./history-access";
import { checkHistoryLocations } from "./history-checks";
import {
  observeInitialReads,
  serverReadLocation,
  UnchangedInitialReadEvent,
} from "./initial-workspace-read";
import { current, type Layout, samePlace } from "./layout";

// Fresh windows have no restored access verdict. Reuse only live reads of the
// same destination, made by this login since this window mounted.
function verifiedScreenRead(
  client: QueryClient,
  session: Session,
  target: HistoryTarget,
  reads: WeakSet<object>,
) {
  if (!serverReadLocation(target) || target.replyId) return false;
  function observed(queryKey: QueryKey) {
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (
      query?.isActive() &&
      query.state.status === "success" &&
      !query.state.isInvalidated &&
      reads.has(query)
    )
      return query.state.data;
  }
  if (target.kind === "thread") {
    const post = conversationCommands.getThread.output.safeParse(
      observed([...conversationKey({ session }), "thread", target.id]),
    );
    return (
      post.success &&
      post.data.thread.id === target.id &&
      !post.data.thread.deletedAt
    );
  }
  const address = readTableAddress(target.id);
  if (!address) return false;
  const databases = rdbCommands.list.output.safeParse(
    observed(databaseListKey(session)),
  );
  if (
    !databases.success ||
    !databases.data.rdbs.some(
      (db) => db.id === session.workspace.id && db.name === address.database,
    )
  )
    return false;
  const detail = tableCommands.describe.output.safeParse(
    observed(
      tableDescriptionKey(
        session,
        session.workspace.id,
        address.schema,
        address.table,
      ),
    ),
  );
  return (
    detail.success &&
    detail.data.schema === address.schema &&
    detail.data.name === address.table
  );
}

export function useHistoryPermissions(
  state: Layout,
  edit: Edit,
  session: Session,
) {
  const client = useQueryClient();
  const latest = useRef({ state, session });
  latest.current = { state, session };
  const epoch = state.historyAccess?.epoch;
  useEffect(() => {
    const { reads, stopObserving } = observeInitialReads(client);
    const recheck = (event?: Event) => {
      if (event instanceof UnchangedInitialReadEvent) {
        const { state, session } = latest.current;
        const targets = historyTargets(state);
        if (
          readSelectedBranch(session) === "original" &&
          targets.length &&
          targets.every((target) => {
            if (!state.historyAccess)
              return verifiedScreenRead(client, session, target, reads);
            const access = historyAccessOf(state.historyAccess, target);
            return (
              serverReadLocation(target) &&
              (access === undefined || access === "checking")
            );
          })
        )
          return;
      }
      const revokedDatabase =
        event instanceof CustomEvent &&
        event.detail &&
        typeof event.detail === "object" &&
        "revokedDatabase" in event.detail &&
        typeof event.detail.revokedDatabase === "string"
          ? event.detail.revokedDatabase
          : undefined;
      edit((s) => beginHistoryCheck(s, undefined, revokedDatabase));
    };
    const events = [
      historyAccessChanged,
      "work-system:reconnected",
      "online",
      "work-system:plugin-changed",
    ];
    const issueChanged = (event: Event) => {
      if (
        event instanceof CustomEvent &&
        historyTargets(latest.current.state).some((t) =>
          issueVisitAffected(t, event.detail),
        )
      )
        recheck();
    };
    window.addEventListener(historyIssueChanged, issueChanged);
    for (const event of events) window.addEventListener(event, recheck);
    return () => {
      stopObserving();
      window.removeEventListener(historyIssueChanged, issueChanged);
      for (const event of events) window.removeEventListener(event, recheck);
    };
  }, [edit, client]);
  useEffect(() => {
    if (epoch === undefined) return;
    const scope = latest.current;
    const targets = historyTargets(scope.state).filter(
      (t) => historyAccessOf(scope.state.historyAccess, t) === "checking",
    );
    const controller = new AbortController();
    void checkHistoryLocations(
      scope.session,
      targets,
      controller.signal,
      (checked, readable, destinations) => {
        if (!controller.signal.aborted)
          edit((s) =>
            finishHistoryCheck(s, epoch, checked, readable, destinations),
          );
      },
      undefined,
      (target, databases, rdb, description) => {
        const frame = scope.state.frames[scope.state.focus];
        if (!frame || !samePlace(current(frame), target)) return;
        // Only seed an unopened screen. A newer event or an active request owns
        // any existing cache entry. Access checks themselves always hit the server.
        const list = databaseListKey(scope.session);
        if (!client.getQueryState(list)) client.setQueryData(list, databases);
        const key = tableDescriptionKey(
          scope.session,
          rdb,
          description.schema,
          description.name,
        );
        if (!client.getQueryState(key)) client.setQueryData(key, description);
      },
    )
      .catch((error) => {
        if (!controller.signal.aborted)
          console.error("History permissions could not be checked.", error);
      })
      .finally(() => {
        if (!controller.signal.aborted)
          edit((s) => failUnresolvedHistoryChecks(s, epoch, targets));
      });
    return () => controller.abort();
  }, [epoch, edit, client]);
}
