import { useQueryClient } from "@tanstack/react-query";
import { alterTable } from "@work-system/protocol/table-column-add";
import {
  calculatedColumnAlteration,
  type columnPatch,
} from "@work-system/protocol/table-column-alter";
import {
  calculatedColumnNarrow,
  narrowingType,
} from "@work-system/protocol/table-column-drop";
import { setTableComment } from "@work-system/protocol/table-comment";
import { renameColumn, renameTable } from "@work-system/protocol/table-rename";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import {
  ColumnDialogContent,
  type ColumnDraft,
} from "@work-system/ui/screens/structured-data/table-dialogs";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { LocalCommandError } from "../local/client";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import {
  deviceScope,
  deviceSnapshot,
  recordDeviceChanges,
} from "./device-edits";
import { columnTypeOptions } from "./enum-types";
import { useSchemas } from "./queries";
import { recordFailureReason } from "./row-action-failure";

export type ColumnSettings = { defaultValue: string | null; nullable: boolean };
export type ColumnEditInfo = {
  type: string;
  defaultValue: string | null;
  nullable: boolean;
  primaryKey: boolean;
  unique: boolean;
  description: string | null;
  references?: ColumnDraft["references"];
  settingsEditable: boolean;
  typeEditable: boolean;
};

function sameReference(
  left: ColumnDraft["references"],
  right: ColumnDraft["references"],
) {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return (
    left.table === right.table &&
    left.schema === right.schema &&
    left.tableName === right.tableName &&
    left.column === right.column &&
    left.onDelete === right.onDelete
  );
}

type ColumnStep = "description" | "settings" | "type" | "rename";

