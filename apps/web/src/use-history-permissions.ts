import {
  type QueryClient,
  type QueryKey,
  useQueryClient,
} from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { rdbCommands } from "@work-system/protocol/rdb";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { serverUnreachable } from "./api";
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
  channelVisit,
  failUnresolvedHistoryChecks,
  finishHistoryCheck,
  HistoryContentEvent,
  type HistoryTarget,
  historyAccessChanged,
  historyAccessOf,
  historyIssueChanged,
  historyTargets,
  issueVisitAffected,
  recheckChannelVisit,
} from "./history-access";
import { checkHistoryLocations } from "./history-checks";
import {
  observeInitialReads,
  serverReadLocation,
  UnchangedInitialReadEvent,
  WorkspaceReadyEvent,
} from "./initial-workspace-read";
import { isIPad } from "./ipad/platform";
import { TabletRecovery } from "./ipad/recovery-context";
import { visibleReadSignal } from "./ipad/session-requests";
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

// A query can outlive its screen. Only a server read completed during this
// visit can keep the pane visible, including while that query is refetching.
function useVerifiedChannel(
  client: QueryClient,
  state: Layout,
  edit: Edit,
  session: Session,
) {
  const verified = useRef<
    { account: string; visit: string; ordinary: boolean } | undefined
  >(undefined);
  const recovery = useContext(TabletRecovery);
  const [prefix, member] = conversationKey({ session });
  const account = JSON.stringify([
    member,
    session.member.role,
    session.member.active,
  ]);
  const previousAccount = useRef(account);
  const visit =
    isIPad() && session.member.active && !recovery?.hidden
      ? channelVisit(state, account)
      : undefined;
  const frame = state.frames[state.focus];
  const id = frame && current(frame).id;
  const retained = state.historyAccess?.visibleChannelVisit;
  useLayoutEffect(() => {
    if (isIPad() && previousAccount.current !== account) {
      previousAccount.current = account;
      edit((s) => beginHistoryCheck(s));
      return;
    }
    if (!retained || retained === visit) return;
    // Navigation during a slow check must not reveal the old pane on return.
    edit((s) => {
      if (s.historyAccess?.visibleChannelVisit === retained)
        delete s.historyAccess.visibleChannelVisit;
    });
  }, [account, retained, visit, edit]);
  useLayoutEffect(() => {
    if (!visit || !id) return;
    const lifetime = visibleReadSignal();
    if (lifetime?.aborted) return;
    const forget = () => {
      verified.current = undefined;
    };
    const retire = () => {
      forget();
      edit((s) => {
        if (s.historyAccess?.visibleChannelVisit === visit)
          delete s.historyAccess.visibleChannelVisit;
      });
    };
    lifetime?.addEventListener("abort", retire);
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      const { query } = event;
      const key = query.queryKey;
      if (
        key[0] !== prefix ||
        key[1] !== member ||
        key[2] !== "channel" ||
        key[3] !== id ||
        key.length !== 4
      )
        return;
      if (event.type === "removed" || !query.isActive() || lifetime?.aborted)
        return forget();
      if (event.type !== "updated") return;
      const { action } = event;
      if (action.type === "success" && !action.manual) {
        const read = conversationCommands.getChannel.output.safeParse(
          query.state.data,
        );
        if (
          !read.success ||
          read.data.id !== id ||
          !read.data.joined ||
          read.data.archived
        )
          return retire();
        const { type } = read.data;
        verified.current = {
          account,
          visit,
          ordinary: type !== "file" && !isDataChannel(type),
        };
      } else if (
        action.type === "success" ||
        action.type === "setState" ||
        (action.type === "error" && !serverUnreachable(action.error))
      )
        retire();
    });
    return () => {
      unsubscribe();
      lifetime?.removeEventListener("abort", retire);
      forget();
    };
  }, [client, prefix, member, account, visit, id, edit]);
  return verified;
}

function contentChange(event: Event, session: Session) {
  if (event instanceof HistoryContentEvent) return true;
  if (!(event instanceof CustomEvent)) return false;
  const detail = event.detail;
  if (event.type === historyIssueChanged)
    return typeof detail === "string" && detail.length > 0;
  return (
    event.type === "work-system:plugin-changed" &&
    detail?.workspaceId === session.workspace.id &&
    detail.memberId === session.member.id &&
    typeof detail.pluginId === "string" &&
    detail.pluginId.length > 0
  );
}

export function useHistoryPermissions(
  state: Layout,
  edit: Edit,
  session: Session,
) {
  const client = useQueryClient();
  const verified = useVerifiedChannel(client, state, edit, session);
  const latest = useRef({ state, session });
  latest.current = { state, session };
  const epoch = state.historyAccess?.epoch;
  useEffect(() => {
    const { reads, stopObserving } = observeInitialReads(client);
    const recheck = (event: Event) => {
      const ready = event instanceof WorkspaceReadyEvent;
      // events.ready dispatches both notifications synchronously. Other
      // listeners still need both, but history only needs one new epoch.
      if (isIPad() && ready && event.type === "work-system:reconnected") return;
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
      const channel = verified.current;
      if (
        channel &&
        !revokedDatabase &&
        (ready ||
          event.type === "online" ||
          event.type === "work-system:reconnected" ||
          (channel.ordinary && contentChange(event, latest.current.session)))
      ) {
        edit((s) => recheckChannelVisit(s, channel.account, channel.visit));
      } else edit((s) => beginHistoryCheck(s, undefined, revokedDatabase));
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
        recheck(event);
    };
    window.addEventListener(historyIssueChanged, issueChanged);
    for (const event of events) window.addEventListener(event, recheck);
    return () => {
      stopObserving();
      window.removeEventListener(historyIssueChanged, issueChanged);
      for (const event of events) window.removeEventListener(event, recheck);
    };
  }, [edit, client, verified]);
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
