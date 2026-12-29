import { createHash } from "node:crypto";
import { type Context, type Env, Hono } from "hono";

const officialDownload =
  "https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg";

type NoticeSource<E extends Env> = {
  // The public address of the request, which the app opens through worksystem://.
  address(c: Context<E>): URL | null;
  workspaceName(): Promise<string | null>;
  downloadUrl?: string;
};

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Browsers never send URL fragments to the server. Preserve the server's
// chosen share origin and path, and append only a client location or a file
// position. This code is constant, covered by the CSP hash and never auto-opens.
const retainPosition = String.raw`(() => {
  const link = document.querySelector("a.primary");
  const base = link.href;
  const target = new URL(new URL(base).searchParams.get("url"));
  const sync = () => {
    const fragment = location.hash;
    const route = target.pathname === "/" && /^#\/[a-z][\w-]*(?:\/[^/]*)?$/i.test(fragment);
    const file = /^\/projects\/[^/]+\/files\//.test(target.pathname)
      && /^#(?:L[1-9]\d*(?:-L[1-9]\d*)?|page=[1-9]\d*)$/.test(fragment);
    link.href = base + (route || file ? encodeURIComponent(fragment) : "");
  };
  sync();
  window.addEventListener("hashchange", sync);
})();`;
const positionHash = createHash("sha256")
  .update(retainPosition)
  .digest("base64");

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

function noticePage(input: {
  address: URL | null;
  workspaceName: string | null;
  download: string;
}) {
  const title = escapeHtml(input.workspaceName ?? "Work System");
  const position =
    input.address &&
    !input.address.hash &&
    (input.address.pathname === "/" ||
      input.address.pathname.startsWith("/projects/"));
  const open = input.address
    ? `worksystem://open?url=${encodeURIComponent(input.address.href)}`
    : null;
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
<p>Open this link in Work System on your Mac or iPad.</p>
<div class="actions">
${open ? `<a class="primary" href="${escapeHtml(open)}">Open Work System</a>` : ""}
<a class="outline" href="${escapeHtml(input.download)}">Download for macOS</a>
</div>
</main>
${position ? `<script>${retainPosition}</script>` : ""}
</body>
</html>
`;
}

// Browsers get this page instead of the product screens (02 A-57, A-59).
export function appNotice<E extends Env>(source: NoticeSource<E>) {
  const app = new Hono<E>();
  const configured = URL.parse(source.downloadUrl ?? "");
  app.all("/downloads/*", (c) => c.notFound());
  app.get("*", async (c) => {
    const address = source.address(c);
    const download =
      configured?.protocol === "https:" &&
      !configured.username &&
      !configured.password &&
      configured.host !== (address ?? new URL(c.req.url)).host
        ? configured.href
        : officialDownload;
    const workspaceName = await source.workspaceName();
    return c.html(noticePage({ address, workspaceName, download }), 200, {
      "cache-control": "no-store",
      // Invite and reset addresses carry tokens.
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; script-src 'sha256-${positionHash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    });
  });
  return app;
}