function EditColumnDialog({
  p,
  rdb,
  branch,
  schema,
  table,
  column,
  settingsOnly,
  canRename,
  initialDescription,
  columnInfo,
  close,
}: {
  p: ScreenProps;
  rdb: string;
  branch: string;
  schema: string;
  table: string;
  column: string;
  settingsOnly: boolean;
  canRename: boolean;
  initialDescription: string | null;
  columnInfo: ColumnEditInfo;
  close: () => void;
}) {
  const client = useQueryClient();
  const canDescribe = !settingsOnly;
  const schemaList = useSchemas(p, rdb);
  const [observedDescription, setObservedDescription] = useState<
    string | null | undefined
  >(undefined);
  const [draft, setDraft] = useState<ColumnDraft>(() => ({
    id: column,
    name: column,
    type: columnInfo.type,
    defaultValue: columnInfo.defaultValue ?? "",
    primaryKey: columnInfo.primaryKey,
    nullable: columnInfo.nullable,
    unique: columnInfo.unique,
    references: columnInfo.references,
    description: initialDescription ?? columnInfo.description ?? "",
  }));
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [typeError, setTypeError] = useState<string>();
  const [accessLost, setAccessLost] = useState(false);
  const active = useRef(false);
  const saving = useRef(false);
  const completedSteps = useRef<Set<ColumnStep>>(new Set());
  const pending = useRef<
    | {
        step: ColumnStep;
        record: Parameters<typeof recordDeviceChanges>[0];
      }
    | undefined
  >(undefined);
  const scope = deviceScope(p.session, rdb, branch);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function calculateComment(
    description: string | null,
    signal?: AbortSignal,
  ) {
    const snapshot = await deviceSnapshot(scope);
    const { changes } = await p.command(
      setTableComment,
      {
        rdb,
        schema,
        table,
        branch,
        local_changes: snapshot.changes,
        description,
        column,
      },
      signal,
    );
    return { snapshot, change: changes[0] };
  }

  const currentDescription =
    observedDescription !== undefined
      ? observedDescription
      : (initialDescription ?? columnInfo.description ?? null);
  const displayedDescription = accessLost
    ? ""
    : descriptionTouched
      ? (draft.description ?? "")
      : (currentDescription ?? "");

  const typeOptions = columnTypeOptions(schemaList.data?.enum_types);
  const types = typeOptions.includes(columnInfo.type)
    ? typeOptions
    : [columnInfo.type, ...typeOptions];

  const displayColumn: ColumnDraft = {
    ...draft,
    name: accessLost ? "" : draft.name,
    description: displayedDescription,
    error:
      error ??
      (accessLost ? "This column is no longer accessible." : undefined),
  };

  async function runStep(step: ColumnStep, nextDescription: string | null) {
    if (completedSteps.current.has(step)) return true;

    if (pending.current?.step !== step) {
      if (step === "description") {
        const { snapshot, change } = await calculateComment(nextDescription);
        if (!active.current) return false;
        if (change.before.description !== currentDescription) {
          await client.invalidateQueries({
            queryKey: ["rdb", p.session.workspace.id],
          });
          await client.invalidateQueries({ queryKey: projectKey(p) });
          if (active.current) {
            setObservedDescription(change.before.description);
            setDescriptionTouched(false);
            setError(
              "The table changed. Review the current description before saving.",
            );
          }
          return false;
        }
        pending.current = {
          step,
          record: {
            ...scope,
            requestId: dataRequestId(),
            baseHash: snapshot.hash,
            changes: [change],
          },
        };
      } else if (step === "settings") {
        const settingsPatch: z.infer<typeof columnPatch> = {};
        if (draft.defaultValue.trim() !== (columnInfo.defaultValue ?? ""))
          settingsPatch.defaultValue = draft.defaultValue.trim();
        if (draft.nullable !== columnInfo.nullable)
          settingsPatch.nullable = draft.nullable;
        const snapshot = await deviceSnapshot(scope);
        if (!active.current) return false;
        const result = await p.command(alterTable, {
          rdb,
          schema,
          table,
          branch,
          column,
          local_changes: snapshot.changes,
          alterColumn: settingsPatch,
          includeTargetId: true,
        });
        const change = calculatedColumnAlteration.parse(result.changes[0]);
        if (!active.current) return false;
        if (
          change.before.column.defaultValue !== columnInfo.defaultValue ||
          change.before.column.nullable !== columnInfo.nullable
        ) {
          await client.invalidateQueries({
            queryKey: ["rdb", p.session.workspace.id],
          });
          setError(
            "The column changed. Reopen it to review the current settings.",
          );
          return false;
        }
        pending.current = {
          step,
          record: {
            ...scope,
            requestId: dataRequestId(),
            baseHash: snapshot.hash,
            changes: [change],
          },
        };
      } else if (step === "type") {
        const nextType = draft.type.trim();
        const retain = narrowingType(columnInfo.type, nextType);
        const snapshot = await deviceSnapshot(scope);
        if (!active.current) return false;
        const result = await p.command(alterTable, {
          rdb,
          schema,
          table,
          branch,
          column,
          local_changes: snapshot.changes,
          alterColumn: { type: nextType },
          ...(retain && { retainValues: true as const }),
          includeTargetId: true,
        });
        const change = (
          retain ? calculatedColumnNarrow : calculatedColumnAlteration
        ).parse(result.changes[0]);
        if (!active.current) return false;
        pending.current = {
          step,
          record: {
            ...scope,
            requestId: dataRequestId(),
            baseHash: snapshot.hash,
            changes: [change],
          },
        };
      } else if (step === "rename") {
        const nextName = draft.name.trim();
        const snapshot = await deviceSnapshot(scope);
        if (!active.current) return false;
        const { changes } = await p.command(renameColumn, {
          rdb,
          schema,
          table,
          branch,
          column,
          local_changes: snapshot.changes,
          newName: nextName,
          includeTargetId: true as const,
        });
        pending.current = {
          step,
          record: {
            ...scope,
            requestId: dataRequestId(),
            baseHash: snapshot.hash,
            changes,
          },
        };
      }
    }

    if (!active.current || !pending.current) return false;
    await recordDeviceChanges(pending.current.record);
    pending.current = undefined;
    completedSteps.current.add(step);
    return true;
  }

  async function submit() {
    if (saving.current || accessLost) return;
    const nextName = draft.name.trim();
    const renameDirty =
      nextName !== "" &&
      nextName !== column &&
      !completedSteps.current.has("rename");
    const nextDescription = displayedDescription || null;
    const descriptionDirty =
      canDescribe &&
      descriptionTouched &&
      nextDescription !== currentDescription &&
      !completedSteps.current.has("description");
    const settingsDirty =
      (draft.defaultValue.trim() !== (columnInfo.defaultValue ?? "") ||
        draft.nullable !== columnInfo.nullable) &&
      !completedSteps.current.has("settings");
    const nextType = draft.type.trim();
    const typeDirty =
      nextType !== "" &&
      nextType !== columnInfo.type &&
      !completedSteps.current.has("type");
    const constraintDirty =
      draft.primaryKey !== columnInfo.primaryKey ||
      draft.unique !== columnInfo.unique ||
      !sameReference(draft.references, columnInfo.references);

    if (constraintDirty) {
      setError(
        "Primary key, unique, and foreign key constraints can't be changed on an existing column.",
      );
      return;
    }
    if (renameDirty && !canRename) {
      setError("Added columns can't be renamed before they are applied.");
      return;
    }
    if (typeDirty && !columnInfo.typeEditable) {
      setError("This column's type can't be changed here.");
      return;
    }
    if (settingsDirty && !columnInfo.settingsEditable) {
      setError("This column's default and nullability can't be changed here.");
      return;
    }

    const steps: ColumnStep[] = [];
    if (descriptionDirty) steps.push("description");
    if (settingsDirty) steps.push("settings");
    if (typeDirty) steps.push("type");
    if (renameDirty) steps.push("rename");
    if (steps.length === 0) {
      close();
      return;
    }

    saving.current = true;
    setBusy(true);
    setError(undefined);
    let invalidatedRdb = false;
    let recordedAny = false;
    let currentStep: ColumnStep | undefined;
    try {
      setTypeError(undefined);
      for (const step of steps) {
        currentStep = step;
        const ok = await runStep(step, nextDescription);
        if (!ok) return;
        recordedAny = true;
        if (step === "settings" || step === "type") invalidatedRdb = true;
      }
      if (invalidatedRdb)
        await client.invalidateQueries({
          queryKey: ["rdb", p.session.workspace.id],
        });
      await client.invalidateQueries({ queryKey: projectKey(p) });
      recordedAny = false;
      if (active.current) close();
    } catch (cause) {
      if (cause instanceof LocalCommandError) pending.current = undefined;
      if (
        active.current &&
        ((cause instanceof CommandError && [403, 404].includes(cause.status)) ||
          (cause instanceof LocalCommandError &&
            ["forbidden", "not_found"].includes(cause.code)))
      ) {
        setAccessLost(true);
        setDescriptionTouched(false);
        pending.current = undefined;
      }
      if (active.current) {
        const message =
          recordFailureReason(cause) ??
          (cause instanceof Error ? cause.message : "Couldn't save changes.");
        if (
          currentStep === "type" &&
          cause instanceof CommandError &&
          ["invalid_input", "conflict"].includes(cause.code)
        )
          setTypeError(message);
        else setError(message);
      }
    } finally {
      saving.current = false;
      if (active.current) setBusy(false);
      if (recordedAny) {
        if (invalidatedRdb)
          await client.invalidateQueries({
            queryKey: ["rdb", p.session.workspace.id],
          });
        await client.invalidateQueries({ queryKey: projectKey(p) });
      }
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving.current) close();
      }}
    >
      <ColumnDialogContent
        editing={accessLost ? "" : column}
        hideDescription={!canDescribe}
        column={displayColumn}
        typeError={typeError}
        originalType={columnInfo.type}
        types={types}
        referenceTargets={[]}
        saving={busy}
        onChange={(next) => {
          if (saving.current || pending.current || accessLost) return;
          if (next.description !== displayedDescription)
            setDescriptionTouched(true);
          setDraft(next);
          if (typeError && draft.type !== next.type) setTypeError(undefined);
          if (error) setError(undefined);
        }}
        onSave={() => void submit()}
      />
    </Dialog>
  );
}

