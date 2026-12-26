import { Button } from "@work-system/ui/components/ui/button";
import { DialogBody } from "@work-system/ui/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { formatFileSize } from "@work-system/ui/patterns/files/file-format";
import {
  CheckIcon,
  CircleAlertIcon,
  DownloadIcon,
  PuzzleIcon,
  RotateCwIcon,
  SearchIcon,
} from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export type DirectoryEntry = {
  name: string;
  displayName: string;
  version: string;
  description: string;
  extensions: readonly string[];
  category: string;
  size: number;
  editable?: readonly string[];
  conditional?: readonly string[];
  icon?: string;
};
export type PluginDirectoryProps = {
  items: readonly DirectoryEntry[];
  installed: readonly { name: string; version: string; status: string }[];
  loading: boolean;
  error?: string;
  pending?: string;
  directoryChanged?: boolean;
  problem?: { name?: string; message: string };
  search: string;
  category: string;
  onSearch: (term: string) => void;
  onCategory: (category: string) => void;
  onView: (name: string) => void;
  onSelect: (name: string) => void;
  onRetry: () => void;
};

function formatSupport(row: DirectoryEntry, terms: string[]) {
  if (!row.extensions.length) return row.category;
  const exact = row.extensions.find(
    (ext) => terms.includes(ext) || terms.includes(`.${ext}`),
  );
  if (exact) {
    if (row.conditional?.includes(exact))
      return `Conditional editing .${exact}`;
    if (!row.editable) return `.${exact}`;
    return (row.editable.includes(exact) ? "Edit ." : "Read only .") + exact;
  }
  const types = row.editable?.length ? row.editable : row.extensions;
  const formats = types.map((ext) => `.${ext}`).join(", ");
  if (row.editable?.length) return `Edit ${formats}`;
  if (row.editable && !row.conditional?.length) return `Read only ${formats}`;
  return formats;
}

