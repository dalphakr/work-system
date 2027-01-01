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
import { RotateCw } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";
import type { ScreenProps } from "../../../feature";
import { capturePlatform } from "./client";
import { RecordingStatus } from "./posts-status";
import {
  type Choice,
  type Decision,
  displayedChoice,
  modelChoices,
  modelPreference,
  recordingDecisions,
  recordingModels,
} from "./selection";

function costLabel(cost: Choice["costNotice"]) {
  return cost === "premium" ? "Higher cost" : cost && "Cost unknown";
}

function Cost({ costNotice }: Pick<Choice, "costNotice">) {
  return costNotice ? (
    <Badge variant="amber">{costLabel(costNotice)}</Badge>
  ) : null;
}

function ModelList({
  description,
  scope,
  choices,
  selected,
  workspaceName,
  onChoose,
  onPicking,
}: {
  description: string;
  scope?: string;
  onPicking?: (open: boolean) => void;
  choices: Choice[];
  selected?: Choice | RecordingConfirmation;
  workspaceName: string;
  onChoose?: (value: string) => void;
}) {
  const tablet = capturePlatform() === "ipad";
  const opened = useRef(false);
  const release = useEffectEvent(() => {
    if (opened.current) onPicking?.(false);
  });
  useEffect(() => () => release(), []);
  const workspace = choices.filter(({ model }) => model.scope === "workspace");
  const personal = choices.filter(({ model }) => model.scope === "personal");
  const name = selected?.name ?? "Choose model";
  const splitAt = name.lastIndexOf(" / ");
  function group(label: string, items: Choice[]) {
    if (!items.length) return null;
    return (
      <SelectGroup>
        <SelectLabel className="font-medium wrap-anywhere">{label}</SelectLabel>
        {items.map(({ value, name, costNotice }) => (
          <SelectItem
            key={value}
            value={value}
            className={cn(
              "min-h-8 aria-selected:bg-accent *:min-w-0",
              tablet && "min-h-11",
            )}
          >
            <span className="recording-option">
              <span>{name}</span>
              <Cost costNotice={costNotice} />
            </span>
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
        size={tablet ? "lg" : "default"}
        aria-label="Thread model"
        aria-description={description}
        title={description}
        className="recording-pick border-input shadow-xs"
      >
        <SelectValue>
          <span className="recording-label">
            {splitAt > 0 ? (
              <span className="recording-name">
                <span className="truncate">{name.slice(0, splitAt)}</span>
                <span className="shrink-0">{name.slice(splitAt + 3)}</span>
              </span>
            ) : (
              <span className="truncate font-medium">{name}</span>
            )}
            {scope && <span className="recording-scope">{scope}</span>}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        side="top"
        align="start"
        alignItemWithTrigger={false}
        sideOffset={6}
        className="w-68 max-w-(--available-width)"
      >
        {group(`${workspaceName} workspace`, workspace)}
        {!!workspace.length && !!personal.length && <SelectSeparator />}
        {group("Personal", personal)}
      </SelectContent>
    </Select>
  );
}

export function RecordingChoice({
  client,
  recording,
  durationMs,
  incomplete,
  session,
  onPicking,
}: {
  onPicking?: (open: boolean) => void;
  client: TranscriptionClient;
  recording: Decision;
  durationMs: number;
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
      durationMs={durationMs}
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
  durationMs,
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
  durationMs: number;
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
  const size = capturePlatform() === "ipad" ? "lg" : "default";
  const account = scope && (scope === "personal" ? "Personal" : "Workspace");
  const description = selected
    ? [
        selected.name,
        scope === "workspace" ? `${workspaceName} workspace` : account,
        costLabel(selected.costNotice),
      ]
        .filter(Boolean)
        .join(", ")
    : "Choose a model";
  const loading = !selected && !choices.length && !unavailable;
  const title = unavailable
    ? "No model available"
    : loading
      ? "Loading models"
      : incomplete
        ? "Partial recording"
        : "Ready to organize";
  return (
    <RecordingStatus
      organize
      title={title}
      durationMs={durationMs}
      icon={
        unavailable
          ? "error"
          : loading
            ? "loading"
            : incomplete
              ? "partial"
              : undefined
      }
      reason={
        unavailable ? "Ask an admin to connect a workspace model." : undefined
      }
      error={error}
    >
      {unavailable ? (
        <Button
          size={size}
          variant="outline"
          disabled={fetching}
          onClick={onReload}
          className="recording-commit"
        >
          <RotateCw aria-hidden />
          Try again
        </Button>
      ) : (
        !loading && (
          <div
            className="recording-actions"
            data-scope={scope}
            data-cost={selected?.costNotice}
          >
            <ModelList
              description={description}
              scope={account}
              choices={choices}
              workspaceName={workspaceName}
              selected={selected}
              onPicking={onPicking}
              onChoose={onChoose}
            />
            <Cost costNotice={selected?.costNotice} />
            <Button
              size={size}
              className="recording-commit"
              aria-description={`${title}, ${description}`}
              disabled={!selected}
              onClick={onOrganize}
            >
              Organize
            </Button>
          </div>
        )
      )}
    </RecordingStatus>
  );
}
