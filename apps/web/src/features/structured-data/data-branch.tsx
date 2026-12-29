import { useQuery } from "@tanstack/react-query";
import { firstLine } from "@work-system/markdown/first-line";
import { dataBranchCommands } from "@work-system/protocol/data-branches";
import {
  type IssueStatus,
  issueCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { searchCommands } from "@work-system/protocol/search";
import { issueStatusLabel } from "@work-system/ui/patterns/issue/issue-types";
import {
  DataBranchSelector,
  type DataBranchSelectorProps,
} from "@work-system/ui/patterns/structured-data/data-branch-selector";
import type { DataBranch } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { EditBlockedBar } from "@work-system/ui/patterns/structured-data/table-bars";
import { useEffect, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps, Session } from "../../feature";
import {
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import { type Connection, projectKey, useData } from "../projects/data";
import {
  branchSelected,
  readSelectedBranch,
  selectBranch,
} from "./branch-selection";
import { deviceScope, deviceSnapshot } from "./device-edits";
import { retainedThread } from "./issue-address";
import { retainedChangesLocation } from "./location";
import { useDatabases } from "./queries";

function subscribe(update: () => void) {
  window.addEventListener(branchSelected, update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener(branchSelected, update);
    window.removeEventListener("storage", update);
  };
}
export function useBranchId(s: Session) {
  return useSyncExternalStore(
    subscribe,
    () => readSelectedBranch(s),
    () => "original",
  );
}
export function useBranch(p: Connection, id: string) {
  const issue = useData(
    p,
    issueCommands.get,
    { threadId: id },
    id !== "original",
  );
  const { error, isFetching } = issue;
  const session = p.session;
  useEffect(() => {
    if (
      isFetching ||
      !(error instanceof CommandError) ||
      (error.status !== 403 && error.status !== 404) ||
      readSelectedBranch(session) !== id
    )
      return;
    selectBranch(session, "original");
  }, [error, id, isFetching, session]);
  const branch: DataBranch | undefined =
    id === "original"
      ? { kind: "original" }
      : issue.isSuccess && !issue.isFetching
        ? {
            kind: "issue",
            issueKey: issue.data.identifier,
            title: issue.data.title,
          }
        : undefined;
  return { branch, issue };
}
/** An ended Issue's branch stays editable, and its screens say so under the header (08 DV-11). */
export function EndedIssueNotice({
  issue,
}: {
  issue: { identifier: string; status: IssueStatus } | undefined;
}) {
  if (issue?.status !== "completed" && issue?.status !== "closed") return null;
  return (
    <EditBlockedBar
      message={`${issue.identifier} is ${issueStatusLabel[issue.status]}.`}
    />
  );
}
const list = z.object({
  branches: z.array(
    z.object({
      rdbId: z.uuid(),
      branch: z.string(),
      changeCount: z.int(),
      oldestAt: z.string().nullable(),
    }),
  ),
});
export function useDeviceBranches(p: Connection) {
  return useQuery({
    queryKey: [...projectKey(p), "device-data-branches"],
    enabled: hasProjectRuntime(),
    retry: false,
    refetchInterval: 15000,
    queryFn: async () =>
      list.parse(
        await localCommand("local.data.listBranches", {
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
        }),
      ).branches,
  });
}
type BranchPickerProps = {
  p: Connection & Pick<ScreenProps, "navigate">;
  initialOpen?: boolean;
  onClose?: () => void;
  onSelectBranch?: (next: DataBranch) => void;
};

export function BranchPicker(props: BranchPickerProps) {
  const { client, selector } = useBranchSelector(props);
  return <DataBranchSelector client={client} {...selector} />;
}

/** The data branch selector's state and lists, for a menu that draws it itself. */
export function useBranchSelector({
  p,
  initialOpen,
  onClose,
  onSelectBranch,
}: BranchPickerProps): {
  client: DataBranchSelectorProps["client"];
  selector: Omit<DataBranchSelectorProps, "client">;
} {
  const id = useBranchId(p.session);
  const { branch } = useBranch(p, id);
  const [open, setOpen] = useState(!!initialOpen);
  const [search, setSearch] = useState("");
  const device = useDeviceBranches(p);
  const searching = search.trim().length > 0;
  const results = useData(
    p,
    searchCommands.threads,
    { query: search.trim(), type: "issue" },
    open && search.trim().length >= 2,
  );
  // Without search text the Issues group lists recent open issues (P-268).
  const recent = useData(
    p,
    issueCommands.list,
    { open: true, order: "recent", limit: 50 },
    open && !searching,
  );
  const databases = useDatabases(p);
  const pulls = useData(p, dataBranchCommands.list, {}, open);
  const visibleIds =
    databases.data?.rdbs.filter((r) => r.my_role).map((r) => r.id) ?? [];
  const known = device.data?.filter((b) => visibleIds.includes(b.rdbId));
  const projects = useData(
    p,
    projectCommands.list,
    {},
    open && device.isSuccess,
  );
  const current = useQuery({
    queryKey: [
      ...projectKey(p),
      "device-current-issues",
      projects.data?.projects.map((project) => project.id),
    ],
    enabled: open && device.isSuccess && projects.isSuccess,
    queryFn: async ({ signal }) => {
      const options = [];
      for (const project of projects.data?.projects ?? []) {
        let status: { branch: string };
        try {
          status = z
            .object({ branch: z.string() })
            .parse(
              await localCommand("local.getStatus", { projectId: project.id }),
            );
        } catch (error) {
          if (
            error instanceof LocalCommandError &&
            ["not_connected", "folder_missing"].includes(error.code)
          )
            continue;
          throw error;
        }
        if (!status.branch || status.branch === project.defaultBranch) continue;
        const i = await p.command(
          issueCommands.forBranch,
          { projectId: project.id, branch: status.branch },
          signal,
        );
        if (i)
          options.push({
            id: i.threadId,
            issueKey: i.identifier,
            title: i.title,
          });
      }
      return options;
    },
  });
  const local = useQuery({
    queryKey: [...projectKey(p), "data-branch-issues", known],
    enabled: !!device.data && open,
    queryFn: async ({ signal }) => {
      const counts = new Map<string, number>();
      for (const b of known ?? [])
        if (b.branch !== "original")
          counts.set(b.branch, (counts.get(b.branch) ?? 0) + b.changeCount);
      const available = await Promise.all(
        [...counts].map(async ([threadId, count]) => {
          try {
            const i = await p.command(issueCommands.get, { threadId }, signal);
            return {
              kind: "issue" as const,
              id: i.threadId,
              issueKey: i.identifier,
              title: i.title,
              localChangeCount: count,
            };
          } catch (e) {
            if (!(e instanceof CommandError)) throw e;
            if (e.status === 403) return;
            if (e.status !== 404) throw e;
            const thread = await retainedThread(p.command, threadId, signal);
            if (!thread) return;
            const entries = await Promise.all(
              (known ?? [])
                .filter((item) => item.branch === threadId)
                .map(async (item) => {
                  const database = databases.data?.rdbs.find(
                    (db) => db.id === item.rdbId && db.my_role,
                  );
                  if (!database) return;
                  const snapshot = await deviceSnapshot(
                    deviceScope(p.session, item.rdbId, threadId),
                  );
                  if (!snapshot.changes.length) return;
                  return {
                    id: JSON.stringify([item.rdbId, threadId]),
                    title: firstLine(thread.body) || "Thread",
                    databaseName: database.display_name,
                    count: snapshot.changes.length,
                    location: retainedChangesLocation(database.name, threadId),
                  };
                }),
            );
            return {
              kind: "retained" as const,
              entries: entries.filter((e) => e !== undefined),
            };
          }
        }),
      );
      return available.filter((v) => v !== undefined);
    },
  });
  const matches =
    results.isSuccess && !results.isFetching
      ? results.data.results.flatMap((r) =>
          r.issue
            ? [{ id: r.id, issueKey: r.issue.identifier, title: r.issue.title }]
            : [],
        )
      : [];
  const currentOptions =
    current.isSuccess && !current.isFetching ? current.data : [];
  const openPulls = (pulls.data?.issues ?? []).map((i) => ({
    id: i.threadId,
    issueKey: i.identifier,
    title: i.title,
  }));
  const visible =
    local.isSuccess &&
    !local.isFetching &&
    databases.isSuccess &&
    !databases.isFetching &&
    device.isSuccess &&
    !device.isFetching
      ? local.data
      : [];
  const saved = visible.flatMap((item) =>
    item.kind === "issue" ? [item] : [],
  );
  const retained = visible.flatMap((item) =>
    item.kind === "retained" ? item.entries : [],
  );
  // One issue is one data branch, so an issue with changes on this device is
  // listed only under Local changes on this device.
  const savedKeys = new Set(saved.map((i) => i.issueKey));
  const pullsNotSaved = openPulls.filter((i) => !savedKeys.has(i.issueKey));
  const listedAbove = new Set(
    [
      ...openPulls,
      ...(device.isSuccess ? [...saved, ...currentOptions] : []),
    ].map((i) => i.issueKey),
  );
  // An older server ignores open and order, so ended issues are filtered here too.
  const recentOptions =
    !searching && recent.isSuccess
      ? recent.data.issues
          .filter(
            (i) =>
              !["completed", "closed"].includes(i.status) &&
              !listedAbove.has(i.identifier),
          )
          .slice(0, 10)
          .map((i) => ({
            id: i.threadId,
            issueKey: i.identifier,
            title: i.title,
          }))
      : [];
  const issueOptions = searching ? matches : recentOptions;
  const issueQuery = searching ? results : recent;
  const issueQueryRuns = searching ? search.trim().length >= 2 : true;
  const issuesState = !issueQueryRuns
    ? undefined
    : issueQuery.isError
      ? ("error" as const)
      : issueQuery.isFetching || issueQuery.isPending
        ? ("loading" as const)
        : undefined;
  return {
    client: device.isSuccess ? "desktop" : "runtime-disconnected",
    selector: {
      branch: branch ?? { kind: "original" },
      open,
      onOpenChange: (next) => {
        setOpen(next);
        if (next) return;
        setSearch("");
        onClose?.();
      },
      search,
      onSearchChange: setSearch,
      searchResults: issueOptions,
      issuesState,
      onRetryIssues: () => void issueQuery.refetch(),
      localChanges: saved,
      retainedChanges: retained.map((item) => ({
        ...item,
        onReview: () => p.navigate(item.location),
      })),
      currentIssues: currentOptions,
      originalLocalChangeCount: known
        ?.filter((b) => b.branch === "original")
        .reduce((n, b) => n + b.changeCount, 0),
      openPullRequests: pullsNotSaved,
      onSelect: (next) => {
        const value =
          next.kind === "original"
            ? "original"
            : [...issueOptions, ...saved, ...openPulls, ...currentOptions].find(
                (i) => i.issueKey === next.issueKey,
              )?.id;
        if (value) {
          selectBranch(p.session, value);
          onSelectBranch?.(next);
        }
      },
    },
  };
}
