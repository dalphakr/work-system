import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import {
  type OpenMenuFrame,
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import {
  DownloadIcon,
  EllipsisVerticalIcon,
  Maximize2Icon,
  RefreshCwIcon,
  RotateCwIcon,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

/** What a widget shows in place of its view (07 위젯). */
export type PluginWidgetContent =
  | { state: "loading" }
  | {
      state: "ready";
      /** The current instance's size-changed height, once it has reported one. */
      height?: number;
    }
  | { state: "error"; onRetry?: () => void }
  | { state: "connect"; onConnect?: () => void }
  /** A device plugin not yet allowed on this computer. Review opens AllowPluginDialog (PX-14). */
  | { state: "allow"; onReview?: () => void }
  | { state: "setup"; onSetUp?: () => void }
  | { state: "runtime-disconnected" }
  /**
   * The plugin is gone or disabled, or the viewer can't read what it shows
   * (PW-05). The widget keeps the original address.
   */
  | { state: "unavailable"; source: string };

export type PluginWidgetProps = {
  plugin: PluginIdentity;
  /** False for a Preview that opts out of widget chrome (PK-09). */
  header?: boolean;
  /** A project file embed or a post attachment. Its actions target that file. */
  file?: { name: string; onOpen?: () => void };
  /** Size in the embed markup (PE-01). The host still gives the iframe the full body width. */
  size?: { width?: number; height?: number };
  /** The last size-changed height for this Preview in this frame, including before teardown. */
  lastReportedHeight?: number;
  content: PluginWidgetContent;
  /** Keep Reload visible when the view's release is out of date (PX-18). */
  outOfDate?: boolean;
  /** Where the widget is, for Open in drawer (02 S-91). */
  frame: OpenMenuFrame;
  /** maximize-2: opens the view in the right frame (PW-02). */
  onExpand?: () => void;
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
  /** Download the original project file or attachment. */
  onDownload?: () => void;
  onReload?: () => void;
  /** The plugin's iframe. Its body interactions are routed by the plugin bridge (PB-11). */
  children?: ReactNode;
};

export type PluginToolResultWidgetProps =
  | { state: "hidden" }
  | { state: "checking" }
  | {
      state: "unavailable";
      plugin: PluginIdentity;
      /** Original reference in the currently readable reply (PW-05). */
      source: string;
      frame: OpenMenuFrame;
    }
  | (Omit<
      PluginWidgetProps,
      "header" | "file" | "size" | "lastReportedHeight" | "onDownload"
    > & {
      state: "verified";
      /** Device results exist only for the invoking member in this desktop session. */
      scope: "device" | "saved";
      /** Changes when the authorized reply, installation, release or result changes. */
      instanceKey: string;
    });

/** The host checks the current reply and installation before passing a child UI or its result. */
export function PluginToolResultWidget(props: PluginToolResultWidgetProps) {
  if (props.state === "hidden") return null;
  if (props.state === "checking") {
    return (
      <Skeleton
        aria-busy="true"
        className="h-30 w-full rounded-lg border border-border"
      />
    );
  }
  if (props.state === "unavailable") {
    return (
      <PluginWidget
        plugin={props.plugin}
        frame={props.frame}
        content={{ state: "unavailable", source: props.source }}
      />
    );
  }
  const { state, scope, instanceKey, ...widget } = props;
  return (
    <WidgetFrame
      key={instanceKey}
      {...widget}
      deviceResult={scope === "device"}
    />
  );
}

/** Forward a validated PB-11 request for this widget from its iframe to the host menu. */
export function openPluginWidgetContextMenu(
  iframe: HTMLIFrameElement,
  hostPoint: Pick<MouseEvent, "clientX" | "clientY">,
) {
  iframe.dispatchEvent(
    new MouseEvent("contextmenu", {
      clientX: hostPoint.clientX,
      clientY: hostPoint.clientY,
      button: 2,
      bubbles: true,
      cancelable: true,
      view: iframe.ownerDocument.defaultView,
    }),
  );
}

/**
 * A plugin view inside a thread body or a Markdown document (07 위젯, PW-01,
 * PW-02). The host owns the controls and keeps the plugin below them.
 */
export function PluginWidget(props: PluginWidgetProps) {
  return <WidgetFrame {...props} />;
}

function WidgetFrame({
  plugin,
  deviceResult = false,
  header = true,
  file,
  size,
  lastReportedHeight,
  content,
  outOfDate = false,
  frame,
  onExpand,
  onOpen,
  onCopyLink,
  onDownload,
  onReload,
  children,
}: PluginWidgetProps & { deviceResult?: boolean }) {
  const name = plugin.displayName;
  const available = content.state !== "unavailable";
  const showHeader = header || !available;
  const hasView = content.state === "ready" || content.state === "loading";
  const widgetRef = useIframeFocus(!header && content.state === "ready");
  const actions = (
    <>
      <OpenMenuItems frame={frame} onOpen={onOpen} onCopyLink={onCopyLink} />
      <ContextMenuSeparator />
      <ContextMenuItem onClick={onReload}>
        <RefreshCwIcon aria-hidden />
        Reload
      </ContextMenuItem>
      {file && (
        <ContextMenuItem disabled={!onDownload} onClick={onDownload}>
          <DownloadIcon aria-hidden />
          Download
        </ContextMenuItem>
      )}
    </>
  );
  const moreItems = header ? (
    actions
  ) : (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="flex items-center gap-1.5">
        <PluginIcon icon={plugin.icon} />
        <span className="truncate" title={name}>
          {name}
        </span>
      </DropdownMenuLabel>
      <ContextMenuSeparator />
      {actions}
    </DropdownMenuGroup>
  );
  const variant = header ? "ghost" : "secondary";
  const controls = available && (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1",
        header
          ? "ml-auto"
          : "pointer-events-none absolute top-2 right-2 z-10 [&>button]:pointer-events-auto",
      )}
    >
      {outOfDate && (
        <WidgetButton label="Reload" variant={variant} onClick={onReload}>
          <RefreshCwIcon />
        </WidgetButton>
      )}
      <div
        className={cn(
          "pointer-events-none flex items-center gap-1 opacity-0",
          "group-hover/widget:pointer-events-auto group-hover/widget:opacity-100",
          "group-focus-within/widget:pointer-events-auto group-focus-within/widget:opacity-100",
          "group-data-iframe-focused/widget:pointer-events-auto group-data-iframe-focused/widget:opacity-100",
          "has-aria-expanded:pointer-events-auto has-aria-expanded:opacity-100",
        )}
      >
        <WidgetButton
          label="Open"
          variant={variant}
          onClick={onExpand ?? (() => onOpen?.("split"))}
        >
          <Maximize2Icon />
        </WidgetButton>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant={variant}
                      size="icon-sm"
                      aria-label="More"
                    />
                  }
                />
              }
            >
              <EllipsisVerticalIcon />
            </TooltipTrigger>
            <TooltipContent>More</TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            align="end"
            className="w-56 max-w-(--available-width)"
          >
            {moreItems}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );

  return (
    <ContextMenu disabled={!available}>
      <ContextMenuTrigger
        render={
          <section
            ref={widgetRef}
            data-slot="plugin-widget"
            data-header={showHeader}
            data-state={content.state}
            aria-busy={content.state === "loading" || undefined}
            aria-label={available ? (file?.name ?? name) : name}
            className={cn(
              "group/widget relative isolate flex w-full min-w-0 shrink-0 flex-col",
              "focus-within:ring-3 focus-within:ring-ring data-iframe-focused:ring-3 data-iframe-focused:ring-ring has-aria-expanded:ring-3 has-aria-expanded:ring-ring",
              (header || !hasView) &&
                "overflow-hidden rounded-lg border border-border bg-background focus-within:border-ring",
            )}
          />
        }
      >
        {showHeader ? (
          <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-2">
            <PluginIcon icon={plugin.icon} />
            {file && available ? (
              <button
                type="button"
                className="min-w-0 truncate text-sm font-medium outline-hidden hover:underline focus-visible:underline"
                onClick={file.onOpen}
              >
                {file.name}
              </button>
            ) : (
              <span className="min-w-0 truncate text-sm font-medium">
                {name}
              </span>
            )}
            {deviceResult && <Badge variant="secondary">Dev</Badge>}
            {controls}
          </header>
        ) : (
          controls
        )}
        {deviceResult && (
          <p className="border-b border-border px-2 py-1 text-xs text-muted-foreground">
            Only visible to you on this device.
          </p>
        )}
        {hasView ? (
          <div
            data-slot="plugin-widget-viewport"
            className="relative z-0 w-full overflow-hidden"
            style={viewportSize(
              header,
              content.state === "ready" ? content.height : undefined,
              size,
              lastReportedHeight,
            )}
          >
            <div
              className={cn(
                "absolute inset-0 *:size-full",
                content.state === "loading" && "invisible",
              )}
              inert={content.state === "loading"}
            >
              {children}
            </div>
            {content.state === "loading" && (
              <Skeleton
                className={cn(
                  "absolute inset-0",
                  header ? "rounded-none" : "rounded-lg border border-border",
                )}
              />
            )}
          </div>
        ) : (
          <div
            className={cn(
              !header && available && (outOfDate ? "pr-28" : "pr-20"),
            )}
          >
            <WidgetState name={name} content={content} />
          </div>
        )}
      </ContextMenuTrigger>
      {available && (
        <ContextMenuContent className="w-56 max-w-(--available-width)">
          {actions}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
}

/** Focus events inside an iframe do not bubble into the host document. */
function useIframeFocus(enabled: boolean) {
  const widgetRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const widget = widgetRef.current;
    const doc = widget?.ownerDocument;
    const win = doc?.defaultView;
    if (!enabled || !widget || !doc || !win) return;
    let pending = 0;
    const sync = () => {
      const active = doc.activeElement;
      widget.toggleAttribute(
        "data-iframe-focused",
        active?.tagName === "IFRAME" &&
          widget.contains(active) &&
          doc.hasFocus(),
      );
    };
    // During window blur, activeElement can still be the previous element.
    const afterBlur = () => {
      win.cancelAnimationFrame(pending);
      pending = win.requestAnimationFrame(sync);
    };
    sync();
    win.addEventListener("blur", afterBlur);
    win.addEventListener("focus", sync);
    doc.addEventListener("focusin", sync);
    return () => {
      win.cancelAnimationFrame(pending);
      win.removeEventListener("blur", afterBlur);
      win.removeEventListener("focus", sync);
      doc.removeEventListener("focusin", sync);
      widget.removeAttribute("data-iframe-focused");
    };
  }, [enabled]);
  return widgetRef;
}

