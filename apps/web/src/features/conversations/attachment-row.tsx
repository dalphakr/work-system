import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { formatFileSize } from "@work-system/ui/patterns/files/file-format";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { Download } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { exportBlob } from "../../ipad/native.ts";
import { isIPad } from "../../ipad/platform.ts";

export function AttachmentRow({
  name,
  size,
  uploading,
  editing,
  disabled,
  open,
  download,
  children,
}: {
  name: string;
  size: number;
  uploading?: boolean;
  editing?: boolean;
  disabled?: boolean;
  open?: ComponentProps<"button">;
  download?: () => void;
  children?: ReactNode;
}) {
  const label = (
    <>
      <FileIcon path={name} className="size-4 shrink-0" />
      <span title={name} className="min-w-0 truncate">
        {name}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {formatFileSize(size)}
      </span>
    </>
  );
  return (
    <span
      contentEditable={false}
      data-slot="attachment-row"
      aria-busy={uploading || undefined}
      className={cn(
        "flex w-fit max-w-full items-center gap-1 rounded-md border px-2 py-1 text-sm aria-busy:opacity-60",
        editing && "inline-flex w-full align-middle",
      )}
    >
      {open ? (
        <button
          type="button"
          aria-label={`Open ${name}`}
          className="flex min-h-6 min-w-0 items-center gap-2 rounded-sm text-start hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          {...open}
          disabled={disabled}
        >
          {label}
        </button>
      ) : (
        <span className="flex min-h-6 min-w-0 items-center gap-2">{label}</span>
      )}
      {uploading ? (
        <span
          role="status"
          aria-label={`Uploading ${name}`}
          className="inline-flex size-8 shrink-0 items-center justify-center"
        >
          <Spinner />
        </span>
      ) : (
        download && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Download ${name}`}
            disabled={disabled}
            onClick={(event) => {
              event.stopPropagation();
              download();
            }}
          >
            <Download />
          </Button>
        )
      )}
      {children}
    </span>
  );
}

export function saveAttachment(blob: Blob, name: string) {
  if (isIPad()) {
    void exportBlob(blob, name).catch(() => {
      window.alert("Couldn’t save the file. Try again.");
    });
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  link.click();
}