type TableEditAction = "rename" | "description";

export function EditTableDescriptionDialog({
  p,
  rdb,
  branch,
  schema,
  table,
  edit = { kind: "description" },
  initialDescription = null,
  columnSettings,
  columnInfo,
  close,
}: {
  p: ScreenProps;
  rdb: string;
  branch: string;
  schema: string;
  table: string;
  edit?:
    | { kind: "description" | "rename-table" }
    | {
        kind: "column";
        column: string;
        settingsOnly?: boolean;
        canRename?: boolean;
      };
  initialDescription?: string | null;
  columnSettings?: ColumnSettings;
  columnInfo?: ColumnEditInfo;
  close: () => void;
}) {
  if (edit.kind === "column") {
    const resolvedInfo: ColumnEditInfo = columnInfo ?? {
      type: "text",
      defaultValue: columnSettings?.defaultValue ?? null,
      nullable: columnSettings?.nullable ?? true,
      primaryKey: false,
      unique: false,
      description: initialDescription,
      settingsEditable: !!columnSettings,
      typeEditable: !!columnSettings && edit.canRename !== false,
    };
    return (
      <EditColumnDialog
        p={p}
        rdb={rdb}
        branch={branch}
        schema={schema}
        table={table}
        column={edit.column}
        settingsOnly={!!edit.settingsOnly}
        canRename={!edit.settingsOnly && edit.canRename !== false}
        initialDescription={initialDescription}
        columnInfo={resolvedInfo}
        close={close}
      />
    );
  }
  return (
    <EditTableDialog
      p={p}
      rdb={rdb}
      branch={branch}
      schema={schema}
      table={table}
      kind={edit.kind}
      initialDescription={initialDescription}
      close={close}
    />
  );
}

