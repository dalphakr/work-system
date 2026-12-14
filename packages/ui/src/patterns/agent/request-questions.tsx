import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { ItemMedia } from "@work-system/ui/components/ui/item";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { RequestFrame, type RequestMetadata } from "./request-frame";

export interface AgentQuestion {
  id: string;
  header: string;
  question: string;
  description?: string;
  options?: readonly { label: string; description?: string }[] | null;
  multiSelect?: boolean;
  isOther?: boolean;
  isSecret?: boolean;
  /** Harness questions require an answer by default. */
  required?: boolean;
}

/** The value of Codex's ToolRequestUserInputResponse.answers. */
export type AgentQuestionAnswers = Record<string, { answers: string[] }>;

export interface QuestionRequestCardProps extends RequestMetadata {
  id: string;
  questions: readonly AgentQuestion[];
  /** Display-safe transcript from a previous response. */
  answers?: AgentQuestionAnswers;
  /** Send the first argument to the harness. Only the second is safe to persist. */
  onSubmit?: (
    answers: AgentQuestionAnswers,
    journal: AgentQuestionAnswers,
  ) => void;
  className?: string;
}

type OptionControl =
  | { value: string; checked?: never; onCheckedChange?: never }
  | {
      value?: never;
      checked: boolean;
      onCheckedChange: (checked: boolean) => void;
    };

/** The labeled option row shared by questions and MCP forms with rich choices. */
export function RequestOption({
  label,
  description,
  imageSrc,
  ...control
}: {
  label: string;
  description?: string;
  imageSrc?: string;
} & OptionControl) {
  const id = useId();
  const labelId = `${id}-label`;
  const descriptionId = description ? `${id}-description` : undefined;
  return (
    <FieldLabel htmlFor={id}>
      <Field orientation="horizontal" className="min-w-0 items-center">
        {imageSrc && (
          <ItemMedia variant="image">
            <img src={imageSrc} alt="" />
          </ItemMedia>
        )}
        <FieldContent className="min-w-0 wrap-anywhere">
          <FieldTitle id={labelId}>{label}</FieldTitle>
          {description && (
            <FieldDescription id={descriptionId}>
              {description}
            </FieldDescription>
          )}
        </FieldContent>
        {control.value !== undefined ? (
          <RadioGroupItem
            id={id}
            value={control.value}
            aria-labelledby={labelId}
            aria-describedby={descriptionId}
          />
        ) : (
          <Checkbox
            id={id}
            checked={control.checked}
            onCheckedChange={control.onCheckedChange}
            aria-labelledby={labelId}
            aria-describedby={descriptionId}
          />
        )}
      </Field>
    </FieldLabel>
  );
}

interface QuestionDraft {
  choices: readonly string[];
  other: boolean;
  text: string;
}
const emptyDraft: QuestionDraft = { choices: [], other: false, text: "" };

/** Arrow keys move within a multiple-choice list without changing its checkboxes. */
export function moveCheckboxFocus(event: KeyboardEvent<HTMLFieldSetElement>) {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
  const key = event.key;
  if (
    key !== "ArrowDown" &&
    key !== "ArrowRight" &&
    key !== "ArrowUp" &&
    key !== "ArrowLeft"
  )
    return;
  const controls = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[role="checkbox"]'),
  );
  if (!(event.target instanceof HTMLElement)) return;
  const index = controls.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  controls[(index + step[key] + controls.length) % controls.length]?.focus();
}

function readAnswer(question: AgentQuestion, draft = emptyDraft) {
  const choices =
    question.options
      ?.filter(({ label }) => draft.choices.includes(label))
      .map(({ label }) => label) ?? [];
  const useText =
    !question.options?.length || (question.isOther && draft.other);
  const hasText = question.isSecret
    ? draft.text.length > 0
    : draft.text.trim().length > 0;
  const answers = useText && hasText ? [...choices, draft.text] : choices;
  let error: string | undefined;
  if (useText && !hasText && (draft.other || question.required !== false)) {
    error = "Enter your answer.";
  } else if (question.required !== false && !answers.length) {
    error = question.multiSelect
      ? "Select at least one option."
      : "Select an option.";
  }
  return { answers, error };
}

