import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  type createToastManager,
  Toast,
  ToastContent,
  ToastDescription,
  ToastPortal,
  ToastProvider,
  ToastTitle,
  ToastViewport,
  useToastManager,
} from "@work-system/ui/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { CircleArrowUpIcon } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";

export type AppUpdateReady = {
  version: string;
  onRestart: () => void;
  onLater?: () => void;
};

export interface AppUpdateButtonProps {
  update: AppUpdateReady;
  side?: "right" | "top";
  /** The shell dismisses the matching Toast when the user opens the Popover. */
  onOpen?: () => void;
}

export interface AppUpdateAnnouncementProps {
  update?: AppUpdateReady | null;
  /** Defer the first toast until the button is visible. An open toast stays open. */
  visible?: boolean;
  toastManager?: ReturnType<typeof createToastManager>;
}

const triggerLabel = "Update Work System";

function updateMessage(update: AppUpdateReady) {
  return {
    title: "Update ready",
    description: `Restart Work System to update to ${update.version}.`,
  };
}

function UpdateActions({
  update,
  onClose,
}: {
  update: AppUpdateReady;
  onClose: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        onClick={() => {
          onClose();
          update.onRestart();
        }}
      >
        Restart now
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          onClose();
          update.onLater?.();
        }}
      >
        Later
      </Button>
    </div>
  );
}

/** The App List update button (02 R-07). Mount it only when a release is ready. */
export function AppUpdateButton({
  update,
  side = "right",
  onOpen,
}: AppUpdateButtonProps) {
  const [open, setOpen] = useState(false);
  const { title, description } = updateMessage(update);
  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) onOpen?.();
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <ContextMenu>
        <ContextMenuTrigger
          render={<span className="flex shrink-0" />}
          onKeyDown={(event) => {
            if (event.key !== "F10" || !event.shiftKey) return;
            event.preventDefault();
            const { left, bottom } =
              event.currentTarget.getBoundingClientRect();
            event.currentTarget.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: left,
                clientY: bottom,
              }),
            );
          }}
        >
          <Tooltip disabled={open}>
            <TooltipTrigger
              data-slot="app-update-button"
              render={
                <PopoverTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-lg"
                      aria-label={triggerLabel}
                    />
                  }
                />
              }
            >
              <CircleArrowUpIcon aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side={side}>{triggerLabel}</TooltipContent>
          </Tooltip>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={() => changeOpen(true)}>
            <CircleArrowUpIcon aria-hidden />
            Show update
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent side={side} align={side === "right" ? "end" : "start"}>
        <PopoverHeader>
          <PopoverTitle>{title}</PopoverTitle>
          {description && (
            <PopoverDescription className="wrap-anywhere">
              {description}
            </PopoverDescription>
          )}
        </PopoverHeader>
        <UpdateActions update={update} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** Mount once per shell, outside branches that collapse or reorient the sidebar. */
export function AppUpdateAnnouncement({
  update,
  visible = true,
  toastManager,
}: AppUpdateAnnouncementProps) {
  const announced = useRef(new Set<string>());
  if (!update) return null;

  const release = update.version;

  return (
    <ToastProvider key={release} toastManager={toastManager}>
      <ReleaseToast
        update={update}
        release={release}
        visible={visible}
        announced={announced}
      />
    </ToastProvider>
  );
}

function ReleaseToast({
  update,
  release,
  visible,
  announced,
}: {
  update: AppUpdateReady;
  release: string;
  visible: boolean;
  announced: RefObject<Set<string>>;
}) {
  const { add, close, toasts } = useToastManager();
  const { title, description } = updateMessage(update);

  useEffect(() => {
    if (!visible || announced.current.has(release)) return;
    let mounted = true;
    // StrictMode replays mount effects, including the provider's timer cleanup.
    queueMicrotask(() => {
      if (!mounted) return;
      announced.current.add(release);
      add({});
    });
    return () => {
      mounted = false;
    };
  }, [add, announced, release, visible]);

  return (
    <ToastPortal>
      <ToastViewport aria-label="App updates" className="bottom-12">
        {toasts.map((item) => (
          <Toast key={item.id} toast={item}>
            <ToastContent className="flex-col items-start">
              <div className="flex min-w-0 flex-col gap-1">
                <ToastTitle>{title}</ToastTitle>
                {description && (
                  <ToastDescription className="wrap-anywhere">
                    {description}
                  </ToastDescription>
                )}
              </div>
              <UpdateActions update={update} onClose={() => close(item.id)} />
            </ToastContent>
          </Toast>
        ))}
      </ToastViewport>
    </ToastPortal>
  );
}
