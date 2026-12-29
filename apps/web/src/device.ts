import { isIPad } from "./ipad/platform.ts";
export async function deviceInput(
  name: string,
  input: unknown,
): Promise<unknown> {
  if (
    !["setup.createOwner", "auth.signIn", "invitation.accept"].includes(name) ||
    typeof window === "undefined" ||
    !input ||
    typeof input !== "object"
  )
    return input;
  if (isIPad())
    return { ...input, client: "desktop", deviceName: "Work System on iPad" };
  const local = window.workSystemLocal;
  let deviceName = "Work System on macOS";
  if (
    local &&
    typeof local === "object" &&
    "deviceName" in local &&
    typeof local.deviceName === "function"
  ) {
    try {
      const value: unknown = await local.deviceName();
      if (typeof value === "string" && value.trim())
        deviceName = value.trim().slice(0, 100);
    } catch {
      /* The session can still start while the local bridge is offline. */
    }
  }
  return { client: "desktop", deviceName, ...input };
}