function QuestionFields({
  question,
  draft,
  onChange,
  promptId,
  errorId,
}: {
  question: AgentQuestion;
  draft: QuestionDraft;
  onChange: (draft: QuestionDraft) => void;
  promptId: string;
  errorId?: string;
}) {
  const inputId = useId();
  const options = question.options ?? [];
  const answerDescription = [promptId, errorId].filter(Boolean).join(" ");
  const textField = (!options.length || (question.isOther && draft.other)) && (
    <Field>
      <FieldLabel htmlFor={inputId}>
        {question.isSecret ? "Secret answer" : "Your answer"}
      </FieldLabel>
      {question.isSecret ? (
        <Input
          id={inputId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={draft.text}
          aria-invalid={!!errorId}
          aria-required={question.required !== false || draft.other}
          aria-describedby={answerDescription}
          onChange={(event) => onChange({ ...draft, text: event.target.value })}
        />
      ) : (
        <Textarea
          id={inputId}
          rows={2}
          value={draft.text}
          aria-invalid={!!errorId}
          aria-required={question.required !== false || draft.other}
          aria-describedby={answerDescription}
          onChange={(event) => onChange({ ...draft, text: event.target.value })}
        />
      )}
    </Field>
  );
  if (!options.length) return textField;

  const groupProps = {
    "aria-labelledby": promptId,
    "aria-describedby": errorId,
    "aria-invalid": !!errorId,
  };
  const selectedIndex = options.findIndex(({ label }) =>
    draft.choices.includes(label),
  );
  return (
    <>
      {question.multiSelect ? (
        <fieldset
          {...groupProps}
          onKeyDown={moveCheckboxFocus}
          className="grid gap-1.5"
        >
          {options.map((option) => (
            <RequestOption
              key={option.label}
              {...option}
              checked={draft.choices.includes(option.label)}
              onCheckedChange={(checked) =>
                onChange({
                  ...draft,
                  choices: checked
                    ? [...draft.choices, option.label]
                    : draft.choices.filter((label) => label !== option.label),
                })
              }
            />
          ))}
          {question.isOther && (
            <RequestOption
              label="Other"
              checked={draft.other}
              onCheckedChange={(other) => onChange({ ...draft, other })}
            />
          )}
        </fieldset>
      ) : (
        <RadioGroup
          {...groupProps}
          aria-required={question.required !== false}
          className="gap-1.5"
          value={
            draft.other
              ? "other"
              : selectedIndex >= 0
                ? String(selectedIndex)
                : null
          }
          onValueChange={(value: string) => {
            const option = options[Number(value)];
            onChange({
              ...draft,
              choices: option ? [option.label] : [],
              other: value === "other",
            });
          }}
        >
          {options.map((option, index) => (
            <RequestOption
              key={option.label}
              {...option}
              value={String(index)}
            />
          ))}
          {question.isOther && <RequestOption label="Other" value="other" />}
        </RadioGroup>
      )}
      {textField}
    </>
  );
}

function QuestionJournal({
  questions,
  answers,
  answered,
}: Pick<QuestionRequestCardProps, "questions" | "answers"> & {
  answered: boolean;
}) {
  return (
    <dl className="grid gap-2 text-sm">
      {questions.map((question) => {
        const values = answers?.[question.id]?.answers;
        const hidden =
          question.isSecret && (values?.length || question.required !== false);
        return (
          <div key={question.id} className="min-w-0 wrap-anywhere">
            <dt className="font-medium">{question.question}</dt>
            {answered && (
              <dd className="whitespace-pre-wrap text-muted-foreground">
                {hidden
                  ? "Hidden answer"
                  : values?.length
                    ? values.join("\n")
                    : "No answer recorded"}
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}

export function QuestionRequestCard(props: QuestionRequestCardProps) {
  return <QuestionSession key={props.id} {...props} />;
}

function QuestionSession({
  id,
  questions,
  status = "pending",
  answers,
  onSubmit,
  kindLabel = "Question",
  sending,
  sendError,
  ...metadata
}: QuestionRequestCardProps) {
  const formId = useId();
  const promptId = `${formId}-prompt`;
  const [drafts, setDrafts] = useState<ReadonlyMap<string, QuestionDraft>>(
    new Map(),
  );
  const [page, setPage] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [submitted, setSubmitted] = useState<AgentQuestionAnswers>();
  const sent = useRef(false);
  const focusNextPage = useRef(false);
  const index = Math.min(page, questions.length - 1);
  const question = questions[index];
  const draft = (question && drafts.get(question.id)) ?? emptyDraft;
  const lastPage = index === questions.length - 1;
  const editable = status === "pending" && !submitted;
  const busy = status === "pending" && (sending || (!!submitted && !sendError));
  const error =
    attempted && question ? readAnswer(question, draft).error : undefined;
  const errorId = error ? `${formId}-error` : undefined;

  // Discard pending answers if the request expires or moves to another device.
  useEffect(() => {
    if (status !== "pending") {
      setDrafts(new Map());
      setAttempted(false);
      setPage(0);
    }
  }, [status]);

  function moveTo(nextPage: number, invalid = false) {
    focusNextPage.current = true;
    setPage(nextPage);
    setAttempted(invalid);
  }

  function advance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!question || !editable || sending || sendError || sent.current) return;
    if (readAnswer(question, draft).error) {
      setAttempted(true);
      const control =
        event.currentTarget.querySelector<HTMLElement>(
          'textarea, input[type="password"]',
        ) ??
        event.currentTarget.querySelector<HTMLElement>(
          '[role="radio"], [role="checkbox"]',
        );
      control?.focus();
      return;
    }
    if (!lastPage) {
      moveTo(index + 1);
      return;
    }
    if (!onSubmit) return;
    const entries = questions.map((item) => ({
      question: item,
      ...readAnswer(item, drafts.get(item.id)),
    }));
    const missing = entries.findIndex(({ error }) => !!error);
    if (missing >= 0) {
      moveTo(missing, true);
      return;
    }
    sent.current = true;
    const payload = Object.fromEntries(
      entries.map(({ question, answers }) => [question.id, { answers }]),
    );
    // Only the callback receives the secret. The local journal keeps display-safe values.
    const journal = Object.fromEntries(
      entries.map(({ question, answers }) => [
        question.id,
        {
          answers:
            question.isSecret && answers.length
              ? ["Hidden answer"]
              : [...answers],
        },
      ]),
    );
    setSubmitted(journal);
    setDrafts(new Map());
    onSubmit(payload, journal);
  }

  const journal = (
    <QuestionJournal
      questions={questions}
      answered={status === "answered"}
      answers={answers ?? submitted}
    />
  );
  return (
    <RequestFrame
      {...metadata}
      id={id}
      status={status}
      kindLabel={kindLabel}
      sending={busy}
      sendError={sendError}
      title={
        (editable
          ? question?.header
          : questions.length === 1 && questions[0]?.header) || "Questions"
      }
      record={journal}
      actions={
        editable &&
        question && (
          <div className="flex w-full items-center justify-end gap-2">
            {index > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => moveTo(index - 1)}
              >
                Back
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              form={formId}
              disabled={lastPage && !onSubmit}
            >
              {lastPage ? "Submit answers" : "Next"}
            </Button>
          </div>
        )
      }
    >
      {editable && question ? (
        <form
          id={formId}
          noValidate
          onSubmit={advance}
          className="grid min-w-0 gap-2"
        >
          <p
            id={`${formId}-progress`}
            className="text-xs text-muted-foreground tabular-nums"
          >
            Question {index + 1} of {questions.length}
          </p>
          <div>
            <h3
              id={promptId}
              tabIndex={-1}
              aria-describedby={`${formId}-progress`}
              className="wrap-anywhere text-sm font-medium"
              ref={(node) => {
                if (node && focusNextPage.current) {
                  focusNextPage.current = false;
                  node.focus();
                }
              }}
            >
              {question.question}
              {question.required === false && (
                <span className="text-xs font-normal text-muted-foreground">
                  {" "}
                  (optional)
                </span>
              )}
            </h3>
            {question.description && (
              <p className="wrap-anywhere text-sm text-muted-foreground">
                {question.description}
              </p>
            )}
          </div>
          <QuestionFields
            key={question.id}
            question={question}
            draft={draft}
            promptId={promptId}
            errorId={errorId}
            onChange={(updated) =>
              setDrafts((previous) =>
                new Map(previous).set(question.id, updated),
              )
            }
          />
          <FieldError id={errorId}>{error}</FieldError>
        </form>
      ) : (
        status !== "answered" && journal
      )}
    </RequestFrame>
  );
}
