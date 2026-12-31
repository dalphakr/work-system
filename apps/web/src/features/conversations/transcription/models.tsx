import { useQuery } from "@tanstack/react-query";
import type {
  RecordingConfirmation,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { cn } from "@work-system/ui/lib/utils";
import { AudioLines, CircleAlert, RotateCw, TriangleAlert } from "lucide-react";
import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import type { ScreenProps } from "../../../feature";
import { capturePlatform } from "./client";
import {
  type Choice,
  type Decision,
  displayedChoice,
  modelChoices,
  modelPreference,
  recordingDecisions,
  recordingModels,
} from "./selection";

function Cost({ costNotice }: Pick<Choice, "costNotice">) {
  return costNotice ? (
    <Badge variant="amber">
      {costNotice === "premium" ? "Higher cost" : "Cost unknown"}
    </Badge>
  ) : null;
}

function ModelList({
  actionRef,
  choices,
  selected,
  workspaceName,
  onChoose,
  onPicking,
}: {
  actionRef: RefObject<HTMLButtonElement | null>;
  onPicking?: (open: boolean) => void;
  choices: Choice[];
  selected?: Choice | RecordingConfirmation;
  workspaceName: string;
  onChoose?: (value: string) => void;
}) {
  const tablet = capturePlatform() === "ipad";
  const trigger = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const release = useEffectEvent(() => {
    if (opened.current) onPicking?.(false);
  });
  useEffect(() => () => release(), []);
  const workspace = choices.filter(({ model }) => model.scope === "workspace");
  const personal = choices.filter(({ model }) => model.scope === "personal");
  const recipient =
    selected &&
    ("scope" in selected ? selected.scope : selected.model.scope) ===
      "workspace"
      ? `${workspaceName} workspace`
      : "Personal";
  function group(label: string, items: Choice[]) {
    if (!items.length) return null;
    return (
      <SelectGroup className="p-0">
        <SelectLabel className="px-2 pt-1.5 font-medium wrap-anywhere">
          {label}
        </SelectLabel>
        {items.map(({ value, name, costNotice }) => (
          <SelectItem
            key={value}
            value={value}
            className={cn(
              "min-h-8 pl-2 aria-selected:bg-accent *:min-w-0",
              tablet && "min-h-9",
            )}
          >
            <span className="flex-1 whitespace-normal wrap-anywhere">
              {name}
            </span>
            <Cost costNotice={costNotice} />
          </SelectItem>
        ))}
      </SelectGroup>
    );
  }
  return (
    <Select
      disabled={!!selected && "scope" in selected}
      value={selected && "value" in selected ? selected.value : null}
      onOpenChange={(open) => {
        opened.current = open;
        onPicking?.(open);
      }}
      onValueChange={(value) => {
        if (value) onChoose?.(value);
      }}
    >
      <SelectTrigger
        ref={trigger}
        size={tablet ? "lg" : "default"}
        aria-label="Thread model"
        className="relative max-w-full min-w-0 gap-2 border-input bg-background shadow-xs after:absolute after:-inset-x-1 after:-inset-y-1.5 aria-expanded:bg-muted"
      >
        <SelectValue className="min-w-0">
          {selected ? (
            <>
              <span
                className="truncate"
                title={`${selected.name} · ${recipient}`}
              >
                <span className="font-medium">{selected.name}</span>
              </span>
              <Cost costNotice={selected.costNotice} />
            </>
          ) : (
            "Thread model"
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        side="top"
        align="start"
        alignOffset={({ positioner }) => {
          // Anchor to the left of a stacked selector, moving the list only
          // as far as necessary to leave the action clear on its right.
          if (!trigger.current || !actionRef.current) return 0;
          const anchor = trigger.current.getBoundingClientRect();
          const action = actionRef.current.getBoundingClientRect();
          const limit = action.left - 8 - positioner.width;
          return Math.min(anchor.left, limit) - anchor.left;
        }}
        alignItemWithTrigger={false}
        sideOffset={5}
        className="w-66 max-w-(--available-width) p-1"
      >
        {group(`${workspaceName} workspace`, workspace)}
        {!!workspace.length && !!personal.length && (
          <SelectSeparator className="-mx-1" />
        )}
        {group("Personal", personal)}
      </SelectContent>
    </Select>
  );
}

export function RecordingChoice({
  client,
  recording,
  incomplete,
  session,
  onPicking,
}: {
  onPicking?: (open: boolean) => void;
  client: TranscriptionClient;
  recording: Decision;
  incomplete?: boolean;
  session: ScreenProps["session"];
}) {
  const workspaceName = session.workspace.name;
  const preference = modelPreference(session, recording.isPrivate);
  const store = recordingDecisions(client);
  const models = useQuery(recordingModels(client, recording.channelId));
  const choices = modelChoices(models.data);
  const selected = displayedChoice(
    choices,
    recording.isPrivate,
    recording.explicit,
    preference.read(choices),
  );
  return (
    <ModelAction
      incomplete={incomplete || recording.incomplete}
      selected={selected}
      workspaceName={workspaceName}
      choices={choices}
      unavailable={!models.isPending && !choices.length}
      fetching={models.isFetching}
      onReload={() => void models.refetch()}
      error={recording.error}
      onPicking={onPicking}
      onChoose={(value) => store.choose(recording.rootId, value)}
      onOrganize={() => {
        if (selected)
          void store.organize(recording, selected).then((saved) => {
            if (saved) preference.save(selected);
          });
      }}
    />
  );
}

export function ModelAction({
  selected,
  incomplete,
  workspaceName,
  choices = [],
  unavailable,
  fetching,
  error,
  onReload,
  onPicking,
  onChoose,
  onOrganize,
}: {
  selected?: Choice | RecordingConfirmation;
  workspaceName: string;
  choices?: Choice[];
  incomplete?: boolean;
  unavailable?: boolean;
  fetching?: boolean;
  error?: string;
  onReload?: () => void;
  onPicking?: (open: boolean) => void;
  onChoose?: (value: string) => void;
  onOrganize: () => void;
}) {
  const scope =
    selected && ("scope" in selected ? selected.scope : selected.model.scope);
  const text = incomplete ? "partial text" : "text";
  const cue = selected
    ? `Sends the ${text} to ${scope === "personal" ? "your personal model" : `${workspaceName}’s model`}.`
    : undefined;
  const actionRef = useRef<HTMLButtonElement>(null);
  const size = capturePlatform() === "ipad" ? "lg" : "default";
  const action =
    "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 @max-[640px]:col-start-3 @max-[640px]:row-start-1";
  return (
    <div className="@container">
      <div
        className="flex items-center gap-x-2.5 rounded-[10px] border bg-background p-3 @max-[640px]:grid @max-[640px]:grid-cols-[1rem_minmax(0,1fr)_auto]"
        data-transcription="organize"
      >
        {incomplete ? (
          <TriangleAlert className="size-4 shrink-0 text-badge-amber-foreground" />
        ) : unavailable ? (
          <CircleAlert className="size-4 shrink-0 text-destructive" />
        ) : (
          <AudioLines className="size-4 shrink-0" strokeWidth={1.5} />
        )}
        <div className="min-w-0 flex-1 wrap-anywhere @max-[640px]:contents">
          <div className="font-medium">
            {incomplete
              ? "Partial recording"
              : unavailable
                ? "No model available"
                : "Ready to organize"}
          </div>
          <div className="text-muted-foreground @max-[640px]:col-span-2 @max-[640px]:col-start-2 @max-[640px]:row-start-3 @max-[640px]:mt-1.5 @max-[640px]:text-pretty">
            {unavailable ? "Ask an admin to connect a workspace model." : cue}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </div>
        </div>
        {unavailable ? (
          <Button
            size={size}
            variant="outline"
            disabled={fetching}
            onClick={onReload}
            className={cn(action, "border-input")}
          >
            <RotateCw />
            Try again
          </Button>
        ) : (
          <>
            {(!!choices.length || selected) && (
              <div className="-mr-0.5 min-w-0 max-w-1/2 @max-[640px]:col-span-2 @max-[640px]:col-start-2 @max-[640px]:row-start-2 @max-[640px]:mt-2 @max-[640px]:mr-0 @max-[640px]:max-w-full">
                <ModelList
                  actionRef={actionRef}
                  choices={choices}
                  workspaceName={workspaceName}
                  selected={selected}
                  onPicking={onPicking}
                  onChoose={onChoose}
                />
              </div>
            )}
            <Button
              ref={actionRef}
              size={size}
              className={cn(action, "min-w-24")}
              disabled={!selected}
              onClick={onOrganize}
            >
              Organize
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