export function PluginDirectory({
  searchRef,
  installRef,
  ...p
}: PluginDirectoryProps & {
  searchRef: RefObject<HTMLInputElement | null>;
  installRef: RefObject<HTMLButtonElement | null>;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  function resetScroll() {
    if (viewport.current) viewport.current.scrollTop = 0;
  }
  const categories = Array.from(new Set(p.items.map((i) => i.category))).sort();
  const terms = p.search.toLowerCase().trim().split(/\s+/);
  const rows = p.items.filter((row) => {
    const keywords = [
      row.name,
      row.displayName,
      row.description,
      row.category,
      ...row.extensions.map((ext) => `.${ext}`),
    ]
      .join(" ")
      .toLowerCase();
    return (
      (!p.category || row.category === p.category) &&
      terms.every((word) => keywords.includes(word))
    );
  });
  const installed = new Map(p.installed.map((item) => [item.name, item]));
  return (
    <DialogBody className="min-h-0 flex-1 gap-0 pt-4">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <InputGroup className="min-w-58 flex-1">
          <InputGroupInput
            ref={searchRef}
            className="text-sm"
            autoComplete="off"
            placeholder="Search plugins or file types"
            aria-label="Search plugins or file types"
            value={p.search}
            onChange={(e) => {
              resetScroll();
              p.onSearch(e.target.value);
            }}
          />
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
        </InputGroup>
        <Select
          value={p.category}
          onValueChange={(v) => {
            resetScroll();
            p.onCategory(v ?? "");
          }}
        >
          <SelectTrigger aria-label="Category" className="max-w-48">
            <SelectValue className="min-w-0">
              <span className="truncate">{p.category || "All categories"}</span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="">All categories</SelectItem>
            {categories.map((value) => (
              <SelectItem key={value} value={value}>
                <span className="whitespace-normal wrap-anywhere">{value}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {p.directoryChanged ? (
        <p role="status" className="mt-2 shrink-0 text-sm">
          The plugin directory changed. Select a plugin to review it again
          before adding it.
        </p>
      ) : (
        <p className="mt-2 shrink-0 text-sm text-muted-foreground">
          From dalphakr/work-system-plugin. Review each plugin before adding it
          to your workspace.
        </p>
      )}
      {p.error ? (
        <div
          role="alert"
          className="flex min-h-0 flex-col items-start gap-2 overflow-y-auto py-4 wrap-anywhere"
        >
          <div className="flex gap-2 text-sm text-destructive">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
            {p.error}
          </div>
          <Button size="sm" variant="outline" onClick={p.onRetry}>
            <RotateCwIcon data-icon="inline-start" />
            Try again
          </Button>
        </div>
      ) : p.loading ? (
        <div
          role="status"
          aria-label="Loading plugins"
          className="flex flex-col gap-4 overflow-hidden py-2"
        >
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex gap-3">
              <Skeleton className="size-10" />
              <div className="flex flex-col gap-2 pt-0.5">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-48" />
              </div>
            </div>
          ))}
        </div>
      ) : rows.length ? (
        <DirectoryList viewport={viewport}>
          {rows.map((row) => {
            const local = installed.get(row.name);
            const waiting = p.pending === row.name;
            const error =
              p.problem?.name === row.name ? p.problem.message : undefined;
            return (
              <li key={row.name} className="@container/plugin">
                <div className="flex flex-wrap items-start gap-x-2 gap-y-2 py-3 pr-1 @sm/plugin:flex-nowrap @sm/plugin:gap-x-3">
                  {row.icon ? (
                    <img
                      alt=""
                      className="size-10 shrink-0 object-contain"
                      src={row.icon}
                    />
                  ) : (
                    <PuzzleIcon
                      aria-hidden
                      className="m-2 size-6 shrink-0 text-muted-foreground"
                    />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm wrap-anywhere">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium">{row.displayName}</span>
                      <span className="text-xs text-muted-foreground">
                        v{row.version}
                      </span>
                    </div>
                    <p className="text-muted-foreground">{row.description}</p>
                    <p
                      className="text-xs leading-5 text-muted-foreground"
                      title={
                        row.extensions.length
                          ? row.extensions.join(", ")
                          : undefined
                      }
                    >
                      {formatSupport(row, terms)} · {formatFileSize(row.size)}
                    </p>
                    {local && (
                      <p className="flex items-center gap-1 text-xs text-muted-foreground">
                        {local.status === "disabled" ? (
                          "Disabled"
                        ) : (
                          <>
                            <CheckIcon className="size-3" />
                            Installed
                          </>
                        )}{" "}
                        · v{local.version}
                      </p>
                    )}
                    {error && (
                      <p role="alert" className="mt-1 text-sm text-destructive">
                        {error}
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 basis-full pl-12 @sm/plugin:basis-auto @sm/plugin:self-center @sm/plugin:pl-0">
                    {local ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!!p.pending}
                        onClick={() => p.onView(row.name)}
                        aria-label={`Details for ${row.displayName}`}
                      >
                        Details
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Install ${row.displayName}`}
                        disabled={!!p.pending}
                        onClick={(event) => {
                          installRef.current = event.currentTarget;
                          p.onSelect(row.name);
                        }}
                      >
                        {waiting ? (
                          <Spinner />
                        ) : (
                          <DownloadIcon data-icon="inline-start" />
                        )}
                        {waiting ? "Checking…" : "Install"}
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </DirectoryList>
      ) : (
        <div
          role="status"
          className="flex flex-col items-center gap-3 py-10 text-sm"
        >
          {p.items.length ? "No matching plugins" : "No plugins available"}
          {p.items.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                p.onSearch("");
                p.onCategory("");
                searchRef.current?.focus();
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      )}
    </DialogBody>
  );
}

// Observe both the available height and the rows. Filtering or wrapping text
// can change the latter without resizing the dialog.
function DirectoryList({
  viewport,
  children,
}: {
  viewport: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const frame = viewport.current;
    const rows = list.current;
    if (!frame || !rows) return;
    function measure() {
      if (frame)
        setMore(frame.scrollHeight - frame.clientHeight - frame.scrollTop > 1);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(rows);
    frame.addEventListener("scroll", measure, { passive: true });
    return () => {
      frame.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [viewport]);

  return (
    <div className="relative mt-3 flex min-h-0 flex-1 flex-col overflow-hidden border-t">
      <div
        ref={viewport}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <ul ref={list} aria-label="Plugins" className="divide-y">
          {children}
        </ul>
      </div>
      {more && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-5"
          style={{
            background:
              "linear-gradient(to top, color-mix(in srgb, var(--foreground) 9%, transparent), transparent calc(3 * var(--spacing))), linear-gradient(to top, var(--popover), transparent)",
          }}
        />
      )}
    </div>
  );
}
