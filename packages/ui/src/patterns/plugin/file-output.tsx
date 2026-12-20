import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { DownloadIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

export type FileOutputProps = {
  source: string;
  destination: string;
  project: boolean;
  onClose: () => void;
  onDownload?: (name: string) => void | Promise<void>;
  onSave: (value: string) => Promise<void>;
};

export function FileOutputDialog(p: FileOutputProps) {
  const [path, setPath] = useState(p.destination);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const id = useId();
  const busy = (value: boolean) => {
    setSaving(value);
    lock.current = value;
  };
  const close = () => {
    if (!lock.current) p.onClose();
  };
  const run = async (download = false) => {
    if (lock.current) return;
    busy(true);
    try {
      if (download) await p.onDownload?.(path);
      else await p.onSave(path);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Couldn’t save the file. Try again.",
      );
    } finally {
      busy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export file</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            Save a separate file from {p.source}.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field data-invalid={!!error}>
            <FieldLabel htmlFor={id}>
              {p.project ? "Project path" : "File name"}
            </FieldLabel>
            <Input
              id={id}
              value={path}
              aria-describedby={`${id}-help`}
              aria-invalid={!!error}
              disabled={saving}
              onChange={(e) => {
                setPath(e.target.value);
                setError("");
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  path.trim()
                ) {
                  e.preventDefault();
                  void run(!p.project);
                }
              }}
            />
            <FieldDescription id={`${id}-help`}>
              {p.project
                ? "Relative to the project folder. Existing files are never replaced."
                : "This file will go to your device’s downloads."}
            </FieldDescription>
          </Field>
          {error && <FieldError role="alert">{error}</FieldError>}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={saving}>
            Cancel
          </Button>
          {p.onDownload && (
            <Button
              variant={p.project ? "outline" : "default"}
              onClick={() => void run(true)}
              disabled={saving || !path.trim()}
            >
              <DownloadIcon />
              Download
            </Button>
          )}
          {p.project && (
            <Button
              onClick={() => void run()}
              disabled={saving || !path.trim()}
            >
              {saving && <Spinner />}
              Save to project
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
