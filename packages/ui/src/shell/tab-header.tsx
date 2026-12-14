import "./focus.css";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import { cn } from "@work-system/ui/lib/utils";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";

/**
 * wide: main and split tabs. narrow: the floating tab Dialog.
 * drawer: the Drawer tab, which uses the wide path without a bottom line.
 */
export type TabHeaderLayout = "wide" | "narrow" | "drawer";

export type TabHeaderPathItem =
  | string
  | { label: string; onSelect?: () => void };

export type TabHeaderProps = {
  layout: TabHeaderLayout;
  /** Ancestors, outermost first. Supply onSelect to make a label open its ancestor. */
  path: TabHeaderPathItem[];
  current: {
    label: string;
    onSelect?: () => void;
    /** The screen type icon, such as a hash for a channel. */
    icon?: ReactNode;
  };
  /** Status badges beside the current item in every layout, such as Dev or Read only. */
  badges?: ReactNode;
  /** Actions for the whole screen. Only the wide layout shows them. */
  actions?: ReactNode;
  /** The screen's More trigger and menu. For a separate frame portal, pass this to the window instead. */
  moreAction?: ReactNode;
  /**
   * Right-click menu items of the frame (02, shell menus): MainTabMenuItems in a main tab,
   * FloatingTabMenuItems in a floating tab, DrawerTabMenuItems in a Drawer tab.
   */
  menu?: ReactNode;
};

export function TabHeader({
  layout,
  path,
  current,
  badges,
  actions,
  moreAction,
  menu,
}: TabHeaderProps) {
  const narrow = layout === "narrow";
  const size = narrow ? "xs" : "lg";
  // Short labels keep their natural width. Long labels share the space left by badges and actions.
  const itemWidth = "min-w-0 max-w-max flex-1";
  const pathButton = cn(itemWidth, "focus-visible:ring-inset");
  let pathKey = "";
  const header = (
    <header
      data-slot="tab-header"
      data-layout={layout}
      className={cn(
        "flex w-full items-center",
        narrow ? "p-4" : "shrink-0 justify-between p-2",
        layout === "wide" && "border-b border-border",
      )}
    >
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center">
        {path.map((item) => {
          const { label, onSelect } =
            typeof item === "string" ? { label: item } : item;
          pathKey += `/${label}`;
          const text = <span className="truncate">{label}</span>;
          return (
            <Fragment key={pathKey}>
              {narrow && !onSelect ? (
                <span
                  title={label}
                  className={cn(
                    itemWidth,
                    "flex h-5.5 items-center pr-2 text-xs font-medium text-muted-foreground",
                  )}
                >
                  {text}
                </span>
              ) : (
                <Button
                  variant="ghost"
                  size={size}
                  disabled={!onSelect}
                  onClick={onSelect}
                  title={label}
                  className={cn(
                    pathButton,
                    narrow && "border-0 pr-2 pl-0",
                    onSelect &&
                      "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                  )}
                >
                  {text}
                </Button>
              )}
              <ChevronRightIcon
                aria-hidden="true"
                className={cn(
                  "shrink-0 text-muted-foreground",
                  narrow ? "size-3" : "size-4",
                )}
              />
            </Fragment>
          );
        })}
        <Button
          variant="ghost"
          size={size}
          aria-current="page"
          title={current.label}
          onClick={current.onSelect}
          className={pathButton}
        >
          {current.icon}
          <span className="truncate">{current.label}</span>
        </Button>
        {badges && (
          <div className="flex shrink-0 items-center gap-1">{badges}</div>
        )}
      </nav>
      {((layout === "wide" && actions) || moreAction) && (
        <div
          className={cn(
            "flex shrink-0 items-center gap-1",
            layout === "wide" && "px-1",
          )}
        >
          {layout === "wide" && actions}
          {moreAction}
        </div>
      )}
    </header>
  );
  if (!menu) {
    return header;
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger render={header} />
      <ContextMenuContent>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}
