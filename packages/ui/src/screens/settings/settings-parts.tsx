import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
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
    <div className="flex min-w-0 flex-col gap-2">
      {showLabel && <FieldLabel htmlFor={inputId}>{label}</FieldLabel>}
      <div className="flex flex-wrap items-center gap-2">
        <textarea
          id={inputId}
          rows={1}
          className="field-sizing-content min-w-0 grow basis-40 resize-none bg-transparent font-mono text-sm wrap-anywhere"
          readOnly
          aria-label={showLabel ? undefined : label}
          value={value}
          onFocus={(event) => event.target.select()}
        />
        {onCopy && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Copy ${label}`}
            onClick={onCopy}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? "Copied" : "Copy"}
          </Button>
        )}
      </div>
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
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !saving) onSave?.();
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={id}
            className="grow basis-40"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            disabled={saving}
            value={draft}
            onChange={(event) => onDraftChange?.(event.target.value)}
            {...inputProps}
          />
          <Button type="submit" variant="outline" disabled={!changed || saving}>
            {saving && <Spinner />}
            Save
          </Button>
        </div>
        {description && <FieldDescription>{description}</FieldDescription>}
        {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
      </Field>
    </form>
  );
}
