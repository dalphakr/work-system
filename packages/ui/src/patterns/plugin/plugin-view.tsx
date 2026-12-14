import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { FeedEmpty } from "@work-system/ui/patterns/feed/feed-empty";
import {
  CircleArrowUpIcon,
  InfoIcon,
  PuzzleIcon,
  RotateCwIcon,
  TriangleAlertIcon,
  UnplugIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

/**
 * What a plugin view shows (07 플러그인 화면). ready shows the plugin's iframe.
 * The plugin draws its own progress, so the host shows nothing for it.
 */
export type PluginViewContent =
  | { state: "loading" }
  | { state: "ready" }
  | {
      state: "error";
      /** The host's error code, such as `plugin_timeout` or `plugin_unavailable`. */
      code?: string;
      /** The host's reason, such as serverPlugins.reason (PX-19). Replaces the description of the code. */
      description?: string;
      /** Plugin admins also get Plugin details. */
      canManage?: boolean;
      onRetry?: () => void;
    }
  /** A remote MCP server the viewer hasn't connected yet (PX-06). */
  | { state: "connect"; onConnect?: () => void }
  /** A device plugin opened on this computer for the first time (PX-14). */
  | {
      state: "allow";
      /** The member who added the plugin. */
      addedBy: string;
      /** The command and arguments the local runtime will run. */
      command: string;
      /** The folder the command runs in, such as `plugins/finder-tags` (PX-14). */
      cwd?: string;
      /** Where the plugin comes from, such as `Project A · plugins/finder-tags`. */
      source: string;
      onAllow?: () => void;
    }
  /** A device plugin with environment variables the viewer hasn't filled in (PX-16). */
  | { state: "setup"; onSetUp?: () => void }
  /** A device plugin opened while the local runtime is disconnected (PX-17). */
  | { state: "runtime-disconnected" }
  /** The plugin was disabled or removed. */
  | { state: "unavailable" };

const errorDescriptions: Partial<Record<string, string>> = {
  plugin_timeout: "The plugin took too long to respond.",
  plugin_unavailable: "The plugin isn't running.",
};

export type PluginViewProps = {
  plugin: PluginIdentity;
  content: PluginViewContent;
  /** Plugin details, from the allow state and the error state of a plugin admin. */
  onOpenDetails?: () => void;
  /**
   * The plugin's isolated iframe. It stays mounted while loading and fills the view without padding.
   */
  children?: ReactNode;
};

/**
 * The body of a plugin tab, and of a file tab opened with a plugin
 * (FileTabBody's plugin content). It fills the rest of the tab frame.
 */
export function PluginView({
  plugin,
  content,
  onOpenDetails,
  children,
}: PluginViewProps) {
  if (content.state === "loading" || content.state === "ready") {
    const loading = content.state === "loading";
    return (
      <div
        data-slot="plugin-view"
        data-state={content.state}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col *:min-h-0 *:w-full *:flex-1",
            loading && "invisible",
          )}
        >
          {children}
        </div>
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-slot="plugin-view"
      data-state={content.state}
      className="flex min-h-0 flex-1 flex-col"
    >
      <PluginViewState
        plugin={plugin}
        content={content}
        onOpenDetails={onOpenDetails}
      />
    </div>
  );
}

