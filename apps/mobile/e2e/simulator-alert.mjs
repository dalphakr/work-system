import { execFileSync } from "node:child_process";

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
    server.beforeNextCommand(`simulator.${step}`, (request) => {
      if (
        request.method !== "POST" ||
        request.headers.get("X-XCTest") !== "alert"
      )
        return new Response(null, { status: 403 });
      if (!enabled) return new Response(null, { status: 204 });
      action();
      return new Response(null, { status: 200 });
    });
  }
  once("arm", () => {
    // Preserve the real command's authentication and schema checks. There
    // is no delivery provider and push.register remains unavailable.
    const status = registry.commands.get("push.status");
    const original = status.run;
    let checked = false;
    status.run = async (input, context) => {
      const result = await original(input, context);
      if (
        input.environment !== "sandbox" ||
        input.platform !== (phone ? "iphone" : "ipad")
      )
        return result;
      if (!checked)
        console.log("Authenticated simulator notification support check");
      checked = true;
      return { available: true };
    };
    once("permission", () => {
      if (!checked) throw Error("Missing authenticated sandbox support check");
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
