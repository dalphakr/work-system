import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { CheckIcon, CopyIcon } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";

export { relativeTime } from "@work-system/ui/lib/date-time";

export interface AddressCopyProps {
  onCopy?: (address: string) => void;
  copied?: string;
  copyFailed?: string;
}

export function addressCopyProps(
  value: string | null,
  { onCopy, copied, copyFailed }: AddressCopyProps,
) {
  return {
    value,
    onCopy: value && onCopy ? () => onCopy(value) : undefined,
    copied: copied === value,
    copyFailed: copyFailed === value,
  };
}

/** WebKit can deliver wheel and line-boundary keys without moving read-only text. */
export function useReadOnlyTextInput(value: string | null) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const field = input.current;
    if (!field || !value) return;
    const scroll = (event: WheelEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        Math.abs(event.deltaX) <= Math.abs(event.deltaY)
      )
        return;
      const limit = field.scrollWidth - field.clientWidth;
      if (limit <= 0) return;
      const scale =
        event.deltaMode === event.DOM_DELTA_PAGE
          ? field.clientWidth
          : event.deltaMode === event.DOM_DELTA_LINE
            ? Number.parseFloat(getComputedStyle(field).lineHeight)
            : 1;
      const left = field.scrollLeft;
      field.scrollLeft = Math.max(
        0,
        Math.min(limit, left + event.deltaX * scale),
      );
      if (field.scrollLeft !== left) event.preventDefault();
    };
    const moveToEdge = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        !event.metaKey ||
        (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
      )
        return;
      const { selectionStart, selectionEnd, selectionDirection } = field;
      if (selectionStart === null || selectionEnd === null) return;
      event.preventDefault();
      const end = event.key === "ArrowRight";
      const edge = end ? field.value.length : 0;
      // Shift moves only the active end, even after reversing direction.
      const anchor = event.shiftKey
        ? selectionDirection === "backward"
          ? selectionEnd
          : selectionStart
        : edge;
      field.setSelectionRange(
        Math.min(anchor, edge),
        Math.max(anchor, edge),
        end ? "forward" : "backward",
      );
      field.scrollLeft = end ? field.scrollWidth - field.clientWidth : 0;
    };
    // React's delegated wheel listener is passive. Cancel only a handled pan
    // so browsers with native wheel scrolling don't apply the delta twice.
    field.addEventListener("wheel", scroll, { passive: false });
    field.addEventListener("keydown", moveToEdge);
    return () => {
      field.removeEventListener("wheel", scroll);
      field.removeEventListener("keydown", moveToEdge);
    };
  }, [value]);
  return input;
}

/** A read-only address with Copy at its end, such as a local network address. */
export function SettingsCopyField({
  label,
  showLabel = false,
  status,
  compactLabel = false,
  value,
  onCopy,
  copyDisabled,
  copied = false,
  copyFailed = false,
}: {
  /** Names the field and its Copy button for screen readers. */
  label: string;
  /** Shows the label above the field, where two fields would read alike. */
  showLabel?: boolean;
  status?: ReactNode;
  /** Match the label spacing under the GitHub App name. */
  compactLabel?: boolean;
  /** An unavailable address shows just the label and status. */
  value: string | null;
  onCopy?: () => void;
  copyDisabled?: boolean;
  copied?: boolean;
  copyFailed?: boolean;
}) {
  const inputId = useId();
  const input = useReadOnlyTextInput(value);
  const button = useRef<HTMLButtonElement>(null);
  const statusId = showLabel && status ? `${inputId}-status` : undefined;
  const errorId = copyFailed ? `${inputId}-error` : undefined;
  useEffect(() => {
    if (copyFailed && button.current === document.activeElement) {
      input.current?.focus();
    }
  }, [copyFailed]);
  return (
    <div
      className={`flex min-w-0 flex-col ${compactLabel ? "gap-1.5" : "gap-2"}`}
    >
      {showLabel && (
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          {value === null ? (
            <FieldTitle>{label}</FieldTitle>
          ) : (
            <FieldLabel className="leading-5" htmlFor={inputId}>
              {label}
            </FieldLabel>
          )}
          {status && (
            <span
              id={statusId}
              className="flex items-center gap-1 text-xs text-muted-foreground"
            >
              {status}
            </span>
          )}
        </div>
      )}
      {value !== null && (
        <InputGroup>
          <InputGroupInput
            ref={input}
            id={inputId}
            type="text"
            spellCheck={false}
            className="h-6 py-0.5 font-sans text-sm leading-5 font-normal text-foreground"
            readOnly
            aria-label={showLabel ? undefined : label}
            aria-describedby={
              [statusId, errorId].filter(Boolean).join(" ") || undefined
            }
            value={value}
            onFocus={(event) => event.currentTarget.select()}
          />
          {onCopy && (
            <InputGroupAddon align="inline-end" className="py-0">
              <Tooltip>
                <TooltipTrigger
                  closeOnClick={false}
                  render={
                    <InputGroupButton
                      ref={button}
                      size="icon-xs"
                      aria-label={copied ? "Copied" : `Copy ${label}`}
                      disabled={copyDisabled}
                      onMouseDown={(event) => {
                        // Blurring a scrolled text input resets it to the start.
                        if (input.current === document.activeElement)
                          event.preventDefault();
                      }}
                      onClick={onCopy}
                    />
                  }
                >
                  {copied ? (
                    <CheckIcon className="size-3.5 text-success-foreground" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                </TooltipTrigger>
                <TooltipContent side="top" align="end" sideOffset={4}>
                  {copied ? "Copied" : "Copy"}
                </TooltipContent>
              </Tooltip>
            </InputGroupAddon>
          )}
        </InputGroup>
      )}
      {copyFailed && (
        <FieldError id={errorId}>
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
