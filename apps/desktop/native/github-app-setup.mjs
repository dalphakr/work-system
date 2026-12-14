import { randomBytes } from "node:crypto";

const routes = new Map([
  ["/api/commands/projects.github.beginApp", "create-app"],
  ["/api/commands/projects.github.beginInstallation", "install"],
]);

export const setupPath = "/__desktop/github-app/";

function destination(kind, result) {
  if (typeof result?.url !== "string") return false;
  const url = new URL(result.url);
  const state = url.searchParams.get("state");
  if (
    result.url !== url.href ||
    url.origin !== "https://github.com" ||
    url.username ||
    url.password ||
    url.hash ||
    !state ||
    !/^[A-Za-z0-9_-]{43}$/.test(state) ||
    url.search !== `?state=${state}`
  )
    return false;
  if (kind === "create-app")
    return (
      (url.pathname === "/settings/apps/new" ||
        /^\/organizations\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/settings\/apps\/new$/.test(
          url.pathname,
        )) &&
      typeof result.manifest === "string" &&
      result.manifest.length > 0
    );
  return (
    kind === "install" &&
    result.state === state &&
    /^\/apps\/[A-Za-z0-9_-]+\/installations\/new$/.test(url.pathname)
  );
}

function escapeAttribute(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Each gateway belongs to one workspace registration. The system browser receives
// only a one-use ticket; the manifest and Work System cookie never enter that URL.
export class GitHubAppSetup {
  #pending;
  #launch;
  #generation = 0;

  observer(path, cookie) {
    const kind = routes.get(path);
    if (!kind || !cookie) return;
    // Only the most recently started settings action may hand off a response.
    this.clear();
    const generation = this.#generation;
    return (result) => {
      if (generation === this.#generation && destination(kind, result))
        this.#pending = { kind, cookie, result, until: Date.now() + 60000 };
    };
  }

  clear() {
    this.#generation++;
    this.#pending = undefined;
    this.#launch = undefined;
  }

  claim(kind, address, cookie) {
    const row = this.#pending;
    if (
      !row ||
      row.kind !== kind ||
      row.result.url !== address ||
      row.until <= Date.now() ||
      row.cookie !== cookie
    )
      throw Error("Restart GitHub App setup from workspace settings.");
    this.#pending = undefined;
    const ticket = randomBytes(32).toString("hex");
    this.#launch = {
      ticket,
      until: Date.now() + 60000,
      kind,
      result: row.result,
    };
    return ticket;
  }

  respond(req, res, url) {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    if (req.method !== "GET") return res.writeHead(405, { allow: "GET" }).end();
    const launch = this.#launch;
    if (
      !launch ||
      launch.until <= Date.now() ||
      url.search ||
      url.pathname !== setupPath + launch.ticket
    )
      return res.writeHead(404).end();
    this.#launch = undefined;
    if (launch.kind === "install")
      return res.writeHead(303, { location: launch.result.url }).end();
    const nonce = randomBytes(16).toString("base64");
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action https://github.com; script-src 'nonce-${nonce}'`,
    });
    res.end(
      `<!doctype html><html lang="en"><meta charset="utf-8"><title>Create GitHub App</title><form method="post" action="${escapeAttribute(launch.result.url)}"><input type="hidden" name="manifest" value="${escapeAttribute(launch.result.manifest)}"><button>Continue to GitHub</button></form><script nonce="${nonce}">document.forms[0].submit()</script></html>`,
    );
  }
}
