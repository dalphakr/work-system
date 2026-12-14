import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { cn } from "@work-system/ui/lib/utils";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import {
  PluginView,
  type PluginViewContent,
} from "@work-system/ui/patterns/plugin/plugin-view";
import type { ReactNode } from "react";

export type PluginScreenProps = {
  plugin: PluginIdentity;
  /** PluginTabHeader. No access leaves it out, so the screen doesn't name the plugin (02 P-09). */
  header: ReactNode;
  /** PluginReleaseBanner after the active release changed (PA-07). */
  banner?: ReactNode;
  /** 16px banner sides for floating and Drawer tabs, 24px otherwise. */
  narrow?: boolean;
  content: PluginViewContent | { state: "no-access" };
  onOpenDetails?: () => void;
  /** The plugin's iframe. */
  children?: ReactNode;
};

/**
 * Inside of the tab of a plugin's Global or Thread screen (07 플러그인 화면):
 * the tab header, the banner place, and the plugin view. There is no composer.
 */
export function PluginScreen({
  plugin,
  header,
  banner,
  narrow = false,
  content,
  onOpenDetails,
  children,
}: PluginScreenProps) {
  if (content.state === "no-access") {
    return (
      <div
        data-slot="plugin-screen"
        className="flex size-full min-h-0 flex-col"
      >
        <Empty className="min-h-0 flex-1 p-8">
          <EmptyHeader className="max-w-none">
            <EmptyTitle>
              This page doesn't exist or you don't have access.
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div data-slot="plugin-screen" className="flex size-full min-h-0 flex-col">
      {header}
      {banner && (
        // The same column as the file tab's banner place.
        <div data-slot="plugin-banner" className="shrink-0 pt-4">
          <div
            className={cn("mx-auto w-full max-w-200", narrow ? "px-4" : "px-6")}
          >
            {banner}
          </div>
        </div>
      )}
      <PluginView
        plugin={plugin}
        content={content}
        onOpenDetails={onOpenDetails}
      >
        {children}
      </PluginView>
    </div>
  );
}
