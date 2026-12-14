import { MoreMenu } from "@work-system/ui/screens/structured-data/structured-data-tab-headers";
import {
  TabHeader,
  type TabHeaderProps,
} from "@work-system/ui/shell/tab-header";
import type { ScreenLocation } from "../../feature";
import { FrameHeader, FrameHeaderAction } from "../../frame-header";
import { LoadErrorEmpty } from "../../load-error";
import { CopyLinkMenuItem } from "./copy-link-menu-item";

/**
 * A tab whose content failed to load: the tab header keeps the path and name
 * known from the address, and the error fills the body (P-243).
 */
export function LoadErrorTab({
  layout,
  path,
  current,
  link,
  message,
  error,
  onRetry,
}: Pick<TabHeaderProps, "layout" | "path" | "current"> & {
  /** Shows Copy link in More when the tab's own header has it. */
  link?: ScreenLocation;
  message: string;
  error: unknown;
  onRetry: () => void;
}) {
  const actions = link && (
    <MoreMenu>
      <CopyLinkMenuItem location={link} />
    </MoreMenu>
  );
  return (
    <div className="flex size-full min-h-0 flex-col">
      <FrameHeader>
        <TabHeader
          layout={layout}
          path={path}
          current={current}
          actions={actions}
        />
      </FrameHeader>
      {layout !== "wide" && actions && (
        <FrameHeaderAction>{actions}</FrameHeaderAction>
      )}
      <LoadErrorEmpty message={message} error={error} onRetry={onRetry} />
    </div>
  );
}
