import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { recordDeviceChanges as deviceRecordInput } from "@work-system/protocol/device-data";
import {
  metricQueryOptions,
  metricViewName,
  previewMetricView,
  queryMetric,
  saveMetricView,
} from "@work-system/protocol/metrics";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import type { DataEditBlock } from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  MetricPreview,
  type MetricViewDraft,
  MetricViewEditor,
  MetricViewScreen,
  type MetricViewScreenProps,
  type MetricViewTab,
} from "@work-system/ui/screens/structured-data/metric-screens";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { LocalCommandError } from "../local/client";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import { columnKind } from "./column-kind";
import { findCreatedTable } from "./created-table";
import {
  type Change,
  deviceScope,
  deviceSnapshot,
  recordDeviceChanges,
} from "./device-edits";
import {
  metricFormErrors,
  metricYamlLine,
  readMetricViewYaml,
  updateMetricViewYaml,
} from "./metric-view-yaml";
import { useSchemas, useTableDescription } from "./queries";

export function metricViewKey(p: ScreenProps, rdb?: string) {
  return [
    "rdb",
    p.session.workspace.id,
    p.session.member.id,
    "metric-view",
    rdb,
  ];
}

function useMetricTables(
  p: ScreenProps,
  rdb: string,
  changes: Change[],
  base?: string,
) {
  const schemas = useSchemas(p, rdb);
  const names =
    schemas.data?.schemas
      .map(({ name }) => name)
      .filter((name) => name !== "work_system") ?? [];
  const lists = useQueries({
    queries: names.map((schema) => ({
      queryKey: [
        "rdb",
        p.session.workspace.id,
        p.session.member.id,
        "tables",
        rdb,
        schema,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(tableCommands.list, { rdb, schema }, signal),
      retry: false,
    })),
  });
  const tables = lists.flatMap(({ data }, i) => {
    const schema = names[i];
    return schema
      ? (data?.tables ?? []).map(({ name: table }) => ({ schema, table }))
      : [];
  });
  for (const change of changes) {
    if (
      change.op !== "structure" ||
      change.targetKind !== "table" ||
      change.schemaName === "work_system" ||
      change.rdbId !== rdb
    )
      continue;
    if (change.after === null || change.before !== null || !change.tableName)
      continue;
    const { schemaName: schema, tableName: table } = change;
    if (
      !tables.some((entry) => entry.schema === schema && entry.table === table)
    )
      tables.push({ schema, table });
  }
  const selected = tables.find(
    ({ schema, table }) => `${schema}.${table}` === base,
  );
  const created = selected && findCreatedTable(changes, { rdb, ...selected });
  const description = useTableDescription(
    p,
    rdb,
    selected?.schema,
    selected?.table,
    !created,
  );
  return {
    tables: Array.from(
      new Set([
        ...tables.map(({ schema, table }) => `${schema}.${table}`),
        ...(base ? [base] : []),
      ]),
    ),
    columns: (created?.detail.columns ?? description.data?.columns ?? []).map(
      ({ name }) => name,
    ),
  };
}

type PreviewResult = z.output<typeof previewMetricView.output>;
function chartSeries(result: PreviewResult | undefined, metric: string) {
  if (!result) return [];
  const dateIndex = result.columns.findIndex(({ name }) => name === "date");
  const valueIndex = result.columns.findIndex(({ name }) => name === metric);
  return result.rows
    .flatMap((row) => {
      const date = row[dateIndex];
      const value = row[valueIndex];
      if (
        typeof date !== "string" ||
        (typeof value !== "number" && typeof value !== "string") ||
        !String(value).trim() ||
        !Number.isFinite(Number(value))
      )
        return [];
      return [{ date, value: Number(value) }];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

function metricServerError(draft: MetricViewDraft, message: string) {
  const colon = message.indexOf(": ");
  const yamlPath = colon === -1 ? [] : message.slice(0, colon).split(".");
  const detail = colon === -1 ? message : message.slice(colon + 2);
  const [section, name, field] = yamlPath;
  if (
    section === "base" ||
    section === "base_sql" ||
    section === "date" ||
    section === "default_date_grain"
  )
    return {
      yamlPath,
      field: section === "base_sql" ? "base" : section,
      detail,
    };
  const metricName =
    section === "metrics"
      ? name
      : /^A metric named (\w+) already exists\.$/.exec(message)?.[1];
  const metric = draft.metrics.find((entry) => entry.name === metricName);
  if (metric)
    return {
      yamlPath: yamlPath.length ? yamlPath : ["metrics", metric.name],
      field: `metrics.${metric.id}.${field === "sql" || field === "filter" ? field : "name"}`,
      detail,
    };
  const dimension =
    section === "dimensions" &&
    draft.dimensions.find((entry) => entry.name === name);
  return {
    yamlPath,
    field: dimension ? `dimensions.${dimension.id}` : undefined,
    detail,
  };
}

type Editing = {
  baseline: string;
  yaml: string;
  draft?: MetricViewDraft;
};
type ViewChrome = Pick<
  MetricViewScreenProps,
  | "headerComponent"
  | "layout"
  | "commentCount"
  | "broken"
  | "onOpenComments"
  | "onCopyLink"
>;

export function MetricEditor({
  p,
  db,
  branch,
  changes,
  snapshotHash,
  name: existingName,
  initialYaml,
  initialErrors = [],
  editBlock,
  onCreated,
  onCancelCreate,
  ...chrome
}: ViewChrome & {
  p: ScreenProps;
  db: RdbSummary;
  branch: string;
  changes: Change[];
  snapshotHash?: string;
  name?: string;
  initialYaml: string;
  initialErrors?: string[];
  editBlock?: DataEditBlock;
  onCreated?: () => void;
  onCancelCreate?: () => void;
}) {
  const [nameInput, setNameInput] = useState("");
  const [editing, setEditing] = useState<Editing>();
  const [tab, setTab] = useState<MetricViewTab>("editor");
  const [metricChoice, setMetricChoice] = useState("");
  const [dimensionChoice, setDimensionChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveFailure, setSaveFailure] = useState<{
    messages: string[];
    invalid?: boolean;
  }>();
  const pending = useRef<z.input<typeof deviceRecordInput> | undefined>(
    undefined,
  );
  const nameId = useId();
  const alive = useRef(false);
  const saving = useRef(false);
  const canEdit = editBlock === undefined;
  const currentAccess = useRef(canEdit);
  currentAccess.current = canEdit;
  const client = useQueryClient();
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const creating = existingName === undefined;
  const name = existingName ?? nameInput.trim();
  const yaml = editing?.yaml ?? initialYaml;
  const baseline = editing?.baseline ?? initialYaml;
  const fromYaml = readMetricViewYaml(yaml);
  const draft = editing?.draft ?? fromYaml.draft;
  const formErrors = draft ? metricFormErrors(draft) : {};
  const dirty = (!!editing && yaml !== baseline) || (creating && !!nameInput);
  const locked = busy || pending.current !== undefined;
  const fields = useMetricTables(
    p,
    db.id,
    changes,
    draft?.base.kind === "table" ? draft.base.table : undefined,
  );
  const metrics = draft?.metrics ?? [];
  const dimensions =
    draft?.dimensions.map(({ name }) => name).filter(Boolean) ?? [];
  const metric =
    metrics.find(({ name }) => name === metricChoice) ?? metrics[0];
  const dimension = dimensions.includes(dimensionChoice)
    ? dimensionChoice
    : dimensions[0];
  const grain = metricQueryOptions.shape.date_grain.safeParse(
    draft?.defaultGrain,
  );
  const dateGrain = draft?.date && grain.success ? grain.data : undefined;
  const validName = metricViewName.safeParse(name).success;
  const validDraft =
    draft &&
    !fromYaml.error &&
    !Object.keys(formErrors).length &&
    yaml.length <= 65536;
  const useDraft = canEdit && (dirty || creating);
  const previewKey = [
    ...metricViewKey(p, db.id),
    "preview",
    branch,
    snapshotHash,
    canEdit,
    name,
    yaml,
    metric?.name,
    dimension,
    dateGrain,
    useDraft,
  ];
  // Only issue previews after typing settles; a different YAML or selection has its own result.
  const [settled, setSettled] = useState("");
  const previewSource = JSON.stringify(previewKey);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(previewSource), 280);
    return () => clearTimeout(timer);
  }, [previewSource]);
  type MetricResult = z.output<typeof queryMetric.output>;
  const preview = useQuery<{ line: MetricResult; table?: MetricResult }>({
    queryKey: previewKey,
    enabled: Boolean(
      validName &&
        validDraft &&
        metric?.name &&
        settled === previewSource &&
        (!creating || useDraft),
    ),
    gcTime: 0,
    retry: false,
    placeholderData: (previous, query) =>
      query?.queryKey
        .slice(0, 9)
        .every((part, index) => part === previewKey[index])
        ? previous
        : undefined,
    queryFn: async ({ signal }) => {
      if (!metric) throw new Error("Choose a metric.");
      const query = (group: string[], withDate?: typeof dateGrain) => {
        const input = {
          rdb: db.id,
          branch,
          local_changes: changes,
          query_id: dataRequestId(),
          metrics: [metric.name],
          dimensions: group,
          date_grain: withDate,
        };
        return useDraft
          ? p.command(previewMetricView, { ...input, name, yaml }, signal)
          : p.command(queryMetric, input, signal);
      };
      const line = await query([], dateGrain);
      const table = dimension ? await query([dimension]) : undefined;
      return { line, table };
    },
  });
  const previewData = preview.isError ? undefined : preview.data;
  const previewStatus =
    !validName || !validDraft || !metric?.name
      ? previewData
        ? "updating"
        : "waiting"
      : preview.isError
        ? "waiting"
        : settled !== previewSource ||
            preview.isFetching ||
            preview.isPlaceholderData ||
            !previewData
          ? previewData
            ? "updating"
            : "loading"
          : "ready";
  const previewError =
    settled === previewSource && preview.isError ? preview.error : undefined;
  const validation =
    previewError instanceof CommandError &&
    previewError.code === "invalid_input";
  const validationErrors = validation
    ? (previewError.validationErrors ?? [previewError.message])
    : [];
  const actionErrors = saveFailure?.messages ?? validationErrors;
  const fieldErrors = draft
    ? actionErrors.map((message) => metricServerError(draft, message))
    : [];
  const errorLine =
    fromYaml.line ??
    fieldErrors
      .map(({ yamlPath }) =>
        yamlPath.length ? metricYamlLine(yaml, yamlPath) : undefined,
      )
      .find((line) => line !== undefined);
  const checking =
    !!validName &&
    !!validDraft &&
    useDraft &&
    (settled !== previewSource || preview.isFetching);

  function change(next: Editing) {
    if (!canEdit || locked) return;
    setEditing(next);
    setSaveFailure(undefined);
  }

  async function save() {
    if (
      !canEdit ||
      !dirty ||
      !validName ||
      !validDraft ||
      validation ||
      saveFailure?.invalid ||
      checking ||
      saving.current
    )
      return;
    saving.current = true;
    setBusy(true);
    setSaveFailure(undefined);
    try {
      if (!pending.current) {
        const scope = deviceScope(p.session, db.id, branch);
        const snapshot = await deviceSnapshot(scope);
        if (!alive.current || !currentAccess.current) return;
        const { changes } = await p.command(saveMetricView, {
          rdb: db.id,
          branch,
          name,
          yaml,
          local_changes: snapshot.changes,
          includeTargetId: true,
        });
        if (!alive.current || !currentAccess.current) return;
        if (
          changes.some(({ before }) =>
            creating ? before !== null : before?.yaml !== baseline,
          )
        ) {
          setSaveFailure({
            invalid: true,
            messages: [
              creating
                ? `A Metric View named ${name} already exists.`
                : "The Metric View has changed. Reopen it to edit the current definition.",
            ],
          });
          return;
        }
        if (changes.length)
          pending.current = deviceRecordInput.parse({
            ...scope,
            baseHash: snapshot.hash,
            requestId: dataRequestId(),
            changes,
          });
      }
      if (pending.current) await recordDeviceChanges(pending.current);
      pending.current = undefined;
      await Promise.all([
        client.invalidateQueries({ queryKey: projectKey(p) }),
        client.invalidateQueries({ queryKey: metricViewKey(p, db.id) }),
      ]);
      if (alive.current) {
        setEditing(undefined);
        if (creating) onCreated?.();
      }
    } catch (cause) {
      if (cause instanceof LocalCommandError) pending.current = undefined;
      if (alive.current)
        setSaveFailure({
          invalid:
            cause instanceof CommandError && cause.code === "invalid_input",
          messages:
            cause instanceof CommandError
              ? (cause.validationErrors ?? [cause.message])
              : [
                  cause instanceof Error
                    ? cause.message
                    : "Couldn't save the Metric View.",
                ],
        });
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const table = previewData?.table;
  const columns =
    table?.columns.map(({ name, type }) => ({
      name,
      type,
      kind: columnKind(type),
    })) ?? [];
  const rows =
    table?.rows.map((row, index) => ({
      key: String(index),
      values: Object.fromEntries(
        columns.map(({ name }, i) => [name, row[i] ?? null]),
      ),
      threadCount: 0,
    })) ?? [];
  const sourceError =
    fromYaml.error ??
    (yaml.length > 65536 ? "The YAML is too long." : undefined);
  const messages = [
    ...(!editing ? initialErrors : []),
    ...(!draft
      ? actionErrors
      : fieldErrors.filter(({ field }) => !field).map(({ detail }) => detail)),
    sourceError,
    previewError && !validation ? previewError.message : undefined,
  ].filter(Boolean);
  const shownErrors = { ...formErrors };
  for (const { field, detail } of fieldErrors)
    if (field) shownErrors[field] = detail;
  return (
    <MetricViewScreen
      {...chrome}
      databaseName={db.display_name}
      name={name || "New metric view"}
      creating={creating}
      tab={tab}
      onTabChange={setTab}
      dirty={dirty || creating}
      editBlock={editBlock}
      hasErrors={
        !validName ||
        !validDraft ||
        busy ||
        validation ||
        saveFailure?.invalid ||
        checking
      }
      onSave={() => void save()}
      onDiscard={() => {
        if (saving.current) return;
        pending.current = undefined;
        setSaveFailure(undefined);
        if (creating) onCancelCreate?.();
        else setEditing(undefined);
      }}
      editor={
        <>
          {creating && (
            <Field className="mb-6">
              <FieldLabel htmlFor={nameId}>Metric View name</FieldLabel>
              <Input
                id={nameId}
                value={nameInput}
                disabled={!canEdit || locked}
                maxLength={200}
                onChange={(event) => {
                  setNameInput(event.target.value);
                  setSaveFailure(undefined);
                }}
              />
              {!validName && nameInput !== "" && (
                <FieldError>Enter a name.</FieldError>
              )}
            </Field>
          )}
          {!!messages.length && (
            <FieldError className="whitespace-pre-line">
              {messages.join("\n")}
            </FieldError>
          )}
          {!!draft && !draft.metrics.length && dirty && (
            <p role="alert">{formErrors.metrics}</p>
          )}
          {draft && (
            <MetricViewEditor
              draft={draft}
              tables={fields.tables}
              columns={Array.from(
                new Set([
                  ...fields.columns,
                  ...(draft.date ? [draft.date] : []),
                ]),
              )}
              errors={dirty ? shownErrors : {}}
              disabled={!canEdit || locked || !!fromYaml.error}
              onChange={(next) =>
                change({
                  baseline,
                  yaml: updateMetricViewYaml(yaml, draft, next),
                  draft: next,
                })
              }
            />
          )}
        </>
      }
      preview={
        draft && (
          <MetricPreview
            metrics={metrics.filter(({ name }) => !!name)}
            metric={metric?.name ?? ""}
            onMetricChange={setMetricChoice}
            previewStatus={previewStatus}
            series={chartSeries(previewData?.line, metric?.name ?? "")}
            dimensions={dimensions}
            dimension={dimension ?? ""}
            onDimensionChange={setDimensionChoice}
            columns={columns}
            rows={rows}
          />
        )
      }
      yamlError={[
        sourceError,
        ...actionErrors,
        ...(!editing ? initialErrors : []),
      ]
        .filter(Boolean)
        .join("\n")}
      yaml={{
        value: yaml,
        readOnly: !canEdit || locked,
        errorLine,
        onChange: (value) => change({ baseline, yaml: value }),
      }}
    />
  );
}
