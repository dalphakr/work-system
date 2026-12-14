import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { GripVerticalIcon, XIcon } from "lucide-react";
import * as React from "react";

/** A model of a workspace AI Model in the fallback order (v0.1 04, rule 12-23). */
export interface FallbackModel {
  aiModelId: string;
  /** `AIModelModel.id`. */
  modelId: string;
  alias: string;
  /** For example `OpenAI` or `Anthropic`. */
  provider: string;
}

export interface FallbackOrderDialogContentProps {
  /** The models after the default, in the order the server tries them. */
  order: ReadonlyArray<FallbackModel>;
  /** Enabled workspace models outside the order. Leave out the default model. */
  candidates: ReadonlyArray<FallbackModel>;
  onOrderChange?: (order: FallbackModel[]) => void;
  /** Saves the order with `aiModel.setWorkspaceFallbackOrder`. */
  onSave?: () => void;
  saving?: boolean;
  /** Saving failed. true shows the first sentence alone. A string replaces it with the first sentence and the reason (P-257). */
  saveFailed?: boolean | string;
}

function fallbackKey(model: FallbackModel) {
  return `${model.aiModelId}/${model.modelId}`;
}

function moved(
  order: ReadonlyArray<FallbackModel>,
  from: number,
  to: number,
): FallbackModel[] {
  const next = [...order];
  const [item] = next.splice(from, 1);
  if (item) next.splice(to, 0, item);
  return next;
}

/**
 * The workspace models the server tries when the default model can't be used
 * (v0.1 04, Fallback order Dialog, rule 12-23). Rows move by dragging their handle,
 * or with the arrow keys on the handle. Put it in a Dialog.
 */
export function FallbackOrderDialogContent({
  order,
  candidates,
  onOrderChange,
  onSave,
  saving = false,
  saveFailed = false,
}: FallbackOrderDialogContentProps) {
  const options = [...order, ...candidates];
  const shared = (model: FallbackModel) =>
    options.some(
      (other) =>
        other.alias === model.alias &&
        fallbackKey(other) !== fallbackKey(model),
    );
  const label = (model: FallbackModel) =>
    shared(model) ? `${model.alias} ${model.modelId}` : model.alias;
  const identity = (model: FallbackModel) => (
    <span className="grid min-w-0 flex-1 text-left wrap-anywhere whitespace-normal">
      <span className="font-medium">{model.alias}</span>
      {shared(model) && (
        <span className="font-mono text-xs break-all text-muted-foreground">
          {model.modelId}
        </span>
      )}
    </span>
  );
  const [draggedIndex, setDraggedIndex] = React.useState<number>();

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= order.length) return;
    onOrderChange?.(moved(order, from, to));
  };

  return (
    <DialogContent data-slot="fallback-order-dialog" className="sm:max-w-120">
      <DialogHeader>
        <DialogTitle>Fallback order</DialogTitle>
        <DialogDescription>
          If the default model can't be used, the server tries these models in
          order.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        {order.length > 0 ? (
          <ol
            aria-label="Fallback models"
            className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-lg border"
          >
            {order.map((model, index) => (
              <li
                key={fallbackKey(model)}
                data-slot="fallback-model"
                draggable
                className={cn(
                  "flex min-h-10 shrink-0 items-center gap-2 px-1 text-sm",
                  draggedIndex === index && "opacity-50",
                )}
                onDragStart={() => setDraggedIndex(index)}
                onDragEnd={() => setDraggedIndex(undefined)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => {
                  if (draggedIndex !== undefined) move(draggedIndex, index);
                  setDraggedIndex(undefined);
                }}
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move ${label(model)}`}
                  className="cursor-grab text-muted-foreground"
                  onKeyDown={(event) => {
                    if (event.key === "ArrowUp") move(index, index - 1);
                    if (event.key === "ArrowDown") move(index, index + 1);
                  }}
                >
                  <GripVerticalIcon />
                </Button>
                <span className="w-4 shrink-0 text-muted-foreground tabular-nums">
                  {index + 1}
                </span>
                {identity(model)}
                <span className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">
                  {model.provider}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${label(model)}`}
                  onClick={() =>
                    onOrderChange?.(
                      order.filter((_, position) => position !== index),
                    )
                  }
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="rounded-lg border px-3 py-6 text-center text-sm text-muted-foreground">
            No fallback models. Tasks wait until the default model is available.
          </p>
        )}
        <Select
          items={candidates.map((model) => ({
            value: fallbackKey(model),
            label: label(model),
          }))}
          value={null}
          disabled={candidates.length === 0}
          onValueChange={(value) => {
            const model = candidates.find(
              (candidate) => fallbackKey(candidate) === value,
            );
            if (model) onOrderChange?.([...order, model]);
          }}
        >
          <SelectTrigger aria-label="Add a model" className="w-full">
            <SelectValue placeholder="Add a model" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {candidates.map((model) => (
                <SelectItem key={fallbackKey(model)} value={fallbackKey(model)}>
                  {identity(model)}
                  <span className="text-muted-foreground">
                    {model.provider}
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {saveFailed && (
          <p role="alert" className="text-sm text-destructive">
            {typeof saveFailed === "string"
              ? saveFailed
              : "Couldn't save the fallback order."}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button disabled={saving} onClick={onSave}>
          {saving && <Spinner />}
          Save
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
