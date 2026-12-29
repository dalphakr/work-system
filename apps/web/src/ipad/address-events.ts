import { padAction } from "./native.ts";

// Native owns one pending address. A signal is only a wake-up, never a URL.
// Serialize notifications that arrive during a prompt. After navigation, let
// the next document consume any later address instead of changing accounts twice.
export function listenForWorkspaceAddresses(
  open: (address: string) => Promise<boolean>,
) {
  let stopped = false;
  let reading = Promise.resolve();
  const receive = () => {
    reading = reading
      .then(async () => {
        if (stopped) return;
        const address = await padAction<string | null>("takeAddress");
        if (stopped || typeof address !== "string" || !address) return;
        if (await open(address)) stopped = true;
      })
      .catch(() => {
        // Leave the current document intact. Native errors may contain private URLs.
      });
  };
  window.addEventListener("work-system:ipad-open-address", receive);
  receive();
  return () => {
    stopped = true;
    window.removeEventListener("work-system:ipad-open-address", receive);
  };
}
