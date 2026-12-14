import type { BrowserContext } from "@playwright/test";

export async function openSession(
  context: BrowserContext,
  origin: string,
  headers: Headers,
  discovery?: { baseUrl: string; token: string },
) {
  const cookie = headers.get("cookie");
  if (!cookie) throw new Error("Missing fixture session");
  const eq = cookie.indexOf("=");
  await context.addCookies([
    { url: origin, name: cookie.slice(0, eq), value: cookie.slice(eq + 1) },
  ]);
  if (discovery)
    await context.addInitScript(
      (info) =>
        Object.defineProperty(window, "workSystemLocal", {
          value: { discovery: async () => info },
        }),
      discovery,
    );
  return context.newPage();
}
