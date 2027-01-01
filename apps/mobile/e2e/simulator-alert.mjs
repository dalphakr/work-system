import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

// One-shot XCTest checkpoints on the disposable loopback workspace. Only
// simulator.sh knows the newly created device. Never target "booted".
export function simulatorAlert(server, registry) {
  const device = process.env.WORK_SYSTEM_ALERT_SIMULATOR;
  const phone = process.env.MOBILE_IPHONE_SUITE === "PhoneFlow";
  const tablet = process.env.PAD_TEST_SUITE === "conversations";
  const enabled = process.env.GITHUB_ACTIONS === "true" && (phone || tablet);
  if (
    enabled &&
    (phone === tablet ||
      !device ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(device) ||
      device !==
        (phone
          ? process.env.MOBILE_SIMULATOR_ID
          : process.env.PAD_SIMULATOR_ID))
  )
    throw Error("Expected a dedicated alert simulator");

  function once(step, action) {
    server.beforeNextCommand(`simulator.${step}`, async (request) => {
      if (
        request.method !== "POST" ||
        request.headers.get("X-XCTest") !== "alert"
      )
        return new Response(null, { status: 403 });
      if (!enabled) return new Response(null, { status: 204 });
      const status = await action();
      return new Response(null, { status: status ?? 200 });
    });
  }
  once("arm", () => {
    // Preserve the real command's authentication and schema checks. There
    // is no delivery provider and push.register remains unavailable.
    const status = registry.commands.get("push.status");
    const original = status.run;
    const checked = Promise.withResolvers();
    const start = Date.now();
    console.log("Waiting for the cold launch notification check");
    status.run = async (input, context) => {
      const result = await original(input, context);
      if (
        input.environment !== "sandbox" ||
        input.platform !== (phone ? "iphone" : "ipad")
      )
        return result;
      checked.resolve(Date.now() - start);
      return { available: true };
    };
    // The app restores its session before requesting system permission.
    // Wait here without polling SpringBoard during cold WebKit startup.
    once("readyForPermission", async () => {
      const elapsed = await Promise.race([
        checked.promise,
        delay(75_000, null, { ref: false }),
      ]);
      if (elapsed === null) {
        console.log(
          "No authenticated notification check after ms",
          Date.now() - start,
        );
        return 504;
      }
      console.log("Authenticated notification support check in ms", elapsed);
      once("alert", () => {
        const bundle = phone
          ? "app.work-system.mobile"
          : "app.work-system.ipad";
        execFileSync("xcrun", ["simctl", "push", device, bundle, "-"], {
          input: JSON.stringify({
            aps: {
              alert: {
                title: "Work System",
                body: "You have a new notification.",
              },
            },
          }),
          timeout: 15000,
        });
      });
    });
  });
}
