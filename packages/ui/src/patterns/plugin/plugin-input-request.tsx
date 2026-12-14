import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  Item,
  ItemContent,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { cn } from "@work-system/ui/lib/utils";
import { useId } from "react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

/** One option of a choice. With an image it shows in a list with its picture (PB-09). */
export type PluginInputOption = {
  value: string;
  label: string;
  description?: string;
  imageSrc?: string;
};

/** A field the host made from the request's JSON schema (PB-09). */
export type PluginInputField = {
  key: string;
  label: string;
  description?: string;
  /** The schema lists the field as required. The label ends with `*`. */
  required?: boolean;
  /**
   * Why the value can't be sent, shown under the field, such as
   * `This field is required.`, `Enter a valid number.` or the server's sentence.
   */
  error?: string;
} & (
  | { kind: "text"; value: string }
  | { kind: "number"; value: string }
  | { kind: "boolean"; value: boolean }
  | {
      kind: "choice";
      options: readonly PluginInputOption[];
      value: string | null;
    }
);

export type PluginInputValue = string | boolean | null;

export type PluginInputRequestProps = {
  plugin: PluginIdentity;
  /** The request's message, shown as the title. */
  message: string;
  fields: readonly PluginInputField[];
  onValueChange?: (key: string, value: PluginInputValue) => void;
  /** Returns the values with `accept`. */
  onContinue?: () => void;
  /** Returns `decline`. */
  onCancel?: () => void;
};

/**
 * A plugin's request for input while its tool runs (07 PB-09), as a Dialog over
 * the view that made the call. Closing it or Esc returns `cancel`.
 */
export function PluginInputRequestDialog({
  open,
  onOpenChange,
  plugin,
  message,
  fields,
  onValueChange,
  onContinue,
  onCancel,
}: PluginInputRequestProps & {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="plugin-input-request-dialog"
        className="sm:max-w-120"
      >
        <DialogHeader>
          <RequestedBy plugin={plugin} />
          <DialogTitle>{message}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <PluginInputFields fields={fields} onValueChange={onValueChange} />
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onContinue}>Continue</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The same request when the Agent's call made it, in the place of the approval
 * card under the Agent reply (04 5-2).
 */
export function PluginInputRequestCard({
  plugin,
  message,
  fields,
  onValueChange,
  onContinue,
  onCancel,
  className,
}: PluginInputRequestProps & { className?: string }) {
  return (
    <Item
      data-slot="plugin-input-request-card"
      variant="outline"
      className={cn("items-stretch gap-3 text-foreground", className)}
    >
      <ItemContent className="gap-3">
        <div className="flex flex-col gap-1">
          <RequestedBy plugin={plugin} />
          <ItemTitle>{message}</ItemTitle>
        </div>
        <PluginInputFields fields={fields} onValueChange={onValueChange} />
      </ItemContent>
      <ItemFooter className="justify-end">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button onClick={onContinue}>Continue</Button>
      </ItemFooter>
    </Item>
  );
}

/** Who asks: the plugin's icon and display name. */
function RequestedBy({ plugin }: { plugin: PluginIdentity }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <PluginIcon icon={plugin.icon} className="size-3.5" />
      {plugin.displayName}
    </span>
  );
}

