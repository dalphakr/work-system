import type {
  TranscriptionClient,
  TranscriptionState,
} from "@work-system/protocol/transcription-client";
import type { TranscriptionModel } from "@work-system/protocol/transcriptions";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { cn } from "@work-system/ui/lib/utils";
import { CircleAlert, Info, RotateCw } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { capturePlatform } from "./client";

type Available = Awaited<ReturnType<TranscriptionClient["models"]>>;
type Choice = {
  value: string;
  name: string;
  recipient: string;
  model: TranscriptionModel;
};

export function useRecordingModels(
  client: TranscriptionClient,
  channelId: string,
  workspaceName: string,
  isPrivate: boolean,
  waiting: boolean,
) {
  const [available, setAvailable] = useState<Available>();
  const [explicit, choose] = useState<string>();
  const [attempt, reload] = useState(0);
  useEffect(() => {
    if (waiting) return;
    let active = true;
    setAvailable(undefined);
    void client.models(channelId).then(
      (models) => {
        if (active) setAvailable(models);
      },
      () => {
        if (active) setAvailable({ personal: [] });
      },
    );
    return () => {
      active = false;
    };
  }, [client, channelId, waiting, attempt]);

  const workspace = available?.workspace;
  const choices: Choice[] = [];
  if (workspace) {
    choices.push({
      value: "workspace",
      name: workspace.name,
      recipient: `${workspaceName} workspace`,
      model: { scope: "workspace" },
    });
  }
  for (const { name, aiModelId, modelId } of available?.personal ?? []) {
    choices.push({
      value: `${aiModelId}:${modelId}`,
      name,
      recipient: "Personal",
      model: { scope: "personal", aiModelId, modelId },
    });
  }
  // A deliberate choice survives a change in audience for this setup only.
  const selected = explicit
    ? choices.find(({ value }) => value === explicit)
    : (isPrivate && choices.find(({ model }) => model.scope === "personal")) ||
      choices[0];
  return {
    choices,
    selected,
    choose,
    loading: !available,
    hasFallback: workspace?.hasFallback === true,
    retry: () => reload((n) => n + 1),
  };
}

type Models = ReturnType<typeof useRecordingModels>;

function device() {
  switch (capturePlatform()) {
    case "mac":
      return "this Mac";
    case "ipad":
      return "this iPad";
    default:
      return "this device";
  }
}

