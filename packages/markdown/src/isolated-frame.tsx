import { Button } from "@work-system/ui/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { ExternalLinkIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { framePageUrl, readIframePage } from "./app-directive-syntax";
import { type MarkdownFileContext, useMarkdownFiles } from "./file-links";

/** A `{% html %}` block or an `{% iframe %}` tag shown in an isolated frame (11, 06 FM-02). */
export type IsolatedFrame =
  | { kind: "html"; html: string }
  | { kind: "iframe"; src: string; height?: number };

const htmlBlock = /^\{%\s*html\s*%\}([\s\S]*?)\{%\s*\/html\s*%\}$/u;

function frameHeight(value: string | undefined) {
  const height = Number(value?.replace(/px$/u, ""));
  return Number.isInteger(height) && height >= 40 && height <= 2000
    ? height
    : undefined;
}

export function readIsolatedFrame(raw: string): IsolatedFrame | undefined {
  const trimmed = raw.trim();
  const html = htmlBlock.exec(trimmed);
  if (html) return { kind: "html", html: (html[1] ?? "").trim() };
  const page = readIframePage(trimmed);
  if (page) return { ...page, height: frameHeight(page.height) };
}

export { framePageUrl } from "./app-directive-syntax";

/**
 * The script in a `{% html %}` block runs in an opaque origin with no network
 * access. Only inline scripts, styles and data images load.
 */
export function isolatedHtmlDocument(html: string) {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer">${html}`;
}

// An external page runs in an opaque origin and gets no referrer (P-303).
const pageSandbox = "allow-scripts allow-forms allow-popups";

/** An https page in a frame, for a host whose CSP allows https frames. */
export function FramedPage({
  src,
  deferred = false,
}: {
  src: string;
  deferred?: boolean;
}) {
  return (
    <iframe
      title="Embedded page"
      src={deferred ? undefined : src}
      data-ws-frame-page={deferred ? src : undefined}
      className="block size-full"
      sandbox={pageSandbox}
      referrerPolicy="no-referrer"
    />
  );
}

/** The same frame as markup, for a host that draws it inside its sandbox proxy. */
export function framedPageHtml(src: URL, deferred = false) {
  const href = src.href
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
  return `<style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style><iframe title="Embedded page" ${deferred ? "data-ws-frame-page" : "src"}="${href}" sandbox="${pageSandbox}" referrerpolicy="no-referrer"></iframe>`;
}

/** Opens the page outside the app through the host when it can (02 S-60). */
function openOutside(context: MarkdownFileContext | undefined, src: string) {
  const open = context?.onOpenUrl;
  return open
    ? (event: MouseEvent) => {
        event.preventDefault();
        open(src);
      }
    : undefined;
}

/** 06 FM-02: a page that can't show in a frame opens outside the app (02 S-60). */
export function ExternalPageCard({ src }: { src: string }) {
  const context = useMarkdownFiles();
  let host = src;
  try {
    host = new URL(src).host || src;
  } catch {
    /* Show the source as written. */
  }
  const external = /^https?:/iu.test(src);
  return (
    <Item
      variant="outline"
      size="sm"
      className="my-2"
      data-isolated-frame="card"
      render={
        external ? (
          // biome-ignore lint/a11y/useAnchorContent: Item renders the host and address inside the link.
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            onClick={openOutside(context, src)}
          />
        ) : undefined
      }
    >
      <ItemMedia variant="icon">
        <ExternalLinkIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{host}</ItemTitle>
        <ItemDescription className="break-all">{src}</ItemDescription>
      </ItemContent>
    </Item>
  );
}

/**
 * 06 FM-02: an https page in a frame, with its host and a way to open it
 * outside the app. A page that refuses to be framed still shows this row.
 */
function ExternalPageFrame({
  src,
  host,
  height,
  children,
}: {
  src: string;
  host: string;
  height?: number;
  children: ReactNode;
}) {
  const context = useMarkdownFiles();
  return (
    <figure
      className="my-2 overflow-hidden rounded-lg border"
      data-isolated-frame="page"
    >
      <div className="h-80" style={height ? { height } : undefined}>
        {children}
      </div>
      <figcaption className="flex items-center gap-2 border-t py-1 pr-1 pl-3 text-muted-foreground text-xs">
        <span className="min-w-0 flex-1 truncate" title={src}>
          {host}
        </span>
        <Button
          variant="ghost"
          size="xs"
          nativeButton={false}
          render={
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              onClick={openOutside(context, src)}
            />
          }
        >
          <ExternalLinkIcon data-icon="inline-start" />
          Open
        </Button>
      </figcaption>
    </figure>
  );
}

export function IsolatedFrameBlock({ frame }: { frame: IsolatedFrame }) {
  const context = useMarkdownFiles();
  if (frame.kind === "iframe") {
    const page = framePageUrl(frame.src);
    const rendered = page && context?.renderIsolatedFrame?.(frame);
    return page && rendered !== undefined ? (
      <ExternalPageFrame src={frame.src} host={page.host} height={frame.height}>
        {rendered}
      </ExternalPageFrame>
    ) : (
      <ExternalPageCard src={frame.src} />
    );
  }
  const rendered = context?.renderIsolatedFrame?.(frame);
  if (rendered !== undefined) return rendered;
  return (
    <iframe
      title="HTML"
      data-isolated-frame="html"
      className="my-2 block h-80 w-full rounded-lg border"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={isolatedHtmlDocument(frame.html)}
    />
  );
}
