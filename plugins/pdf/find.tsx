import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { textRuns } from "./page-content";

export type Match = { page: number; start: number; end: number };
type Results = { matches: Match[]; index: number };

async function search(
  doc: PDFDocumentProxy,
  query: string,
  signal: AbortSignal,
) {
  const matches: Match[] = [];
  const needle = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(needle, "giu");
  for (let page = 1; page <= doc.numPages; page++) {
    signal.throwIfAborted();
    const runs = await textRuns(await doc.getPage(page));
    const source = runs
      .map((run) => run.str.normalize() + (run.hasEOL ? "\n" : ""))
      .join("");
    for (const hit of source.matchAll(pattern)) {
      matches.push({ page, start: hit.index, end: hit.index + hit[0].length });
    }
    if (page % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return matches;
}

function FindIcon({ name }: { name: "search" | "up" | "down" | "close" }) {
  return (
    <svg
      aria-hidden="true"
      className="size-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === "search" && (
        <>
          <circle cx="10.5" cy="10.5" r="7.5" />
          <path d="M16 16l5 5" />
        </>
      )}
      {name === "up" && <path d="M12 20V4m-7 7 7-7 7 7" />}
      {name === "down" && <path d="M12 4v16m-7-7 7 7 7-7" />}
      {name === "close" && <path d="M6 6l12 12M6 18 18 6" />}
    </svg>
  );
}

export function Find({
  doc,
  show,
  reset,
  open,
  setOpen,
}: {
  doc: PDFDocumentProxy;
  show: (match: Match) => void;
  reset: () => void;
  open: boolean;
  setOpen: (value: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<Results>();
  const [status, setStatus] = useState("");
  const request = useRef<AbortController>(undefined);

  function selectQuery() {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (open) selectQuery();
    else if (wasOpen.current) clearSearch();
    wasOpen.current = open;
  }, [open]);

  function invalidate() {
    if (!request.current && !result && !status) return;
    request.current?.abort();
    request.current = undefined;
    reset();
    setResult(undefined);
    setStatus("");
  }

  function clearSearch() {
    invalidate();
    const selection = window.getSelection();
    if (selection?.anchorNode?.parentElement?.closest("[data-pdf-page]"))
      selection.removeAllRanges();
    document
      .querySelector<HTMLElement>('[aria-label="PDF pages"]')
      ?.focus({ preventScroll: true });
  }

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      (event.target instanceof Element && event.target.closest("[role=menu]"))
    )
      return;
    if (open && event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    if (event.code === "KeyF") {
      event.preventDefault();
      if (open) selectQuery();
      else setOpen(true);
    } else if (open && event.code === "KeyG") {
      event.preventDefault();
      void find(event.shiftKey);
    }
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => shortcut(event);
    document.addEventListener("keydown", handle);
    return () => {
      document.removeEventListener("keydown", handle);
      request.current?.abort();
    };
  }, []);

  async function find(backwards: boolean) {
    // Let the input own the composition and read the text only on search.
    const needle = input.current?.value.trim().normalize();
    if (!needle) return;
    if (result?.matches.length) {
      const { matches, index } = result;
      const next =
        (index + (backwards ? -1 : 1) + matches.length) % matches.length;
      setResult({ matches, index: next });
      const match = matches[next];
      if (match) show(match);
      return;
    }
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus("Searching…");
    try {
      const matches = await search(doc, needle, controller.signal);
      if (controller.signal.aborted) return;
      const index = backwards ? matches.length - 1 : 0;
      setStatus(matches.length ? "" : "No results");
      setResult({ matches, index });
      const match = matches[index];
      if (match) show(match);
    } catch {
      if (!controller.signal.aborted) setStatus("Search failed");
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  }

  const noResults = result?.matches.length === 0;
  const invalid = noResults || status === "Search failed";
  const label = result?.matches.length
    ? `${result.index + 1}/${result.matches.length}`
    : status;
  return (
    <div
      hidden={!open}
      data-slot="pdf-find-row"
      className="flex h-10 shrink-0 items-center justify-end border-b border-border bg-background px-2 py-1"
    >
      <div className="@container w-full max-w-80">
        <search
          title={invalid ? status : undefined}
          className={cn(
            "flex h-8 min-w-0 items-center rounded-md border pr-1 pl-2 shadow-xs has-[input:focus]:ring-3 has-[input:focus]:ring-ring/50",
            invalid
              ? "border-destructive"
              : "border-input has-[input:focus]:border-ring",
          )}
        >
          <span className="mr-2 hidden text-muted-foreground @min-[280px]:block">
            <FindIcon name="search" />
          </span>
          {/* biome-ignore lint/a11y/useSemanticElements: Use a text field without WebKit’s native search decorations and clear action. */}
          <input
            type="text"
            role="searchbox"
            aria-label="Find in PDF"
            aria-invalid={invalid}
            aria-describedby="pdf-find-status"
            autoComplete="off"
            spellCheck={false}
            ref={input}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            onInput={invalidate}
            onKeyUp={(event) => {
              // One Enter commits the IME text on keydown and searches on release.
              if (
                event.key === "Enter" ||
                event.code === "Enter" ||
                event.code === "NumpadEnter"
              )
                void find(event.shiftKey);
            }}
          />
          <span
            id="pdf-find-status"
            aria-live="polite"
            aria-atomic="true"
            className="sr-only shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums @min-[280px]:not-sr-only @min-[280px]:ml-2"
          >
            {label}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="ml-1"
            aria-label="Previous result"
            disabled={noResults}
            onClick={() => void find(true)}
          >
            <FindIcon name="up" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="ml-0.5"
            aria-label="Next result"
            disabled={noResults}
            onClick={() => void find(false)}
          >
            <FindIcon name="down" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="ml-1"
            aria-label="Close"
            onClick={() => setOpen(false)}
          >
            <FindIcon name="close" />
          </Button>
        </search>
      </div>
    </div>
  );
}