/** Reserve the cached height, the markup size, or 120 until this instance reports its height. */
function viewportSize(
  header: boolean,
  reportedHeight: number | undefined,
  size: PluginWidgetProps["size"],
  lastReportedHeight: number | undefined,
): CSSProperties {
  const bounds = header ? { minHeight: 80, maxHeight: 480 } : {};
  const validHeight = (value: number | undefined): value is number =>
    value !== undefined && Number.isFinite(value) && value >= 0;
  if (validHeight(reportedHeight)) return { ...bounds, height: reportedHeight };
  if (validHeight(lastReportedHeight))
    return { ...bounds, height: lastReportedHeight };
  if (size && validHeight(size.height)) {
    if (
      size.width &&
      Number.isFinite(size.width) &&
      size.width > 0 &&
      size.height > 0
    ) {
      return {
        ...bounds,
        aspectRatio: `${size.width} / ${size.height}`,
        maxHeight: header ? Math.min(480, size.height) : size.height,
      };
    }
    return { ...bounds, height: size.height };
  }
  return {
    ...bounds,
    height: 120,
  };
}

function WidgetButton({
  label,
  variant,
  onClick,
  children,
}: {
  label: string;
  variant: "ghost" | "secondary";
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={variant}
            size="icon-sm"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** The line a widget shows in place of its view, also used by a Preview in a diff (CF-16). */
export function WidgetState({
  name,
  content,
}: {
  name: string;
  content: Exclude<PluginWidgetContent, { state: "ready" | "loading" }>;
}) {
  switch (content.state) {
    case "error":
      return (
        <WidgetLine text={`Couldn't load ${name}.`}>
          {content.onRetry && (
            <Button variant="ghost" size="sm" onClick={content.onRetry}>
              <RotateCwIcon aria-hidden data-icon="inline-start" />
              Try again
            </Button>
          )}
        </WidgetLine>
      );
    case "connect":
      return (
        <WidgetLine text={`Connect ${name} to see this`}>
          <Button variant="outline" size="sm" onClick={content.onConnect}>
            Connect
          </Button>
        </WidgetLine>
      );
    case "allow":
      return (
        <WidgetLine
          text={`${name} needs your permission to run on this computer`}
        >
          <Button variant="outline" size="sm" onClick={content.onReview}>
            Review
          </Button>
        </WidgetLine>
      );
    case "setup":
      return (
        <WidgetLine text={`Set up ${name} to see this`}>
          <Button variant="outline" size="sm" onClick={content.onSetUp}>
            Set up
          </Button>
        </WidgetLine>
      );
    case "runtime-disconnected":
      return <WidgetLine text="Restart Work System and try again." />;
    case "unavailable":
      return (
        <div className="flex flex-col gap-1 px-3 py-3">
          <p className="text-sm text-muted-foreground">
            {name} isn't available
          </p>
          <p className="truncate font-mono text-xs text-muted-foreground">
            {content.source}
          </p>
        </div>
      );
  }
}

/** One line in place of the view, with its action on the right. */
function WidgetLine({
  text,
  children,
}: {
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-12 items-center gap-2 px-3 py-2">
      <p className="min-w-0 flex-1 text-sm wrap-anywhere text-muted-foreground">
        {text}
      </p>
      {children}
    </div>
  );
}
