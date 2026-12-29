import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import { Dialog, DialogTrigger } from "@work-system/ui/components/ui/dialog";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import {
  DataChangesPicker,
  type DataChangesPickerProps,
} from "@work-system/ui/patterns/structured-data/data-changes-picker";
import { FileIcon, GitCommitHorizontalIcon } from "lucide-react";
import { useId, useState } from "react";
import { TabletForm } from "./tablet-review";

type Props = {
  subtitle: string;
  update: boolean;
  privatePull: boolean;
  sendToChannel: boolean;
  draft: boolean;
  onDraft?: (value: boolean) => void;
  body: string;
  onBody: (body: string) => void;
  files: string[];
  selected: string[];
  onFiles: (paths: string[]) => void;
  data: Omit<DataChangesPickerProps, "client">;
  unpushed: number;
  pending: boolean;
  canSubmit: boolean;
  onSubmit: () => void;
  error?: string;
};

export function TabletPublication(props: Props) {
  const textId = useId();
  const [open, setOpen] = useState(false);
  const heading = props.update ? "Update pull request" : "Create pull request";
  const { files, selected, onFiles, unpushed, data } = props;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!props.pending) setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 self-end"
            disabled={props.pending}
          />
        }
      >
        {heading}
      </DialogTrigger>
      <TabletForm
        title={heading}
        subtitle={props.subtitle}
        submitLabel={heading}
        enabled={props.canSubmit}
        pending={props.pending}
        onSubmit={props.onSubmit}
        error={props.error}
      >
        {props.privatePull && (
          <p className="font-medium">Private pull request</p>
        )}
        {props.sendToChannel && <p>Send to channel</p>}
        <div inert={props.pending}>
          <p className="pb-2 font-medium">Changes</p>
          {unpushed > 0 && (
            <p className="flex items-center gap-2 py-2 text-muted-foreground">
              <GitCommitHorizontalIcon className="size-4" />
              {unpushed} unpushed {unpushed === 1 ? "commit" : "commits"} on
              this iPad
            </p>
          )}
          {files.map((path, index) => (
            <label
              data-slot="change-path"
              key={path}
              htmlFor={`${textId}-file-${index}`}
            >
              <Checkbox
                id={`${textId}-file-${index}`}
                aria-label={path}
                checked={selected.includes(path)}
                onCheckedChange={(v) =>
                  onFiles(
                    v
                      ? [...selected, path]
                      : selected.filter((item) => item !== path),
                  )
                }
              />
              <FileIcon className="size-4 shrink-0" />
              {path}
            </label>
          ))}
          {!!data.targets.length && (
            <DataChangesPicker client="desktop" {...data} />
          )}
        </div>
        {props.onDraft && (
          <label>
            Pull request status
            <select
              value={props.draft ? "draft" : "ready"}
              disabled={props.pending}
              onChange={(e) =>
                props.onDraft?.(e.currentTarget.value === "draft")
              }
            >
              <option value="draft">Draft</option>
              <option value="ready">Ready for review</option>
            </select>
          </label>
        )}
        <label htmlFor={textId}>
          {props.update ? "Commit message" : "Description"}
          <Textarea
            id={textId}
            rows={3}
            value={props.body}
            disabled={props.pending}
            placeholder={
              props.update
                ? "Describe the file changes"
                : "Summarize the changes"
            }
            onChange={(e) => props.onBody(e.currentTarget.value)}
          />
        </label>
      </TabletForm>
    </Dialog>
  );
}
