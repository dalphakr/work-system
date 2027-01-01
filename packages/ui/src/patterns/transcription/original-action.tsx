import { Button } from "@work-system/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { AudioLines } from "lucide-react";

export const originalTranscriptLabel = "View original transcript";

/** A generated row must point to its own recording, topic or speaker turn. */
export function hasOriginalTranscript(row: {
  id: string;
  type: string;
  deletedAt: string | null;
  transcription?: {
    rootId: string;
    status: string;
    topic?: number;
    turn?: { id: string; threadId: string };
  };
}) {
  const source = row.transcription;
  if (
    row.deletedAt ||
    row.type === "activity" ||
    source?.status !== "ready" ||
    !source.rootId
  )
    return false;
  if (source.turn) return !!source.turn.id && source.turn.threadId === row.id;
  return source.rootId === row.id || source.topic !== undefined;
}

export function OriginalTranscriptButton({
  onOpen,
  tooltipSide,
}: {
  onOpen: (button: HTMLButtonElement) => void;
  tooltipSide?: "right" | "bottom";
}) {
  const button = (
    <Button
      type="button"
      data-original-transcript=""
      variant="ghost"
      size="icon-sm"
      className="relative -my-0.5 -ms-1 text-muted-foreground focus-visible:text-foreground active:text-foreground"
      aria-label={originalTranscriptLabel}
      aria-haspopup="dialog"
      onClick={(event) => {
        event.stopPropagation();
        // Touch and Safari do not always focus a tapped button before showModal.
        event.currentTarget.focus({ preventScroll: true });
        onOpen(event.currentTarget);
      }}
    >
      <AudioLines size={16} aria-hidden />
    </Button>
  );
  if (!tooltipSide) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent role="tooltip" side={tooltipSide}>
        {originalTranscriptLabel}
      </TooltipContent>
    </Tooltip>
  );
}
