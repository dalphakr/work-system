import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type ComponentProps, useId } from "react";

export { relativeTime } from "@work-system/ui/lib/date-time";

/** A read-only address with Copy at its end, such as a local network address. */
export function SettingsCopyField({
  label,
  showLabel = false,
  value,
  onCopy,
  copied = false,
  copyFailed = false,
}: {
  /** Names the field and its Copy button for screen readers. */
  label: string;
  /** Shows the label above the field, where two fields would read alike. */
  showLabel?: boolean;
  value: string;
  onCopy?: () => void;
  /** Just copied: the button reads Copied. */
  copied?: boolean;
  copyFailed?: boolean;
}) {
  const inputId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      {showLabel && (
        <FieldLabel
          htmlFor={inputId}
          className="font-normal text-muted-foreground"
        >
          {label}
        </FieldLabel>
      )}
      <InputGroup>
        <InputGroupInput
          id={inputId}
          readOnly
          aria-label={showLabel ? undefined : label}
          value={value}
          onFocus={(event) => event.target.select()}
        />
        {onCopy && (
          <InputGroupAddon align="inline-end">
            <InputGroupButton aria-label={`Copy ${label}`} onClick={onCopy}>
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? "Copied" : "Copy"}
            </InputGroupButton>
          </InputGroupAddon>
        )}
      </InputGroup>
      {copyFailed && (
        <FieldError>
          Couldn't copy the address. Select it and copy it.
        </FieldError>
      )}
    </div>
  );
}

export interface SettingsTextFieldProps {
  label: string;
  description?: string;
  /** Saved value. Save turns on when the draft differs from it. */
  value: string;
  draft: string;
  onDraftChange?: (draft: string) => void;
  onSave?: () => void;
  saving?: boolean;
  error?: string;
  inputProps?: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "id">;
}

/** A text setting saved with Save. Select and Switch settings save as soon as they change. */
export function SettingsTextField({
  label,
  description,
  value,
  draft,
  onDraftChange,
  onSave,
  saving = false,
  error,
  inputProps,
}: SettingsTextFieldProps) {
  const id = useId();
  const changed = draft.trim() !== value && draft.trim().length > 0;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !saving) onSave?.();
      }}
    >
      <Field data-invalid={error ? true : undefined} className="max-w-sm">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Input
          id={id}
          aria-invalid={error ? true : undefined}
          disabled={saving}
          value={draft}
          onChange={(event) => onDraftChange?.(event.target.value)}
          {...inputProps}
        />
        {description && <FieldDescription>{description}</FieldDescription>}
        {error && <FieldError>{error}</FieldError>}
      </Field>
      <Button
        type="submit"
        size="sm"
        className="self-start"
        disabled={!changed || saving}
      >
        {saving && <Spinner />}
        Save
      </Button>
    </form>
  );
}