function ThreadModel({
  models,
  remote,
  isPrivate,
}: {
  models: Models;
  remote: boolean;
  isPrivate: boolean;
}) {
  const { choices, selected, choose, hasFallback } = models;
  if (remote)
    return (
      <>
        <span className="font-medium">Chosen on your Mac</span>
        <p className="text-muted-foreground">
          You confirm the model there before recording starts. It gets the text
          to correct errors, group topics and write first-person replies.
        </p>
      </>
    );
  if (!selected)
    return (
      <>
        <div className="flex items-center gap-2 font-medium text-destructive">
          <CircleAlert className="size-4 shrink-0" />
          No model available
          <Button
            size="sm"
            variant="outline"
            className="ml-auto gap-1.5 text-foreground"
            disabled={models.loading}
            onClick={models.retry}
          >
            <RotateCw />
            Try again
          </Button>
        </div>
        <p className="text-muted-foreground">
          Ask an admin to connect a workspace model
          {capturePlatform() === "mac" &&
            " or add a personal model on this Mac"}
          . A model is required to create the threads.
        </p>
      </>
    );
  const workspace = selected.model.scope === "workspace";
  return (
    <>
      {choices.length > 1 ? (
        <Select
          value={selected.value}
          onValueChange={(value) => {
            if (value) choose(value);
          }}
        >
          <SelectTrigger
            aria-label="Thread model"
            className="w-full min-w-0 gap-2 border-input bg-background px-2.5 shadow-xs"
          >
            <SelectValue className="min-w-0">
              <span className="truncate">
                {selected.name} · {selected.recipient}
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent
            alignItemWithTrigger={false}
            sideOffset={5}
            className="p-1"
          >
            {choices.map(({ value, name, recipient }) => (
              <SelectItem
                key={value}
                value={value}
                className="min-h-8 pl-2 aria-selected:bg-accent *:min-w-0"
              >
                <span className="truncate">
                  {name} · {recipient}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-medium">{selected.name}</span>
          <span className="text-muted-foreground">{selected.recipient}</span>
        </div>
      )}
      <p className="text-muted-foreground">
        Gets the text to correct errors, group topics and write first-person
        replies.
        {workspace &&
          hasFallback &&
          " If it isn’t available, another workspace model is used."}
      </p>
      {workspace && isPrivate && (
        <p className="text-muted-foreground">
          For a private recording, you confirm before the text is sent.
        </p>
      )}
    </>
  );
}

export function ModelAndPrivacy({
  models,
  isPrivate,
  remote,
  when,
  column,
}: {
  models: Models;
  isPrivate: boolean;
  remote: boolean;
  when: string;
  column?: RefObject<HTMLDivElement | null>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const unavailable = !remote && !models.loading && !models.selected;
  const Icon = unavailable ? CircleAlert : Info;
  return (
    <Popover>
      <PopoverTrigger
        ref={trigger}
        disabled={!remote && models.loading}
        render={
          <Button
            variant="ghost"
            className={cn(
              "h-7 gap-1.5 rounded-md border-0 px-2 font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground",
              unavailable &&
                "text-destructive hover:text-destructive aria-expanded:text-destructive",
            )}
          />
        }
      >
        <Icon className="size-3.5" />
        {unavailable ? "No model available" : "Model and privacy"}
      </PopoverTrigger>
      <PopoverContent
        aria-label="Model and privacy"
        data-transcription="model-details"
        side="top"
        sideOffset={6}
        align="end"
        alignOffset={() => {
          if (!column?.current || !trigger.current) return 0;
          // The source column can span the entire pane in a narrow tab.
          return (
            trigger.current.getBoundingClientRect().right -
            column.current.getBoundingClientRect().right
          );
        }}
        collisionAvoidance={{ align: "shift" }}
        className="max-h-(--available-height) w-85 max-w-[calc(100vw-1rem)] gap-3 overflow-y-auto p-3 wrap-anywhere"
      >
        <div className="flex min-w-0 flex-col gap-1.5 text-foreground">
          <span className="font-medium">Thread model</span>
          <ThreadModel models={models} isPrivate={isPrivate} remote={remote} />
        </div>
        <dl className="flex flex-col gap-2.5 border-t pt-3">
          <div>
            <dt className="font-medium">Audio</dt>
            <dd className="text-muted-foreground">
              Stays on {remote ? "your Mac" : device()}. Only the text is sent.
            </dd>
          </div>
          <div>
            <dt className="font-medium">Threads</dt>
            <dd className="text-muted-foreground">
              Each topic gets its own thread {when}.{" "}
              {isPrivate
                ? "Only you can read them"
                : "Everyone with channel access can read them"}
              , including the original transcript.
            </dd>
          </div>
          <div>
            <dt className="font-medium">Before you start</dt>
            <dd className="text-muted-foreground">
              Let everyone know you’re transcribing this conversation.
            </dd>
          </div>
        </dl>
      </PopoverContent>
    </Popover>
  );
}

export function waitingForMacConsent(state: TranscriptionState) {
  return (
    state.source === "mac" &&
    !state.model &&
    state.isPrivate &&
    state.phase === "stopping" &&
    state.awaitingMacConsent === true
  );
}

export function needsPrivateConsent(state: TranscriptionState) {
  return state.model?.scope === "workspace" && !state.model.allowPrivate;
}

export function PrivateConfirmation({
  workspaceName,
  open,
  overRequest,
  onDiscard,
  otherDevice,
  error,
  onCancel,
  onAllow,
  disabled,
}: {
  workspaceName: string;
  open: boolean;
  overRequest?: boolean;
  onCancel?: () => void;
  onDiscard?: () => void;
  otherDevice?: boolean;
  error?: string;
  onAllow: () => void;
  disabled: boolean;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel?.();
      }}
    >
      {/* WebKit can omit backdrop blur when painting a nested dialog.
          The inactive request blurs itself, so this overlay only dims it. */}
      {overRequest && (
        <AlertDialogPortal>
          <AlertDialogOverlay
            forceRender
            style={{ WebkitBackdropFilter: "none", backdropFilter: "none" }}
          />
        </AlertDialogPortal>
      )}
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto wrap-anywhere"
        initialFocus={onDiscard ? title : undefined}
        data-transcription="private-confirm"
      >
        <AlertDialogHeader>
          <AlertDialogTitle
            ref={title}
            tabIndex={-1}
            className="text-balance outline-none"
          >
            Send private text to a workspace model?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-pretty">
            {otherDevice &&
              "This recording was made private on another device. "}
            A model in {workspaceName} workspace gets this recording’s text to
            write your private threads. Audio stays on {device()}.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          {onDiscard ? (
            <Button
              variant="outline"
              className="text-destructive hover:text-destructive sm:mr-auto"
              disabled={disabled}
              onClick={onDiscard}
            >
              Discard transcript
            </Button>
          ) : (
            <AlertDialogCancel>Cancel</AlertDialogCancel>
          )}
          <AlertDialogAction onClick={onAllow} disabled={disabled}>
            Allow for this recording
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
