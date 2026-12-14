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
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import type {
  PluginInputField,
  PluginInputOption,
} from "@work-system/ui/patterns/plugin/plugin-input-request";
import { ExternalLinkIcon, XIcon } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { RequestFrame, type RequestMetadata } from "./request-frame";
import { moveCheckboxFocus, RequestOption } from "./request-questions";

export {
  type AgentQuestion,
  type AgentQuestionAnswers,
  QuestionRequestCard,
  type QuestionRequestCardProps,
} from "./request-questions";

/** Normalized requestedSchema fields. Existing plugin field definitions are accepted directly. */
export type McpInputField = Pick<
  PluginInputField,
  "key" | "label" | "description"
> & { required?: boolean } & (
    | {
        kind: "text";
        value?: string;
        isSecret?: boolean;
        minLength?: number;
        maxLength?: number;
        format?: "email" | "uri" | "date" | "date-time";
      }
    | {
        kind: "number";
        value?: number | string;
        integer?: boolean;
        minimum?: number;
        maximum?: number;
      }
    | { kind: "boolean"; value?: boolean }
    | {
        kind: "choice";
        options: readonly PluginInputOption[];
        multiSelect?: false;
        value?: string | null;
      }
    | {
        kind: "choice";
        options: readonly PluginInputOption[];
        multiSelect: true;
        value?: readonly string[];
        minItems?: number;
        maxItems?: number;
      }
  );

export type McpInputContent = Record<
  string,
  string | number | boolean | string[]
>;
type McpJson =
  | null
  | boolean
  | number
  | string
  | McpJson[]
  | { [key: string]: McpJson };
type McpDecision =
  | { action: "accept"; content: McpInputContent | null }
  | { action: "decline" | "cancel"; content: null };
export type McpInputResponse = McpDecision & { _meta: McpJson };

export type McpRequestCardProps = RequestMetadata & {
  id: string;
  serverName: string;
  serverIcon?: ReactNode;
  message: string;
  /** Only the disposition is read from the transcript. Form contents and metadata are private. */
  answeredAction?: McpInputResponse["action"];
  actionMetadata?: Partial<Record<McpInputResponse["action"], McpJson>>;
  onRespond?: (response: McpInputResponse) => void;
  className?: string;
} & (
    | {
        mode: "form" | "openai/form" | "openaiForm";
        fields: readonly McpInputField[];
      }
    | {
        mode: "url";
        url: string;
        onOpenUrl?: (url: string) => void;
        /** Optional separate completion notification from the MCP server. */
        urlCompletion?: "waiting" | "completed";
      }
  );

type FieldValue = McpInputField["value"];
type FieldResult = { value?: McpInputContent[string]; error?: string };

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function readField(field: McpInputField, raw: FieldValue): FieldResult {
  const missing = field.required ? { error: "This field is required." } : {};
  if (raw == null) return missing;
  switch (field.kind) {
    case "boolean":
      return typeof raw === "boolean"
        ? { value: raw }
        : { error: "Choose Yes or No." };
    case "number": {
      const text = String(raw).trim();
      if (!text) return missing;
      const value = Number(text);
      if (
        !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ||
        !Number.isFinite(value)
      )
        return { error: "Enter a valid number." };
      if (field.integer && !Number.isInteger(value))
        return { error: "Enter a whole number." };
      if (field.minimum !== undefined && value < field.minimum)
        return { error: `Enter ${field.minimum} or more.` };
      if (field.maximum !== undefined && value > field.maximum)
        return { error: `Enter ${field.maximum} or less.` };
      return { value };
    }
    case "text": {
      if (typeof raw !== "string" || !(field.isSecret ? raw : raw.trim()))
        return missing;
      const length = Array.from(raw).length;
      if (field.minLength !== undefined && length < field.minLength)
        return { error: `Enter at least ${field.minLength} characters.` };
      if (field.maxLength !== undefined && length > field.maxLength)
        return { error: `Use ${field.maxLength} characters or fewer.` };
      if (field.format === "email" && !/^[^\s@]+@[^\s@]+$/.test(raw))
        return { error: "Enter a valid email address." };
      if (field.format === "uri" && !URL.canParse(raw))
        return { error: "Enter an absolute URI." };
      if (field.format === "date" && !isDate(raw))
        return { error: "Use YYYY-MM-DD." };
      if (
        field.format === "date-time" &&
        (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(
          raw,
        ) ||
          !isDate(raw.slice(0, 10)) ||
          !Number.isFinite(Date.parse(raw)))
      )
        return { error: "Enter a date and time with a time zone." };
      return { value: raw };
    }
    case "choice": {
      const available = (value: string) =>
        field.options.some((option) => option.value === value);
      if (!field.multiSelect)
        return typeof raw === "string" && available(raw)
          ? { value: raw }
          : { error: "Select an available option." };
      if (!Array.isArray(raw) || !raw.every(available))
        return { error: "Select available options." };
      if (!raw.length && !field.required) return {};
      if (raw.length < (field.minItems ?? 0))
        return { error: `Select at least ${field.minItems} options.` };
      if (field.maxItems !== undefined && raw.length > field.maxItems)
        return { error: `Select at most ${field.maxItems} options.` };
      return { value: [...raw] };
    }
  }
}

