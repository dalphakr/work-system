import { useQuery, useQueryClient } from "@tanstack/react-query";
import { executeData } from "@work-system/protocol/data-execute";
import {
  dataCommands,
  type RdbSummary,
  rdbCommands,
} from "@work-system/protocol/rdb";
import type { SqlResult } from "@work-system/ui/patterns/structured-data/sql-result";
import {
  SqlEditorActions,
  SqlEditorScreen,
  SqlEditorTabHeader,
} from "@work-system/ui/screens/structured-data/sql-editor-screen";
import { NoAccessState } from "@work-system/ui/screens/structured-data/structured-data-states";
import { CodeXmlIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { historyAccessChanged } from "../../history-access";
import { LoadErrorEmpty } from "../../load-error";
import { hasProjectRuntime, LocalCommandError } from "../local/client";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import { columnKind } from "./column-kind";
import { BranchPicker, useBranch, useBranchId } from "./data-branch";
import {
  deviceScope,
  deviceSnapshot,
  recordDeviceChanges,
} from "./device-edits";
import { LoadErrorTab } from "./load-error-tab";
import { changesLocation, databaseSettingsLocation } from "./location";
import { useDatabases, useTableDescription, useTables } from "./queries";
import {
  loadSqlDraft,
  readSqlEditorAddress,
  saveSqlDraft,
} from "./sql-editor-location";

type QueryOutput = z.output<typeof dataCommands.query.output>;

type RunningQuery = {
  id: string;
  lifetime: AbortController;
  recording: boolean;
};
type PendingWrite = {
  sql: string;
  input: Parameters<typeof recordDeviceChanges>[0];
  result: Extract<SqlResult, { state: "written" }>;
};

function grid(result: QueryOutput): Extract<SqlResult, { state: "rows" }> {
  const used = new Set<string>();
  const labels = new Set(result.columns.map(({ name }) => name));
  const columns = result.columns.map(({ name, type }) => {
    let label = name;
    if (used.has(label)) {
      let duplicate = 2;
      do label = `${name} (${duplicate++})`;
      while (labels.has(label) || used.has(label));
    }
    used.add(label);
    return { name: label, type, kind: columnKind(type) };
  });
  return {
    state: "rows",
    columns,
    rows: result.rows.map((row, index) => ({
      key: String(index),
      values: Object.fromEntries(
        columns.map(({ name }, i) => [name, row[i] ?? null]),
      ),
      threadCount: 0,
    })),
    rowCount: result.rows.length,
    durationMs: result.elapsed_ms,
    truncated: result.truncated,
  };
}

function queryResult(error: unknown, offset: number): SqlResult {
  if (error instanceof CommandError) {
    if (error.code === "sql_setup_required")
      return { state: "sql-setup-required" };
    if (error.code === "query_cancelled") return { state: "canceled" };
    if (error.code === "query_timeout") return { state: "timed-out" };
    return {
      state: "error",
      message: error.message,
      ...(error.line && { line: error.line + offset }),
    };
  }
  return { state: "error", message: "Couldn't run the query." };
}

export function SqlEditor(p: ScreenProps) {
  const address = readSqlEditorAddress(p.location.id);
  const list = useDatabases(p);
  const databases = list.data?.rdbs;
  const database = databases?.find(
    (row) => row.name === address?.[0] || row.id === address?.[0],
  );
  const denied = !address || (list.isSuccess && !database);
  const { reportNotFound, setTitle } = p;
  const title = database && `SQL · ${database.display_name}`;
  useEffect(() => {
    if (denied) reportNotFound?.();
    else if (title) setTitle(title);
  }, [denied, reportNotFound, setTitle, title]);
  if (denied) return <NoAccessState />;
  if (list.isError)
    return (
      <LoadErrorEmpty
        message="Couldn't load databases."
        error={list.error}
        onRetry={() => void list.refetch()}
      />
    );
  if (!database || !address || !databases)
    return <SqlEditorLoading database={address?.[0]} />;
  return (
    <SqlEditorDraft
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        p.location.id,
      ])}
      p={p}
      database={database}
      databases={databases}
      draftId={address[1]}
    />
  );
}

function SqlEditorLoading({ database }: { database?: string }) {
  const { header } = frameLayouts(useFramePlacement());
  return (
    <SqlEditorScreen
      loading
      header={
        <FrameHeader>
          <SqlEditorTabHeader
            layout={header}
            databaseName={database ?? "Database"}
          />
        </FrameHeader>
      }
      toolbar={<div aria-hidden="true" className="h-6" />}
      code={{ value: "" }}
      result={{
        result: { state: "idle" },
        branch: { kind: "original" },
        databaseName: database ?? "Database",
      }}
    />
  );
}

