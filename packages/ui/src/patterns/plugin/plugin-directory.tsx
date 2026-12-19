import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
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
import {
  CheckIcon,
  CircleAlertIcon,
  DownloadIcon,
  PuzzleIcon,
  RotateCwIcon,
  SearchIcon,
} from "lucide-react";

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
  problem?: { name?: string; message: string };
  search: string;
  category: string;
  onSearch: (term: string) => void;
  onCategory: (category: string) => void;
  onView: (name: string) => void;
  onSelect: (name: string) => void;
  onRetry: () => void;
  onClose: () => void;
};
export function PluginDirectoryDialog(p: PluginDirectoryProps) {
  const categories = Array.from(new Set(p.items.map((i) => i.category))).sort();
  const terms = p.search.toLowerCase().trim().split(/\s+/);
  const rows = p.items.filter((row) => {
    const keywords = [
      row.name,
      row.displayName,
      row.description,
      row.category,
      ...row.extensions.map((ext) => "." + ext),
    ]
      .join(" ")
      .toLowerCase();
    return (
      (!p.category || row.category === p.category) &&
      terms.every((word) => keywords.includes(word))
    );
  });
  const all = "All categories";
  const installed = new Map(p.installed.map((item) => [item.name, item]));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) p.onClose();
      }}
    >
      <DialogContent
        className="h-180 max-h-11/12 overflow-hidden sm:max-w-2xl"
        data-slot="plugin-directory"
      >
        <DialogHeader>
          <DialogTitle>Browse plugins</DialogTitle>
          <DialogDescription>
            From dalphakr/work-system-plugin. Review each plugin before adding
            it to your workspace.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0 flex-1 gap-3">
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <InputGroup className="min-w-40 flex-1">
              <InputGroupInput
                placeholder="Search plugins or file types"
                aria-label="Search plugins or file types"
                value={p.search}
                onChange={(e) => p.onSearch(e.target.value)}
              />
              <InputGroupAddon>
                <SearchIcon aria-hidden />
              </InputGroupAddon>
            </InputGroup>
            <Select
              value={p.category || all}
              onValueChange={(v) => p.onCategory(v === all ? "" : (v ?? ""))}
            >
              <SelectTrigger aria-label="Category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[all, ...categories].map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {p.error ? (
            <div role="alert" className="flex flex-col items-start gap-2 py-4">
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
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="flex gap-3">
                  <Skeleton className="size-10" />
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-4 w-28" />
                    <Skeleton className="h-3 w-48" />
                  </div>
                </div>
              ))}
            </div>
          ) : rows.length ? (
            <ul
              className="min-h-0 divide-y overflow-y-auto overscroll-contain border-t"
              aria-label="Plugins"
            >
              {rows.map((row) => {
                const local = installed.get(row.name);
                const waiting = p.pending === row.name;
                const exact = row.extensions.find(
                  (ext) => terms.includes(ext) || terms.includes("." + ext),
                );
                const visibleTypes = exact
                  ? [exact]
                  : (row.editable ?? row.extensions);
                const support = !row.editable
                  ? ""
                  : exact && row.conditional?.includes(exact)
                    ? "Conditional editing"
                    : exact && !row.editable.includes(exact)
                      ? "Read only"
                      : "Edit";
                const error =
                  p.problem?.name === row.name ? p.problem.message : undefined;
                return (
                  <li key={row.name} className="@container/plugin">
                    <div className="flex flex-wrap items-start gap-x-2 gap-y-2 py-4 pr-1 @sm/plugin:flex-nowrap @sm/plugin:gap-x-3">
                      {row.icon ? (
                        <img
                          alt=""
                          className="size-10 shrink-0 object-contain"
                          src={row.icon}
                        />
                      ) : (
                        <PuzzleIcon
                          aria-hidden
                          className="m-2 size-6 text-muted-foreground"
                        />
                      )}
                      <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm wrap-anywhere">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <span className="font-medium">{row.displayName}</span>
                          <span className="text-xs text-muted-foreground">
                            v{row.version}
                          </span>
                        </div>
                        <p className="text-muted-foreground">
                          {row.description}
                        </p>
                        <p
                          className="text-xs leading-5 text-muted-foreground"
                          title={row.extensions.join(", ")}
                        >
                          {support && support + " "}
                          {visibleTypes.map((ext) => "." + ext).join(", ")} ·{" "}
                          {(row.size / 1024 / 1024).toFixed(1)} MB
                        </p>
                        {local && (
                          <p className="flex items-center gap-1 text-xs text-muted-foreground">
                            <CheckIcon className="size-3" />
                            {local.status === "disabled"
                              ? "Disabled"
                              : "Installed"}{" "}
                            · v{local.version}
                          </p>
                        )}
                        {error && (
                          <p
                            role="alert"
                            className="mt-1 text-sm text-destructive"
                          >
                            {error}
                          </p>
                        )}
                      </div>
                      <div className="shrink-0 basis-full pl-12 @sm/plugin:basis-auto @sm/plugin:self-center @sm/plugin:pl-0">
                        {local ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={!!p.pending}
                            onClick={() => p.onView(row.name)}
                            aria-label={"Details for " + row.displayName}
                          >
                            Details
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={"Install " + row.displayName}
                            disabled={!!p.pending}
                            onClick={() => p.onSelect(row.name)}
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
            </ul>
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
                  }}
                >
                  Clear filters
                </Button>
              )}
            </div>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
