import { createContext, useContext } from "react";

/** The host provides labels for the native actions it actually presents. */
export const DeviceFileLabels = createContext({
  reveal: "Reveal in Finder",
  preview: "Open in default app",
});
export function useDeviceFileLabels() {
  return useContext(DeviceFileLabels);
}