function SqlEditorDraft({
  p,
  database,
  databases,
  draftId,
}: {
  p: ScreenProps;
  database: RdbSummary;
  databases: RdbSummary[];
  draftId: string | undefined;
}) {
  const [draft, setDraft] = useState(() =>
    loadSqlDraft(p.session, database.name, draftId),
  );
  const selectedDatabase =
    databases.find((candidate) => candidate.name === draft.database) ??
    database;
  // The address has no branch, so every run and the header badge follow the
  // selector's branch at that moment (DV-10, P-307).
  const details = useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "get",
      selectedDatabase.id,
    ],
    queryFn: ({ signal }) =>
      p.command(rdbCommands.get, { rdbId: selectedDatabase.id }, signal),
    retry: false,
    enabled: selectedDatabase.kind === "builtin",
  });
  const requiresSetup = details.data?.sql_setup_required === true;
  const checkingSetup =
    selectedDatabase.kind === "builtin" && details.isPending;
  const branchId = useBranchId(p.session);
  const { branch, issue } = useBranch(p, branchId);
  // useBranch moves the selection back to Original when the issue is gone or
  // no longer readable. The draft itself stays open.
  const branchDenied =
    issue.error instanceof CommandError &&
    [403, 404].includes(issue.error.status);

  useEffect(() => {
    if (branch) saveSqlDraft(p.session, database.name, draftId, draft);
  }, [branch, p.session, database.name, draftId, draft]);
  const root = useRef<HTMLDivElement>(null);
  const command = useRef(p.command);
  command.current = p.command;
  const active = useRef<RunningQuery>(null);
  const pendingWrite = useRef<PendingWrite>(null);
  const queryClient = useQueryClient();
  const toast = useFrameToastManager();
  const isMember = Boolean(selectedDatabase.my_role);
  const [lastRun, setLastRun] = useState<string>();
  const [caret, setCaret] = useState<number>();
  const [completionIndex, setCompletionIndex] = useState(0);
  const [result, setResult] = useState<SqlResult>({ state: "idle" });
  const [choosingIssue, setChoosingIssue] = useState(false);
  const branchReady =
    dataCommands.query.input.shape.branch.safeParse(branchId).success;

  useLayoutEffect(() => {
    setResult({ state: "idle" });
    return () => {
      const running = active.current;
      if (!running) return;
      active.current = null;
      running.lifetime.abort();
      if (!running.recording)
        void command
          .current(dataCommands.cancel, { query_id: running.id })
          .catch(() => {});
    };
  }, [selectedDatabase.id, branchId, branchDenied, isMember]);

  async function record(write: PendingWrite, running: RunningQuery) {
    if (active.current !== running) return;
    pendingWrite.current = write;
    running.recording = true;
    setResult({ state: "running", recording: true });
    try {
      await recordDeviceChanges(write.input);
      pendingWrite.current = null;
      if (active.current === running) setResult(write.result);
      void queryClient.invalidateQueries({ queryKey: projectKey(p) });
    } catch (error) {
      if (error instanceof LocalCommandError) pendingWrite.current = null;
      throw error;
    }
  }

  async function run(selection?: string) {
    const textarea = root.current?.querySelector("textarea");
    const start = textarea?.selectionStart ?? 0;
    const end = textarea?.selectionEnd ?? 0;
    const selected =
      selection ?? (start < end ? draft.sql.slice(start, end) : undefined);
    const sql = selected ?? draft.sql;
    if (
      active.current ||
      !branch ||
      !branchReady ||
      requiresSetup ||
      checkingSetup ||
      !sql.trim()
    )
      return;
    setLastRun(draft.sql);
    setCaret(undefined);
    const scope = deviceScope(p.session, selectedDatabase.id, branchId);
    const running = {
      id: dataRequestId(),
      lifetime: new AbortController(),
      recording: false,
    };
    const connected = hasProjectRuntime();
    active.current = running;
    setResult({ state: "running" });
    try {
      const pending = pendingWrite.current;
      if (pending) {
        if (
          pending.input.rdb !== scope.rdb ||
          pending.input.branch !== scope.branch ||
          pending.sql !== sql
        ) {
          return setResult({
            state: "error",
            message:
              "Run the previous SQL again to confirm whether its changes were recorded.",
          });
        }
        if (!isMember) {
          pendingWrite.current = null;
          return setResult({ state: "idle" });
        }
        if (!connected) return setResult({ state: "runtime-disconnected" });
        return await record(pending, running);
      }
      const snapshot =
        connected && isMember ? await deviceSnapshot(scope) : undefined;
      if (active.current !== running) return;
      const input = dataCommands.query.input.safeParse({
        query_id: running.id,
        rdb: scope.rdb,
        branch: scope.branch,
        local_changes: snapshot?.changes ?? [],
        sql,
        limit: 1000,
      });
      if (!input.success) {
        setResult({
          state: "error",
          message: "SQL queries with these local changes are unavailable.",
        });
        return;
      }
      try {
        const output = await p.command(
          dataCommands.query,
          input.data,
          running.lifetime.signal,
        );
        if (active.current === running) setResult(grid(output));
        return;
      } catch (error) {
        if (active.current !== running) return;
        if (
          !(error instanceof CommandError) ||
          error.code !== "read_only" ||
          error.status !== 400 ||
          !isMember
        )
          throw error;
        // Writes on Original wait for an issue when the database requires
        // review (DE-09). Without review they record on Original like a cell
        // edit and go out through Apply changes (DV-04).
        if (branch.kind !== "issue" && selectedDatabase.require_review)
          return setResult({ state: "review-required" });
      }
      if (!snapshot) return setResult({ state: "runtime-disconnected" });
      running.id = dataRequestId();
      const output = await p.command(
        executeData,
        executeData.input.parse({ ...input.data, query_id: running.id }),
        running.lifetime.signal,
      );
      if (active.current !== running) return;
      const written = {
        state: "written" as const,
        changeCount: output.changes.length,
        ...(output.columns.length > 0 && { returnedRows: grid(output) }),
      };
      if (!output.changes.length && !output.discards?.length)
        return setResult(written);
      await record(
        {
          sql,
          input: {
            ...scope,
            requestId: dataRequestId(),
            baseHash: snapshot.hash,
            changes: output.changes,
            ...(output.discards?.length && { discards: output.discards }),
          },
          result: written,
        },
        running,
      );
    } catch (error) {
      if (active.current !== running) return;
      if (
        (error instanceof CommandError &&
          [401, 403, 404].includes(error.status)) ||
        (error instanceof LocalCommandError &&
          ["forbidden", "not_found"].includes(error.code))
      ) {
        setResult({ state: "idle" });
        window.dispatchEvent(new Event(historyAccessChanged));
      } else if (error instanceof LocalCommandError) {
        setResult({ state: "error", message: error.message });
      } else if (running.recording) {
        setResult({
          state: "error",
          message:
            "Couldn't confirm the changes were recorded. Run the same SQL again to check.",
        });
      } else {
        const lines = selected
          ? draft.sql.slice(0, start).split("\n").length - 1
          : 0;
        setResult(queryResult(error, lines));
      }
    } finally {
      if (active.current === running) active.current = null;
    }
  }

  function cancel() {
    const running = active.current;
    if (!running || running.recording) return;
    active.current = null;
    setResult({ state: "canceled" });
    void p
      .command(dataCommands.cancel, { query_id: running.id })
      .catch(() => {});
  }

  const layout = frameLayouts(useFramePlacement());
  const typing = caret === undefined ? "" : draft.sql.slice(0, caret);
  const prefix = typing.match(/[a-z_][a-z_0-9$]*$/i)?.[0] ?? "";
  const relation = draft.sql.match(/\b(?:FROM|JOIN)\s+(?:(\w+)\.)?(\w+)/i);
  const completionSchema = relation?.[1] ?? "public";
  const showCompletion =
    caret !== undefined && !!branch && branchReady && !requiresSetup;
  const tables = useTables(
    p,
    showCompletion ? selectedDatabase.id : undefined,
    completionSchema,
  );
  const description = useTableDescription(
    p,
    selectedDatabase.id,
    completionSchema,
    relation?.[2],
    showCompletion,
  );
  const matches = (name: string) =>
    name.toLowerCase().startsWith(prefix.toLowerCase()) && name !== prefix;
  const items =
    prefix && showCompletion
      ? [
          ...(description.isSuccess && !description.isFetching
            ? description.data.columns
            : []
          )
            .filter(({ name }) => matches(name))
            .map(({ name, type }) => ({
              label: name,
              detail: type,
              kind: "column" as const,
            })),
          ...(tables.isSuccess && !tables.isFetching ? tables.data.tables : [])
            .filter(({ name }) => matches(name))
            .map(({ name }) => ({
              label: name,
              detail: completionSchema,
              kind: "table" as const,
            })),
        ].slice(0, 12)
      : [];
  if (checkingSetup)
    return <SqlEditorLoading database={selectedDatabase.display_name} />;
  if (!branch) {
    if (issue.isError && !branchDenied)
      return (
        <LoadErrorTab
          layout={layout.header}
          path={[selectedDatabase.display_name]}
          current={{ label: "SQL editor", icon: <CodeXmlIcon /> }}
          message="Couldn't load the issue."
          error={issue.error}
          onRetry={() => void issue.refetch()}
        />
      );
    return <SqlEditorLoading database={selectedDatabase.display_name} />;
  }
  const resultView: SqlResult = requiresSetup
    ? { state: "sql-setup-required" }
    : branchReady
      ? result
      : {
          state: "error",
          message: "SQL queries on this issue branch are unavailable.",
        };
  const edited = lastRun !== undefined && lastRun !== draft.sql;
  const actions = {
    databases: databases.map(({ name, display_name }) => ({
      name,
      displayName: display_name,
    })),
    database: selectedDatabase.name,
    onDatabaseChange: (database: string) => {
      if (active.current?.recording) return;
      setDraft({ ...draft, database });
      setResult({ state: "idle" });
    },
    branch,
    running: result.state === "running",
    runDisabled: requiresSetup || !branchReady || !draft.sql.trim(),
    onRun: () => void run(),
    onClear: () => setDraft({ ...draft, sql: "" }),
    onCopyAsQueryBlock: () => {
      const fence = "`".repeat(
        Math.max(
          3,
          ...Array.from(
            draft.sql.matchAll(/`+/g),
            ([match]) => match.length + 1,
          ),
        ),
      );
      const connection =
        selectedDatabase.name === "workspace"
          ? ""
          : ` connection=${selectedDatabase.name}`;
      void copyText(
        `${fence}sql query_1${connection}\n${draft.sql}\n${fence}`,
      ).catch(() =>
        toast?.add({ type: "error", title: "Couldn't copy the query block." }),
      );
    },
  };
  return (
    <div
      ref={root}
      className="@container/sql-editor flex size-full min-h-0 flex-col"
    >
      {choosingIssue && (
        <div className="p-2">
          <BranchPicker
            p={p}
            initialOpen
            onClose={() => setChoosingIssue(false)}
          />
        </div>
      )}
      <SqlEditorScreen
        className="min-h-0 flex-1"
        header={
          <FrameHeader>
            <SqlEditorTabHeader
              layout={layout.header}
              databaseName={selectedDatabase.display_name}
              actions={actions}
              actionsClassName="@max-lg/sql-editor:hidden"
            />
          </FrameHeader>
        }
        toolbar={<SqlEditorActions {...actions} />}
        toolbarClassName={
          layout.header === "wide" ? "@lg/sql-editor:hidden" : undefined
        }
        code={{
          value: draft.sql,
          onChange: (sql) => setDraft((current) => ({ ...current, sql })),
          onCaretChange: (position) => {
            if (position !== caret) setCompletionIndex(0);
            setCaret(position);
          },
          onCompletionMove: (direction) => {
            if (items.length)
              setCompletionIndex(
                (index) =>
                  (Math.min(index, items.length - 1) +
                    direction +
                    items.length) %
                  items.length,
              );
          },
          completion: items.length
            ? {
                items,
                activeIndex: Math.min(completionIndex, items.length - 1),
                line: typing.split("\n").length,
                column:
                  (typing.split("\n").at(-1)?.length ?? 0) - prefix.length,
              }
            : undefined,
          onCompletionSelect: ({ label }) => {
            if (caret === undefined) return;
            const identifier = /^[a-z_][a-z_0-9$]*$/.test(label)
              ? label
              : `"${label.replaceAll('"', '""')}"`;
            setDraft((current) => ({
              ...current,
              sql: `${current.sql.slice(0, caret - prefix.length)}${identifier}${current.sql.slice(caret)}`,
            }));
            setCaret(undefined);
            const textarea = root.current?.querySelector("textarea");
            textarea?.focus();
            requestAnimationFrame(() =>
              textarea?.setSelectionRange(
                caret - prefix.length + identifier.length,
                caret - prefix.length + identifier.length,
              ),
            );
          },
          onRun: (selection) => void run(selection),
          errorLine:
            !edited && resultView.state === "error"
              ? resultView.line
              : undefined,
        }}
        result={{
          result: resultView,
          branch,
          databaseName: selectedDatabase.display_name,
          onCancel: cancel,
          edited,
          columnWidths: draft.columnWidths,
          onColumnWidthChange: (name, width) =>
            setDraft((current) => ({
              ...current,
              columnWidths: {
                ...current.columnWidths,
                [name]: Math.min(4096, width),
              },
            })),
          onOpenSettings:
            details.data?.my_role === "owner" ||
            details.data?.my_role === "admin"
              ? () =>
                  p.navigate(databaseSettingsLocation(selectedDatabase.name))
              : undefined,
          onChooseIssue: () => setChoosingIssue(true),
          onReviewChanges: () =>
            p.navigate(
              changesLocation(
                selectedDatabase.name,
                branch.kind === "issue" ? branch.issueKey : "original",
              ),
            ),
          onRunAgain: () => void run(),
        }}
      />
    </div>
  );
}