function PluginViewState({
  plugin,
  content,
  onOpenDetails,
}: {
  plugin: PluginIdentity;
  content: Exclude<PluginViewContent, { state: "loading" | "ready" }>;
  onOpenDetails?: () => void;
}) {
  const name = plugin.displayName;
  const icon = <PluginIcon icon={plugin.icon} />;

  switch (content.state) {
    case "error":
      return (
        <FeedEmpty
          media={<TriangleAlertIcon />}
          title={`Couldn't open ${name}`}
          description={
            content.description ??
            errorDescriptions[content.code ?? ""] ??
            "Something went wrong while loading the plugin."
          }
          action={
            <div className="flex gap-2">
              <Button variant="outline" onClick={content.onRetry}>
                <RotateCwIcon data-icon="inline-start" />
                Try again
              </Button>
              {content.canManage && (
                <Button variant="ghost" onClick={onOpenDetails}>
                  <InfoIcon data-icon="inline-start" />
                  Plugin details
                </Button>
              )}
            </div>
          }
        />
      );
    case "connect":
      return (
        <FeedEmpty
          media={icon}
          title={`Connect ${name}`}
          description={`${name} needs access to your account to continue.`}
          action={<Button onClick={content.onConnect}>Connect</Button>}
        />
      );
    case "allow":
      return (
        <FeedEmpty
          media={icon}
          title={`Allow ${name} to run on this computer?`}
          description={`It was added by ${content.addedBy}. It can read and change files on this computer.`}
          action={
            <>
              <PluginRunCommand
                command={content.command}
                cwd={content.cwd}
                source={content.source}
              />
              <div className="flex gap-2">
                <Button onClick={content.onAllow}>Allow</Button>
                <Button variant="outline" onClick={onOpenDetails}>
                  <InfoIcon data-icon="inline-start" />
                  Plugin details
                </Button>
              </div>
            </>
          }
        />
      );
    case "setup":
      return (
        <FeedEmpty
          media={icon}
          title={`Set up ${name}`}
          description={`${name} needs a few values from you.`}
          action={<Button onClick={content.onSetUp}>Set up</Button>}
        />
      );
    case "runtime-disconnected":
      return (
        <FeedEmpty
          media={<UnplugIcon />}
          title="Restart Work System and try again."
          description={`${name} runs on each member's computer.`}
        />
      );
    case "unavailable":
      return (
        <FeedEmpty
          media={<PuzzleIcon />}
          title="This plugin isn't available"
          description="It was disabled or removed from the workspace."
        />
      );
  }
}

/**
 * The command and arguments a device plugin runs, the folder it runs in, and
 * where it comes from, shown before Allow (PX-14).
 */
export function PluginRunCommand({
  command,
  cwd,
  source,
}: {
  command: string;
  cwd?: string;
  source: string;
}) {
  return (
    <div
      data-slot="plugin-run-command"
      className="flex w-full flex-col gap-1 text-left"
    >
      <dl className="flex w-full flex-col gap-1 rounded-lg bg-muted px-3 py-2 font-mono text-sm">
        <div className="flex gap-3">
          <dt className="w-20 shrink-0 text-muted-foreground">Command</dt>
          <dd className="min-w-0 flex-1 break-all whitespace-pre-wrap">
            {command}
          </dd>
        </div>
        {cwd && (
          <div className="flex gap-3">
            <dt className="w-20 shrink-0 text-muted-foreground">Folder</dt>
            <dd className="min-w-0 flex-1 break-all">{cwd}</dd>
          </div>
        )}
      </dl>
      <p className="text-xs text-muted-foreground">From {source}</p>
    </div>
  );
}

export type PluginReleaseBannerProps = {
  plugin: PluginIdentity;
  /**
   * The view's release lost a tool it calls, so the call failed with
   * `release_changed` (PX-18). Otherwise a newer release is active (PA-07).
   */
  outOfDate?: boolean;
  /** Opens the view again with the new release. */
  onReload?: () => void;
};

/**
 * The banner of an open plugin view after its active release changed (PA-07, PX-18).
 * Put it in PluginScreen's banner, or in the file tab's banner place as plugin-release.
 */
export function PluginReleaseBanner({
  plugin,
  outOfDate = false,
  onReload,
}: PluginReleaseBannerProps) {
  return (
    <Alert>
      {outOfDate ? <TriangleAlertIcon /> : <CircleArrowUpIcon />}
      <AlertTitle>
        {outOfDate
          ? `This version of ${plugin.displayName} is out of date. Reload to continue.`
          : `A new version of ${plugin.displayName} is available.`}
      </AlertTitle>
      <AlertDescription className="flex gap-2 pt-1">
        <Button
          variant="outline"
          size="xs"
          className="text-foreground"
          onClick={onReload}
        >
          Reload
        </Button>
      </AlertDescription>
    </Alert>
  );
}
