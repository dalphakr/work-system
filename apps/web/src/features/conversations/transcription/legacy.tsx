import type { TranscriptionState } from "@work-system/protocol/transcription-client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import { useRef } from "react";
import { capturePlatform } from "./client";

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
  onDiscard,
  otherDevice,
  error,
  onCancel,
  onAllow,
  disabled,
}: {
  workspaceName: string;
  open: boolean;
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