function EditTableDialog({
  p,
  rdb,
  branch,
  schema,
  table,
  kind,
  initialDescription,
  close,
}: {
  p: ScreenProps;
  rdb: string;
  branch: string;
  schema: string;
  table: string;
  kind: "description" | "rename-table";
  initialDescription: string | null;
  close: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const canRename = kind === "rename-table";
  const canDescribe = kind === "description";
  const [name, setName] = useState(table);
  const [observedDescription, setObservedDescription] = useState<
    string | null | undefined
  >(undefined);
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [accessLost, setAccessLost] = useState(false);
  const active = useRef(false);
  const saving = useRef(false);
  const pending = useRef<Parameters<typeof recordDeviceChanges>[0] | undefined>(
    undefined,
  );
  const pendingAction = useRef<TableEditAction | undefined>(undefined);
  const scope = deviceScope(p.session, rdb, branch);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function calculate(description: string | null, signal?: AbortSignal) {
    const snapshot = await deviceSnapshot(scope);
    const { changes } = await p.command(
      setTableComment,
      {
        rdb,
        schema,
        table,
        branch,
        local_changes: snapshot.changes,
        description,
      },
      signal,
    );
    return { snapshot, change: changes[0] };
  }

  const currentDescription =
    observedDescription !== undefined
      ? observedDescription
      : (initialDescription ?? null);
  const value = accessLost ? "" : (draft ?? currentDescription ?? "");
  const dirty = !accessLost && (value || null) !== currentDescription;
  const newName = name.trim();
  const renameDirty = newName !== "" && newName !== table;

  async function submit(action: TableEditAction) {
    if (
      saving.current ||
      (pending.current && pendingAction.current !== action) ||
      (action === "description" && (accessLost || !dirty || renameDirty)) ||
      (action === "rename" && (!renameDirty || accessLost || dirty))
    )
      return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (!pending.current && action === "rename") {
        const snapshot = await deviceSnapshot(scope);
        if (!active.current) return;
        const { changes } = await p.command(renameTable, {
          rdb,
          schema,
          table,
          branch,
          local_changes: snapshot.changes,
          newName,
          includeTargetId: true as const,
        });
        pendingAction.current = action;
        pending.current = {
          ...scope,
          requestId: dataRequestId(),
          baseHash: snapshot.hash,
          changes,
        };
      }
      if (!pending.current && action === "description") {
        const { snapshot, change } = await calculate(value || null);
        if (!active.current) return;
        if (change.before.description !== currentDescription) {
          await client.invalidateQueries({
            queryKey: ["rdb", p.session.workspace.id],
          });
          await client.invalidateQueries({ queryKey: projectKey(p) });
          if (active.current) {
            setObservedDescription(change.before.description);
            setDraft(undefined);
            setError(
              "The table changed. Review the current description before saving.",
            );
          }
          return;
        }
        pendingAction.current = action;
        pending.current = {
          ...scope,
          requestId: dataRequestId(),
          baseHash: snapshot.hash,
          changes: [change],
        };
      }
      if (!active.current || !pending.current) return;
      await recordDeviceChanges(pending.current);
      pending.current = undefined;
      await client.invalidateQueries({ queryKey: projectKey(p) });
      if (active.current) close();
    } catch (cause) {
      if (cause instanceof LocalCommandError) pending.current = undefined;
      if (
        active.current &&
        ((cause instanceof CommandError && [403, 404].includes(cause.status)) ||
          (cause instanceof LocalCommandError &&
            ["forbidden", "not_found"].includes(cause.code)))
      ) {
        setAccessLost(true);
        setDraft(undefined);
        pending.current = undefined;
      }
      if (active.current)
        setError(
          recordFailureReason(cause) ??
            (cause instanceof Error ? cause.message : "Couldn't save changes."),
        );
    } finally {
      saving.current = false;
      if (active.current) setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving.current) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {canRename ? "Rename table" : "Edit description"}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          {canRename && (
            <Field>
              <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
              <Input
                id={`${id}-name`}
                value={accessLost ? "" : name}
                disabled={busy || !!pending.current || accessLost || dirty}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          )}
          {canDescribe && (
            <Field>
              <FieldLabel htmlFor={id}>Description</FieldLabel>
              <Textarea
                id={id}
                value={value}
                disabled={
                  busy || !!pending.current || accessLost || renameDirty
                }
                onChange={(event) => setDraft(event.target.value)}
              />
            </Field>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </Button>
          {canRename && (
            <Button
              type="button"
              disabled={
                busy ||
                accessLost ||
                !renameDirty ||
                dirty ||
                (!!pending.current && pendingAction.current !== "rename")
              }
              onClick={() => void submit("rename")}
            >
              {busy && <Spinner />}
              {busy ? "Renaming…" : "Rename"}
            </Button>
          )}
          {canDescribe && (
            <Button
              type="button"
              disabled={
                busy ||
                accessLost ||
                !dirty ||
                renameDirty ||
                (!!pending.current && pendingAction.current !== "description")
              }
              onClick={() => void submit("description")}
            >
              {busy && <Spinner />}
              {busy ? "Saving…" : "Save changes"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