function McpField({
  field,
  raw,
  id,
  error,
  onChange,
}: {
  field: McpInputField;
  raw: FieldValue;
  id: string;
  error?: string;
  onChange: (value: FieldValue) => void;
}) {
  const labelId = `${id}-label`;
  const describedBy =
    [field.description && `${id}-description`, error && `${id}-error`]
      .filter(Boolean)
      .join(" ") || undefined;
  const accessible = {
    "aria-labelledby": labelId,
    "aria-describedby": describedBy,
    "aria-invalid": !!error,
  };
  const rich =
    field.kind === "choice" &&
    (field.multiSelect ||
      field.options.some((option) => option.imageSrc || option.description));
  const label = (
    <>
      {field.label}
      {field.required && (
        <span aria-hidden="true" className="text-muted-foreground">
          *
        </span>
      )}
    </>
  );
  return (
    <Field data-invalid={!!error} className="min-w-0">
      {field.kind === "boolean" || rich ? (
        <FieldTitle id={labelId}>{label}</FieldTitle>
      ) : (
        <FieldLabel htmlFor={id} id={labelId}>
          {label}
        </FieldLabel>
      )}
      {field.kind === "boolean" ? (
        <RadioGroup
          id={id}
          {...accessible}
          aria-required={field.required}
          className="flex flex-wrap gap-4"
          value={typeof raw === "boolean" ? String(raw) : null}
          onValueChange={(value: string) => onChange(value === "true")}
        >
          {[true, false].map((answer) => (
            <FieldLabel key={String(answer)} htmlFor={`${id}-${answer}`}>
              <RadioGroupItem id={`${id}-${answer}`} value={String(answer)} />
              {answer ? "Yes" : "No"}
            </FieldLabel>
          ))}
        </RadioGroup>
      ) : field.kind === "choice" && field.multiSelect ? (
        <fieldset
          id={id}
          {...accessible}
          className="grid gap-1.5"
          onKeyDown={moveCheckboxFocus}
        >
          {field.options.map((option) => {
            const selected: readonly string[] = Array.isArray(raw) ? raw : [];
            return (
              <RequestOption
                key={option.value}
                label={option.label}
                description={option.description}
                imageSrc={option.imageSrc}
                checked={selected.includes(option.value)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...selected, option.value]
                      : selected.filter((value) => value !== option.value),
                  )
                }
              />
            );
          })}
        </fieldset>
      ) : field.kind === "choice" && rich ? (
        <RadioGroup
          id={id}
          {...accessible}
          aria-required={field.required}
          className="gap-1.5"
          value={typeof raw === "string" ? raw : null}
          onValueChange={(value: string) => onChange(value)}
        >
          {field.options.map((option) => (
            <RequestOption key={option.value} {...option} />
          ))}
        </RadioGroup>
      ) : field.kind === "choice" ? (
        <Select
          value={typeof raw === "string" ? raw : null}
          onValueChange={(value: string | null) => onChange(value)}
        >
          <SelectTrigger
            id={id}
            {...accessible}
            aria-required={field.required}
            className="w-full"
          >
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
      ) : (
        <Input
          id={id}
          {...accessible}
          required={field.required}
          autoComplete="off"
          type={field.kind === "text" && field.isSecret ? "password" : "text"}
          inputMode={
            field.kind === "number"
              ? "decimal"
              : field.format === "email"
                ? "email"
                : field.format === "uri"
                  ? "url"
                  : "text"
          }
          value={typeof raw === "number" || typeof raw === "string" ? raw : ""}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {field.description && (
        <FieldDescription id={`${id}-description`} className="wrap-anywhere">
          {field.description}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </Field>
  );
}

function destination(value: string) {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:"
    ? url
    : undefined;
}

export function McpRequestCard(props: McpRequestCardProps) {
  return <McpSession key={props.id} {...props} />;
}

function McpSession(props: McpRequestCardProps) {
  const {
    id,
    serverName,
    message,
    status = "pending",
    onRespond,
    sending,
    sendError,
    answeredAction,
    resolution,
  } = props;
  const formId = useId();
  const [edits, setEdits] = useState<ReadonlyMap<string, FieldValue>>(
    new Map(),
  );
  const [attempted, setAttempted] = useState(false);
  const [sentAction, setSentAction] = useState<McpInputResponse["action"]>();
  const sent = useRef(false);
  const editable = status === "pending" && !sentAction;
  const busy =
    status === "pending" && (sending || (!!sentAction && !sendError));
  const enabled = editable && !!onRespond && !sending && !sendError;
  const url = props.mode === "url" ? destination(props.url) : undefined;
  const rows =
    props.mode === "url"
      ? []
      : props.fields.map((field, index) => {
          const raw = edits.has(field.key) ? edits.get(field.key) : field.value;
          return {
            field,
            raw,
            id: `${formId}-${index}`,
            ...readField(field, raw),
          };
        });
  const action = answeredAction ?? sentAction;
  const result =
    resolution ??
    (action === "decline"
      ? "Denied"
      : action === "cancel"
        ? "Canceled"
        : "Answered");

  useEffect(() => {
    if (status !== "pending") {
      setEdits(new Map());
      setAttempted(false);
    }
  }, [status]);

  function respond(response: McpDecision) {
    if (!enabled || !onRespond || sent.current) return;
    sent.current = true;
    setSentAction(response.action);
    setEdits(new Map());
    onRespond({
      ...response,
      _meta: props.actionMetadata?.[response.action] ?? null,
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled) return;
    if (props.mode === "url") {
      if (url) respond({ action: "accept", content: null });
      return;
    }
    const invalid = rows.find((row) => row.error);
    if (invalid) {
      setAttempted(true);
      const field = event.currentTarget.ownerDocument.getElementById(
        invalid.id,
      );
      const control =
        field?.querySelector<HTMLElement>(
          '[role="radio"], [role="checkbox"]',
        ) ?? field;
      control?.focus();
      return;
    }
    const content = new Map<string, McpInputContent[string]>();
    for (const row of rows)
      if (row.value !== undefined) content.set(row.field.key, row.value);
    respond({ action: "accept", content: Object.fromEntries(content) });
  }

  function closeOnEscape(event: KeyboardEvent<HTMLFormElement>) {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !enabled
    )
      return;
    if (
      event.target instanceof Element &&
      event.target.closest('[role="listbox"], [aria-expanded="true"]')
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    respond({ action: "cancel", content: null });
  }

  const completion = props.mode === "url" &&
    props.urlCompletion &&
    (status === "pending" ||
      (status === "answered" && result === "Answered")) && (
      <p role="status" className="wrap-anywhere text-sm text-muted-foreground">
        {props.urlCompletion === "completed"
          ? `${serverName} confirmed completion.`
          : `Waiting for completion from ${serverName}.`}
      </p>
    );
  return (
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={closeOnEscape}
      className="min-w-0"
    >
      <RequestFrame
        id={id}
        status={status}
        className={props.className}
        kindLabel={props.kindLabel ?? "MCP input"}
        source={
          props.source && props.source !== serverName
            ? `${props.source} · ${serverName}`
            : serverName
        }
        deviceName={props.deviceName}
        resolution={result}
        respondedAt={props.respondedAt}
        respondedAtTitle={props.respondedAtTitle}
        sending={busy}
        sendError={sendError}
        onRetry={props.onRetry}
        title={
          <>
            <PluginIcon icon={props.serverIcon} />
            <span className="min-w-0 wrap-anywhere">{message}</span>
          </>
        }
        actions={
          editable && (
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="mr-auto"
                aria-label="Close request"
                title="Close request"
                disabled={!enabled}
                onClick={() => respond({ action: "cancel", content: null })}
              >
                <XIcon aria-hidden />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!enabled}
                onClick={() => respond({ action: "decline", content: null })}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!enabled || (props.mode === "url" && !url)}
              >
                Continue
              </Button>
            </div>
          )
        }
        record={
          result === "Answered" && (
            <p className="text-sm text-muted-foreground">
              {props.mode === "url"
                ? "Continue confirmed."
                : "Input submitted."}
            </p>
          )
        }
      >
        {editable &&
          rows.map((row) => (
            <McpField
              key={row.field.key}
              {...row}
              error={attempted ? row.error : undefined}
              onChange={(value) =>
                setEdits((previous) =>
                  new Map(previous).set(row.field.key, value),
                )
              }
            />
          ))}
        {!editable && status !== "answered" && props.mode !== "url" && (
          <dl className="grid gap-2 text-sm">
            {props.fields.map((field) => (
              <div key={field.key} className="min-w-0 wrap-anywhere">
                <dt className="font-medium">{field.label}</dt>
                {field.description && (
                  <dd className="text-muted-foreground">{field.description}</dd>
                )}
                {field.kind === "choice" && (
                  <dd className="text-muted-foreground">
                    {field.options.map((option) => option.label).join(", ")}
                  </dd>
                )}
              </div>
            ))}
          </dl>
        )}
        {props.mode === "url" && (
          <div className="flex flex-wrap items-center gap-2">
            {url ? (
              <span className="min-w-0 wrap-anywhere text-sm text-muted-foreground">
                {url.host}
              </span>
            ) : (
              <FieldError>
                This request does not contain a valid web link.
              </FieldError>
            )}
            {editable && url && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!enabled}
                onClick={() => {
                  if (props.onOpenUrl) props.onOpenUrl(url.href);
                  else window.open(url.href, "_blank", "noopener,noreferrer");
                }}
              >
                Open link
                <ExternalLinkIcon aria-hidden />
              </Button>
            )}
          </div>
        )}
        {completion}
      </RequestFrame>
    </form>
  );
}
