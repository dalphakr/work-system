import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, type Env, Hono } from "hono";

// The fixed installer address that ops/service.py publish-desktop maintains.
export const installerPath = "/downloads/Work-System-macOS-arm64.dmg";

// The download address the operator sets for servers that don't publish an installer.
export const configuredDownloadUrl = process.env
  .WORK_SYSTEM_DESKTOP_DOWNLOAD_URL
  ? new URL(process.env.WORK_SYSTEM_DESKTOP_DOWNLOAD_URL)
  : undefined;
if (
  configuredDownloadUrl &&
  !["https:", "http:"].includes(configuredDownloadUrl.protocol)
)
  throw new Error(
    "WORK_SYSTEM_DESKTOP_DOWNLOAD_URL must be an HTTP or HTTPS address.",
  );

type NoticeSource<E extends Env> = {
  // The public address of the request, which the app opens through worksystem://.
  address(c: Context<E>): URL | null;
  workspaceName(): Promise<string | null>;
  installerPublished(): Promise<boolean>;
  downloadUrl?: URL;
};

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Colors, radius and font stack mirror packages/ui/src/styles/tokens.css.
const style = `
:root { color-scheme: light dark; --background: #ffffff; --card: #ffffff; --card-foreground: #0a0a0a; --primary: #171717; --primary-foreground: #ffffff; --muted-foreground: #737373; --input: #e5e5e5; --radius: 0.625rem; }
@media (prefers-color-scheme: dark) { :root { --background: #0a0a0a; --card: #262626; --card-foreground: #ffffff; --primary: #e5e5e5; --primary-foreground: #0a0a0a; --muted-foreground: #a3a3a3; --input: #404040; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; background: var(--background); color: var(--card-foreground); font-family: "Geist Variable", "Pretendard Variable", ui-sans-serif, system-ui, sans-serif; }
main { width: 100%; max-width: 24rem; padding: 1.5rem; border: 1px solid var(--input); border-radius: calc(var(--radius) + 4px); background: var(--card); display: grid; gap: 1rem; }
h1 { margin: 0; font-size: 1.125rem; line-height: 1.35rem; font-weight: 600; }
p { margin: 0; font-size: 0.875rem; line-height: 1.25rem; }
.address { color: var(--muted-foreground); overflow-wrap: anywhere; }
.actions { display: grid; gap: 0.5rem; }
a { display: flex; align-items: center; justify-content: center; height: 2.25rem; padding: 0 1rem; border-radius: var(--radius); font-size: 0.875rem; font-weight: 500; text-decoration: none; }
.primary { background: var(--primary); color: var(--primary-foreground); }
.outline { border: 1px solid var(--input); color: var(--card-foreground); }
`;

export function noticePage(input: {
  address: URL | null;
  workspaceName: string | null;
  download: string | null;
}) {
  const title = escapeHtml(input.workspaceName ?? "Work System");
  const open = input.address
    ? `worksystem://open?url=${encodeURIComponent(input.address.href)}`
    : null;
  const download = input.download
    ? `<a class="outline" href="${escapeHtml(input.download)}">Download for macOS</a>`
    : "";
  const admin = input.download
    ? ""
    : "<p>Ask your workspace admin for the Work System app.</p>";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>${style}</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p class="address">${input.address ? escapeHtml(input.address.origin) : "Ask your workspace admin for a shareable address."}</p>
<p>Work System is a desktop app. Open this link in the app, or download it first.</p>
${admin}
<div class="actions">
${open ? `<a class="primary" href="${escapeHtml(open)}">Open Work System</a>` : ""}
${download}
</div>
</main>
</body>
</html>
`;
}

// Browsers get this page instead of the product screens (02 A-57, A-59). The
// desktop app renders its bundled screens and only calls the API, so every
// other path that a browser can open lands here. Installer downloads and
// update metadata under /downloads stay available (R-01, R-04).
export function appNotice<E extends Env>(
  root: string,
  source: NoticeSource<E>,
) {
  const app = new Hono<E>();
  app.use("/downloads/*", serveStatic({ root }));
  app.all("/downloads/*", (c) => c.notFound());
  app.get("*", async (c) => {
    const [workspaceName, published] = await Promise.all([
      source.workspaceName(),
      source.installerPublished(),
    ]);
    const download = published
      ? installerPath
      : (source.downloadUrl?.href ?? null);
    return c.html(
      noticePage({ address: source.address(c), workspaceName, download }),
      200,
      {
        "cache-control": "no-store",
        // Invite and reset addresses carry tokens.
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    );
  });
  return app;
}
