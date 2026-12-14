import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { PluginFrameToaster } from "@work-system/ui/patterns/plugin/plugin-image-notice";
import { TabFrame, type TabFrameProps } from "@work-system/ui/shell/tab-frame";
import { createContext, type ReactNode, useContext, useState } from "react";

export const FrameToast = createContext<
  ReturnType<typeof createToastManager> | undefined
>(undefined);
export function useFrameToastManager() {
  return useContext(FrameToast);
}

/** Each mounted frame owns its notices, including a Drawer inside another frame. */
export function FrameNotices({
  children,
  overlay = false,
  drawerDrop,
}: {
  children: ReactNode;
  overlay?: boolean;
  drawerDrop?: TabFrameProps["drawerDrop"];
}) {
  const [manager] = useState(() => createToastManager());
  return (
    <FrameToast.Provider value={manager}>
      {overlay ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {children}
          <PluginFrameToaster manager={manager} />
        </div>
      ) : (
        <TabFrame
          drawerDrop={drawerDrop}
          toaster={<Toaster toastManager={manager} />}
        >
          {children}
        </TabFrame>
      )}
    </FrameToast.Provider>
  );
}
