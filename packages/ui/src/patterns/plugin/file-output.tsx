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
import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

export type FileOutputProps = {
  source: string;
  destination: string;
  project: boolean;
  editor?: string;
  onClose: () => void;
  onDownload?: (name: string) => void;
  onSave: (value: string) => Promise<boolean>;
  onGetEditor?: () => void;
};

export function FileOutputDialog(p: FileOutputProps) {
  const [path, setPath] = useState(p.destination);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [missing, setMissing] = useState(false);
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
      if (download && p.onDownload) p.onDownload(path);
      else if (!(await p.onSave(path))) setMissing(true);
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
          <DialogTitle>
            {p.editor ? `Open in ${p.editor}?` : "Export file"}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {p.editor
              ? `${p.editor} will open ${p.source} on this Mac. Edits will apply to the same project file.`
              : `Save a separate file from ${p.source}.`}
          </DialogDescription>
        </DialogHeader>
        {(!p.editor || missing || error) && (
          <DialogBody>
            {!p.editor && (
              <Field data-invalid={!!error}>
                <FieldLabel htmlFor={id}>
                  {p.project ? "Project path" : "File name"}
                </FieldLabel>
                <Input
                  id={id}
                  value={path}
                  aria-describedby={id + "-help"}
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
                <FieldDescription id={id + "-help"}>
                  {p.project
                    ? "Relative to the project folder. Existing files are never replaced."
                    : "This file will go to your device’s downloads."}
                </FieldDescription>
              </Field>
            )}
            {missing && (
              <p className="text-sm">
                {p.editor} isn’t installed on this Mac. Install it, then try
                again.
              </p>
            )}
            {error && <FieldError role="alert">{error}</FieldError>}
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={saving}>
            Cancel
          </Button>
          {p.editor && missing && p.onGetEditor && (
            <Button variant="outline" onClick={p.onGetEditor}>
              <ExternalLinkIcon />
              Get {p.editor}
            </Button>
          )}
          {!p.editor && p.onDownload && (
            <Button
              variant={p.project ? "outline" : "default"}
              onClick={() => void run(true)}
              disabled={saving || !path.trim()}
            >
              <DownloadIcon />
              Download
            </Button>
          )}
          {(p.project || p.editor) && (
            <Button
              onClick={() => void run()}
              disabled={saving || !path.trim()}
            >
              {saving && <Spinner />}
              {p.editor ? (missing ? "Try again" : "Open") : "Save to project"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
