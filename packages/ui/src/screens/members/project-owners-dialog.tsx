import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import type { WorkspaceMember } from "@work-system/ui/patterns/member/member-types";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { ChevronDownIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { DeactivateMemberDialogContent } from "./member-dialogs";

type Candidate = Pick<WorkspaceMember, "id" | "name" | "email">;

export interface OwnedProject {
  id: string;
  name: string;
  identifier: string;
  candidates: Candidate[];
}

export type OwnershipPlan =
  | { state: "loading" }
  | { state: "error"; message: string; retry?: "Try again" | "Refresh" }
  | { state: "ready"; projects: OwnedProject[]; refreshing?: boolean };

export type ProjectOwner = { projectId: string; memberId: string };

export interface ProjectOwnersDialogProps {
  member: Pick<WorkspaceMember, "name" | "active">;
  plan: OwnershipPlan;
  pending: boolean;
  finalFocus?: () => HTMLElement | null;
  onConfirm: (owners: ProjectOwner[]) => void;
  onRefresh: () => void;
  onClose: () => void;
}

function OwnerField({
  project,
  choice,
  stale,
  disabled,
  onSelect,
}: {
  project: OwnedProject;
  choice?: Candidate;
  stale: boolean;
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const empty = project.candidates.length === 0;
  const duplicate =
    choice &&
    project.candidates.some(
      (candidate) =>
        candidate.id !== choice.id && candidate.name === choice.name,
    );
  const label = `New owner for ${project.name} (${project.identifier})`;
  return (
    <Field
      data-project={project.id}
      className="min-w-0 shrink-0"
      aria-labelledby={`${id}-label`}
    >
      <div className="grid min-w-0 grid-cols-1 items-center gap-2 @sm:grid-cols-2 @sm:gap-4">
        <FieldLabel
          id={`${id}-label`}
          htmlFor={empty ? undefined : id}
          className="max-w-full min-w-0"
        >
          <span className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
            <span>{project.name}</span>
            <span className="text-xs font-normal text-muted-foreground">
              {project.identifier}
            </span>
          </span>
        </FieldLabel>
        {empty ? (
          <FieldError>No eligible members</FieldError>
        ) : (
          <Popover open={open && !disabled} onOpenChange={setOpen}>
            <PopoverTrigger
              id={id}
              disabled={disabled}
              aria-label={`${label}, ${choice ? `${choice.name} ${choice.email}` : "Select owner"}`}
              aria-invalid={stale || undefined}
              aria-describedby={stale ? `${id}-error` : undefined}
              render={
                <Button
                  variant="outline"
                  className="w-full min-w-0 justify-between"
                />
              }
            >
              {choice ? (
                <>
                  <PersonAvatar person={choice} size="xs" />
                  <span
                    className="min-w-0 flex-1 truncate text-left"
                    title={choice.email}
                  >
                    {choice.name}
                  </span>
                </>
              ) : (
                <span className="font-normal text-muted-foreground">
                  Select owner
                </span>
              )}
              <ChevronDownIcon aria-hidden className="text-muted-foreground" />
            </PopoverTrigger>
            {open && !disabled && (
              <PopoverContent
                align="end"
                className="max-h-(--available-height) max-w-(--available-width) p-0"
              >
                <Command
                  label={label}
                  filter={(_, query, keywords) =>
                    keywords
                      ?.join(" ")
                      .toLocaleLowerCase()
                      .includes(query.trim().toLocaleLowerCase())
                      ? 1
                      : 0
                  }
                >
                  <CommandInput placeholder="Search by name or email" />
                  <CommandList className="max-h-48">
                    <CommandEmpty>No matching members</CommandEmpty>
                    <CommandGroup>
                      {project.candidates.map((candidate) => (
                        <CommandItem
                          key={candidate.id}
                          value={candidate.id}
                          keywords={[candidate.name, candidate.email]}
                          data-checked={choice?.id === candidate.id}
                          onSelect={() => {
                            onSelect(candidate.id);
                            setOpen(false);
                          }}
                        >
                          <PersonAvatar person={candidate} size="xs" />
                          <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
                            <span>{candidate.name}</span>
                            <span className="text-xs text-muted-foreground">
                              {candidate.email}
                            </span>
                          </span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            )}
          </Popover>
        )}
      </div>
      {choice && (duplicate || choice.name.length > 17) && (
        <span className="text-xs text-muted-foreground wrap-anywhere">
          {choice.name} · {choice.email}
        </span>
      )}
      {empty ? (
        <p className="text-sm text-muted-foreground">
          This project needs another active member. Refresh after membership
          changes.
        </p>
      ) : (
        stale && (
          <FieldError id={`${id}-error`}>
            That member is no longer eligible. Choose another owner.
          </FieldError>
        )
      )}
    </Field>
  );
}

/** One decision per project, including projects with only one candidate. */
export function ProjectOwnersDialog({
  member,
  plan,
  pending,
  finalFocus,
  onConfirm,
  onRefresh,
  onClose,
}: ProjectOwnersDialogProps) {
  const [picks, setPicks] = useState(() => new Map<string, string | null>());
  const projects = plan.state === "ready" ? plan.projects : undefined;
  const refreshing = plan.state === "ready" && plan.refreshing;
  // Keep valid explicit choices on refresh. A removed nominee must not be
  // silently selected if they become eligible again later.
  useEffect(() => {
    if (!projects) return;
    setPicks((previous) => {
      if (!previous.size) return previous;
      const next = new Map<string, string | null>();
      for (const project of projects) {
        const id = previous.get(project.id);
        if (id !== undefined)
          next.set(
            project.id,
            project.candidates.some((c) => c.id === id) ? id : null,
          );
      }
      return next;
    });
  }, [projects]);

  const empty = projects?.length === 0;
  const closeOnDismiss = (open: boolean) => {
    if (!open && !pending) onClose();
  };
  if (empty && member.active) {
    return (
      <AlertDialog open onOpenChange={closeOnDismiss}>
        <DeactivateMemberDialogContent
          name={member.name}
          finalFocus={finalFocus}
          pending={pending}
          onDeactivate={() => onConfirm([])}
        />
      </AlertDialog>
    );
  }

  const fields =
    projects?.map((project) => ({
      project,
      choice: project.candidates.find((c) => c.id === picks.get(project.id)),
    })) ?? [];
  const owners = fields.flatMap(({ project, choice }) =>
    choice ? [{ projectId: project.id, memberId: choice.id }] : [],
  );
  const blocked = fields.filter(
    ({ project }) => !project.candidates.length,
  ).length;
  const complete =
    fields.length > 0 &&
    owners.length === fields.length &&
    !pending &&
    !refreshing;
  return (
    <Dialog open onOpenChange={closeOnDismiss}>
      <DialogContent
        // token-check-ignore-next-line: Match the dialog's horizontal viewport inset on short screens.
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        finalFocus={finalFocus}
        showCloseButton={!pending}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="pr-8 leading-snug wrap-anywhere">
            {member.active ? `Deactivate ${member.name}?` : "Reassign projects"}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {member.active
              ? "They’ll be signed out on all devices and lose project access. Their threads and issues will stay."
              : empty
                ? `${member.name} owns no projects.`
                : `${member.name} will stay deactivated.`}
          </DialogDescription>
          {fields.length > 4 && (
            <span className="text-xs text-muted-foreground" role="status">
              {owners.length} of {fields.length} selected
              {blocked > 0 &&
                ` · ${blocked} ${blocked === 1 ? "project has" : "projects have"} no eligible members`}
            </span>
          )}
        </DialogHeader>
        <DialogBody className="@container min-h-0 overflow-y-auto has-data-[project]:min-h-20">
          {plan.state === "loading" ? (
            <div className="flex flex-col gap-3" role="status">
              <span className="text-sm text-muted-foreground">
                Checking project ownership…
              </span>
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : plan.state === "error" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FieldError className="wrap-anywhere">{plan.message}</FieldError>
              {plan.retry && (
                <Button variant="outline" size="sm" onClick={onRefresh}>
                  <RotateCwIcon />
                  {plan.retry}
                </Button>
              )}
            </div>
          ) : (
            !empty && (
              <>
                <p className="text-sm font-medium">
                  Choose a new owner for each project.
                </p>
                {fields.map(({ project, choice }) => (
                  <OwnerField
                    key={project.id}
                    project={project}
                    choice={choice}
                    disabled={pending || !!refreshing}
                    stale={!choice && picks.has(project.id)}
                    onSelect={(id) =>
                      setPicks((prev) => new Map(prev).set(project.id, id))
                    }
                  />
                ))}
              </>
            )
          )}
        </DialogBody>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={onClose} disabled={pending}>
            {empty || (plan.state === "error" && !plan.retry)
              ? "Close"
              : "Cancel"}
          </Button>
          {blocked > 0 && (
            <Button
              variant="outline"
              aria-busy={refreshing}
              disabled={pending || refreshing}
              onClick={onRefresh}
            >
              {refreshing ? <Spinner /> : <RotateCwIcon />}
              Refresh
            </Button>
          )}
          {fields.length > 0 && (
            <Button
              variant={member.active ? "destructive" : "default"}
              aria-busy={pending}
              disabled={!complete}
              onClick={() => {
                if (complete) onConfirm(owners);
              }}
            >
              {pending && <Spinner aria-hidden />}
              {member.active ? "Reassign and deactivate" : "Reassign projects"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
