const desktopProxyPath = "/__desktop/plugin-proxy.html";

export function loadSandboxProxy(
  frame: HTMLIFrameElement,
  inlineProxy: string,
) {
  const doc = frame.ownerDocument;
  const marker = doc.head.querySelector<HTMLMetaElement>(
    'meta[name="work-system-plugin-proxy"]',
  );
  if (marker?.content === desktopProxyPath) {
    frame.removeAttribute("srcdoc");
    frame.src = new URL(desktopProxyPath, doc.location.origin).href;
  } else {
    frame.removeAttribute("src");
    frame.srcdoc = inlineProxy;
  }
}

export interface ResourcePolicy {
  /** Set by the host only for a file or preview with a linked resource. */
  fileEngine?: boolean;
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
}
function origins(domains: readonly string[] | undefined, websocket = false) {
  const allowed = new Set<string>();
  for (const domain of domains ?? []) {
    if (!domain || /[\s;'"]/.test(domain)) continue;
    const wildcard = /^https?:\/\/\*\./i.test(domain);
    try {
      const url = new URL(
        wildcard ? domain.replace("*.", "ws-wildcard.") : domain,
      );
      if (
        !["https:", "http:", ...(websocket ? ["wss:", "ws:"] : [])].includes(
          url.protocol,
        ) ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash ||
        url.hostname.includes("*")
      )
        continue;
      allowed.add(
        wildcard ? url.origin.replace("//ws-wildcard.", "//*.") : url.origin,
      );
    } catch {
      /* Ignore malformed CSP entries. */
    }
  }
  return Array.from(allowed).join(" ");
}
export function resourceCsp(
  policy: ResourcePolicy,
  mediaOrigins: readonly string[] = [],
  embedOrigin?: string,
  // Any https page may load in a frame. The host decides this, never a manifest.
  framePages = false,
) {
  const resources = origins(policy.resourceDomains);
  const media = origins(mediaOrigins);
  const bootstrap = origins(embedOrigin ? [embedOrigin] : []);
  // about: lets a guest draw its own sandboxed srcdoc frame, such as a
  // Markdown `{% html %}` block (06 FM-02). It inherits this policy.
  const frames = [
    "about:",
    framePages && "https:",
    origins(policy.frameDomains),
    bootstrap && bootstrap + "/plugin-embed.html",
  ]
    .filter(Boolean)
    .join(" ");
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    // 07 PB-08: getFileDownloadUrl gives the page a blob: URL it may fetch.
    `connect-src blob: ${origins(policy.connectDomains, true)}`,
    `frame-src ${frames}`,
    // Packaged engines such as GridCraft compile WebAssembly from their own bytes.
    `script-src 'unsafe-inline'${policy.fileEngine ? " 'wasm-unsafe-eval'" : ""} data: blob: ${resources}`,
    `style-src 'unsafe-inline' data: blob: ${resources}`,
    `font-src data: blob: ${resources}`,
    `img-src data: blob: ${resources} ${media}`,
    `media-src data: blob: ${resources} ${media}`,
  ]
    .map((part) => part.trim())
    .join("; ");
}
export function resourceDocument(
  html: string,
  policy: ResourcePolicy,
  mediaOrigins: readonly string[] = [],
  embedOrigin?: string,
  framePages = false,
) {
  const csp = resourceCsp(policy, mediaOrigins, embedOrigin, framePages)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">${html}`;
}