function PluginInputFields({
  fields,
  onValueChange,
}: {
  fields: readonly PluginInputField[];
  onValueChange?: (key: string, value: PluginInputValue) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-4">
      {fields.map((field) => {
        const fieldId = `${id}-${field.key}`;
        const accessible = fieldAccessibility(fieldId, field);
        const description = field.description && (
          <FieldDescription id={`${fieldId}-description`}>
            {field.description}
          </FieldDescription>
        );
        const error = field.error && (
          <FieldError id={`${fieldId}-error`}>{field.error}</FieldError>
        );
        if (field.kind === "boolean") {
          return (
            <Field
              key={field.key}
              orientation="horizontal"
              data-invalid={!!field.error}
            >
              <Checkbox
                id={fieldId}
                {...accessible}
                checked={field.value}
                onCheckedChange={(checked) =>
                  onValueChange?.(field.key, checked)
                }
              />
              <FieldContent>
                <FieldLabel htmlFor={fieldId}>
                  <FieldLabelText field={field} />
                </FieldLabel>
                {description}
                {error}
              </FieldContent>
            </Field>
          );
        }
        return (
          <Field key={field.key} data-invalid={!!field.error}>
            <FieldLabel htmlFor={fieldId} id={`${fieldId}-label`}>
              <FieldLabelText field={field} />
            </FieldLabel>
            {field.kind === "choice" ? (
              <ChoiceField
                fieldId={fieldId}
                field={field}
                accessible={accessible}
                onValueChange={(value) => onValueChange?.(field.key, value)}
              />
            ) : (
              <Input
                id={fieldId}
                {...accessible}
                inputMode={field.kind === "number" ? "decimal" : undefined}
                value={field.value}
                onChange={(event) =>
                  onValueChange?.(field.key, event.target.value)
                }
              />
            )}
            {description}
            {error}
          </Field>
        );
      })}
    </div>
  );
}

/** The label, with `*` for a required field like the Agent's input card. */
function FieldLabelText({ field }: { field: PluginInputField }) {
  return (
    <>
      {field.label}
      {field.required && (
        <span aria-hidden="true" className="text-muted-foreground">
          *
        </span>
      )}
    </>
  );
}

type FieldAccessibility = {
  "aria-describedby": string | undefined;
  "aria-invalid": boolean;
  "aria-required": boolean | undefined;
};

/** Ties the control to its description and error, and marks it required or invalid. */
function fieldAccessibility(
  fieldId: string,
  field: PluginInputField,
): FieldAccessibility {
  const describedBy = [
    field.description && `${fieldId}-description`,
    field.error && `${fieldId}-error`,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    "aria-describedby": describedBy || undefined,
    "aria-invalid": !!field.error,
    "aria-required": field.required,
  };
}

/**
 * Options with images show as a list of choice cards with their pictures,
 * the rest as a Select.
 */
function ChoiceField({
  fieldId,
  field,
  accessible,
  onValueChange,
}: {
  fieldId: string;
  field: Extract<PluginInputField, { kind: "choice" }>;
  accessible: FieldAccessibility;
  onValueChange: (value: string | null) => void;
}) {
  const withImages = field.options.some((option) => option.imageSrc);
  if (!withImages) {
    return (
      <Select
        value={field.value}
        onValueChange={(value: string | null) => onValueChange(value)}
      >
        <SelectTrigger id={fieldId} {...accessible} className="w-full">
          <SelectValue placeholder="Select an option">
            {(value: string | null) =>
              field.options.find((option) => option.value === value)?.label
            }
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {field.options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    );
  }
  return (
    <RadioGroup
      aria-labelledby={`${fieldId}-label`}
      {...accessible}
      value={field.value}
      onValueChange={(value: string) => onValueChange(value)}
      className="gap-2"
    >
      {field.options.map((option) => (
        <FieldLabel key={option.value} htmlFor={`${fieldId}-${option.value}`}>
          <Field
            orientation="horizontal"
            className="items-center text-foreground"
          >
            {option.imageSrc && (
              <ItemMedia variant="image">
                <img src={option.imageSrc} alt="" />
              </ItemMedia>
            )}
            <FieldContent>
              <FieldTitle>{option.label}</FieldTitle>
              {option.description && (
                <FieldDescription>{option.description}</FieldDescription>
              )}
            </FieldContent>
            <RadioGroupItem
              aria-invalid={
                field.error && field.value === option.value ? true : undefined
              }
              value={option.value}
              id={`${fieldId}-${option.value}`}
            />
          </Field>
        </FieldLabel>
      ))}
    </RadioGroup>
  );
}
