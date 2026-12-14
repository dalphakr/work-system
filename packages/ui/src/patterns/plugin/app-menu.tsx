import {
  Command,
  CommandEmpty,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

export type AppMenuApp = PluginIdentity & {
  description: string;
  /** The plugin has a mention search tool (`openai/mentions`), so its items can be searched (PW-06). */
  searchable?: boolean;
};

/** An item a plugin's mention search found. */
export type AppMenuItem = {
  id: string;
  title: string;
  description?: string;
  icon?: ReactNode;
};

export type AppMenuContent =
  | {
      /** The apps that match the typed text, up to 8 before anything is typed. */
      kind: "apps";
      state: "ready" | "loading";
      apps: readonly AppMenuApp[];
    }
  | {
      /** Items of one app's mention search. ← or Backspace in an empty query goes back. */
      kind: "items";
      app: AppMenuApp;
      state: "ready" | "loading" | "error";
      items: readonly AppMenuItem[];
    };

export type AppMenuProps = {
  content: AppMenuContent;
  /** The highlighted row's id: an app name or an item id. The editor moves it with the arrow keys. */
  highlighted?: string;
  onHighlightedChange?: (id: string) => void;
  /** Inserts the app mention. */
  onSelectApp?: (app: AppMenuApp) => void;
  /** → or a click on chevron-right starts the app's mention search. */
  onEnterApp?: (app: AppMenuApp) => void;
  /** Inserts the item link. */
  onSelectItem?: (item: AppMenuItem) => void;
  onBack?: () => void;
  onRetry?: () => void;
  className?: string;
};

/** The menu `$` opens under the cursor (07 앱 메뉴, PW-06). 320 wide, like the file picker of 06. */
export function AppMenu({
  content,
  highlighted,
  onHighlightedChange,
  onSelectApp,
  onEnterApp,
  onSelectItem,
  onBack,
  onRetry,
  className,
}: AppMenuProps) {
  return (
    <Command
      data-slot="app-menu"
      shouldFilter={false}
      value={highlighted ?? ""}
      onValueChange={(value) => onHighlightedChange?.(value)}
      className={cn("h-auto w-80 shadow-md ring-1 ring-border", className)}
    >
      <CommandList>
        {content.kind === "items" && (
          <button
            type="button"
            className="flex h-8 w-full items-center gap-2 border-b border-border px-2 text-sm font-medium outline-hidden hover:bg-accent"
            onClick={onBack}
          >
            <ChevronLeftIcon className="size-4 text-muted-foreground" />
            <PluginIcon icon={content.app.icon} />
            <span className="truncate">{content.app.displayName}</span>
          </button>
        )}
        {content.state === "loading" && (
          <div className="flex items-center justify-center py-2">
            <Spinner />
          </div>
        )}
        {content.kind === "items" && content.state === "error" && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 text-sm">
            <span
              role="alert"
              className="min-w-0 wrap-anywhere text-muted-foreground"
            >
              Couldn't search {content.app.displayName}.
            </span>
            {onRetry && (
              <RetryButton
                size="xs"
                onClick={onRetry}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }}
              />
            )}
          </div>
        )}
        {content.state === "ready" && (
          <CommandEmpty className="px-2 py-1.5 text-left text-sm text-muted-foreground">
            {content.kind === "apps"
              ? "No apps found"
              : `No results in ${content.app.displayName}`}
          </CommandEmpty>
        )}
        {content.kind === "apps" &&
          content.state === "ready" &&
          content.apps.map((app) => (
            <CommandItem
              key={app.name}
              value={app.name}
              onSelect={() => onSelectApp?.(app)}
            >
              <PluginIcon icon={app.icon} />
              <span className="shrink-0 font-medium">{app.displayName}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {app.description}
              </span>
              {app.searchable && (
                <button
                  type="button"
                  aria-label={`Search ${app.displayName}`}
                  className="-mr-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={(event) => {
                    event.stopPropagation();
                    onEnterApp?.(app);
                  }}
                >
                  <ChevronRightIcon className="size-4" />
                </button>
              )}
            </CommandItem>
          ))}
        {content.kind === "items" &&
          content.state === "ready" &&
          content.items.map((item) => (
            <CommandItem
              key={item.id}
              value={item.id}
              onSelect={() => onSelectItem?.(item)}
            >
              <PluginIcon icon={item.icon ?? content.app.icon} />
              <span className="shrink-0 font-medium">{item.title}</span>
              {item.description && (
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {item.description}
                </span>
              )}
            </CommandItem>
          ))}
      </CommandList>
    </Command>
  );
}
