import { useQuery } from "@tanstack/react-query";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Input } from "@work-system/ui/components/ui/input";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import {
  SwitchBranchDialog,
  type SwitchChangesChoice,
} from "@work-system/ui/patterns/project/switch-branch-dialog";
import { Check } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { msg } from "../../features/local/client";
import type { Conflict, Merge, Repository, Selection, Snapshot } from "./state";

export type Prompt =
  | { kind: "create" }
  | {
      kind: "switch";
      target: string;
      create: boolean;
      files: Awaited<ReturnType<Repository["reviewSwitch"]>>;
    }
  | { kind: "discard"; items: Selection[] }
  | { kind: "resolve"; path: string; merge: Merge }
  | { kind: "abort"; merge: Merge }
  | { kind: "pr" };

type Controls = { busy: boolean; error?: string; close: () => void };
function Confirm({
  title,
  description,
  action,
  submit,
  disabled,
  children,
  danger,
  busy,
  error,
  close,
}: Controls & {
  title: string;
  description: string;
  action: string;
  submit: () => void;
  disabled?: boolean;
  children?: ReactNode;
  danger?: boolean;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="sm:max-w-120" data-repository-dialog="">
        <DialogHeader>
          <DialogTitle className="pr-10 wrap-anywhere">{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {description}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto overscroll-contain">
          {children}
          {error && (
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter className="flex-row justify-end">
          <Button variant="outline" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant={danger ? "destructive" : "default"}
            disabled={busy || disabled}
            onClick={submit}
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BranchDialog({
  prompt,
  repo,
  status,
  apply,
  choose,
  clearError,
  ...controls
}: Controls & {
  prompt: Extract<Prompt, { kind: "switch" | "create" }>;
  repo: Repository;
  status: Snapshot;
  apply: (
    branch: string,
    create: boolean,
    choice: SwitchChangesChoice,
    paths: string[],
  ) => void;
  choose: (branch: string) => void;
  clearError: () => void;
}) {
  const [name, setName] = useState("");
  const [choice, setChoice] = useState<SwitchChangesChoice>(
    status.branch === repo.project.defaultBranch ? "bring" : "leave",
  );
  const id = useId();
  if (prompt.kind === "create") {
    const exists = status.branches.includes(name.trim());
    return (
      <Confirm
        {...controls}
        title="Create branch"
        description={`From ${status.branch}`}
        action="Create branch"
        disabled={!name.trim() || exists}
        submit={() => choose(name.trim())}
      >
        <label htmlFor={id} className="text-sm font-medium">
          Branch name
        </label>
        <Input
          id={id}
          value={name}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={controls.busy}
          onChange={(e) => {
            setName(e.target.value);
            clearError();
          }}
        />
        {exists && (
          <p role="alert" className="text-destructive">
            A branch with this name already exists.
          </p>
        )}
      </Confirm>
    );
  }
  return (
    <SwitchBranchDialog
      open
      target={prompt.target}
      targetBranch={prompt.target}
      leavingBranch={status.branch}
      choice={choice}
      changedFiles={prompt.files}
      switching={controls.busy}
      failure={controls.error}
      onChoiceChange={(value) => {
        setChoice(value);
        clearError();
      }}
      onSwitch={() =>
        apply(
          prompt.target,
          prompt.create,
          choice,
          prompt.files.map((file) => file.path),
        )
      }
      onOpenChange={(v) => {
        if (!v && !controls.busy) controls.close();
      }}
      onCancel={() => {
        if (!controls.busy) controls.close();
      }}
    />
  );
}

export function DiscardDialog({
  items,
  branch,
  submit,
  ...controls
}: Controls & { items: Selection[]; branch: string; submit: () => void }) {
  const single = items.length === 1 ? items[0] : undefined;
  const text =
    single?.status === "added"
      ? "This removes the new file from this iPad."
      : single
        ? "This restores the last committed version on this iPad."
        : "Restore " +
          items.length +
          " files on " +
          branch +
          ". New files will be removed and local edits will be lost.";
  return (
    <Confirm
      {...controls}
      danger
      title={
        single ? `Discard changes to ${single.path}?` : "Discard all changes?"
      }
      description={text}
      action="Discard changes"
      submit={submit}
    />
  );
}

export function AbortDialog({
  merge,
  branch,
  submit,
  ...controls
}: Controls & { merge: Merge; branch: string; submit: () => void }) {
  return (
    <Confirm
      {...controls}
      danger
      title="Abort merge?"
      description={
        "Restore " +
        branch +
        " to its state before merging " +
        merge.baseBranch +
        ". Your conflict resolutions will be lost."
      }
      action="Abort merge"
      submit={submit}
    />
  );
}

export function ResolveDialog({
  repo,
  status,
  merge,
  path,
  keys,
  save,
  ...controls
}: Controls & {
  repo: Repository;
  status: Snapshot;
  merge: Merge;
  path: string;
  keys: string[];
  save: (
    file: Conflict,
    edit: { side: "ours" | "theirs" | "delete" } | { content: string },
  ) => void;
}) {
  const query = useQuery({
    queryKey: [...keys, "conflict", merge.mergeId, path],
    retry: false,
    networkMode: "always",
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => repo.conflict(status, merge.mergeId, path, signal),
  });
  const id = useId();
  const [choice, select] = useState<"ours" | "theirs" | "delete" | "custom">();
  const [value, write] = useState<string>();
  const file = query.data;
  return (
    <Confirm
      {...controls}
      title="Resolve conflict"
      description={path}
      action="Mark resolved"
      disabled={!choice || !file || query.isError}
      submit={() => {
        if (!file || !choice) return;
        if (choice === "custom") {
          if (value !== undefined) save(file, { content: value });
        } else save(file, { side: choice });
      }}
    >
      {query.isPending && <p role="status">Loading versions…</p>}
      {query.isError && (
        <p role="alert">
          {msg(query.error)}{" "}
          <Button variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </p>
      )}
      {file &&
        (["ours", "theirs"] as const).map((side) => {
          const label =
            side === "ours"
              ? `Current · ${status.branch}`
              : `Incoming · ${merge.baseBranch}`;
          const content =
            file.state === "manual"
              ? undefined
              : side === "ours"
                ? file.issue
                : file.base;
          return (
            <button
              key={side}
              type="button"
              aria-pressed={choice === side}
              disabled={controls.busy}
              className="relative min-h-11 w-full rounded-lg border border-input p-3 pr-10 text-left text-xs wrap-anywhere text-muted-foreground aria-pressed:bg-muted"
              onClick={() => {
                select(side);
                write(content ?? "");
              }}
            >
              {label}
              <code className="mt-1 block max-h-40 overflow-auto text-sm whitespace-pre-wrap text-foreground">
                {content === null
                  ? "Deleted"
                  : content === undefined
                    ? "Use this version"
                    : content || "Empty file"}
              </code>
              {choice === side && (
                <Check className="absolute top-6 right-3 size-4" />
              )}
            </button>
          );
        })}
      {file?.state === "unmerged" && (
        <div className="space-y-1.5">
          <label htmlFor={id} className="font-medium">
            Result
          </label>
          <Textarea
            id={id}
            className="h-28 min-h-20 field-sizing-fixed text-base"
            value={value ?? file.issue ?? ""}
            disabled={controls.busy}
            onChange={(e) => {
              select("custom");
              write(e.target.value);
            }}
          />
        </div>
      )}
      {file?.state === "manual" && (
        <Button
          variant="outline"
          aria-pressed={choice === "delete"}
          onClick={() => select("delete")}
          disabled={controls.busy}
        >
          {choice === "delete" && <Check />}Delete file
        </Button>
      )}
    </Confirm>
  );
}
